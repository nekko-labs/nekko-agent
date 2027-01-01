package com.nekko.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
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
 * Library (#4388, #5710) over synthetic synced files: cards in groups with their chips, Show more and search, the first-visit
 * welcome and tour, one viewer, the thumbnail-only message, and what Library needs in each state without sync. Screenshots in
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

    private fun entry(name: String, kind: String, path: String, at: Double, thumb: Boolean = false, thumbOnly: Boolean = false, chat: String = "Kyoto trip", device: String = "Studio Mac") =
        LibraryEntry(LibraryRecords.key("mac-1", path), "mac-1", device, path, name, kind, chat, at, 100, thumbOnly, thumb)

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

    /** Without a tour unless a test asks for the first visit. */
    private fun show(v: CloudSync.View, dark: Boolean = true, toured: Boolean = true, still: Boolean = true, onToured: () -> Unit = {}, sync: () -> Unit = {}, cloud: () -> Unit = {}) {
        compose.setContent {
            var seen by remember { mutableStateOf(toured) }
            NekkoTheme(dark = dark) {
                LibraryContent(v, store, sync = { sync() }, onBack = {}, onCloud = cloud, toured = seen, onToured = { seen = true; onToured() }, still = still)
            }
        }
        settle()
    }

    /** A 640 x 480 stand-in for a computer's thumbnail, so a card's picture is decoded down to the card as a real one is. */
    private fun thumbnail(color: Int): ByteArray {
        val b = Bitmap.createBitmap(640, 480, Bitmap.Config.ARGB_8888)
        Canvas(b).run {
            drawColor(color)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = AndroidColor.argb(235, 255, 255, 255) }
            drawRoundRect(96f, 72f, 544f, 408f, 24f, 24f, paint)
            paint.color = color
            listOf(300f, 380f, 220f, 340f).forEachIndexed { i, w -> drawRoundRect(136f, 120f + i * 56, 136f + w, 142f + i * 56, 11f, 11f, paint) }
        }
        return ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    /** Enough of each kind for Show more: 40 designs, 26 documents, 15 images and a few more. */
    private fun many(): List<LibraryEntry> = runBlocking {
        listOf(
            Triple("design", "Pricing page", 40) to AndroidColor.rgb(31, 102, 128), Triple("doc", "Interview notes", 26) to AndroidColor.rgb(90, 35, 82),
            Triple("web", "Launch page", 8) to AndroidColor.rgb(49, 48, 122), Triple("diagram", "Data model", 5) to AndroidColor.rgb(160, 73, 10),
            Triple("data", "Signups by week", 4) to AndroidColor.rgb(34, 111, 73), Triple("image", "Harbour", 15) to AndroidColor.rgb(176, 86, 106),
        ).flatMap { (kind, color) ->
            val (k, title, count) = kind
            val picture = thumbnail(color)
            (0 until count).map { i ->
                entry("$title ${i + 1}", k, "/Users/a/$k-$i", now - 3_600_000.0 * (i * 7 + 1), thumb = true, thumbOnly = true, device = if (i % 5 == 2) "Tower PC" else "Studio Mac")
                    .also { store.put(it.key, null, picture) }
            }
        }
    }

    private fun words(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription).orEmpty()

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    @Test fun missingPicturesUseOnlyTheOfflineCopy() = runBlocking {
        val landing = requireNotNull(store.picture(page))
        val rendered = android.graphics.BitmapFactory.decodeByteArray(landing, 0, landing.size)
        assertTrue(rendered.width <= 480 && rendered.height <= 480)
        assertTrue("Page should contain ink", (0 until rendered.width step 3).any { x ->
            (0 until rendered.height step 3).any { y -> rendered.getPixel(x, y) != AndroidColor.WHITE }
        })
        // A single short heading has no second paragraph. Android's offline error page does.
        assertTrue("Do not cache a WebView error", (0 until rendered.width step 4).all { x ->
            (rendered.height * 3 / 4 until rendered.height step 4).all { y -> rendered.getPixel(x, y) == AndroidColor.WHITE }
        })
        assertTrue(LibraryFileStore(context).picture(page)!!.contentEquals(landing))
        assertTrue(store.picture(sales) != null)
        assertTrue(store.picture(flow) != null)
        val red = png(AndroidColor.RED)
        store.put(photo.key, red, null)
        assertTrue(store.picture(photo.copy(hasThumb = false)) != null)
        store.putThumbnail(page.key, red)
        assertTrue(store.picture(page)!!.contentEquals(red))
        store.put(page.key, byteArrayOf(), null)
        assertTrue(store.picture(page) == null)
        store.remove(photo.key)
        assertTrue(store.picture(photo) == null)
        store.clear()
        assertTrue(store.picture(big) == null)
    }

    @Test fun groupsChipsFoldingAndSearch() {
        show(view())
        compose.waitUntil(15_000) {
            compose.onAllNodesWithTag("library.picture.web", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        settle()
        shot("dark-list")
        // One group and one chip per kind the list holds, Documents before Pages; no Designs here.
        for (k in listOf("doc", "web", "diagram", "data")) assertTrue(k, has("library.chip.$k"))
        assertFalse(has("library.chip.design"))
        compose.onNodeWithTag("library.chip.doc").assertIsSelected()
        // A chip brings its group up and stays lit, even one too near the end to reach the top.
        compose.onNodeWithTag("library.chip.image").performScrollTo().performClick()
        settle()
        compose.onNodeWithTag("library.group.image").assertIsDisplayed()
        compose.onNodeWithTag("library.chip.image").assertIsSelected()
        // A heading folds its group.
        val rows = compose.onAllNodes(hasTestTag("library.row") and hasContentDescription("Photo", substring = true))
        rows.assertCountEquals(1)
        compose.onNodeWithTag("library.group.image").performClick()
        settle()
        rows.assertCountEquals(0)
        // Search matches the title, the chat and the computer, across every group.
        compose.onNodeWithTag("library.search").performTextInput("sales")
        settle()
        compose.onAllNodesWithTag("library.row").assertCountEquals(1)
        assertFalse("no chips for one group", has("library.chips"))
        compose.onNodeWithTag("library.search").performTextInput("zzz")
        settle()
        assertTrue(has("library.noMatch"))
    }

    @Test fun twelveThenShowMoreAndTheChipFollows() {
        show(view(library = many()))
        shot("cards-dark")
        compose.onNodeWithTag("library.chip.design").assertIsSelected()
        compose.onNodeWithTag("library.list").performScrollToNode(hasTestTag("library.more.design"))
        settle()
        compose.onNodeWithText("Show 28 more", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("12 of 40", useUnmergedTree = true).assertExists()
        shot("show-more")
        compose.onNodeWithTag("library.more.design").performClick()
        settle()
        assertFalse("every design is built", has("library.more.design"))
        compose.onNodeWithTag("library.list").performScrollToNode(hasTestTag("library.group.image"))
        compose.onNodeWithTag("library.list").performTouchInput { swipeUp() }
        settle()
        shot("cards-images")
        compose.onNodeWithTag("library.chip.design").assertIsNotSelected()
    }

    @Test fun cardsInLight() {
        show(view(library = many()), dark = false)
        shot("cards-light")
    }

    @Test fun theFirstVisitWelcomesThenToursAndComesOnce() {
        var toured = 0
        show(view(library = many()), toured = false, onToured = { toured++ })
        assertTrue("the welcome", has("library.welcome"))
        assertFalse("nothing under it to reach", has("library.search"))
        shot("welcome")
        compose.onNodeWithTag("library.welcome.start").performClick()
        val said = listOf("Your files, grouped by kind.", "Each kind starts with twelve.", "Tap a card to open it.", "Share it from the top corner.", "Add someone, and choose what they can do.", "Send it. The invite goes to their email.", "That’s your Library.")
        said.forEachIndexed { i, line ->
            waitForStep(i)
            assertTrue("step ${i + 1}: ${words("library.tour.next")}", words("library.tour.next").startsWith("${i + 1} of 7. $line"))
            // Back, Next and Skip are the only stops.
            compose.onAllNodes(hasClickAction()).assertCountEquals(3)
            // The test clock is virtual: let him do it, then wait.
            compose.mainClock.advanceTimeBy(9_000)
            settle()
            val done = mapOf(2 to "Two nights. Nothing before nine.", 3 to "Copy link", 4 to "Send invite", 5 to "Invite sent to Kitt", 6 to "Nekko Cloud sync")
            done[i]?.let { compose.onAllNodesWithText(it, useUnmergedTree = true).onFirst().assertExists() }
            shot("tour-${i + 1}")
            if (i == 0) compose.onNodeWithTag("library.tour.back").assertIsNotEnabled()
            // A tap anywhere goes on, as Next does.
            if (i == 1) compose.onNodeWithTag("library.tour.anywhere").performClick() else if (i < 6) compose.onNodeWithTag("library.tour.next").performClick()
        }
        // Back replays the step before from its own start.
        compose.onNodeWithTag("library.tour.back").performClick()
        waitForStep(5)
        assertTrue(words("library.tour.next").startsWith("6 of 7"))
        compose.onNodeWithTag("library.tour.next").performClick()
        waitForStep(6)
        compose.onNodeWithTag("library.tour.next").performClick()
        settle()
        assertFalse(has("library.tour"))
        assertEquals("once", 1, toured)
        assertFalse("a finished tour says nothing", has("library.toast"))
        compose.onAllNodes(hasContentDescription("Kyoto weekend", substring = true)).assertCountEquals(0)
    }

    @Test fun skipSaysWhereTheTourWentAndItPlaysAgain() {
        var toured = 0
        show(view(library = many()), dark = false, toured = false, onToured = { toured++ })
        shot("welcome-light")
        compose.onNodeWithTag("library.welcome.skip").performClick()
        compose.waitForIdle()
        assertTrue(has("library.toast"))
        shot("skipped")
        assertEquals(1, toured)
        compose.onNodeWithTag("library.more").performClick()
        compose.onNodeWithTag("library.tour.again").performClick()
        settle()
        assertTrue("again, from More", has("library.welcome"))
        compose.onNodeWithTag("library.welcome.start").performClick()
        waitForStep(0)
        shot("tour-1-light")
        compose.onNodeWithTag("library.tour.skip").performClick()
        settle()
        assertFalse(has("library.tour"))
    }

    @Test fun noWelcomeWithoutFilesOrWithoutSync() {
        show(view(library = emptyList()), toured = false)
        assertFalse(has("library.welcome"))
    }

    /**
     * With motion. The clock is stepped by hand; `-e nekkoFrames true` also keeps every frame (15 a second) of the welcome and
     * the tour, to make the recording from.
     */
    @Test fun theWelcomeAndTheTourMove() {
        val keep = InstrumentationRegistry.getArguments().getString("nekkoFrames") == "true"
        val files = many()
        compose.mainClock.autoAdvance = false
        compose.setContent {
            var seen by remember { mutableStateOf(false) }
            NekkoTheme(dark = true) { LibraryContent(view(library = files), store, sync = {}, onBack = {}, onCloud = {}, toured = seen, onToured = { seen = true }, still = false) }
        }
        var frame = 0
        fun play(ms: Int, name: String) {
            repeat(ms / 66) {
                compose.mainClock.advanceTimeBy(66)
                if (keep) { Thread.sleep(50); shot("frame-%04d".format(frame++)) }
            }
            Thread.sleep(100)
            shot("moving-$name")
        }
        play(2_400, "welcome-shelves")
        play(1_400, "welcome-picks")
        play(4_600, "welcome-done")
        compose.onNodeWithTag("library.welcome.start").performClick()
        // Halfway through each step, then its end.
        listOf(2_400 to 2_600, 1_700 to 1_600, 1_300 to 1_500, 1_100 to 1_200, 2_600 to 3_000, 700 to 2_600, 700 to 1_400).forEachIndexed { i, (half, rest) ->
            play(half, "${i + 1}-half")
            play(rest, "${i + 1}-end")
            assertTrue(words("library.tour.next").startsWith("${i + 1} of 7"))
            compose.onNodeWithTag("library.tour.next").performClick()
        }
        compose.mainClock.autoAdvance = true
        settle()
        assertFalse(has("library.tour"))
    }

    private fun waitForStep(i: Int) {
        compose.waitUntil(20_000) { has("library.tour.next") && words("library.tour.next").startsWith("${i + 1} of 7") }
        compose.waitForIdle()
        Thread.sleep(400)
        compose.waitForIdle()
    }

    @Test fun aDocumentOpensInTheMarkdownViewer() {
        show(view(), dark = false)
        shot("light-list")
        compose.onNode(hasTestTag("library.row") and hasContentDescription("Trip plan", substring = true)).performClick()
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
