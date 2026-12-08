package com.nekko.android

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.LibraryFileStore
import com.nekko.android.ui.screens.LibraryContent
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.CloudSync
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * Library (#4388) over synthetic synced files: the list with its kind filter and search, one viewer, the
 * thumbnail-only message, and what Library needs in each state without sync. Screenshots in
 * `evidence/library-*.png`.
 */
class LibraryDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val context = ApplicationProvider.getApplicationContext<NekkoApp>()
    private val store = LibraryFileStore(context)

    private fun png(color: Int): ByteArray {
        val b = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
        return ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun entry(name: String, kind: String, path: String, at: Double, thumb: Boolean = false, thumbOnly: Boolean = false, chat: String = "Kyoto trip") =
        LibraryEntry(LibraryRecords.key("mac-1", path), "mac-1", "Studio Mac", path, name, kind, chat, at, 100, thumbOnly, thumb)

    private val now = System.currentTimeMillis().toDouble()
    private val plan = entry("Trip plan", "doc", "/Users/a/plan.md", now - 60_000, thumb = true)
    private val page = entry("Landing page", "web", "/Users/a/site/index.html", now - 3_600_000)
    private val sales = entry("Sales", "data", "/Users/a/sales.csv", now - 7_200_000)
    private val flow = entry("Flow", "diagram", "/Users/a/flow.mmd", now - 10_000_000)
    private val photo = entry("Photo", "image", "/Users/a/photo.png", now - 20_000_000, thumb = true)
    private val big = entry("Big report", "office", "/Users/a/big.pdf", now - 30_000_000, thumb = true, thumbOnly = true)
    private val entries = listOf(plan, page, sales, flow, photo, big)

    @Before fun seed() = runBlocking {
        store.clear()
        store.put(plan.key, "# Trip plan\n\nBook the ryokan in Kyoto.".toByteArray(), png(AndroidColor.rgb(120, 90, 200)))
        store.put(page.key, "<html><body><h1>Landing</h1></body></html>".toByteArray(), null)
        store.put(sales.key, "month,total\njan,10\nfeb,20\n".toByteArray(), null)
        store.put(flow.key, "graph TD; A-->B;".toByteArray(), null)
        store.put(photo.key, png(AndroidColor.rgb(40, 160, 120)), png(AndroidColor.rgb(40, 160, 120)))
        store.put(big.key, null, png(AndroidColor.rgb(200, 120, 60)))
    }

    @After fun clean() = runBlocking { store.clear() }

    private fun account(plan: String = "pro", canSync: Boolean = true, feature: Boolean = true) =
        CloudSync.Account("a1", "ada@example.com", plan, canSync, libraryCloud = feature)

    private fun view(
        signedIn: Boolean = true, phase: CloudSync.Phase = CloudSync.Phase.IDLE, account: CloudSync.Account? = account(),
        library: List<LibraryEntry> = entries, synced: Boolean = true,
    ) = CloudSync.View(account = account, signedIn = signedIn, phase = phase, library = library, synced = synced)

    private fun show(v: CloudSync.View, dark: Boolean = true, sync: () -> Unit = {}, cloud: () -> Unit = {}) {
        compose.setContent {
            NekkoTheme(dark = dark) { LibraryContent(v, store, sync = { sync() }, onBack = {}, onCloud = cloud) }
        }
        settle()
    }

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    @Test fun listFilterSearchAndAViewer() {
        show(view())
        compose.onAllNodesWithTag("library.row").assertCountEquals(6)
        shot("dark-list")
        // Kinds offered are those the list holds; one filters.
        assertTrue(has("library.kind.all") && has("library.kind.doc") && has("library.kind.image"))
        assertFalse(has("library.kind.design"))
        // The kind chips are in a horizontal scroll row; scroll to bring "image" into view first.
        compose.onNodeWithTag("library.kind.image").performScrollTo()
        compose.onNodeWithTag("library.kind.image").performClick()
        settle()
        compose.onAllNodesWithTag("library.row").assertCountEquals(1)
        compose.onNodeWithTag("library.kind.all").performScrollTo()
        compose.onNodeWithTag("library.kind.all").performClick()
        settle()
        // Search matches the title, the chat and the computer.
        compose.onNodeWithTag("library.search").performTextInput("sales")
        settle()
        compose.onAllNodesWithTag("library.row").assertCountEquals(1)
        compose.onNodeWithTag("library.search").performTextInput("zzz")
        settle()
        assertTrue(has("library.noMatch"))
    }

    @Test fun aDocumentOpensInTheMarkdownViewer() {
        show(view(), dark = false)
        shot("light-list")
        compose.onAllNodesWithTag("library.row").onFirst().performClick()
        settle()
        assertTrue("the viewer opens", has("library.viewer"))
        compose.onNodeWithText("Book the ryokan in Kyoto.", substring = true).assertExists()
        assertTrue("share is offered", has("library.share"))
        shot("light-viewer")
        compose.onNodeWithTag("library.viewer.back").performClick()
        settle()
        assertFalse(has("library.viewer"))
    }

    @Test fun aThumbnailOnlyFileSaysWhereItIs() {
        show(view())
        compose.onNodeWithTag("library.search").performTextInput("big")
        settle()
        compose.onAllNodesWithTag("library.row").onFirst().performClick()
        settle()
        assertTrue(has("library.thumbOnly"))
        compose.onNodeWithText("It is on Studio Mac.", substring = true).assertExists()
        assertFalse("nothing to share", has("library.share"))
        shot("dark-thumb-only")
    }

    @Test fun aPageOpensInTheSandboxedPreview() {
        show(view())
        compose.onNodeWithTag("library.search").performTextInput("landing")
        settle()
        compose.onAllNodesWithTag("library.row").onFirst().performClick()
        settle()
        assertTrue(has("library.web"))
        Thread.sleep(1500)
        shot("dark-page")
    }

    @Test fun nothingSyncedYetAndTheFirstSync() {
        show(view(library = emptyList()))
        assertTrue(has("library.empty"))
        assertFalse("no filters on an empty list", has("library.search"))
    }

    private fun needs(name: String, v: CloudSync.View, action: String, dark: Boolean = true) {
        var cloud = 0
        compose.setContent { NekkoTheme(dark = dark) { LibraryContent(v, store, sync = {}, onBack = {}, onCloud = { cloud++ }) } }
        settle()
        assertTrue("$name: the needs page", has("library.needs"))
        assertTrue("$name: its action $action", has(action))
        assertTrue("$name: a server of your own is named", has("library.howTo"))
        compose.onNodeWithText("Free and open source", substring = true).assertExists()
        // No price, no trial offer and no call to buy.
        val offer = SemanticsMatcher("an offer or a price") { node ->
            val text = node.config.getOrNull(SemanticsProperties.Text).orEmpty().joinToString(" ") { it.text }
            Regex("[\$€£]|\\b(trial|buy|price|upgrade|subscribe)\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)
        }
        compose.onAllNodes(offer).assertCountEquals(0)
        shot("needs-$name")
        if (action != "library.action.billing") {
            compose.onNodeWithTag(action).performClick()
            assertEquals("$name: the action opens the Nekko Cloud page", 1, cloud)
        }
    }

    @Test fun needsSignedOut() = needs("signed-out", view(signedIn = false, phase = CloudSync.Phase.SIGNED_OUT, account = null, library = emptyList()), "library.action.signIn")
    @Test fun needsSyncSetUp() = needs("set-up", view(phase = CloudSync.Phase.NOT_SET_UP, library = emptyList()), "library.action.sync", dark = false)
    @Test fun needsJoin() = needs("join", view(phase = CloudSync.Phase.NEEDS_JOIN, library = emptyList()), "library.action.sync")
    @Test fun needsApproval() = needs("waiting", view(phase = CloudSync.Phase.AWAITING_APPROVAL, library = emptyList()), "library.action.sync")
    @Test fun needsAPlan() = needs("no-plan", view(phase = CloudSync.Phase.NEEDS_PLAN, account = account(plan = "free", canSync = false), library = emptyList()), "library.action.billing", dark = false)
    @Test fun needsTheFeatureSwitchedOn() = needs("not-on", view(account = account(feature = false), library = emptyList()), "library.action.billing")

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
        File(dir, "library-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
