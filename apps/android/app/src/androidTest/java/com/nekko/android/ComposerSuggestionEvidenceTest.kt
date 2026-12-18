package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * #5241: a chat's message box with the computer's suggested next message, at rest, after a tap and after Use.
 * Runs unchanged on the base revision (`-e nekkoRevision before`) for the before shots; on the change it also
 * checks the Suggested line (a tap focuses the empty box, Use is a 48 dp target that fills it without sending).
 * Saves `evidence/suggestion-<name>-<revision>.png`.
 */
class ComposerSuggestionEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"
    private val suggestion = "Run the snapshot tests on iPad too, and update the reference images if the banner changed them"

    @Test fun suggestionInAChat() {
        var sent = 0
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                Box(Modifier.fillMaxSize().background(Nekko.palette.paper).safeDrawingPadding()) {
                    Column(Modifier.fillMaxSize()) {
                        Spacer(Modifier.weight(1f))
                        Composer(
                            running = false, blocked = null, queued = emptyList(), onSend = { _, _, _ -> sent++ }, onStop = {},
                            suggestion = suggestion, onVoiceConversation = {},
                        )
                    }
                }
            }
        }
        val box = compose.onNode(hasContentDescription("Message"))
        shot("rest")

        if (before) box.performClick() else {
            box.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Suggested: $suggestion"))
            val use = compose.onNodeWithTag("composer.useSuggestion").getBoundsInRoot()
            assertTrue("Use is a 48 dp target: ${use.bottom - use.top}", use.bottom - use.top >= 47.9.dp)
            compose.onNodeWithTag("composer.suggested").performClick()
            compose.waitForIdle()
            box.assertIsFocused()
            assertEquals("", box.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        }
        shot("after-tap")

        compose.onNodeWithTag("composer.useSuggestion").performClick()
        compose.waitForIdle()
        if (!before) {
            assertEquals(suggestion, box.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
            compose.onAllNodesWithTag("composer.suggested").assertCountEquals(0)
            assertTrue("Use never sends", sent == 0)
        }
        shot("after-use")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        var bitmap: Bitmap? = null
        for (i in 0 until 10) {
            bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (bitmap != null) break
            Thread.sleep(300)
        }
        val revision = if (before) "before" else "after"
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "suggestion-$name-$revision.png").outputStream().use { bitmap!!.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap!!.recycle()
    }
}
