package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.text.TextRange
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
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import com.nekko.protocol.LiveFile
import com.nekko.protocol.LiveResume
import com.nekko.protocol.LiveShare
import com.nekko.protocol.LiveStatus
import com.nekko.protocol.ShareSeal
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedFile
import com.nekko.protocol.SharedLink
import com.nekko.protocol.StandInRoom
import com.nekko.protocol.SyncCrypto
import java.io.File
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * Writing in a shared file together (#5722): this phone's Library page and other people's real clients in one stand-in
 * room that, like Nekko Cloud, only passes sealed frames on. No network and no real share. Screenshots in
 * `evidence/live-*.png`.
 */
class LibraryLiveDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val context = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val store = LibraryFileStore(context)
    private val copies = SharedCopyStore(context)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    private val link = SharedLink("FixtureShare0000000003", key)
    private val room = StandInRoom()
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

    /** The share as this phone's account sees it. */
    private inner class Server : CloudHTTP {
        val versions = CopyOnWriteArrayList<String>()
        val live = CopyOnWriteArrayList<Boolean>()
        @Volatile var role = "editor"
        /** The `library-multiplayer` switch, as the service answers it. */
        @Volatile var on = true
        @Volatile var asked = 0
        val latest get() = String(ShareSeal.open(versions.last(), key).bytes)
        fun save(text: String) { versions += ShareSeal.seal(SharedFile("launch-plan.md", "text/markdown", text.toByteArray()), SyncCrypto.fromBase64url(key)) }

        private val account = """{"id":"a1","email":"alex@example.com","plan":"pro","canSync":false,"features":{"library-cloud":true}}"""

        override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
            val path = URI(url).path
            val b = body?.let(::JSONObject) ?: JSONObject()
            val no = 404 to """{"error":"not-found"}"""
            return when {
                path == "/v1/auth/config" -> 200 to """{"supabaseUrl":"https://auth.fixture.invalid","supabaseAnonKey":"anon"}"""
                path == "/auth/v1/verify" -> 200 to """{"access_token":"t"}"""
                path == "/v1/auth/session" -> 201 to """{"token":"fixture-token","account":$account}"""
                path == "/v1/auth/me" -> 200 to """{"account":$account}"""
                path == "/v1/s/${link.id}/live" -> {
                    asked++
                    if (!on) return no
                    val r = b.optJSONObject("resume")?.let { LiveResume(it.getString("epoch"), it.getLong("seq")) }
                    val t = room.ticket("p-alex", "Alex", if (b.optBoolean("view")) "viewer" else role, r)
                    201 to JSONObject().put("ticket", t.ticket).put("url", t.url).put("protocol", t.protocol).toString()
                }
                path == "/v1/s/${link.id}" -> 200 to """{"blob":"${versions.last()}","revision":${versions.size},"role":"$role","access":"people"}"""
                role != "editor" -> no
                path.endsWith("/versions") -> 200 to """{"current":{"revision":${versions.size}},"versions":[]}"""
                "/versions/" in path -> 200 to """{"blob":"${versions[path.substringAfterLast('/').toInt() - 1]}"}"""
                method == "PUT" && path == "/v1/shares/${link.id}" -> {
                    if (b.getInt("revision") != versions.size) return 409 to """{"error":"conflict"}"""
                    versions += b.getString("blob")
                    live += b.has("live")
                    room.saved(versions.size.toLong(), b.has("live"))
                    200 to """{"revision":${versions.size}}"""
                }
                else -> 200 to """{"currentKeyId":null,"devices":[]}"""
            }
        }
    }

    private val server = Server()

    private fun show(dark: Boolean, text: String = PLAN, owner: Boolean = false) {
        server.save(text)
        val secrets = Secrets()
        runBlocking {
            if (owner) {
                store.put(plan.key, text.toByteArray(), null)
                secrets.values["cloud.shares"] = """{"${plan.key}":{"id":"${link.id}","key":"$key","revision":1,"digest":"${SharedEdits.digestOf(text.toByteArray())}","people":[]}}"""
            } else copies.keep(link, 1, SharedFile("launch-plan.md", "text/markdown", text.toByteArray()), role = server.role)
        }
        val cloud = CloudSync("https://fixture.invalid", server, secrets, null, "Test phone", retryWaits = emptyList(), key = { error("no sync keys here") })
        runBlocking(Dispatchers.Main) {
            cloud.load()
            cloud.verifyCode("alex@example.com", "123456")
        }
        val edits = SharedEdits(cloud, copies, scope)
        val sharing = LibrarySharing(cloud, CloudShares(cloud, edits) { store.fileOrNull(it.key) }, scope, live = room, liveTimes = LiveFile.Times(keep = 100, store = 300, storeMax = 1_000, retry = 200))
        val base = CloudSync.View(
            account = CloudSync.Account("a1", "alex@example.com", "pro", true, libraryCloud = true), signedIn = true, phase = CloudSync.Phase.IDLE,
            library = if (owner) listOf(plan) else emptyList(), synced = true,
        )
        compose.setContent {
            NekkoTheme(dark = dark) {
                val live by cloud.view.collectAsStateWithLifecycle()
                val kept by copies.copies.collectAsStateWithLifecycle()
                LibraryContent(base.copy(shares = live.shares), store, sync = {}, onBack = {}, onCloud = {}, shared = SharedInLibrary(kept, copies::fileOrNull, copies::remove), still = true, sharing = sharing)
            }
        }
        settle()
        compose.onNode(hasTestTag("library.row") and hasContentDescription(if (owner) "Launch plan" else "launch-plan", substring = true)).performClick()
        wait("library.viewer")
        settle()
    }

    /** Someone else in the room, with the same client on their own phone. */
    private inner class Other(private val name: String, private val role: String = "editor") {
        lateinit var share: LiveShare
        fun join() = apply {
            main {
                share = LiveShare(link.id, key, PLAN, PLAN, scope, room, connect = { room.ticket("p-$name", name, role, it) }, on = {})
                share.start()
            }
            compose.waitUntil("$name is in", 5_000) { main { share.status == LiveStatus.LIVE || share.status == LiveStatus.WAITING } }
        }
        val text get() = main { share.text }
        fun write(after: String, words: String) = main {
            val at = share.text.indexOf(after) + after.length
            share.edit(share.text.substring(0, at) + words + share.text.substring(at))
            share.select(at + words.length, at + words.length)
        }
        fun select(words: String) = main { share.text.indexOf(words).let { share.select(it, it + words.length) } }
        fun leave() = main { runBlocking { share.leave() } }
    }

    // ---- Writing ----

    @Test fun offIsTheOrdinaryPage() {
        server.on = false
        show(dark = true)
        assertEquals("asked once", 1, server.asked)
        text("Shared with you")
        tap("library.edit")
        wait("library.edit.field")
        compose.onNodeWithTag("library.edit.field").performTextInput("Draft. ")
        assertFalse(has("library.live.undo"))
        assertFalse(has("library.live.people"))
        shot("off-dark")
        tap("library.edit.done")
        compose.waitUntil("sent as before", 5_000) { server.latest == "Draft. $PLAN" }
        assertEquals("nothing connected", emptyList<String>(), main { room.wire.toList() })
        assertEquals(listOf(false), server.live.toList())
    }

    @Test fun twoPeopleWriteAtOnce() {
        show(dark = true)
        text("Live")
        val mika = Other("Mika").join()
        text("Live with Mika")
        shot("read-dark")
        tap("library.edit")
        wait("library.edit.field")
        compose.onNodeWithTag("library.edit.field").performTextInputSelection(TextRange(PLAN.length))
        compose.onNodeWithTag("library.edit.field").performTextInput("\n- Mail is ready")
        compose.waitUntil("Mika reads it as it is typed", 5_000) { "Mail is ready" in mika.text }
        mika.write("Ship on Thursday", " at nine")
        compose.waitUntil("and theirs comes in here", 5_000) { "Thursday at nine." in field() }
        wait("library.live.caret.Mika")
        shot("caret-dark")
        mika.select("Page is ready")
        settle()
        shot("selection-dark")
        assertEquals("neither caret moved the other's words", "${PLAN.replace("Thursday", "Thursday at nine")}\n- Mail is ready", field())
        assertEquals(field(), mika.text)
        compose.waitUntil("one version, from the room", 8_000) { server.latest == field() }
        assertTrue(server.live.all { it })
        // Undo is of this phone's own words.
        tap("library.live.undo")
        compose.waitUntil("mine is out, theirs stays", 5_000) { field() == PLAN.replace("Thursday", "Thursday at nine") && mika.text == field() }
        tap("library.live.redo")
        compose.waitUntil(5_000) { "Mail is ready" in mika.text }
        tap("library.edit.done")
        wait("library.edit")
        text("Ship on Thursday at nine.")
        mika.write("at nine", " sharp")
        text("at nine sharp")
        assertFalse("the server never reads a word", main { room.wire.any { "Thursday" in it || "Mail" in it || "nine" in it } })
        mika.leave()
        compose.waitUntil("Mika has gone", 5_000) { !has("library.live.face") }
    }

    @Test fun followingSomeone() {
        val long = PLAN + (1..60).joinToString("") { "\n\nStep $it: check it off with everyone." }
        show(dark = false, text = long)
        val mika = Other("Mika").join()
        val ren = Other("Ren", "viewer").join()
        text("Live with Mika, Ren")
        compose.onNode(hasContentDescription("Ren, viewing")).assertIsDisplayed()
        compose.waitUntil(5_000) { "Step 60" in mika.text }
        mika.write("Step 50: check", " and tick")
        // From the page as it reads, following opens the words, where carets are.
        compose.onNode(hasContentDescription("Follow Mika")).performClick()
        wait("library.live.following")
        settle()
        caret("Mika").assertIsDisplayed()
        shot("following-light")
        mika.write("Step 5: check", " twice")
        settle()
        caret("Mika").assertIsDisplayed()
        // Scrolling by hand stops it.
        compose.onNodeWithTag("library.edit.field").performTouchInput { swipeUp(startY = 1_400f, endY = 700f) }
        compose.waitUntil("stopped", 5_000) { !has("library.live.following") }
        mika.write("Step 40: check", " once")
        compose.onNode(hasContentDescription("Follow Mika")).performClick()
        wait("library.live.following")
        settle()
        caret("Mika").assertIsDisplayed()
        tap("library.live.stop")
        compose.waitUntil(5_000) { !has("library.live.following") }
        tap("library.edit.done")
        wait("library.edit")
    }

    @Test fun someoneWhoViewsReadsAlong() {
        server.role = "viewer"
        show(dark = false)
        val mika = Other("Mika").join()
        mika.write("Ship on ", "or before ")
        text("Ship on or before Thursday")
        assertFalse(has("library.edit"))
        compose.onNode(hasContentDescription("Follow Mika")).performClick()
        wait("library.live.following")
        assertFalse("nothing to undo", has("library.live.undo"))
        assertTrue("read only", compose.onNodeWithTag("library.edit.field").fetchSemanticsNode().config.getOrNull(SemanticsProperties.IsEditable) != true)
        shot("viewer-light")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitUntil("Back is to the page as it reads", 5_000) { !has("library.edit.field") }
        assertTrue(has("library.viewer"))
        assertEquals("nothing stored from here", 1, server.versions.size)
    }

    @Test fun whoeverSharedItWatchesFromThePhone() {
        show(dark = true, owner = true)
        assertTrue("alone, the page is as it was", has("library.viewer") && !has("library.live.line"))
        val mika = Other("Mika").join()
        text("Live with Mika")
        mika.write("Ship on ", "or before ")
        text("Ship on or before Thursday")
        shot("owner-dark")
        assertEquals("the computer's file is as it was", PLAN, store.fileOrNull(plan.key)!!.readText())
    }

    @Test fun canEditTakenAwayWhileWriting() {
        show(dark = false)
        val mika = Other("Mika").join()
        tap("library.edit")
        wait("library.edit.field")
        compose.onNodeWithTag("library.edit.field").performTextInput("Draft. ")
        compose.waitUntil(5_000) { mika.text.startsWith("Draft. ") }
        server.role = "viewer"
        main { room.role("p-alex", "viewer") }
        compose.waitUntil("the editor closes", 8_000) { !has("library.edit.field") && !has("library.edit") }
        text("Draft. ")
        compose.waitUntil("and this phone reads along", 8_000) { has("library.live.face") }
        mika.write("Ship on ", "or before ")
        text("Ship on or before Thursday")
        assertFalse("every word had gone out, so nothing is held", has("library.edit.held"))
    }

    @Test fun aLostConnectionKeepsWhatIsTyped() {
        show(dark = true)
        val mika = Other("Mika").join()
        tap("library.edit")
        wait("library.edit.field")
        main { room.up = false; room.cut("p-alex") }
        text("Reconnecting. Your changes are kept here")
        compose.onNodeWithTag("library.edit.field").performTextInput("Draft. ")
        shot("reconnecting-dark")
        mika.write("Ship on ", "or before ")
        main { room.up = true }
        compose.waitUntil("both are in", 15_000) { mika.text == "Draft. ${PLAN.replace("Ship on", "Ship on or before")}" && field() == mika.text }
        text("Live with Mika")
    }

    // ---- The tour ----

    /** Steps 7 to 9, for an account that has writing together. */
    @Test fun theTourShowsWritingTogether() {
        tour(dark = true)
        shot("tour-ready")
        listOf(
            "When they open it, you see them here." to "Tea at three, booked", "You can both write at once." to "¥82,000", "Tap someone to follow along." to "Following Kitt", "That’s your Library." to "Nekko Cloud sync",
        ).forEachIndexed { i, (line, shown) ->
            compose.waitUntil(20_000) { words("library.tour.next").startsWith("${i + 7} of 10") }
            compose.mainClock.advanceTimeBy(9_000)
            settle()
            assertTrue(words("library.tour.next"), words("library.tour.next").startsWith("${i + 7} of 10. $line"))
            compose.onAllNodesWithText(shown, useUnmergedTree = true).onFirst().assertExists()
            shot("tour-${i + 7}")
            compose.onNodeWithTag("library.tour.next").performClick()
        }
        settle()
        assertFalse(has("library.tour"))
    }

    @Test fun backReplaysAStepOfWritingTogether() {
        tour(dark = false)
        repeat(2) { compose.onNodeWithTag("library.tour.next").performClick(); settle() }
        compose.mainClock.advanceTimeBy(9_000)
        settle()
        shot("tour-9-light")
        compose.onNodeWithTag("library.tour.back").performClick()
        compose.mainClock.advanceTimeBy(9_000)
        settle()
        assertTrue(words("library.tour.next").startsWith("8 of 10"))
        assertTrue(compose.onAllNodesWithText("Following Kitt", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        shot("tour-8-light")
    }

    /** The same steps with motion, the clock stepped by hand. */
    @Test fun theTourMovesThroughWritingTogether() {
        tour(dark = true, still = false)
        fun play(ms: Int, name: String) {
            repeat(ms / 66) { compose.mainClock.advanceTimeBy(66) }
            Thread.sleep(100)
            shot("moving-$name")
        }
        compose.mainClock.autoAdvance = false
        listOf(2_200 to 2_600, 2_600 to 2_800, 1_500 to 2_600, 1_300 to 1_600).forEachIndexed { i, (half, rest) ->
            play(half, "${i + 7}-half")
            play(rest, "${i + 7}-end")
            assertTrue(words("library.tour.next").startsWith("${i + 7} of 10"))
            compose.onNodeWithTag("library.tour.next").performClick()
        }
        compose.mainClock.autoAdvance = true
        settle()
        assertFalse(has("library.tour"))
    }

    private fun tour(dark: Boolean, still: Boolean = true) {
        var seen by mutableStateOf(false)
        val view = CloudSync.View(
            account = CloudSync.Account("a1", "alex@example.com", "pro", true, libraryCloud = true, writingTogether = true), signedIn = true, phase = CloudSync.Phase.IDLE,
            library = (1..20).map { plan.copy(key = "k$it", path = "/a/$it.md", title = "Note $it") }, synced = true,
        )
        compose.setContent { NekkoTheme(dark = dark) { LibraryContent(view, store, sync = {}, onBack = {}, onCloud = {}, toured = seen, onToured = { seen = true }, still = still) } }
        settle()
        compose.onNodeWithTag("library.welcome.start").performClick()
        repeat(6) { i ->
            compose.waitUntil(20_000) { has("library.tour.next") && words("library.tour.next").startsWith("${i + 1} of 10") }
            compose.onNodeWithTag("library.tour.next").performClick()
            settle()
        }
    }

    // ---- Helpers ----

    private fun <T> main(work: () -> T): T {
        var out: Result<T>? = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync { out = runCatching(work) }
        return out!!.getOrThrow()
    }
    private fun words(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription).orEmpty()
    private fun caret(name: String) = compose.onNodeWithTag("library.live.caret.$name", useUnmergedTree = true)
    private fun field() = compose.onNodeWithTag("library.edit.field").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)!!.text
    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun wait(tag: String) = compose.waitUntil("waiting for $tag", 8_000) { has(tag) }
    private fun text(words: String) = compose.waitUntil("reads $words", 8_000) { compose.onAllNodesWithText(words, substring = true).fetchSemanticsNodes().isNotEmpty() }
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
        File(dir, "live-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        const val PLAN = "# Launch plan\n\nShip on Thursday.\n\n- Page is ready\n- Post is written"
    }
}
