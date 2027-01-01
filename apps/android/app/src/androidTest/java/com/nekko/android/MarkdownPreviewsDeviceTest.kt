package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.previews.ChatLibrary
import com.nekko.android.previews.ChatPreviews
import com.nekko.android.previews.LocalChatPreviews
import com.nekko.android.previews.PreviewLoader
import com.nekko.android.ui.chat.BlockView
import com.nekko.android.ui.chat.decodeEmbedded
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Block
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryRecords
import com.nekko.protocol.MarkdownPreview
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class MarkdownPreviewsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun mixedReplyEvidence() {
        val reads = AtomicInteger()
        val opened = CopyOnWriteArrayList<String>()
        val previews = ChatPreviews("fixture", PreviewLoader({ reads.incrementAndGet(); error("No computer in this fixture") }), open = {
            opened += it.original
        })
        val uriHandler = object : UriHandler {
            override fun openUri(uri: String) { opened += uri }
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                Surface(color = Nekko.palette.paper) {
                    Box(Modifier.fillMaxSize().padding(16.dp)) {
                        CompositionLocalProvider(LocalChatPreviews provides previews, LocalUriHandler provides uriHandler) {
                            // Streaming: chips only, so nothing is read while a reply draws.
                            BlockView(Block.Assistant("reply", REPLY, streaming = true))
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("markdown.embeddedImage", useUnmergedTree = true).fetchSemanticsNodes().size == 1
        }
        val image = compose.onNodeWithTag("markdown.embeddedImage", useUnmergedTree = true)
            .assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val companionChip = compose.onNode(
            hasTestTag("markdown.previewChip") and hasText("companion image · example.com"),
        ).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val precedingProse = compose.onNode(hasText("Check ", substring = true), useUnmergedTree = true)
            .assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val nextParagraph = compose.onNode(hasText("Open the ", substring = true), useUnmergedTree = true)
            .assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        assertTrue("Image $image must start below its companion chip $companionChip and prose $precedingProse",
            image.top >= maxOf(companionChip.bottom, precedingProse.bottom))
        assertTrue("Next paragraph $nextParagraph must start below the image $image",
            nextParagraph.top >= image.bottom)
        assertEquals(0, reads.get())
        assertEquals(emptyList<String>(), opened.toList())
        assertEquals(6, compose.onAllNodesWithTag("markdown.previewChip", useUnmergedTree = true).fetchSemanticsNodes().size)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val shot = instrumentation.uiAutomation.takeScreenshot() ?: error("No transcript screenshot")
        val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "markdown-previews.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }

        val clicks = linkedMapOf(
            "Fix the chat layout" to "https://github.com/nekko-labs/nekko-agent/pull/77",
            "related issue" to "https://github.com/nekko-labs/nekko-agent/issues/42",
            "release notes · example.com" to "https://example.com/releases",
            "checkout design" to "/work/checkout.html",
            "companion image · example.com" to "https://example.com/companion.png",
            "local demo" to "http://localhost:5173/",
        )
        for (label in clicks.keys) {
            compose.onNode(hasTestTag("markdown.previewChip") and hasText(label)).assertIsDisplayed()
                .performTouchInput { click() }
        }
        assertEquals(clicks.values.toList(), opened.toList())
        assertEquals(0, reads.get()) // This fixture observes only the route, not the remote overlay.
    }


    /** The chat's folder is /work; Library holds the design (with its synced thumbnail). Reads answer only a.png. */
    private fun artifactsFixture(dark: Boolean, streaming: Boolean, shot: String?, check: (opened: List<String>, library: List<String>, reads: List<String>) -> Unit) {
        val opened = CopyOnWriteArrayList<String>()
        val libraryOpened = CopyOnWriteArrayList<String>()
        val reads = CopyOnWriteArrayList<String>()
        val design = LibraryEntry(
            LibraryRecords.key("d1", "/work/reports/x-design.html"), "d1", "Mac", "/work/reports/x-design.html", "X design", "design",
            "Checkout", 1.0, 100, false, true,
        )
        val png = java.util.Base64.getDecoder().decode(PIXEL)
        val loader = PreviewLoader({ req ->
            val path = (req.args.getOrNull(1) as? JsonPrimitive)?.content.orEmpty()
            reads += path
            if (!path.endsWith("shots/a.png")) error("No such file")
            JsonObject(mapOf(
                "path" to JsonPrimitive(path), "name" to JsonPrimitive("a.png"), "mime" to JsonPrimitive("image/png"),
                "size" to JsonPrimitive(png.size), "kind" to JsonPrimitive("binary"), "base64" to JsonPrimitive(PIXEL),
            ))
        })
        val library = ChatLibrary(listOf(design), "d1", "Mac", { png }, { libraryOpened += it.key })
        val previews = ChatPreviews("fixture-${System.nanoTime()}", loader, { opened += it.original }, "/work", library)
        compose.setContent {
            NekkoTheme(dark = dark) {
                Surface(color = Nekko.palette.paper) {
                    Box(Modifier.fillMaxSize().padding(16.dp)) {
                        CompositionLocalProvider(LocalChatPreviews provides previews) {
                            BlockView(Block.Assistant("reply", ARTIFACTS, streaming = streaming))
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        if (!streaming) {
            // The named image proves itself by one read; the named file that isn't there is read once and hides.
            compose.waitUntil(30_000) { reads.any { it.endsWith("shots/a.png") } && reads.any { it.endsWith("gone.png") } }
            compose.waitUntil(30_000) { compose.onAllNodesWithText("gone.png", useUnmergedTree = true).fetchSemanticsNodes().isEmpty() }
            compose.waitUntil(30_000) { compose.onAllNodesWithTag("preview.card.picture", useUnmergedTree = true).fetchSemanticsNodes().size >= 2 }
        }
        shot?.let {
            compose.waitForIdle()
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: error("No screenshot")
            val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
            File(dir, "$it.png").outputStream().use { out -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, out) }
        }
        check(opened, libraryOpened, reads)
    }

    @Test fun cardsChipsAndOpenInLibraryLight() = cardsChipsAndOpenInLibrary(dark = false)

    @Test fun cardsChipsAndOpenInLibraryDark() = cardsChipsAndOpenInLibrary(dark = true)

    private fun cardsChipsAndOpenInLibrary(dark: Boolean) {
        val name = if (dark) "artifact-cards-dark" else "artifact-cards-light"
        artifactsFixture(dark, streaming = false, shot = name) { opened, libraryOpened, reads ->
            // The code span, the relative link, the named image and the localhost link are chips; the card of each file follows its paragraph.
            assertEquals(5, compose.onAllNodes(hasTestTag("markdown.previewChip")).fetchSemanticsNodes().size)
            compose.onAllNodesWithTag("preview.card", useUnmergedTree = true).assertCountEquals(4)
            // The design's picture is Library's thumbnail: nothing was read for its file.
            assertTrue(reads.none { it.endsWith("x-design.html") })
            compose.onAllNodesWithTag("preview.card.library").assertCountEquals(1)
            compose.onAllNodesWithTag("preview.card.open").assertCountEquals(1)
            compose.onNodeWithTag("preview.card.library").performClick()
            assertEquals(listOf(design()), libraryOpened.toList())
            compose.onNodeWithTag("preview.card.open").performClick()
            compose.onNode(hasTestTag("markdown.previewChip") and hasText("Notes")).performClick()
            compose.onAllNodes(hasTestTag("preview.card"))[1].performClick()
            assertEquals(listOf("/work/reports/x-design.html", "/work/reports/notes.pdf", "/work/reports/notes.pdf"), opened.toList())
        }
    }

    @Test fun nothingDrawsCardsWhileTheReplyStreams() {
        artifactsFixture(dark = false, streaming = true, shot = null) { _, _, reads ->
            compose.onAllNodesWithTag("preview.card", useUnmergedTree = true).assertCountEquals(0)
            assertEquals(5, compose.onAllNodes(hasTestTag("markdown.previewChip")).fetchSemanticsNodes().size)
            assertEquals(emptyList<String>(), reads.toList())
        }
    }

    private fun design() = LibraryRecords.key("d1", "/work/reports/x-design.html")

    @Test fun embeddedDecoderRejectsMismatchedAndMalformedBytes() {
        assertNull(decodeEmbedded(MarkdownPreview.Embedded("image/jpeg", PIXEL)))
        assertNull(decodeEmbedded(MarkdownPreview.Embedded("image/png", "!invalid!")))
    }

    private companion object {
        const val PIXEL = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAeCAIAAADlxgqWAAAArUlEQVR4nO3U0QmAIBAGYFfrsQGaoJdoiGZqmiYIemiJDEFE5c6zMw8U/se7nw9R1XlfoqKqCzpIMujYNykgTXFTGeRpYFN7oKgGMLV3QhJBoQmYbPUfSk8HoaBxXqojfJBNdc0LWofJNbHIdOcnkEnIypDZNgYQwEqReT1sIJgVlUUbmEEoy8iA3SIggIVuUR22GQd5rMR5qoMMoobqKA6KvgD4Uv4BykgHYXkAP/6Tgc5zoYgAAAAASUVORK5CYII="
        val ARTIFACTS = """
            I made `reports/x-design.html` for the checkout.

            Read the [Notes](reports/notes.pdf) first, then see `shots/a.png`.

            The old one, `shots/gone.png`, is not around. Preview it at http://localhost:5173/ too.
        """.trimIndent()
        val REPLY = """
            Here are the review links and a few previews.

            - Review [Fix the chat layout](https://github.com/nekko-labs/nekko-agent/pull/77) and the [related issue](https://github.com/nekko-labs/nekko-agent/issues/42) before merging.
              - See the [release notes](https://example.com/releases) and [checkout design](/work/checkout.html) side by side.
            - Check ![companion image](https://example.com/companion.png) and ![embedded sample](data:image/png;base64,$PIXEL).

            Open the [local demo](http://localhost:5173/) to try the flow.
        """.trimIndent()
    }
}
