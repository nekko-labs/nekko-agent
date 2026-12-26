package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.LibraryFileStore
import com.nekko.android.data.SharedCopyStore
import com.nekko.android.data.SharedLinkOpener
import com.nekko.android.ui.screens.LibraryContent
import com.nekko.android.ui.screens.SharedInLibrary
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.CloudError
import com.nekko.protocol.CloudSync
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import com.nekko.protocol.SharedBlob
import com.nekko.protocol.SharedCopy
import com.nekko.protocol.SharedLink
import com.nekko.protocol.SharedOpening
import com.nekko.protocol.SharedProblem
import com.nekko.protocol.SharedStage
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * A Nekko Cloud share link opened on Android (#4729): the loader card in each stage and each problem, the whole flow
 * against a stand-in Nekko Cloud answering the pinned v1 vector (unlocked on the device, kept, opened read-only), and
 * kept copies listed as Shared with you with and without sync. Screenshots in `evidence/shared-*.png`.
 */
class SharedLinkDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val context = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val store = LibraryFileStore(context)
    private val copies = SharedCopyStore(context)

    /** scripts/fixtures/share-v1-vector.json: the sealed `checkout-design.html` and its key. */
    private val key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    private val blob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    private val link = SharedLink("AbCdEfGhIjKlMnOpQrSt_-", key)
    private val notesLink = SharedLink("ZyXwVuTsRqPoNmLkJiHgFe", key)
    private val now = System.currentTimeMillis()

    @Before fun clean() = runBlocking {
        store.clear()
        copies.load()
        copies.copies.value.forEach { copies.remove(it.id) }
    }

    @After fun after() = clean()

    private val signedOut = CloudSync.View(signedIn = false, phase = CloudSync.Phase.SIGNED_OUT)

    private fun synced(vararg entries: LibraryEntry) = CloudSync.View(
        account = CloudSync.Account("a1", "ada@example.com", "pro", true, libraryCloud = true), signedIn = true,
        phase = CloudSync.Phase.IDLE, library = entries.toList(), synced = true,
    )

    /** One composition per test (the rule sets content once); each card is a new [SharedOpening] and theme. */
    private var shown by mutableStateOf<Pair<SharedOpening, Boolean>?>(null)

    private fun card(name: String, opening: SharedOpening, dark: Boolean = true) {
        if (shown == null) compose.setContent {
            shown?.let { (o, d) -> NekkoTheme(dark = d) { LibraryContent(signedOut, store, sync = {}, onBack = {}, onCloud = {}, opening = o) } }
        }
        compose.runOnUiThread { shown = opening to dark }
        settle()
        assertTrue("$name: the card", has("library.sharedLoader"))
        shot(name)
    }

    @Test fun theCardInEachStage() {
        card("loader-download", SharedOpening(link))
        assertTrue(has("library.sharedLoader.step.download.on"))
        compose.onNodeWithText("Opening a shared file").assertExists()
        compose.onNodeWithText("Shared with you · from Nekko Cloud").assertExists()
        card("loader-unlock", SharedOpening(link, stage = SharedStage.UNLOCK), dark = false)
        assertTrue(has("library.sharedLoader.step.download.done") && has("library.sharedLoader.step.unlock.on"))
        compose.onNodeWithText("Unlocking on this phone").assertExists()
        card("loader-open", SharedOpening(link, name = "checkout-design.html", stage = SharedStage.OPEN))
        compose.onNodeWithText("Opening “checkout-design.html”").assertExists()
        assertTrue(has("library.sharedLoader.step.open.on"))
    }

    @Test fun eachProblemHasOneWayForward() {
        val ways = mapOf(
            SharedProblem.SIGN_IN to listOf("library.sharedLoader.web"),
            SharedProblem.DENIED to listOf("library.sharedLoader.web"),
            SharedProblem.GONE to emptyList(),
            SharedProblem.DAMAGED to emptyList(),
            SharedProblem.UNAVAILABLE to listOf("library.sharedLoader.web"),
        )
        for ((problem, actions) in ways) {
            val p = problem.name.lowercase()
            card("problem-$p", SharedOpening(link, problem = problem, detail = "Nekko Cloud is busy right now. Try again in a moment."), dark = problem != SharedProblem.DAMAGED)
            assertTrue(p, has("library.sharedLoader.problem.$p"))
            assertTrue("$p: Close", has("library.sharedLoader.close"))
            assertTrue("$p: View on the web", has("library.sharedLoader.web") == ("library.sharedLoader.web" in actions))
        }
        compose.onNodeWithText("Nekko Cloud is busy right now. Try again in a moment.").assertExists()
    }

    /** The whole flow: link in, a stand-in Nekko Cloud answers the vector, the device unlocks and keeps it, Library opens it read-only. */
    @Test fun aLinkOpensReadOnlyInLibrary() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        var asked = 0
        val opener = SharedLinkOpener(scope, fetch = { l -> asked++; SharedBlob(l.id, 3, blob, "link", "viewer") }, keep = { l, r, f, role -> copies.keep(l, r, f, role = role) })
        compose.setContent {
            NekkoTheme(dark = false) {
                val opening by opener.opening.collectAsStateWithLifecycle()
                val kept by copies.copies.collectAsStateWithLifecycle()
                LibraryContent(signedOut, store, sync = {}, onBack = {}, onCloud = {},
                    shared = SharedInLibrary(kept, copies::fileOrNull, copies::remove), opening = opening, onOpeningClosed = opener::dismiss)
            }
        }
        compose.runOnUiThread { opener.open(link) }
        compose.waitUntil(5_000) { has("library.viewer") }
        settle()
        Thread.sleep(1500)
        assertTrue("fetched once", asked == 1)
        assertFalse("the card has gone", has("library.sharedLoader"))
        assertTrue("it says Shared with you", has("library.viewer.shared"))
        assertTrue("the page opens in the sandboxed preview", has("library.web"))
        assertTrue("View on the web", has("library.shared.web"))
        assertTrue("Remove from Library", has("library.shared.remove"))
        assertFalse("read-only: no Share", has("library.share"))
        assertTrue("kept on this phone", copies.fileOrNull(link.id)?.readText()?.contains("Checkout") == true)
        shot("opened-design")
        // Back: Library lists it as Shared with you, beside what Library needs without sync.
        compose.onNodeWithTag("library.viewer.back").performClick()
        settle()
        assertTrue(has("library.shared.heading"))
        compose.onAllNodesWithTag("library.row").assertCountEquals(1)
        assertTrue(has("library.needs"))
        shot("listed-signed-out")
    }

    @Test fun keptCopiesListWithSyncedFiles() = runBlocking {
        val notes = "# Trip notes\n\nThe ryokan is booked.".toByteArray()
        copies.keep(notesLink, 1, com.nekko.protocol.SharedFile("trip-notes.md", "text/markdown", notes), now - 60_000)
        copies.keep(link, 3, com.nekko.protocol.ShareSeal.open(blob, key), now - 3_600_000)
        val plan = LibraryEntry(LibraryRecords.key("mac-1", "/Users/a/plan.md"), "mac-1", "Studio Mac", "/Users/a/plan.md", "Plan", "doc", "Kyoto trip", (now - 120_000).toDouble(), 10, false, false)
        store.put(plan.key, "# Plan".toByteArray(), null)
        val view = synced(plan)
        compose.setContent {
            NekkoTheme(dark = true) {
                val kept by copies.copies.collectAsStateWithLifecycle()
                LibraryContent(view, store, sync = {}, onBack = {}, onCloud = {}, shared = SharedInLibrary(kept, copies::fileOrNull, copies::remove))
            }
        }
        settle()
        compose.onAllNodesWithTag("library.row").assertCountEquals(3)
        compose.onAllNodes(hasTestTag("library.row") and hasContentDescription("shared with you", substring = true)).assertCountEquals(2)
        shot("listed-with-synced")
        // A Markdown copy opens in the Markdown viewer, read-only.
        compose.onNode(hasTestTag("library.row") and hasContentDescription("trip-notes.md", substring = true)).performClick()
        settle()
        compose.onNodeWithText("The ryokan is booked.", substring = true).assertExists()
        assertFalse(has("library.share"))
        shot("opened-notes")
        // Remove from Library forgets the copy.
        compose.onNodeWithTag("library.shared.remove").performClick()
        settle()
        compose.onAllNodesWithTag("library.row").assertCountEquals(2)
        assertTrue(copies.fileOrNull(notesLink.id) == null)
    }

    @Test fun aKeptCopyIsNamedByItsShareOnlyAndReplaced() = runBlocking {
        copies.keep(link, 1, com.nekko.protocol.SharedFile("old.md", "text/markdown", "old".toByteArray()))
        copies.keep(link, 2, com.nekko.protocol.SharedFile("new.md", "text/markdown", "new".toByteArray()))
        val dir = File(context.noBackupFilesDir, "shared-with-you")
        assertTrue(dir.list()!!.toSet() == setOf("${link.id}.bin", "index.json"))
        assertTrue(copies.copies.value.single().name == "new.md" && copies.fileOrNull(link.id)!!.readText() == "new")
    }

    @Test fun aRefusalFromCloudShowsOnTheCard() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val opener = SharedLinkOpener(scope, fetch = { throw CloudError("You're signed out of Nekko Cloud.", 401, "sign-in") }, keep = { l, r, f, role -> copies.keep(l, r, f, role = role) }, pace = 0)
        compose.setContent {
            NekkoTheme(dark = true) {
                val opening by opener.opening.collectAsStateWithLifecycle()
                LibraryContent(signedOut, store, sync = {}, onBack = {}, onCloud = {}, opening = opening, onOpeningClosed = opener::dismiss)
            }
        }
        compose.runOnUiThread { opener.open(link) }
        compose.waitUntil(5_000) { has("library.sharedLoader.problem.sign_in") }
        compose.onNodeWithTag("library.sharedLoader.close").performClick()
        settle()
        assertFalse(has("library.sharedLoader"))
    }

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(500)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        var shot: Bitmap? = null
        for (i in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot for $name")
        val dir = File(context.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "shared-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
