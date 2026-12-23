package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.*
import com.nekko.android.lock.AppLock
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.settings.DictationSection
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import androidx.compose.foundation.gestures.scrollBy
import com.nekko.android.voice.Dictation
import com.nekko.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The voice screens a person meets, over a synthetic computer, in light and dark: the chat, its mic's
 * entry, and Settings > Dictation. Written to compile against both the old and the new code, so the
 * same shots are taken before and after (`nekkoRevision` = before or after). No microphone, no live service.
 */
class VoiceLooksEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val remote = LooksEvidenceRemote()
    private val prefs = PhonePrefs(LooksEvidencePrefs())
    private val appLock = AppLock(true).apply { unlock() }
    private val stores = androidx.lifecycle.ViewModelStore()
    private lateinit var repo: ComputersRepository
    private var dark by mutableStateOf(false)

    @Before fun setup() {
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(compose.activity.packageName, android.Manifest.permission.RECORD_AUDIO)
        prefs.set(Dictation.ENABLED, true)
        repo = ComputersRepository(LooksEvidenceStore(), RemoteFactory { _, _ -> remote }, scope, { "Studio phone" },
            deriveKey = { _, _ -> ByteArray(32) }, changeSigner = SoftwareChangeSigner.generate())
        runBlocking {
            repo.pair(PairingLink("wss://relay.example.dev", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", pair = "ABC123",
                hostKey = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            remote.online()
        }
        compose.waitUntil(10_000) { repo.state.value.conn == RelayState.ONLINE && !repo.state.value.summariesLoading }
    }
    @After fun close() { stores.clear(); scope.cancel() }

    @OptIn(ExperimentalTestApi::class)
    @Test fun chatAndMicEntry() {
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
        shotBoth("chat")
        // The mic's Talk entry (a double tap, reached here as its named action): the old modal sheet, or the first-use sheet.
        compose.onNodeWithTag("composer.mic").performCustomAccessibilityActionWithLabel("Talk")
        Thread.sleep(1500)
        shotBoth("talk-entry")
    }

    @Test fun settingsDictation() {
        val scroll = androidx.compose.foundation.ScrollState(0)
        compose.setContent {
            NekkoTheme(dark = dark) {
                Column(Modifier.verticalScroll(scroll)) {
                    DictationSection(SettingsDeps(repo, ThemePrefs(compose.activity), prefs, open = {}))
                }
            }
        }
        // The screen from the top, then a screenful further down at a time until its end.
        var page = 1
        while (true) {
            shotBoth(if (page == 1) "settings-dictation" else "settings-dictation-$page")
            if (scroll.value >= scroll.maxValue) break
            compose.runOnIdle { runBlocking { scroll.scrollBy(520f) } }
            page++
            if (page > 8) break
        }
    }

    private fun shotBoth(name: String) {
        for (d in listOf(false, true)) {
            dark = d
            compose.waitForIdle(); Thread.sleep(500); compose.waitForIdle()
            val inst = InstrumentationRegistry.getInstrumentation()
            val bitmap = inst.uiAutomation.takeScreenshot() ?: error("No native window screenshot")
            val revision = InstrumentationRegistry.getArguments().getString("nekkoRevision", "after")
            val dir = File(inst.targetContext.getExternalFilesDir(null), "voice-shots").apply { mkdirs() }
            File(dir, "$revision-$name-${if (d) "dark" else "light"}.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
    }
}

internal class LooksEvidencePrefs : PrefStore {
    private val values = HashMap<String, String>()
    override fun getString(name: String) = values[name]
    override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
}
internal class LooksEvidenceStore : SecureStore {
    private val values = java.util.concurrent.ConcurrentHashMap<String, String>()
    override suspend fun get(key: String) = values[key]
    override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
}
internal class LooksEvidenceRemote : Remote {
    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 32)
    override val dismissals = MutableSharedFlow<String>()
    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1)
    val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
    fun online() { welcome.tryEmit(WelcomedDevice("test", "Voice fixture phone", "android", PhoneProtocol.VERSION)); status.value = RelayStatus(RelayState.ONLINE) }
    override fun connect() { status.value = RelayStatus(RelayState.CONNECTING) }
    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
    override fun nudge() = Unit
    override fun reconnect() = Unit
    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?) = call(channel, *args.toTypedArray())
    private fun json(s: String) = WireJson.parseToJsonElement(s)
    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
        calls += channel
        return when (channel) {
            "app:info" -> json("""{"version":"voice-fixture","hostname":"Synthetic computer"}""")
            "settings:get" -> json("""{"defaultProviderId":"engine","defaultModelId":"text"}""")
            "providers:list" -> json("""[{"id":"engine","kind":"engine","name":"Local","enabled":true}]""")
            "models:list" -> json("""[{"id":"text","name":"Text model"}]""")
            "sessions:summaries" -> json("""[{"id":"voice-session","title":"Voice fixture"}]""")
            "session:get" -> json("""{"id":"voice-session","title":"Voice fixture","providerId":"engine","modelId":"text","messages":[{"id":"old","role":"assistant","content":"A previous reply. Never read this as the next voice answer."}]}""")
            "workspace:list", "skills:list", "skills:all", "skills:runnable", "prompts:list" -> JsonArray(emptyList())
            "chat:pending" -> JsonObject(emptyMap())
            else -> JsonNull
        }
    }
}
