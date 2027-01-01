package com.nekko.android

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.LibraryFileStore
import com.nekko.android.data.SharedCopyStore
import com.nekko.android.data.SharedLinkOpener
import com.nekko.android.ui.library.LibrarySharing
import com.nekko.android.ui.screens.LibraryContent
import com.nekko.android.ui.screens.SharedInLibrary
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.CloudHTTP
import com.nekko.protocol.CloudSecrets
import com.nekko.protocol.CloudShares
import com.nekko.protocol.CloudSync
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedLink
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.net.URLDecoder
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * Sharing a Library file with people and joining one inside the app (#5711), against a stand-in Nekko Cloud that answers
 * from memory as `apps/nekko-agent-api/src/shares.ts` does: no network, no email, no Keystore. The iPhone's
 * LibraryShareFixture, on Android. Screenshots in `evidence/share-*.png`.
 */
class LibrarySharingDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val context = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val store = LibraryFileStore(context)
    private val copies = SharedCopyStore(context)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** scripts/fixtures/share-v1-vector.json: the sealed `checkout-design.html` and its key. */
    private val key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    private val blob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    private val link = SharedLink("AbCdEfGhIjKlMnOpQrSt_-", key)

    private val now = System.currentTimeMillis().toDouble()
    private fun entry(name: String, kind: String, path: String, ago: Long) =
        LibraryEntry(LibraryRecords.key("mac-1", path), "mac-1", "Studio Mac", path, name, kind, "Launch week", now - ago, 100, false, false)
    private val notes = entry("Launch notes", "doc", "/Users/a/launch-notes.md", 60_000)
    private val photo = entry("Harbour", "image", "/Users/a/harbour.png", 3_600_000)
    private val report = entry("Q4 report", "office", "/Users/a/q4.pdf", 7_200_000)

    @Before fun seed() = runBlocking {
        clear()
        store.put(notes.key, "# Launch notes\n\nShip on Thursday. The page is ready.".toByteArray(), null)
        val picture = Bitmap.createBitmap(640, 480, Bitmap.Config.ARGB_8888).apply { eraseColor(AndroidColor.rgb(40, 120, 150)) }
        store.put(photo.key, ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray(), null)
        store.put(report.key, "%PDF-1.4".toByteArray(), null)
    }

    @After fun after() = runBlocking {
        scope.cancel()
        clear()
    }

    private suspend fun clear() {
        store.clear()
        copies.load()
        copies.copies.value.forEach { copies.remove(it.id) }
    }

    // ---- The stand-in ----

    private class Secrets : CloudSecrets {
        val values = ConcurrentHashMap<String, String>()
        override suspend fun get(key: String) = values[key]
        override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
    }

    private data class Person(val email: String, val name: String?, val role: String, val opened: Boolean)
    private class Share(var access: String = "people", var revision: Long = 1, var people: List<Person> = emptyList(), var stopped: Boolean = false)

    /** For a link, the address decides: mika@ is new and invited, gone@ was invited before it stopped, any other is not on it. */
    private inner class Server(private val plan: String) : CloudHTTP {
        val shares = ConcurrentHashMap<String, Share>()
        val emails = mutableListOf<Pair<String, String>>()
        val opens = mutableListOf<JSONObject>()
        @Volatile var offline = false
        @Volatile var mailer = true
        private val known = listOf("mika@acme.example" to "Mika Tanaka", "ren@acme.example" to "Ren Sato")

        fun seed(id: String) {
            shares[id] = Share(people = known.map { (e, n) -> Person(e, n, "viewer", e.startsWith("mika")) })
        }

        fun account() = """{"id":"a1","email":"alex@example.com","plan":"$plan","canSync":false,"features":{"library-cloud":${plan == "pro"}}}"""

        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val uri = URI(url)
            val b = body?.let(::JSONObject) ?: JSONObject()
            val q = uri.rawQuery.orEmpty().substringAfter("q=", "").let { URLDecoder.decode(it, "UTF-8") }
            val path = uri.path
            return when {
                path == "/v1/auth/config" -> 200 to """{"supabaseUrl":"https://auth.fixture.invalid","supabaseAnonKey":"anon"}"""
                path == "/auth/v1/otp" -> 200 to "{}"
                path == "/auth/v1/verify" -> if (b.optString("token") == "123456") 200 to """{"access_token":"${b.optString("email")}"}""" else 403 to """{"error":"bad"}"""
                path == "/v1/auth/session" -> 201 to """{"token":"fixture-token","account":${account()}}"""
                path == "/v1/auth/me" -> 200 to """{"account":${account()}}"""
                path.startsWith("/v1/s/") -> join(path, b, headers["Authorization"].orEmpty())
                path.startsWith("/v1/shares") -> share(method, path, b, q)
                else -> 200 to """{"currentKeyId":null,"devices":[]}"""
            }
        }

        private fun join(path: String, b: JSONObject, auth: String): Pair<Int, String> {
            if (!path.endsWith("/open")) return when {
                "visitor_" in auth || "joined" in auth -> 200 to """{"blob":"$blob","revision":1}"""
                auth.isEmpty() -> 401 to """{"error":"sign-in","access":"people"}"""
                else -> 403 to """{"error":"no-access"}"""
            }
            opens += b
            return when (b.optString("accessToken")) {
                "gone@acme.example" -> 410 to """{"error":"no-longer-shared"}"""
                "mika@acme.example" -> when (b.optString("as")) {
                    "account" -> 200 to """{"token":"joined","account":${account()}}"""
                    "guest" -> 200 to """{"token":"visitor_${"v".repeat(43)}"}"""
                    else -> 200 to """{"choose":true,"email":"mika@acme.example"}"""
                }
                else -> 403 to """{"error":"no-access"}"""
            }
        }

        private fun detail(id: String, emailed: Int = 0): String = shares.getValue(id).let { s ->
            JSONObject().put("id", id).put("revision", s.revision).put("deletedAt", if (s.stopped) "2026-12-24T00:00:00Z" else JSONObject.NULL)
                .put("access", s.access).put("linkRole", "viewer").put("emailed", emailed)
                .put("org", if (s.access == "org") JSONObject().put("id", "org-1").put("name", "Acme") else JSONObject.NULL)
                .put("people", JSONArray(s.people.map { p ->
                    JSONObject().put("email", p.email).put("name", p.name ?: JSONObject.NULL).put("role", p.role)
                        .put("openedAt", if (p.opened) "2026-12-24T00:00:00Z" else JSONObject.NULL)
                })).toString()
        }

        private fun share(method: String, path: String, b: JSONObject, q: String): Pair<Int, String> {
            if (path == "/v1/shares/suggest") {
                val hits = known.filter { (e, n) -> q.isNotEmpty() && (e.startsWith(q) || q in n.lowercase()) }
                return 200 to """{"people":[${hits.joinToString(",") { (e, n) -> """{"email":"$e","name":"$n","org":"Acme"}""" }}],"orgs":[{"id":"org-1","name":"Acme"}]}"""
            }
            if (path == "/v1/shares") {
                if (offline) {
                    offline = false
                    throw UnknownHostException("fixture.invalid")
                }
                val id = "FixtureShare000000001${shares.size}"
                shares[id] = Share(access = b.optString("access", "people"))
                return 201 to """{"id":"$id","revision":1}"""
            }
            val parts = path.trim('/').split('/')
            val s = shares[parts[2]] ?: return 404 to """{"error":"not-found"}"""
            var emailed = 0
            when (method to parts.getOrElse(3) { "" }) {
                "PUT" to "" -> s.revision += 1
                "PUT" to "access" -> s.access = b.optString("access", s.access)
                "PUT" to "people" -> {
                    val had = s.people
                    val list = b.getJSONArray("people")
                    s.people = (0 until list.length()).map { list.getJSONObject(it) }.map { p ->
                        val email = p.getString("email")
                        had.firstOrNull { it.email == email } ?: Person(email, known.firstOrNull { it.first == email }?.second, p.optString("role", "viewer"), false)
                    }
                    if (b.has("notify") && mailer) s.people.filter { p -> had.none { it.email == p.email } }.forEach {
                        emails += it.email to b.getJSONObject("notify").getString("link")
                        emailed++
                    }
                }
                "DELETE" to "" -> s.stopped = true
                "POST" to "restore" -> s.stopped = false
            }
            return 200 to detail(parts[2], emailed)
        }
    }

    private lateinit var server: Server
    private lateinit var cloud: CloudSync
    private lateinit var opener: SharedLinkOpener

    private fun show(dark: Boolean = true, signedIn: Boolean = true, plan: String = "pro", invited: Boolean = false) {
        server = Server(plan)
        val secrets = Secrets()
        if (invited) {
            val id = "FixtureShare0000000002"
            server.seed(id)
            secrets.values["cloud.shares"] = """{"${notes.key}":{"id":"$id","key":"$key","revision":1,"digest":"","people":[
                {"email":"mika@acme.example","name":"Mika Tanaka","role":"viewer","opened":true},{"email":"ren@acme.example","name":"Ren Sato","role":"viewer","opened":false}]}}"""
        }
        cloud = CloudSync("https://fixture.invalid", server, secrets, null, "Test phone", retryWaits = emptyList(), key = { error("The share fixture does not use sync keys") })
        runBlocking(Dispatchers.Main) {
            cloud.load()
            if (signedIn) cloud.verifyCode("alex@example.com", "123456")
        }
        opener = SharedLinkOpener(scope, fetch = { cloud.fetchShare(it.id, it.ticket) }, keep = { l, r, f, role -> copies.keep(l, r, f, role = role) }, pace = 0)
        val sharing = LibrarySharing(cloud, CloudShares(cloud, SharedEdits(cloud, copies, scope)) { store.fileOrNull(it.key) }, scope, reopen = opener::open)
        val base = CloudSync.View(
            account = CloudSync.Account("a1", "alex@example.com", "pro", true, libraryCloud = true), signedIn = true, phase = CloudSync.Phase.IDLE,
            library = listOf(notes, photo, report), synced = true,
        )
        compose.setContent {
            NekkoTheme(dark = dark) {
                val live by cloud.view.collectAsStateWithLifecycle()
                val opening by opener.opening.collectAsStateWithLifecycle()
                val kept by copies.copies.collectAsStateWithLifecycle()
                LibraryContent(
                    base.copy(shares = live.shares), store, sync = {}, onBack = {}, onCloud = {}, shared = SharedInLibrary(kept, copies::fileOrNull, copies::remove),
                    opening = opening, onOpeningClosed = opener::dismiss, still = true, sharing = sharing,
                )
            }
        }
        settle()
    }

    private fun openShare(name: String = "Launch notes") {
        compose.onNode(hasTestTag("library.row") and hasContentDescription(name, substring = true)).performClick()
        wait("library.share")
        tap("library.share")
        wait("library.share.sheet")
    }

    private fun invite(email: String) {
        compose.onNodeWithTag("library.share.field").performTextInput(email)
        wait("library.share.suggestion")
        compose.onAllNodesWithTag("library.share.suggestion").onFirst().performClick()
        settle()
    }

    // ---- Inviting ----

    @Test fun invitingOnePersonSendsOneInvite() {
        show()
        openShare()
        wait("library.share.link")
        text("Only people you add")
        assertTrue("opening Share shares nothing", server.shares.isEmpty())
        shot("start")
        compose.onNodeWithTag("library.share.field").performTextInput("mik")
        wait("library.share.suggestion")
        text("Mika Tanaka")
        shot("suggest")
        compose.onNodeWithTag("library.share.field").performImeAction()
        wait("library.share.person")
        assertTrue("nobody is asked until Send", server.shares.isEmpty())
        settle()
        shot("ready")
        tap("library.share.send")
        wait("library.toast")
        text("Mika Tanaka")
        assertEquals(listOf("mika@acme.example"), server.emails.map { it.first })
        assertTrue("the email's link carries the key", '#' in server.emails.single().second)
        assertFalse(has("library.share.sheet"))
        assertTrue("their face is beside Share", has("library.faces"))
        shot("sent")
        tap("library.viewer.back")
        settle()
        compose.onNode(hasTestTag("library.row") and hasContentDescription("Mika Tanaka", substring = true)).assertExists()
        shot("card-face")
    }

    @Test fun severalPeopleAndWhoElseCanOpenIt() {
        show(dark = false)
        openShare()
        wait("library.share.field")
        invite("mika")
        invite("sam@friends.example")
        compose.onAllNodesWithTag("library.share.person").assertCountEquals(2)
        // Someone already on it is not offered twice.
        compose.onNodeWithTag("library.share.field").performTextInput("sam@friends.example")
        wait("library.share.hint")
        shot("several-light")
        compose.onNodeWithTag("library.share.field").performTextClearance()
        tap("library.share.access")
        wait("library.share.access.done")
        compose.onNodeWithTag("library.share.access.people").assertIsSelected()
        compose.onNodeWithTag("library.share.access.org").performClick()
        compose.onNodeWithTag("library.share.access.org").assertIsSelected()
        shot("access-light")
        tap("library.share.access.done")
        wait("library.share.send")
        compose.onAllNodes(hasTestTag("library.share.access") and hasText("Acme", substring = true)).assertCountEquals(1)
        tap("library.share.send")
        wait("library.toast")
        assertEquals("org", server.shares.values.single().access)
        assertEquals(2, server.emails.size)
    }

    @Test fun takingSomeoneOffAndPuttingThemBack() {
        show(invited = true)
        compose.onNode(hasTestTag("library.row") and hasContentDescription("Mika Tanaka", substring = true)).assertExists()
        shot("card-faces")
        openShare()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("library.share.person").fetchSemanticsNodes().size == 2 && has("library.share.stop") }
        settle()
        shot("people")
        compose.onAllNodesWithTag("library.share.role").onFirst().performClick()
        settle()
        shot("role-menu")
        compose.onNodeWithTag("library.share.remove").performClick()
        wait("library.share.removed")
        assertEquals(listOf("ren@acme.example"), server.shares.values.single().people.map { it.email })
        shot("removed")
        tap("library.share.undo")
        compose.waitUntil(5_000) { !has("library.share.removed") }
        assertEquals(2, server.shares.values.single().people.size)
        assertTrue("putting someone back emails nobody", server.emails.isEmpty())
    }

    @Test fun stoppingAndSharingAgain() {
        show(invited = true)
        openShare()
        wait("library.share.stop")
        tap("library.share.stop")
        wait("library.share.stop.confirm")
        settle()
        shot("stop")
        tap("library.share.stop.confirm")
        wait("library.toast.undo")
        assertTrue(server.shares.values.single().stopped)
        assertFalse(has("library.faces"))
        shot("stopped")
        tap("library.toast.undo")
        compose.waitUntil(5_000) { !server.shares.values.single().stopped && has("library.faces") }
    }

    @Test fun signingInComesBackToTheSameFile() {
        show(dark = false, signedIn = false)
        openShare()
        wait("cloud.email")
        settle()
        shot("sign-in-light")
        compose.onNodeWithTag("cloud.email").performScrollTo().performTextInput("alex@example.com")
        tap("cloud.sendCode")
        wait("cloud.code")
        compose.onNodeWithTag("cloud.code").performTextInput("123456")
        wait("library.share.field")
        compose.onAllNodes(hasTestTag("library.share.title") and hasText("Launch notes", substring = true)).assertCountEquals(1)
        shot("signed-in-light")
    }

    @Test fun whenItCantBeShared() {
        show()
        openShare("Q4 report")
        wait("library.share.copy-file")
        settle()
        assertFalse(has("library.share.field"))
        shot("refused-kind")
    }

    @Test fun aPlanWithoutSharingSaysSoWithNoPrice() {
        show(plan = "free")
        openShare()
        wait("library.share.account")
        settle()
        assertEquals("no price in the app", 0, compose.onAllNodesWithText("$", substring = true).fetchSemanticsNodes().size)
        shot("plan")
    }

    @Test fun aSendThatDidNotGoKeepsEveryoneAndTriesAgain() {
        show()
        openShare()
        wait("library.share.field")
        invite("mika")
        server.offline = true
        tap("library.share.send")
        wait("library.share.trouble")
        settle()
        compose.onAllNodesWithTag("library.share.person").assertCountEquals(1)
        assertTrue(server.emails.isEmpty())
        shot("offline")
        tap("library.share.send")
        wait("library.toast")
        assertEquals("one invite, not two", 1, server.emails.size)
    }

    @Test fun anEmailThatDidNotGoOutSaysSo() {
        show()
        server.mailer = false
        openShare()
        wait("library.share.field")
        invite("mika")
        tap("library.share.send")
        wait("library.toast")
        shot("unsent")
        assertEquals("they can still open it", 1, server.shares.values.single().people.size)
    }

    @Test fun aPictureSharesFromItsOwnViewer() {
        show()
        openShare("Harbour")
        wait("library.share.link")
        settle()
        shot("picture")
        tap("library.share.link")
        wait("library.toast")
        assertEquals(1, server.shares.size)
        assertTrue("copying a link emails nobody", server.emails.isEmpty())
        shot("picture-copied")
    }

    // ---- Joining ----

    private fun prove(email: String) {
        wait("library.join.email")
        compose.onNodeWithTag("library.join.email").performTextInput(email)
        tap("library.join.send")
        wait("library.join.code.field")
        compose.onNodeWithTag("library.join.code.field").performTextInput("123456")
    }

    @Test fun joiningWithoutAnAccount() {
        show(signedIn = false)
        compose.runOnUiThread { opener.open(link) }
        wait("library.join.email")
        settle()
        shot("join-address")
        prove("mika@acme.example")
        wait("library.join.choose")
        settle()
        shot("join-choose")
        tap("library.join.guest")
        wait("library.viewer.shared")
        assertFalse("no account was made", cloud.view.value.signedIn)
        assertEquals("guest", server.opens.last().optString("as"))
        assertTrue(copies.fileOrNull(link.id) != null)
    }

    @Test fun joiningWithANewAccount() {
        show(dark = false, signedIn = false)
        compose.runOnUiThread { opener.open(link) }
        prove("mika@acme.example")
        wait("library.join.choose")
        settle()
        shot("join-choose-light")
        tap("library.join.create")
        wait("library.viewer.shared")
        assertTrue("they are signed in now", cloud.view.value.signedIn)
        assertTrue("with the Terms shown", server.opens.last().optString("terms").isNotEmpty())
        shot("joined-light")
    }

    @Test fun theWrongAddressAndAStoppedShare() {
        show(signedIn = false)
        compose.runOnUiThread { opener.open(link) }
        prove("someone@else.example")
        wait("library.join.wrong")
        settle()
        shot("join-wrong")
        tap("library.join.another")
        wait("library.join.email")
        compose.onNodeWithTag("library.join.email").performTextClearance()
        prove("gone@acme.example")
        wait("library.join.gone")
        settle()
        shot("join-gone")
        tap("library.sharedLoader.close")
        settle()
        assertFalse(has("library.sharedLoader"))
    }

    @Test fun anAccountThatIsNotInvitedCanUseAnotherAddress() {
        show()
        compose.runOnUiThread { opener.open(link) }
        wait("library.join.denied")
        settle()
        shot("join-denied")
        tap("library.join.another")
        prove("mika@acme.example")
        wait("library.join.choose")
        assertEquals("alex@example.com", cloud.view.value.account?.email)
    }

    // ---- Helpers ----

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun wait(tag: String) = compose.waitUntil("waiting for $tag", 8_000) { has(tag) }
    private fun text(words: String) = assertTrue(words, compose.onAllNodesWithText(words, substring = true).fetchSemanticsNodes().isNotEmpty())
    /** The keyboard moves the card and the sheet as it comes up: a tap waits until they are still. */
    private fun tap(tag: String) {
        settle()
        val node = compose.onNodeWithTag(tag)
        runCatching { node.performScrollTo() }
        node.performClick()
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(500)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        settle()
        var shot: Bitmap? = null
        for (i in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot for $name")
        val dir = File(context.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "share-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
