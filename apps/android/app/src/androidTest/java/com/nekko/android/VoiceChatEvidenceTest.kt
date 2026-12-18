package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.*
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Voice chats on a phone, over a synthetic computer (no relay, no hardware model, no user data):
 * New chat's Voice kind, the settings sheet that opens by itself, a narration reply with its player
 * and parts, and a signed turn that carries no path and no settings.
 */
class VoiceChatEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val host = VoiceChatFakeRemote()
    private val prefs = PhonePrefs(VoiceChatFakePrefs())
    private var vm: ChatViewModel? = null
    private val viewModels = androidx.lifecycle.ViewModelStore()
    private lateinit var repo: ComputersRepository

    @Before fun setup() {
        java.io.File(androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "voice").deleteRecursively()
        repo = ComputersRepository(VoiceChatFakeStore(), RemoteFactory { _, _ -> host }, scope, { "Test phone" },
            deriveKey = { _, _ -> ByteArray(32) }, changeSigner = SoftwareChangeSigner.generate())
        runBlocking {
            repo.load()
            repo.pair(PairingLink("wss://relay.example.dev", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", pair = "ABC123",
                hostKey = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            host.online()
        }
        compose.waitUntil(10_000) { repo.state.value.ready && repo.state.value.conn == RelayState.ONLINE && !repo.state.value.summariesLoading }
    }

    @After fun close() { viewModels.clear(); scope.cancel() }

    @Test fun startAVoiceChat() {
        var created: String? = null
        compose.setContent { NekkoTheme(dark = false) { NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = { created = it }) } }
        settle()
        compose.onNode(hasContentDescription("Add")).performClick()
        compose.onNodeWithTag("newChat.kind.voice").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.create").fetchSemanticsNodes().isNotEmpty() }
        shot("voice-new-chat")
        compose.onNodeWithTag("voicechat.create").performClick()
        compose.waitUntil(10_000) { created == "voice-session" }
        val opts = host.calls.single { it.first == "session:setOptions" }.second
        assertEquals("voice", opts[1].jsonObject["chatType"]!!.jsonPrimitive.content)
        assertFalse(host.calls.any { it.first == "chat:send" || it.first == "chat:queue" })
    }

    @Test fun settingsSheetOpensByItselfAndSaves() {
        showChat(withParams = false)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.sheet").fetchSemanticsNodes().isNotEmpty() }
        shot("voice-settings-narrate")
        compose.onNodeWithTag("voicechat.persona").assertIsDisplayed()
        compose.onNodeWithTag("voicechat.persona").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.voice.kokoro:af_heart").fetchSemanticsNodes().isNotEmpty() }
        shot("voice-settings-voices")
        compose.onNodeWithTag("voicechat.voice.kokoro:af_heart").performClick()
        compose.onNodeWithTag("voicechat.task.edit").performClick()
        // Edit has no voice row; its own settings show.
        compose.onAllNodesWithTag("voicechat.persona").assertCountEquals(0)
        shot("voice-settings-edit")
        compose.onNodeWithTag("voicechat.task.transcribe").performClick()
        shot("voice-settings-transcribe")
        compose.onNodeWithTag("voicechat.task.narrate").performClick()
        compose.onNodeWithTag("voicechat.done").performScrollTo().performClick()
        compose.waitUntil(10_000) { host.calls.any { it.first == "session:setOptions" } }
        val saved = host.calls.last { it.first == "session:setOptions" }.second[1].jsonObject
        assertEquals("voice", saved["chatType"]!!.jsonPrimitive.content)
        assertEquals("kokoro:af_heart", saved["voiceParams"]!!.jsonObject["voiceId"]!!.jsonPrimitive.content)
    }

    @Test fun narrationReplyPlaysAndSendsASignedTurn() {
        showChat(withParams = true)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.reply").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("voicechat.sheet").assertCountEquals(0)
        shot("voice-reply")
        compose.onNodeWithTag("voicechat.parts").performClick()
        shot("voice-reply-parts")
        compose.onNodeWithTag("voicechat.play").performClick()
        compose.waitUntil(15_000) { host.calls.any { it.first == "voice:resultFetch" } }
        assertEquals(listOf(JsonPrimitive("voice-session"), JsonPrimitive("reply"), JsonPrimitive("audio"), JsonPrimitive(0), JsonPrimitive(0)), host.calls.first { it.first == "voice:resultFetch" }.second)
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput("Good morning everyone")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:voiceTurn" } }
        assertFalse(host.calls.any { it.first == "chat:send" || it.first == "chat:queue" })
        val request = host.signed.single { it.first == "chat:voiceTurn" }.second.single().jsonObject
        assertEquals(setOf("sessionId", "task", "prompt"), request.keys)
        assertEquals("narrate", request["task"]!!.jsonPrimitive.content)
    }

    private fun showChat(withParams: Boolean) {
        host.withParams = withParams
        vm = ChatViewModel("voice-session", repo)
        viewModels.put("voice", vm!!)
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalSimple provides rememberSimpleView(prefs)) {
                    ChatScreen(vm!!, onBack = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Read aloud").fetchSemanticsNodes().isNotEmpty() || compose.onAllNodesWithTag("voicechat.sheet").fetchSemanticsNodes().isNotEmpty() }
        settle()
    }

    private fun settle() { compose.waitForIdle(); Thread.sleep(400); compose.waitForIdle() }
    private fun shot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("nekkoModeEvidence") != "true") return
        settle()
        val inst = InstrumentationRegistry.getInstrumentation()
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("No native window screenshot")
        evidenceFile(name, "png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun evidenceFile(name: String, extension: String): File {
        val inst = InstrumentationRegistry.getInstrumentation()
        val device = InstrumentationRegistry.getArguments().getString("nekkoDevice", "phone")
        val revision = InstrumentationRegistry.getArguments().getString("nekkoRevision", "unspecified")
        val dir = File(inst.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        return File(dir, "$revision-$device-$name.$extension")
    }
}

private class VoiceChatFakeStore : SecureStore {
    private val values = java.util.concurrent.ConcurrentHashMap<String, String>()
    override suspend fun get(key: String) = values[key]
    override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
}
private class VoiceChatFakePrefs : PrefStore {
    private val values = HashMap<String, String>()
    override fun getString(name: String) = values[name]
    override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
}
private class VoiceChatFakeRemote : Remote {
    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 32)
    override val dismissals = MutableSharedFlow<String>()
    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1)
    val calls = CopyOnWriteArrayList<Pair<String, List<JsonElement>>>()
    val signed = CopyOnWriteArrayList<Pair<String, List<JsonElement>>>()
    @Volatile var withParams = true
    private fun json(s: String) = WireJson.parseToJsonElement(s)
    private val updatedAt = System.currentTimeMillis()
    /** A real 0.2 s silent mono WAV, so the player has something to open. */
    private val wav: ByteArray = run {
        val n = 3200; val b = java.nio.ByteBuffer.allocate(44 + n).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + n).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000).putShort(2).putShort(16)
        b.put("data".toByteArray()).putInt(n); b.array()
    }
    fun online() { welcome.tryEmit(WelcomedDevice("test", "Test phone", "android", PhoneProtocol.VERSION)); status.value = RelayStatus(RelayState.ONLINE) }
    override fun connect() { status.value = RelayStatus(RelayState.CONNECTING) }
    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
    override fun nudge() = Unit
    override fun reconnect() = Unit
    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement {
        assertTrue(proof.isNotEmpty()); signed += channel to args.toList()
        return call(channel, *args.toTypedArray())
    }
    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
        calls += channel to args.toList()
        return when (channel) {
            "app:info" -> json("""{"version":"test","hostname":"Test computer","capabilities":{"imageGeneration":true}}""")
            "settings:get" -> json("""{"defaultProviderId":"engine","defaultModelId":"text"}""")
            "providers:list" -> json("""[{"id":"engine","kind":"engine","name":"Local","enabled":true}]""")
            "models:list" -> json("""[{"id":"text","name":"Text model"}]""")
            "voice:phoneOptions" -> json("""{"voices":[{"id":"kokoro:af_heart","name":"Heart","engine":"kokoro","locale":"en-US","sample":"Warm"},{"id":"kokoro:bf_emma","name":"Emma","engine":"kokoro","locale":"en-GB","sample":"Clear"},{"id":"Samantha","name":"Samantha","engine":"system","locale":"en_US"}],"madeVoices":[],"ready":{"enabled":true,"kokoro":true,"transcribe":true,"convert":false,"ffmpeg":true}}""")
            "sessions:summaries" -> json("""[{"id":"voice-session","title":"Read aloud","updatedAt":$updatedAt,"chatType":"voice"}]""")
            "session:create" -> json("""{"id":"voice-session"}""")
            "session:get" -> json("""{"id":"voice-session","title":"Read aloud","chatType":"voice",${if (withParams) """"voiceParams":{"task":"narrate","voiceId":"kokoro:af_heart","speed":1.25,"format":"wav"},""" else ""}"messages":[{"id":"u1","role":"user","content":"Good evening. Welcome to the show."},{"id":"reply","role":"assistant","content":"","audio":[{"mime":"audio/wav","name":"Read aloud.wav","bytes":${wav.size}}],"spoken":{"task":"narrate","engine":"kokoro","voiceId":"kokoro:af_heart","speed":1.25,"format":"wav","parts":[{"title":"Welcome","text":"Good evening.","start":0},{"title":"Show","text":"Welcome to the show.","start":2.4}]}}]}""")
            "voice:resultFetch" -> buildJsonObject {
                put("name", "Read aloud.wav"); put("mime", "audio/wav"); put("total", wav.size); put("offset", 0)
                put("chunk", java.util.Base64.getEncoder().encodeToString(wav)); put("done", true)
            }
            "workspace:list", "skills:list", "skills:all", "skills:runnable", "prompts:list" -> JsonArray(emptyList())
            "chat:pending" -> JsonObject(emptyMap())
            else -> JsonNull
        }
    }
}
