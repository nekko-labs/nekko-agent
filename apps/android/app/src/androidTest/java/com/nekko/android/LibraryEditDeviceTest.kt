package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.LibraryFileStore
import com.nekko.android.data.SharedCopyStore
import com.nekko.android.ui.library.LibrarySharing
import com.nekko.android.ui.screens.LibraryContent
import com.nekko.android.ui.screens.SharedInLibrary
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.CloudHTTP
import com.nekko.protocol.CloudSecrets
import com.nekko.protocol.CloudShares
import com.nekko.protocol.CloudSync
import com.nekko.protocol.CopyCheck
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import com.nekko.protocol.ShareSeal
import com.nekko.protocol.ShareSheet
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedFile
import com.nekko.protocol.SharedLink
import com.nekko.protocol.SyncCrypto
import java.io.File
import java.net.URI
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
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
 * Can edit on this phone (#5727), as the person changing a file and as the one who shared it, against one share in a
 * stand-in Nekko Cloud that holds only sealed versions, as `apps/nekko-agent-api/src/shares.ts` does: no network, no
 * email, no real share. Screenshots in `evidence/edit-*.png`.
 */
class LibraryEditDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val context = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val store = LibraryFileStore(context)
    private val copies = SharedCopyStore(context)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    private val link = SharedLink("FixtureShare0000000002", key)
    private val plan = LibraryEntry(
        LibraryRecords.key("mac-1", "/Users/a/launch-plan.md"), "mac-1", "Studio Mac", "/Users/a/launch-plan.md", "Launch plan", "doc", "Launch week",
        System.currentTimeMillis() - 60_000.0, 100, false, false,
    )

    @Before fun seed() = runBlocking { clear() }
    @After fun after() = runBlocking { scope.cancel(); clear() }
    private suspend fun clear() {
        store.clear()
        copies.load()
        copies.copies.value.forEach { copies.remove(it.id) }
    }

    private class Secrets : CloudSecrets {
        val values = ConcurrentHashMap<String, String>()
        override suspend fun get(key: String) = values[key]
        override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
    }

    /** One share: its sealed versions, and what this phone's account may do on it. */
    private inner class Server : CloudHTTP {
        val versions = CopyOnWriteArrayList<String>()
        @Volatile var role = "editor"
        @Volatile var offline = false
        @Volatile var access = "people"
        @Volatile var linkRole = "viewer"
        val people = ConcurrentHashMap(mapOf("mika@acme.example" to "editor", "ren@acme.example" to "viewer"))
        val latest get() = String(ShareSeal.open(versions.last(), key).bytes)

        /** Someone else saves a version. */
        fun save(text: String) { versions += ShareSeal.seal(SharedFile("launch-plan.md", "text/markdown", text.toByteArray()), SyncCrypto.fromBase64url(key)) }

        private val account = """{"id":"a1","email":"alex@example.com","plan":"pro","canSync":false,"features":{"library-cloud":true}}"""

        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val path = URI(url).path
            val b = body?.let(::JSONObject) ?: JSONObject()
            if ("/v1/s" in path && offline) throw UnknownHostException("fixture.invalid")
            return when {
                path == "/v1/auth/config" -> 200 to """{"supabaseUrl":"https://auth.fixture.invalid","supabaseAnonKey":"anon"}"""
                path == "/auth/v1/verify" -> 200 to """{"access_token":"t"}"""
                path == "/v1/auth/session" -> 201 to """{"token":"fixture-token","account":$account}"""
                path == "/v1/auth/me" -> 200 to """{"account":$account}"""
                path == "/v1/shares/suggest" -> 200 to """{"people":[],"orgs":[{"id":"org-1","name":"Acme"}]}"""
                path == "/v1/s/${link.id}" -> 200 to """{"blob":"${versions.last()}","revision":${versions.size},"role":"$role","access":"people"}"""
                path.startsWith("/v1/shares/${link.id}") -> share(method, path.substringAfter(link.id), b)
                else -> 200 to """{"currentKeyId":null,"devices":[]}"""
            }
        }

        private fun share(method: String, rest: String, b: JSONObject): Pair<Int, String> {
            if (role != "editor") return 404 to """{"error":"not-found"}"""
            when {
                rest == "/versions" -> return 200 to """{"current":{"revision":${versions.size}},"versions":[]}"""
                rest.startsWith("/versions/") -> return 200 to """{"blob":"${versions[rest.substringAfterLast('/').toInt() - 1]}"}"""
                rest == "" && method == "PUT" -> {
                    if (b.getInt("revision") != versions.size) return 409 to """{"error":"conflict"}"""
                    versions += b.getString("blob")
                    return 200 to """{"revision":${versions.size}}"""
                }
                rest == "/access" -> { access = b.getString("access"); linkRole = b.getString("linkRole") }
                rest == "/people" -> { people.clear(); b.getJSONArray("people").let { l -> (0 until l.length()).map(l::getJSONObject) }.forEach { people[it.getString("email")] = it.getString("role") } }
            }
            val names = mapOf("mika@acme.example" to "Mika Tanaka", "ren@acme.example" to "Ren Sato")
            return 200 to JSONObject().put("id", link.id).put("revision", versions.size).put("deletedAt", JSONObject.NULL).put("access", access).put("linkRole", linkRole).put("org", JSONObject.NULL)
                .put("people", JSONArray(people.keys.sorted().map { JSONObject().put("email", it).put("name", names[it]).put("role", people[it]).put("openedAt", "2026-12-24T00:00:00Z") })).toString()
        }
    }

    private val server = Server()
    private lateinit var cloud: CloudSync
    private lateinit var edits: SharedEdits
    private lateinit var shares: CloudShares

    /** [owner]: this phone shared the plan. Otherwise someone shared it with this phone's account. */
    private fun show(dark: Boolean, owner: Boolean = false) {
        server.save(PLAN)
        val secrets = Secrets()
        runBlocking {
            if (owner) {
                store.put(plan.key, PLAN.toByteArray(), null)
                secrets.values["cloud.shares"] = """{"${plan.key}":{"id":"${link.id}","key":"$key","revision":1,"digest":"${SharedEdits.digestOf(PLAN.toByteArray())}","people":[
                    {"email":"mika@acme.example","name":"Mika Tanaka","role":"editor","opened":true}]}}"""
            } else copies.keep(link, 1, SharedFile("launch-plan.md", "text/markdown", PLAN.toByteArray()), role = "editor")
        }
        cloud = CloudSync("https://fixture.invalid", server, secrets, null, "Test phone", retryWaits = emptyList(), key = { error("no sync keys here") })
        runBlocking(Dispatchers.Main) {
            cloud.load()
            cloud.verifyCode("alex@example.com", "123456")
        }
        edits = SharedEdits(cloud, copies, scope)
        shares = CloudShares(cloud, edits) { store.fileOrNull(it.key) }
        val sharing = LibrarySharing(cloud, shares, scope)
        val base = CloudSync.View(
            account = CloudSync.Account("a1", "alex@example.com", "pro", true, libraryCloud = true), signedIn = true, phase = CloudSync.Phase.IDLE,
            library = if (owner) listOf(plan) else emptyList(), synced = true,
        )
        compose.setContent {
            NekkoTheme(dark = dark) {
                val live by cloud.view.collectAsStateWithLifecycle()
                val kept by copies.copies.collectAsStateWithLifecycle()
                LibraryContent(
                    base.copy(shares = live.shares), store, sync = {}, onBack = {}, onCloud = {}, shared = SharedInLibrary(kept, copies::fileOrNull, copies::remove),
                    still = true, sharing = sharing,
                )
            }
        }
        settle()
        compose.onNode(hasTestTag("library.row") and hasContentDescription(if (owner) "Launch plan" else "launch-plan", substring = true)).performClick()
        wait("library.viewer")
        settle()
    }

    /** What the timers would do half a minute later. */
    private fun look(): CopyCheck = runBlocking(Dispatchers.Main) { edits.sync(link.id) }
    /** The owner's phone brings its file and the shared one together, as opening Share does. */
    private fun refresh() = runBlocking(Dispatchers.Main) { ShareSheet(plan, shares).load() }
    private val kept get() = runBlocking { copies.read(link.id)!!.text }
    private fun field() = compose.onNodeWithTag("library.edit.field").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)!!.text

    private fun type(text: String) {
        tap("library.edit")
        wait("library.edit.field")
        compose.onNodeWithTag("library.edit.field").performTextReplacement(text)
    }

    // ---- Someone with Can edit ----

    @Test fun changingAFileSavesAVersion() {
        show(dark = true)
        text("Ship on Thursday")
        shot("view-dark")
        type(PLAN.replace("Thursday", "Friday"))
        shot("typing-dark")
        assertEquals("nothing goes while typing", 1, server.versions.size)
        tap("library.edit.done")
        compose.waitUntil("sent", 5_000) { server.versions.size == 2 }
        assertEquals(PLAN.replace("Thursday", "Friday"), server.latest)
        wait("library.edit")
        text("Saved. Everyone with access sees it")
        text("Ship on Friday")
        shot("saved-dark")
        type("one more line\n" + server.latest)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitUntil("Back sends too", 5_000) { server.versions.size == 3 }
        assertTrue("and stays on the file", has("library.viewer"))
    }

    @Test fun someoneElsesEditGoesInUnderTheCaret() {
        show(dark = false)
        tap("library.edit")
        wait("library.edit.field")
        server.save("$PLAN\nMika: booked the room.")
        assertEquals(CopyCheck.Updated, look())
        settle()
        assertEquals("$PLAN\nMika: booked the room.", field())
        compose.onNodeWithTag("library.edit.field").performTextInput("Draft. ")
        shot("merged-light")
        tap("library.edit.done")
        compose.waitUntil("sent", 5_000) { server.versions.size == 3 }
        assertEquals("Draft. $PLAN\nMika: booked the room.", server.latest)
    }

    @Test fun bothChangingTheSameLineAsks() {
        show(dark = false)
        type(PLAN.replace("Thursday", "Friday"))
        server.save(PLAN.replace("Thursday", "Monday"))
        tap("library.edit.done")
        wait("library.edit.held")
        text("Not sent")
        assertEquals("nothing was sent", 2, server.versions.size)
        assertTrue("Friday" in kept)
        shot("conflict-light")
        tap("library.edit.theirs")
        compose.waitUntil("theirs", 5_000) { "Monday" in kept }
        wait("library.toast.undo")
        shot("theirs-light")
        tap("library.toast.undo")
        compose.waitUntil("mine is back, and goes on top", 5_000) { server.versions.size == 3 }
        assertTrue("Friday" in server.latest)
    }

    @Test fun keepingMineSendsIt() {
        show(dark = true)
        type(PLAN.replace("Thursday", "Friday"))
        server.save(PLAN.replace("Thursday", "Monday"))
        tap("library.edit.done")
        wait("library.edit.held")
        shot("conflict-dark")
        tap("library.edit.mine")
        compose.waitUntil("mine", 5_000) { server.versions.size == 3 }
        assertTrue("Friday" in server.latest)
        compose.waitUntil(5_000) { !has("library.edit.held") }
    }

    @Test fun canEditTakenAwayKeepsWhatWasTyped() {
        show(dark = false)
        type(PLAN.replace("Thursday", "Friday"))
        server.role = "viewer"
        compose.waitUntil("kept here", 5_000) { "Friday" in kept }
        assertEquals(CopyCheck.Refused, look())
        wait("library.edit.held")
        assertFalse("the editor closes", has("library.edit.field"))
        assertFalse(has("library.edit"))
        text("Ship on Friday")
        assertEquals(1, server.versions.size)
        shot("refused-light")
        // Removing it would lose what was typed, so it asks.
        tap("library.shared.remove")
        wait("library.edit.discard")
        shot("discard-light")
        tap("library.edit.discard.keep")
        assertTrue("Friday" in kept)
    }

    @Test fun offlineSaysItIsKept() {
        show(dark = true)
        type(PLAN.replace("Thursday", "Friday"))
        server.offline = true
        tap("library.edit.done")
        wait("library.edit.held")
        shot("offline-dark")
        server.offline = false
        runBlocking(Dispatchers.Main) { edits.sendUnsent() }
        assertTrue("Friday" in server.latest)
        compose.waitUntil(5_000) { !has("library.edit.held") }
    }

    // ---- Whoever shared it ----

    @Test fun theOwnerGetsAnEditAndCanUndoIt() {
        show(dark = true, owner = true)
        server.save(PLAN.replace("Thursday", "Friday"))
        refresh()
        wait("library.toast.undo")
        wait("library.edit.own")
        text("Ship on Friday")
        assertTrue("the synced file is the computer's", "Thursday" in store.fileOrNull(plan.key)!!.readText())
        shot("owner-dark")
        tap("library.toast.undo")
        compose.waitUntil("undone for everyone", 5_000) { "Thursday" in server.latest }
        compose.waitUntil(5_000) { !has("library.edit.own") }
    }

    @Test fun theOwnerIsAskedWhenTheComputerChangedTheSameLine() {
        show(dark = false, owner = true)
        server.save(PLAN.replace("Thursday", "Friday"))
        runBlocking { store.put(plan.key, PLAN.replace("Thursday", "Monday").toByteArray(), null) }
        refresh()
        wait("library.edit.mine")
        assertEquals(2, server.versions.size)
        shot("owner-conflict-light")
        tap("library.edit.mine")
        compose.waitUntil("the computer's line", 5_000) { "Monday" in server.latest }
        compose.waitUntil(5_000) { !has("library.edit.own") }
    }

    @Test fun rolesInTheShareSheet() {
        show(dark = false, owner = true)
        tap("library.share")
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("library.share.role").fetchSemanticsNodes().size == 2 }
        settle()
        shot("sheet-light")
        compose.onAllNodesWithTag("library.share.role")[1].performClick()
        wait("library.share.role.editor")
        shot("role-light")
        tap("library.share.role.editor")
        compose.waitUntil("Ren can edit", 5_000) { server.people["ren@acme.example"] == "editor" }
        tap("library.share.access")
        wait("library.share.access.link")
        assertFalse("people you add have their own", has("library.share.they.editor"))
        tap("library.share.access.link")
        tap("library.share.they.editor")
        compose.onNodeWithTag("library.share.they.editor").assertIsSelected()
        shot("access-light")
        tap("library.share.access.done")
        compose.waitUntil("anyone with the link can edit", 5_000) { server.access == "link" && server.linkRole == "editor" }
    }

    // ---- Helpers ----

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun wait(tag: String) = compose.waitUntil("waiting for $tag", 8_000) { has(tag) }
    private fun text(words: String) = compose.waitUntil("reads $words", 5_000) { compose.onAllNodesWithText(words, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun tap(tag: String) {
        settle()
        compose.onAllNodesWithTag(tag).onFirst().performClick()
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(400)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        settle()
        val bitmap = (0 until 10).firstNotNullOfOrNull {
            InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: null.also { Thread.sleep(300) }
        } ?: error("No screenshot for $name")
        val dir = File(context.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "edit-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        const val PLAN = "# Launch plan\n\nShip on Thursday.\n\n- Page is ready\n- Post is written"
    }
}
