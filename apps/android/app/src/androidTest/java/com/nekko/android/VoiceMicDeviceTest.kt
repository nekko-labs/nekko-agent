package com.nekko.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.MicUi
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.Engine
import com.nekko.android.voice.MicState
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The empty box's mic (design v3, Voice): one tap dictates, a double tap drops that and opens Talk; the tip until Talk is learned. */
@RunWith(AndroidJUnit4::class)
class VoiceMicDeviceTest {
    @get:Rule val compose = createComposeRule()

    private var state by mutableStateOf<MicState>(MicState.Idle)
    private var taps = 0
    private var cancels = 0
    private var talks = 0

    @Before fun forget() {
        ApplicationProvider.getApplicationContext<NekkoApp>().getSharedPreferences("nekko.composer", 0).edit().remove("talkLearned").commit()
    }

    /** One press of Send ends the dictation, waits for the last words and sends them once. */
    @Test fun sendWhileDictatingWaitsForTheLastWordsAndSendsOnce() {
        val sent = mutableListOf<String>()
        val words = kotlinx.coroutines.CompletableDeferred<Unit>()
        var type: ((String) -> Unit)? = null
        compose.setContent {
            NekkoTheme(dark = false) {
                Composer(
                    running = false, blocked = null, queued = emptyList(), onSend = { text, _, _ -> sent += text }, onStop = {},
                    mic = MicUi(state, null, "Mac", onFinish = {
                        state = MicState.Transcribing(Engine.COMPUTER)
                        words.await()
                        type!!("Fix the login page.")
                        state = MicState.Idle
                        true
                    }) { onText ->
                        type = onText
                        state = MicState.Recording(Engine.COMPUTER, 0, 0f, continuous = true)
                    },
                )
            }
        }
        compose.onNodeWithTag("composer.send").assertIsNotEnabled()
        compose.onNodeWithTag("composer.mic").performClick()
        compose.onNodeWithTag("composer.send").assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(emptyList<String>(), sent)
        compose.onNodeWithTag("composer.send").assertIsNotEnabled()
        words.complete(Unit)
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("Fix the login page."), sent)
    }

    /** The phone locks after the last words are in and before they go: they stay in the box. */
    @Test fun aLockBetweenTheLastWordsAndTheSendKeepsThemInTheBox() {
        val sent = mutableListOf<String>()
        var type: ((String) -> Unit)? = null
        var asked = false
        compose.setContent {
            NekkoTheme(dark = false) {
                Composer(
                    running = false, blocked = null, queued = emptyList(), onSend = { text, _, _ -> sent += text }, onStop = {},
                    mic = MicUi(state, null, "Mac", onFinish = {
                        type!!("Fix the login page.")
                        state = MicState.Idle
                        true
                    }, maySend = { asked = true; false }) { onText ->
                        type = onText
                        state = MicState.Recording(Engine.COMPUTER, 0, 0f, continuous = true)
                    },
                )
            }
        }
        compose.onNodeWithTag("composer.mic").performClick()
        compose.onNodeWithTag("composer.send").performClick()
        compose.waitUntil(5_000) { asked }
        compose.waitForIdle()
        assertEquals(emptyList<String>(), sent)
        compose.onNodeWithTag("composer.send").assertIsEnabled()
    }

    private fun show() = compose.setContent {
        NekkoTheme(dark = false) {
            Composer(
                running = false, blocked = null, queued = emptyList(), onSend = { _, _, _ -> }, onStop = {},
                mic = MicUi(state, null, "Mac", onCancel = { cancels++; state = MicState.Idle }) {
                    taps++
                    state = if (state is MicState.Idle) MicState.Recording(Engine.PHONE, 0, 0f, continuous = true) else MicState.Idle
                },
                onVoiceConversation = { talks++ },
            )
        }
    }

    @Test fun oneTapDictatesAndShowsTheTipUntilTalkIsLearned() {
        show()
        compose.onNodeWithTag("composer.mic").performClick()
        compose.onNodeWithTag("composer.stopDictation").assertExists()
        compose.onNodeWithTag("composer.voiceTip").assertExists()
        // Stopping is a tap too, once the double-tap window has passed: the tip goes at once.
        Thread.sleep(400)
        compose.onNodeWithTag("composer.stopDictation").performClick()
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithTag("composer.voiceTip").fetchSemanticsNodes().size)
        assertEquals(2, taps)
        assertEquals(0, talks)
    }

    @Test fun doubleTapDropsDictationAndOpensTalk() {
        show()
        compose.onNodeWithTag("composer.mic").performTouchInput { doubleClick() }
        compose.waitForIdle()
        assertEquals("the first tap started dictating", 1, taps)
        assertEquals("the second dropped it", 1, cancels)
        assertEquals("and opened Talk", 1, talks)
        // Learned: a later single tap shows no tip.
        compose.onNodeWithTag("composer.mic").performClick()
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithTag("composer.voiceTip").fetchSemanticsNodes().size)
    }

    @OptIn(androidx.compose.ui.test.ExperimentalTestApi::class)
    @Test fun screenReadersReachTalkAsANamedAction() {
        show()
        compose.onNodeWithTag("composer.mic").performCustomAccessibilityActionWithLabel("Talk")
        assertEquals(1, talks)
        assertEquals(0, taps)
    }
}
