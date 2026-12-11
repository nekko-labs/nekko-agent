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
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.previews.ChatPreviews
import com.nekko.android.previews.LocalChatPreviews
import com.nekko.android.previews.PreviewLoader
import com.nekko.android.ui.chat.BlockView
import com.nekko.android.ui.chat.decodeEmbedded
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Block
import com.nekko.protocol.MarkdownPreview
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
        val previews = ChatPreviews("fixture", PreviewLoader({ reads.incrementAndGet(); error("No computer in this fixture") })) {
            opened += it.original
        }
        val uriHandler = object : UriHandler {
            override fun openUri(uri: String) { opened += uri }
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                Surface(color = Nekko.palette.paper) {
                    Box(Modifier.fillMaxSize().padding(16.dp)) {
                        CompositionLocalProvider(LocalChatPreviews provides previews, LocalUriHandler provides uriHandler) {
                            BlockView(Block.Assistant("reply", REPLY))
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

    @Test fun embeddedDecoderRejectsMismatchedAndMalformedBytes() {
        assertNull(decodeEmbedded(MarkdownPreview.Embedded("image/jpeg", PIXEL)))
        assertNull(decodeEmbedded(MarkdownPreview.Embedded("image/png", "!invalid!")))
    }

    private companion object {
        const val PIXEL = "iVBORw0KGgoAAAANSUhEUgAAADAAAAAeCAIAAADlxgqWAAAArUlEQVR4nO3U0QmAIBAGYFfrsQGaoJdoiGZqmiYIemiJDEFE5c6zMw8U/se7nw9R1XlfoqKqCzpIMujYNykgTXFTGeRpYFN7oKgGMLV3QhJBoQmYbPUfSk8HoaBxXqojfJBNdc0LWofJNbHIdOcnkEnIypDZNgYQwEqReT1sIJgVlUUbmEEoy8iA3SIggIVuUR22GQd5rMR5qoMMoobqKA6KvgD4Uv4BykgHYXkAP/6Tgc5zoYgAAAAASUVORK5CYII="
        val REPLY = """
            Here are the review links and a few previews.

            - Review [Fix the chat layout](https://github.com/nekko-labs/nekko-agent/pull/77) and the [related issue](https://github.com/nekko-labs/nekko-agent/issues/42) before merging.
              - See the [release notes](https://example.com/releases) and [checkout design](/work/checkout.html) side by side.
            - Check ![companion image](https://example.com/companion.png) and ![embedded sample](data:image/png;base64,$PIXEL).

            Open the [local demo](http://localhost:5173/) to try the flow.
        """.trimIndent()
    }
}
