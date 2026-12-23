package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.*
import com.nekko.android.lock.AppLock
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.Dictation
import com.nekko.android.voice.VoiceConversation
import com.nekko.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * First use in the real chat screen: a double tap on the mic opens the first-use sheet, Start talking goes
 * straight into Talk, and the Talk bar shows each phase, in light and dark. The recognizer is scripted (silent):
 * the phone's own speech service is not asked, so this shows the screens, not real listening.
 */
class VoiceTalkFlowEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val remote = LooksEvidenceRemote()
    private val prefs = PhonePrefs(LooksEvidencePrefs())
    private val appLock = AppLock(true).apply { unlock() }
    private val stores = androidx.lifecycle.ViewModelStore()
    private var dark by mutableStateOf(false)

    @Before fun setup() {
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(compose.activity.packageName, android.Manifest.permission.RECORD_AUDIO)
        prefs.set(Dictation.ENABLED, true)
    }
    @After fun close() { compose.runOnUiThread { stores.clear() }; scope.cancel() }

    @OptIn(ExperimentalTestApi::class)
    @Test fun firstDoubleTapShowsTheSheetThenTalks() {
        val repo = ComputersRepository(LooksEvidenceStore(), RemoteFactory { _, _ -> remote }, scope, { "Studio phone" },
            deriveKey = { _, _ -> ByteArray(32) }, changeSigner = SoftwareChangeSigner.generate())
        runBlocking {
            repo.pair(PairingLink("wss://relay.example.dev", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", pair = "ABC123",
                hostKey = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            remote.online()
        }
        compose.waitUntil(10_000) { repo.state.value.conn == RelayState.ONLINE && !repo.state.value.summariesLoading }
        val vm = ChatViewModel("voice-session", repo, com.nekko.android.voice.AndroidMic(compose.activity), prefs)
        stores.put("voice", vm)
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(com.nekko.android.ui.security.LocalPhonePrefs provides prefs, LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    ChatScreen(vm, onBack = {}, dictationOn = true, onSettings = {}, onNewChat = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer.mic").fetchSemanticsNodes().isNotEmpty() }
        shotBoth("chat-before-first-use")

        compose.onNodeWithTag("composer.mic").performTouchInput { doubleClick(delayMillis = 80) }
        try { compose.waitUntil(6_000) { compose.onAllNodesWithTag("voice.intro").fetchSemanticsNodes().isNotEmpty() } } catch (e: Throwable) { shotBoth("debug-no-sheet"); throw e }
        shotBoth("first-double-tap-sheet")
        // Not a dictation: the sheet was opened for Talk.
        assertTrue(compose.onAllNodesWithContentDescription("Stop dictating").fetchSemanticsNodes().isEmpty())

        compose.onNodeWithTag("voice.intro.start").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voice.intro").fetchSemanticsNodes().isEmpty() }
        // Start talking went straight into Talk: the bar is up and the phone's own recognizer is listening (silently here).
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("talk.bar").fetchSemanticsNodes().isNotEmpty() }
        shotBoth("talk-listening")
        compose.onNodeWithTag("talk.end").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.bar").fetchSemanticsNodes().isEmpty() }
        // The turns after that are scripted (no audio), so the thinking and speaking phases can be drawn.
        val heard = Channel<String>(); val reply = Channel<String>(); val spoken = Channel<Unit>()
        compose.runOnUiThread {
            vm.talk.start(VoiceConversation.IO(capture = { heard.receive() }, respond = { reply.receive() }, speak = { spoken.receive() }, stopAudio = {}, hush = { spoken.trySend(Unit) }, overlaps = { true }))
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.bar").fetchSemanticsNodes().isNotEmpty() }
        heard.trySend("Summarize what changed in trailmix since yesterday")
        compose.waitUntil(10_000) { vm.talk.state.value.phase == VoiceConversation.Phase.WAITING }
        shotBoth("talk-thinking")
        reply.trySend("Three commits landed on trailmix, mostly the tidewater importer.")
        compose.waitUntil(10_000) { vm.talk.state.value.phase == VoiceConversation.Phase.SPEAKING }
        compose.runOnUiThread { vm.talk.speaking(32) }
        shotBoth("talk-speaking")
        compose.onNodeWithTag("talk.pause").performClick()
        compose.waitUntil(10_000) { vm.talk.state.value.paused }
        shotBoth("talk-paused")
        compose.onNodeWithTag("talk.pause").performClick()
        compose.waitUntil(10_000) { vm.talk.state.value.let { !it.paused && it.phase == VoiceConversation.Phase.SPEAKING } }
        // Talking over the reply stops it, with no button.
        compose.runOnUiThread { vm.talk.hearing("Start with the importer") }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.live").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(vm.talk.state.value.phase == VoiceConversation.Phase.LISTENING)
        shotBoth("talk-interrupted")
        compose.onNodeWithTag("talk.translate").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("translate.sheet").fetchSemanticsNodes().isNotEmpty() }
        shotBoth("translate-sheet")
        compose.onNodeWithTag("translate.start").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.bar").fetchSemanticsNodes().isNotEmpty() && compose.onAllNodesWithTag("translate.sheet").fetchSemanticsNodes().isEmpty() }
        shotBoth("talk-translating")
        compose.onNodeWithTag("talk.end").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.bar").fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("talk.interpret").fetchSemanticsNodes().isNotEmpty() }
        shotBoth("translate-chip-after-talk")
    }

    private fun shotBoth(name: String) {
        for (d in listOf(false, true)) {
            dark = d
            compose.waitForIdle(); Thread.sleep(500); compose.waitForIdle()
            val inst = InstrumentationRegistry.getInstrumentation()
            val bitmap = inst.uiAutomation.takeScreenshot() ?: error("No native window screenshot")
            val dir = File(inst.targetContext.getExternalFilesDir(null), "voice-shots").apply { mkdirs() }
            File(dir, "after-$name-${if (d) "dark" else "light"}.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
    }
}
