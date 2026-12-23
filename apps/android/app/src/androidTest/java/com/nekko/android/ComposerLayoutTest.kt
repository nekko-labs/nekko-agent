package com.nekko.android

import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.ComposerModeChip
import com.nekko.android.ui.chat.ConfigurationChip
import com.nekko.android.ui.chat.ContextCount
import com.nekko.android.ui.chat.CreateRows
import com.nekko.android.ui.chat.ModelChip
import com.nekko.android.ui.chat.ShelfRow
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.ContextGauge
import com.nekko.protocol.ContextUsage
import com.nekko.protocol.Effort
import com.nekko.protocol.NewChatKind
import com.nekko.protocol.PcSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The composer on a 360 dp phone with a 1.3 font scale (#4029): one action row (+, mode, Send on one
 * line, nothing wider than the box), the shelf under it (configuration, model, context count), the suggestion as the empty box's placeholder under a Suggested line with Use
 * (#4027, #5241) and the + menu's New chat rows (#4030).
 */
@RunWith(AndroidJUnit4::class)
class ComposerLayoutTest {
    @get:Rule val compose = createComposeRule()

    private fun show(suggestion: String? = null, create: CreateRows? = null, clean: Boolean = true) {
        compose.setContent {
            val d = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(d.density, fontScale = 1.3f)) {
                NekkoTheme(dark = false) {
                    Composer(
                        running = false, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {},
                        suggestion = suggestion, create = create, clean = clean,
                        onVoiceConversation = {},
                        modeChip = { ComposerModeChip(NewChatKind.AGENT, "test") {} },
                        footer = {
                            ShelfRow(end = { ContextCount(ContextGauge.of(ContextUsage(usedTokens = 12_000, contextWindow = 200_000, sources = emptyList()))) }) {
                                ConfigurationChip(null, PcSettings.ChatMode.ASK, "A rather long configuration name", emptyList(), {}, Modifier.testTag("test.configuration"))
                                ModelChip("a-rather-long-model-name-from-a-provider", listOf(Effort.LOW, Effort.HIGH), Effort.HIGH, null, {}, Modifier.testTag("test.model"))
                            }
                        },
                        modifier = Modifier.width(360.dp),
                    )
                }
            }
        }
    }

    @Test fun actionRowStaysOnOneLineInsideTheBox() {
        show()
        val card = compose.onNodeWithTag("composer.card").getBoundsInRoot()
        val plus = compose.onNodeWithContentDescription("Add").getBoundsInRoot()
        val send = compose.onNode(hasContentDescription("Send")).getBoundsInRoot()
        val mode = compose.onNodeWithTag("test.mode").getBoundsInRoot()
        assertEquals("+ and Send share a row", plus.top, send.top)
        assertEquals("the mode shares it too", (plus.top + plus.bottom).value, (mode.top + mode.bottom).value, 2f)
        assertTrue("Send stays inside the box", send.right <= card.right)
        assertTrue("the mode does not run into Send", mode.right <= send.left)
        assertTrue("targets stay 48 dp: send ${send.bottom - send.top}, plus ${plus.bottom - plus.top}", send.bottom - send.top >= 47.9.dp && plus.bottom - plus.top >= 47.9.dp)
    }

    @Test fun shelfKeepsTheContextCountInViewAndScrollsToTheModel() {
        show()
        val shelf = compose.onNodeWithTag("composer.shelf").getBoundsInRoot()
        val count = compose.onNodeWithTag("chat.context").getBoundsInRoot()
        assertTrue("the count stays at the shelf's end", count.right <= shelf.right && count.bottom - count.top >= 47.9.dp)
        val model = compose.onNodeWithTag("test.model").performScrollTo().getBoundsInRoot()
        assertTrue("the model is reached beside it", model.left < count.left && model.right > shelf.left)
    }

    // A chat's one-row box: the only place a suggestion is passed.
    @Test fun suggestionIsThePlaceholderAndUseItFillsTheBox() {
        show(suggestion = "Run the tests", clean = false)
        compose.onNodeWithTag("composer.suggested").assertExists()
        val box = compose.onNode(hasContentDescription("Message"))
        box.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Suggested: Run the tests"))
        val use = compose.onNodeWithTag("composer.useSuggestion").getBoundsInRoot()
        assertTrue("Use is a 48 dp target: ${use.bottom - use.top}", use.bottom - use.top >= 47.9.dp)

        compose.onNodeWithTag("composer.useSuggestion").performClick()
        compose.waitForIdle()
        compose.onAllNodesWithTag("composer.useSuggestion").assertCountEquals(0)
        compose.onAllNodesWithTag("composer.suggested").assertCountEquals(0)
        assertEquals("Run the tests", box.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
    }

    @Test fun tapOnTheSuggestedLineFocusesTheEmptyBox() {
        show(suggestion = "Run the tests", clean = false)
        compose.onNodeWithTag("composer.suggested").performClick()
        compose.waitForIdle()
        val box = compose.onNode(hasContentDescription("Message"))
        box.assertIsFocused()
        assertEquals("", box.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        compose.onNodeWithTag("composer.useSuggestion").assertExists()
    }

    @Test fun plusHoldsTheCreateRowsUnderNewChat() {
        show(create = CreateRows(onAgent = {}, onPhoto = {}, onVideo = {}, onTerminal = {}))
        compose.onNodeWithContentDescription("Add").performClick()
        compose.onNodeWithTag("composer.terminal").assertExists()
        compose.onNodeWithTag("composer.newChat").performScrollTo().performClick()
        listOf("composer.newAgent", "composer.newPhoto", "composer.newVideo").forEach { compose.onNodeWithTag(it).assertExists() }
    }
}
