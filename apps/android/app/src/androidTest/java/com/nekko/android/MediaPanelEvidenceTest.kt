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
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Photo and Video Configurations panels, saved configurations, narration redo and the reuse picker, over a
 * synthetic computer (no relay, no hardware model, no user data), in light and dark.
 */
@RunWith(Parameterized::class)
class MediaPanelEvidenceTest(private val dark: Boolean) {
    companion object {
        @JvmStatic @Parameterized.Parameters(name = "dark={0}") fun themes() = listOf(false, true)
    }
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val host = MediaFakeRemote()
    private val prefs = PhonePrefs(MediaFakePrefs())
    private val viewModels = androidx.lifecycle.ViewModelStore()
    private lateinit var repo: ComputersRepository
    private val theme get() = if (dark) "dark" else "light"

    @Before fun setup() {
        java.io.File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "voice").deleteRecursively()
        repo = ComputersRepository(MediaFakeStore(), RemoteFactory { _, _ -> host }, scope, { "Test phone" },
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

    @Test fun photoPanelOpensByItselfAndAppliesASavedConfiguration() {
        showChat("photo-session", "photo.sheet")
        compose.onNodeWithTag("media.persona").assertIsDisplayed()
        compose.onNodeWithTag("media.shape.wide").assertIsDisplayed()
        shot("photo-panel")
        compose.onNodeWithTag("media.advanced").performScrollTo().performClick()
        compose.onNodeWithTag("image.steps").assertIsDisplayed()
        shot("photo-panel-advanced")
        compose.onNodeWithTag("media.saved").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("media.saved.klein-wide").fetchSemanticsNodes().isNotEmpty() }
        shot("photo-saved-list")
        compose.onNodeWithTag("media.saved.klein-wide").performClick()
        compose.waitUntil(10_000) { host.calls.any { it.first == "mediaConfigurations:apply" } }
        assertEquals(listOf(JsonPrimitive("photo-session"), JsonPrimitive("klein-wide")), host.calls.single { it.first == "mediaConfigurations:apply" }.second)
        assertTrue("applying is the computer's write, not a phone setOptions", host.calls.none { it.first == "session:setOptions" && it.second[1].jsonObject.containsKey("imageParams") })
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("photo.sheet").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("image.settings").assertIsDisplayed()
        shot("photo-folded-chip")
    }

    @Test fun videoPanelListsClipModelsOnly() {
        showChat("video-session", "video.sheet")
        compose.onNodeWithTag("media.persona").assertIsDisplayed()
        compose.onNodeWithText("Wan 2.2 video").assertIsDisplayed()
        compose.onAllNodesWithTag("image.steps").assertCountEquals(0)
        shot("video-panel")
        compose.onNodeWithTag("media.saved").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("media.saved.clip-tall").fetchSemanticsNodes().isNotEmpty() }
        shot("video-saved-list")
        compose.onNodeWithTag("media.saved").performClick()
        compose.onNodeWithTag("media.persona").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("media.model.image/x/wan").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("media.model.image/x/klein").assertCountEquals(0)
        shot("video-panel-models")
        compose.onNodeWithTag("media.model.image/x/wan").performClick()
        compose.onNodeWithTag("media.shape.tall").performClick()
        compose.onNodeWithTag("media.done").performScrollTo().performClick()
        compose.waitUntil(10_000) { host.calls.any { it.first == "session:setOptions" && it.second[1].jsonObject.containsKey("imageParams") } }
        val saved = host.calls.last { it.first == "session:setOptions" && it.second[1].jsonObject.containsKey("imageParams") }.second[1].jsonObject
        assertEquals("video", saved["chatType"]!!.jsonPrimitive.content)
        assertEquals(setOf("modelId", "width", "height"), saved["imageParams"]!!.jsonObject.keys)
    }

    @Test fun voicePanelListsSavedConfigurationsWithTheStar() {
        showChat("voice-session", "voicechat.sheet", voiceParams = false)
        compose.onNodeWithTag("media.saved").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("media.saved.podcast").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Default").assertIsDisplayed()
        shot("voice-saved-list")
    }

    @Test fun narrationPartRedoAndVersions() {
        showChat("voice-session", "voicechat.reply", voiceParams = true)
        compose.onNodeWithTag("voicechat.parts").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.redo.0").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("voicechat.version.0.1").assertCountEquals(0)
        compose.onNodeWithTag("voicechat.redo.0").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.redoEditor").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("voicechat.redoVoice").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.redoVoice.kokoro:bf_emma").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("voicechat.redoVoice.kokoro:bf_emma").performClick()
        shot("narration-redo")
        compose.onNodeWithTag("voicechat.redoSpeed").assertTextContains("Keep speed").performClick()
        shot("narration-speed-picker")
        VoiceRedo.SPEED_PERCENTS.forEach { percent ->
            compose.onNodeWithTag("voicechat.redoSpeed.$percent").assertIsDisplayed().assertTextContains("$percent%")
        }
        compose.onNodeWithTag("voicechat.redoSpeed.125").performClick()
        compose.onNodeWithTag("voicechat.redoSpeed").assertTextContains("125%")
        compose.onNodeWithTag("voicechat.readAgain").performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:narrateRedo" } }
        val sent = host.signed.single { it.first == "chat:narrateRedo" }.second.single().jsonObject
        assertEquals(setOf("sessionId", "messageId", "part", "voiceId", "speedPercent"), sent.keys)
        assertEquals("kokoro:bf_emma", sent["voiceId"]!!.jsonPrimitive.content)
        assertEquals(125, sent["speedPercent"]!!.jsonPrimitive.int)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.version.0.2").fetchSemanticsNodes().isNotEmpty() }
        shot("narration-versions")
        compose.onNodeWithTag("voicechat.version.0.1").performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:narrateVersion" } }
        val v = host.signed.single { it.first == "chat:narrateVersion" }.second.single().jsonObject
        assertEquals(1, v["version"]!!.jsonPrimitive.int)
    }

    private fun openSettings() {
        compose.onNodeWithTag("voicechat.settings").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.sheet").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.persona").fetchSemanticsNodes().isNotEmpty() }
        settle()
    }

    @Test fun narrateLanguageRowAndAJapaneseVoiceList() {
        showChat("voice-session", "voicechat.settings", task = "narrate", extra = ""","voiceLanguage":"ja"""")
        openSettings()
        compose.onNodeWithTag("voicechat.language").assertIsDisplayed().assertTextContains("Japanese")
        compose.onNodeWithTag("voicechat.persona").assertTextContains("The computer\u2019s Japanese voice")
        compose.onNodeWithTag("voicechat.languageNote").assertTextContains("Kokoro voices are English only, so these are this computer\u2019s own Japanese voices.")
        shot("narrate-language-japanese")
        compose.onNodeWithTag("voicechat.persona").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.voice.Kyoko").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("voicechat.voice.kokoro:af_heart").assertCountEquals(0)
        shot("narrate-japanese-voice-list")
        compose.onNodeWithTag("voicechat.voice.Kyoko").performClick()
        compose.onNodeWithTag("voicechat.language").performClick()
        compose.onNodeWithTag("voicechat.language.auto").assertIsDisplayed()
        shot("narrate-language-menu")
        // A language the chosen voice does not speak clears the voice.
        compose.onNodeWithTag("voicechat.language.de").performClick()
        compose.onNodeWithTag("voicechat.persona").assertTextContains("The computer\u2019s German voice")
        compose.onNodeWithTag("voicechat.languageNote").assertTextContains("no German voice", substring = true)
        shot("narrate-german-no-voice")
        compose.onNodeWithTag("voicechat.done").performScrollTo().performClick()
        compose.waitUntil(10_000) { host.calls.any { it.first == "session:setOptions" && it.second[1].jsonObject.containsKey("voiceParams") } }
        val saved = host.calls.last { it.first == "session:setOptions" }.second[1].jsonObject["voiceParams"]!!.jsonObject
        assertEquals("de", saved["voiceLanguage"]!!.jsonPrimitive.content)
        assertFalse("the voice that does not speak German is cleared", saved.containsKey("voiceId"))
    }

    @Test fun voiceOverRowsFollowTheScript() {
        showChat("voice-session", "voicechat.settings", task = "voiceover", extra = ""","script":"write"""")
        openSettings()
        compose.onNodeWithTag("voicechat.language").assertTextContains("Same as the video")
        compose.onNodeWithTag("voicechat.transcribeLanguage").assertTextContains("Detect")
        compose.onNodeWithText("Runs long").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("voicechat.done").performScrollTo()
        shot("voiceover-rows-bottom")
        compose.onNodeWithTag("voicechat.language").performScrollTo()
        shot("voiceover-rows")
        compose.onNodeWithText("Translate").performScrollTo().performClick()
        compose.onNodeWithText("Translate to").assertIsDisplayed()
        compose.onNodeWithTag("voicechat.language").assertTextContains("English")
        shot("voiceover-translate-to")
        compose.onNodeWithText("My words").performScrollTo().performClick()
        compose.onAllNodesWithTag("voicechat.transcribeLanguage").assertCountEquals(0)
        compose.onNodeWithTag("voicechat.language").assertTextContains("From the text")
        shot("voiceover-my-words")
        compose.onNodeWithText("Trim").performScrollTo().performClick()
        compose.onNodeWithTag("voicechat.done").performScrollTo().performClick()
        compose.waitUntil(10_000) { host.calls.any { it.first == "session:setOptions" && it.second[1].jsonObject.containsKey("voiceParams") } }
        val saved = host.calls.last { it.first == "session:setOptions" }.second[1].jsonObject["voiceParams"]!!.jsonObject
        assertEquals("trim", saved["runsLong"]!!.jsonPrimitive.content)
        assertEquals("mine", saved["script"]!!.jsonPrimitive.content)
    }

    @Test fun aVoiceOverReplyOffersTheAskMeFixes() {
        showChat("voice-session", "voicechat.runsLong", task = "voiceover", voiceOverReply = true)
        compose.onNodeWithText("Line 2 (0:04) runs 2 s past its room.").assertIsDisplayed()
        compose.onNodeWithText("Line 3 (0:09) runs past the end of the video and is cut.").assertExists()
        compose.onAllNodesWithTag("voicechat.fit.trim.1").assertCountEquals(0)
        shot("voiceover-runs-long")
        compose.onNodeWithTag("voicechat.fit.trim.2").performScrollTo().performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:voiceOverFit" } }
        val sent = host.signed.single { it.first == "chat:voiceOverFit" }.second.single().jsonObject
        assertEquals(setOf("sessionId", "messageId", "fix", "lines"), sent.keys)
        assertEquals("trim", sent["fix"]!!.jsonPrimitive.content)
        assertEquals(listOf(1), sent["lines"]!!.jsonArray.map { it.jsonPrimitive.int })
        // The reply is read again: the shortened line is off the list.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.fit.trim.2").fetchSemanticsNodes().isEmpty() }
        shot("voiceover-runs-long-after-fix")
        compose.onNodeWithTag("voicechat.fitAll.over").assertDoesNotExist()
    }

    @Test fun anEarlierUploadIsPickedByNameAndSent() {
        showChat("voice-session", "voicechat.reply", voiceParams = true, task = "edit")
        compose.onNodeWithTag("voicechat.file").assertIsDisplayed()
        compose.onNodeWithTag("voicechat.file").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("voicechat.file.1").fetchSemanticsNodes().isNotEmpty() }
        shot("reuse-picker")
        compose.onNodeWithTag("voicechat.file.1").performClick()
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:voiceTurn" } }
        val sent = host.signed.single { it.first == "chat:voiceTurn" }.second.single().jsonObject
        assertEquals("first.m4a", sent["attachment"]!!.jsonPrimitive.content)
        assertEquals(setOf("sessionId", "task", "attachment"), sent.keys)
    }

    @Test fun narrateReadsAnAttachedMarkdownFile() {
        showChat("voice-session", "voicechat.reply", voiceParams = true, task = "narrate", files = listOf("/d/attachments/voice-session/notes.md"))
        compose.onNodeWithText("Reads: notes.md").assertIsDisplayed()
        shot("narrate-file")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(10_000) { host.signed.any { it.first == "chat:voiceTurn" } }
        val sent = host.signed.single { it.first == "chat:voiceTurn" }.second.single().jsonObject
        assertEquals("notes.md", sent["attachment"]!!.jsonPrimitive.content)
        assertFalse(sent.containsKey("prompt"))
    }

    private fun showChat(id: String, ready: String, voiceParams: Boolean = true, task: String = "narrate", files: List<String> = listOf("/d/attachments/voice-session/first.m4a", "/d/attachments/voice-session/second.m4a"), extra: String = "", voiceOverReply: Boolean = false) {
        host.voiceParams = voiceParams; host.task = task; host.files = files; host.extraParams = extra; host.voiceOverReply = voiceOverReply
        val vm = ChatViewModel(id, repo)
        viewModels.put(id, vm)
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(LocalSimple provides rememberSimpleView(prefs)) { ChatScreen(vm, onBack = {}) }
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag(ready).fetchSemanticsNodes().isNotEmpty() }
        settle()
    }

    private fun settle() { compose.waitForIdle(); Thread.sleep(400); compose.waitForIdle() }
    private fun shot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("nekkoModeEvidence") != "true") return
        settle()
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("No native window screenshot")
        evidenceFile("$name-$theme", "png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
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

private class MediaFakeStore : SecureStore {
    private val values = java.util.concurrent.ConcurrentHashMap<String, String>()
    override suspend fun get(key: String) = values[key]
    override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
}
private class MediaFakePrefs : PrefStore {
    private val values = HashMap<String, String>()
    override fun getString(name: String) = values[name]
    override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
}
private class MediaFakeRemote : Remote {
    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 32)
    override val dismissals = MutableSharedFlow<String>()
    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1)
    val calls = CopyOnWriteArrayList<Pair<String, List<JsonElement>>>()
    val signed = CopyOnWriteArrayList<Pair<String, List<JsonElement>>>()
    @Volatile var voiceParams = true
    @Volatile var task = "narrate"
    @Volatile var files: List<String> = emptyList()
    @Volatile private var redone = false
    @Volatile var extraParams = ""
    @Volatile var voiceOverReply = false
    @Volatile private var fitted = false
    private fun json(s: String) = WireJson.parseToJsonElement(s)
    private val updatedAt = System.currentTimeMillis()
    fun online() { welcome.tryEmit(WelcomedDevice("test", "Test phone", "android", PhoneProtocol.VERSION)); status.value = RelayStatus(RelayState.ONLINE) }
    override fun connect() { status.value = RelayStatus(RelayState.CONNECTING) }
    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
    override fun nudge() = Unit
    override fun reconnect() = Unit
    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement {
        assertTrue(proof.isNotEmpty()); signed += channel to args.toList()
        if (channel == "chat:narrateRedo") redone = true
        if (channel == "chat:narrateVersion") redone = false
        if (channel == "chat:voiceOverFit") fitted = true
        return call(channel, *args.toTypedArray())
    }
    private fun voiceSession(): JsonElement {
        val v2 = if (redone) 2 else 1
        val extra = if (redone) ",{\"n\":2,\"text\":\"Good evening, everyone.\",\"voiceId\":\"kokoro:bf_emma\",\"speed\":1.25}" else ""
        val params = if (voiceParams) "\"voiceParams\":{\"task\":\"$task\",\"voiceId\":\"kokoro:af_heart\",\"speed\":1.25,\"format\":\"wav\"$extraParams}," else ""
        if (voiceOverReply) return voiceOverSession(params)
        val parts = "[{\"title\":\"Welcome\",\"text\":\"Good evening.\",\"start\":0,\"version\":$v2,\"versions\":[{\"n\":1,\"text\":\"Good evening.\",\"voiceId\":\"kokoro:af_heart\",\"speed\":1.25}$extra]}," +
            "{\"title\":\"Show\",\"text\":\"Welcome to the show.\",\"start\":2.4,\"version\":1,\"versions\":[{\"n\":1,\"text\":\"Welcome to the show.\",\"voiceId\":\"kokoro:af_heart\",\"speed\":1.25}]}]"
        return json("{\"id\":\"voice-session\",\"title\":\"Read aloud\",\"chatType\":\"voice\",\"attachedPaths\":[${attached()}],$params\"messages\":[{\"id\":\"u1\",\"role\":\"user\",\"content\":\"Good evening.\"},{\"id\":\"reply\",\"role\":\"assistant\",\"content\":\"\",\"audio\":[{\"mime\":\"audio/wav\",\"name\":\"Read aloud.wav\",\"bytes\":64}],\"spoken\":{\"task\":\"narrate\",\"engine\":\"kokoro\",\"voiceId\":\"kokoro:af_heart\",\"speed\":1.25,\"format\":\"wav\",\"parts\":$parts}}]}")
    }
    private fun voiceOverSession(params: String): JsonElement {
        val misfits = (if (fitted) "" else "{\"line\":2,\"start\":4,\"text\":\"Second\",\"over\":2,\"cut\":false},") + "{\"line\":3,\"start\":9,\"text\":\"Third\",\"over\":1.5,\"cut\":true}"
        val lines = "[{\"start\":0,\"text\":\"First\"},{\"start\":4,\"text\":\"Second\"},{\"start\":9,\"text\":\"Third\"}]"
        return json("{\"id\":\"voice-session\",\"title\":\"Dub\",\"chatType\":\"voice\",\"attachedPaths\":[${attached()}],$params\"messages\":[{\"id\":\"u1\",\"role\":\"user\",\"content\":\"\"},{\"id\":\"reply\",\"role\":\"assistant\",\"content\":\"\",\"audio\":[{\"mime\":\"audio/mp4\",\"name\":\"Dub.m4a\",\"bytes\":64}],\"voiceOver\":{\"files\":[],\"runsLong\":\"ask\",\"accepted\":[],\"lines\":$lines,\"didNotFit\":[$misfits]}}]}")
    }
    private fun attached() = files.joinToString(",") { "\"$it\"" }
    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
        calls += channel to args.toList()
        return when (channel) {
            "app:info" -> json("""{"version":"test","hostname":"Test computer","capabilities":{"imageGeneration":true}}""")
            "settings:get" -> json("""{"defaultProviderId":"engine","defaultModelId":"text",
                "mediaConfigurations":[{"id":"klein-wide","name":"Klein wide","mode":"photo","params":{"modelId":"image/x/klein","width":1024,"height":576,"steps":4,"cfgScale":1,"seed":-1}},
                  {"id":"clip-tall","name":"Tall clip","mode":"video","params":{"modelId":"image/x/wan","width":576,"height":1024}},
                  {"id":"podcast","name":"Podcast","mode":"voice","params":{"task":"edit","speed":1.25}},
                  {"id":"story","name":"Story time","mode":"voice","params":{"task":"narrate","voiceId":"kokoro:bf_emma"}}],
                "defaultMediaConfigurations":{"photo":"klein-wide","voice":"podcast"}}""")
            "providers:list" -> json("""[{"id":"engine","kind":"engine","name":"Local","enabled":true}]""")
            "models:list" -> json("""[{"id":"text","name":"Text model"}]""")
            "engine:models" -> json("""[{"id":"image/x/klein","name":"FLUX.2 klein 4B","kind":"image","format":"gguf","state":"available"},{"id":"image/x/wan","name":"Wan 2.2 video","kind":"image","format":"gguf","state":"available","video":true}]""")
            "voice:phoneOptions" -> json("""{"voices":[{"id":"kokoro:af_heart","name":"Heart","engine":"kokoro","locale":"en-US","sample":"Warm"},{"id":"kokoro:bf_emma","name":"Emma","engine":"kokoro","locale":"en-GB","sample":"Clear"},{"id":"Samantha","name":"Samantha","engine":"system","locale":"en_US"},{"id":"Kyoko","name":"Kyoko","engine":"system","locale":"ja_JP"}],"madeVoices":[],"ready":{"enabled":true,"kokoro":true,"transcribe":true,"convert":false,"ffmpeg":true}}""")
            "sessions:summaries" -> json("""[]""")
            "mediaConfigurations:apply" -> json("""{"id":"photo-session","chatType":"image","imageParams":{"modelId":"image/x/klein","width":1024,"height":576,"steps":4,"cfgScale":1,"seed":-1},"messages":[]}""")
            "session:get" -> when ((args.firstOrNull() as? JsonPrimitive)?.content) {
                "photo-session" -> json("""{"id":"photo-session","title":"Picture","chatType":"image","imageParams":{"modelId":"image/x/klein","width":1024,"height":1024,"steps":4,"cfgScale":1,"seed":-1},"messages":[]}""")
                "video-session" -> json("""{"id":"video-session","title":"Clip","chatType":"video","imageParams":{"modelId":"image/x/wan","width":1024,"height":576},"messages":[]}""")
                else -> voiceSession()
            }
            "workspace:list", "skills:list", "skills:all", "skills:runnable", "prompts:list" -> JsonArray(emptyList())
            "chat:pending" -> JsonObject(emptyMap())
            else -> JsonNull
        }
    }
}
