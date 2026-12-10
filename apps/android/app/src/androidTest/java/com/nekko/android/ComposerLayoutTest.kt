package com.nekko.android

import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.ComposerAsksChip
import com.nekko.android.ui.chat.ComposerFolderChip
import com.nekko.android.ui.chat.CreateRows
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.NewChatKind
import com.nekko.protocol.PcSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The composer on a 360 dp phone with a 1.3 font scale (#4029): one action row (+, folder, mode, Send on one
 * line, nothing wider than the box), the suggestion as the empty box's placeholder (#4027) and the + menu's
 * create rows (#4030).
 */
@RunWith(AndroidJUnit4::class)
class ComposerLayoutTest {
    @get:Rule val compose = createComposeRule()

    private fun show(suggestion: String? = null, create: CreateRows? = null) {
        compose.setContent {
            val d = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(d.density, fontScale = 1.3f)) {
                NekkoTheme(dark = false) {
                    Composer(
                        running = false, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {},
                        suggestion = suggestion, create = create, clean = true,
                        onVoiceConversation = {},
                        leading = { compact ->
                            ComposerFolderChip("a-rather-long-folder-name-for-a-project", enabled = true, onOpenFiles = {}, compact = compact)
                            ComposerAsksChip(PcSettings.ChatMode.ASK, enabled = true, onClick = {}, compact = compact)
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
        val folder = compose.onNodeWithTag("composer.folder").getBoundsInRoot()
        val asks = compose.onNodeWithTag("chat.asksFirst").getBoundsInRoot()
        assertEquals("+ and Send share a row", plus.top, send.top)
        assertEquals("the folder shares it too", plus.top, folder.top)
        assertEquals("and the mode", plus.top, asks.top)
        assertTrue("Send stays inside the box", send.right <= card.right)
        assertTrue("the mode does not run into Send", asks.right <= send.left)
        assertTrue("targets stay 48 dp: send ${send.bottom - send.top}, plus ${plus.bottom - plus.top}", send.bottom - send.top >= 47.9.dp && plus.bottom - plus.top >= 47.9.dp)
    }

    @Test fun suggestionIsThePlaceholderAndUseItFillsTheBox() {
        show(suggestion = "Run the tests")
        compose.onNode(hasText("Run the tests")).assertExists()
        compose.onNodeWithTag("composer.useSuggestion").performClick()
        compose.waitForIdle()
        compose.onAllNodesWithTag("composer.useSuggestion").assertCountEquals(0)
        compose.onNode(hasText("Run the tests")).assertExists()
    }

    @Test fun plusBeginsWithTheCreateRows() {
        show(create = CreateRows(selected = NewChatKind.AGENT, onAgent = {}, onPhoto = {}, onVideo = {}, onTerminal = {}))
        compose.onNodeWithContentDescription("Add").performClick()
        listOf("composer.newAgent", "composer.newPhoto", "composer.newVideo", "composer.terminal").forEach { compose.onNodeWithTag(it).assertExists() }
    }
}
