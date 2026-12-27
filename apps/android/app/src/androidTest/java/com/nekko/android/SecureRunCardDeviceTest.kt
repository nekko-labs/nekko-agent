package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.chat.BlockView
import com.nekko.android.ui.chat.LocalSecureRunReplies
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Block
import com.nekko.protocol.SecureRun
import com.nekko.protocol.Voice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * #5932: a command that needs a key says to fill it in on the computer, with nothing to type or run, and then how
 * it ended. The iPhone's ChatAnswersEvidenceTests has the same chats. Outside a chat (no replies provided) the block
 * is the code block it was before, which is the matched before picture. Screenshots in `evidence/secure-run-*.png`.
 */
class SecureRunCardDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val push = """The relay is missing Apple's push key, so iPhones get no notifications.

```secure-run
Set up iPhone push notifications
file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
text APNS_TEAM_ID: Team ID (10 characters)
use fly-io-api-token
run fly secrets import -a nekko-agent-relay
input
APNS_KEY_P8=${"\"\"\"{{APNS_KEY_P8}}\"\"\""}
APNS_KEY_ID={{APNS_KEY_ID}}
APNS_TEAM_ID={{APNS_TEAM_ID}}
```"""
    private val ask = listOf(Block.User("u1", "Set up push notifications for the iPhone app"), Block.Assistant("a1", push))
    private val ended = ask + listOf(
        Block.User("u2", "Ran: Set up iPhone push notifications. It failed with exit code 1."),
        Block.Assistant("a2", "The app name was wrong. Try it again:\n\n```secure-run\nSet up the push relay\nsecret TOKEN: Relay token\nrun fly secrets import -a relay\n```"),
        Block.User("u3", "Ran: Set up the push relay. It worked."),
        Block.Assistant("a3", "Push is on. This checks that your Stripe key works:\n\n```secure-run\nCheck the Stripe key\nsecret STRIPE_KEY: Secret key\nrun curl https://api.stripe.com/v1/balance --config -\ninput\noauth2-bearer = {{STRIPE_KEY}}\n```"),
        Block.User("u4", "Skipped: Check the Stripe key."),
        Block.Assistant("a4", "Skipped. Nothing else needs a key."),
    )

    @Test fun asksInLight() = asks(dark = false)
    @Test fun asksInDark() = asks(dark = true)
    @Test fun endedInLight() = ended(dark = false)
    @Test fun endedInDark() = ended(dark = true)

    /** Without the chat around it, and while the reply is still arriving, the block is code. */
    @Test fun codeOutsideAChat() {
        show(ask, dark = false, inChat = false)
        compose.onAllNodesWithTag("secureRun").fetchSemanticsNodes().let { assertTrue(it.isEmpty()) }
        assertTrue(compose.onAllNodes(hasText("run fly secrets import", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        shot("light-before")
    }

    @Test fun codeOutsideAChatDark() {
        show(ask, dark = true, inChat = false)
        shot("dark-before")
    }

    private fun asks(dark: Boolean) {
        show(ask, dark)
        compose.onNodeWithTag("secureRun.notice", useUnmergedTree = true).assertTextEquals("Fill this in on the computer this chat runs on.")
        for (words in listOf("Set up iPhone push notifications", "Push key from Apple (.p8)", "Key ID (10 characters)", "Team ID (10 characters)", "fly-io-api-token from Hypergate")) {
            compose.onNode(hasText(words) and hasAnyAncestor(hasTestTag("secureRun")), useUnmergedTree = true).assertExists(words)
        }
        compose.onNodeWithTag("secureRun.command", useUnmergedTree = true).assertTextEquals("fly secrets import -a nekko-agent-relay")
        val inside = hasAnyAncestor(hasTestTag("secureRun"))
        compose.onAllNodes(inside and (hasClickAction() or hasSetTextAction()), useUnmergedTree = true).fetchSemanticsNodes().let { assertTrue("nothing to type or run", it.isEmpty()) }
        shot(if (dark) "dark-after" else "light-after")
    }

    private fun ended(dark: Boolean) {
        show(ended, dark)
        val ends = compose.onAllNodesWithTag("secureRun.outcome", useUnmergedTree = true).fetchSemanticsNodes().map { node ->
            node.config[androidx.compose.ui.semantics.SemanticsProperties.Text].joinToString("") { it.text }
        }
        assertEquals(listOf("It failed with exit code 1.", "It worked.", "It was skipped."), ends)
        assertTrue(compose.onAllNodesWithTag("secureRun.notice", useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        shot(if (dark) "ended-dark" else "ended-light")
    }

    private fun show(blocks: List<Block>, dark: Boolean, inChat: Boolean = true) {
        compose.setContent {
            NekkoTheme(dark = dark) {
                Column(
                    Modifier.fillMaxSize().background(Nekko.palette.paper).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 48.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    blocks.forEach { b ->
                        val said = if (inChat && b is Block.Assistant) SecureRun.saidAfter(blocks, b.id) else null
                        CompositionLocalProvider(LocalSecureRunReplies provides said) { BlockView(b, voice = if (b is Block.Assistant) Voice.REPLY else null) }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        Thread.sleep(500)
        // Compose may be idle before the emulator presents the first frame: wait for one that is not a single colour.
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        var frame: Bitmap? = null
        compose.waitUntil(10_000) {
            val image = automation.takeScreenshot() ?: return@waitUntil false
            val drawn = (image.height / 8 until image.height / 2 step 7).any { y -> (0 until image.width step 3).map { image.getPixel(it, y) }.toSet().size > 4 }
            if (drawn) frame = image else image.recycle()
            drawn
        }
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "secure-run-$name.png").outputStream().use { checkNotNull(frame).compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
