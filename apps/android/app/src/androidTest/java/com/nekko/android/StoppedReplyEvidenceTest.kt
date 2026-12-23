package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.assertTextEquals
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.chat.StoppedReplyTags
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A reply that stopped (#5593) in the real chat screen, over a fake computer: what it says, Continue,
 * Continue with changes and Edit message. Screenshots go under the app's external files (`evidence/`).
 */
@RunWith(AndroidJUnit4::class)
class StoppedReplyEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val computer = FakeComputer()
    private val device = InstrumentationRegistry.getArguments().getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')

    private fun open(dark: Boolean = false): ChatViewModel {
        val vm = ChatViewModel("s1", repo(), null, null)
        compose.setContent { NekkoTheme(dark = dark) { ChatScreen(vm, onBack = {}) } }
        compose.waitUntil(10_000) { computer.calls.any { it.first == Channels.SESSION_GET } }
        settle()
        return vm
    }

    private fun shown(tag: String = StoppedReplyTags.CARD) = compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty()

    @Test fun stoppedThenContinuedWithChanges() {
        val vm = open()
        shot("1-stopped")
        compose.onNodeWithText("Reply paused").assertExists()
        compose.onNodeWithTag(StoppedReplyTags.RESUME).assertTextEquals("Continue")
        runBlocking { vm.setOptions(modelId = "claude-sonnet-4-6") }
        settle()
        compose.onNodeWithTag(StoppedReplyTags.RESUME).assertTextEquals("Continue with changes")
        shot("2-with-changes")
        compose.onNodeWithTag(StoppedReplyTags.RESUME).performClick()
        compose.waitUntil(10_000) { !shown() }
        val sent = computer.calls.last { it.first == Channels.CHAT_SEND }.second[0].jsonObject
        assertEquals(JsonPrimitive(true), sent["resume"])
        assertEquals(JsonPrimitive("claude-sonnet-4-6"), sent["modelId"])
        settle()
        shot("3-continued")
    }

    @Test fun editTheMessageAndSendItInItsPlace() {
        open(dark = true)
        shot("4-stopped-dusk")
        compose.onNodeWithTag(StoppedReplyTags.EDIT).performClick()
        settle()
        compose.onNodeWithTag(StoppedReplyTags.EDITOR).performTextReplacement("Check the long chat fade on Android and iPad")
        settle()
        shot("5-edit")
        compose.onNodeWithTag(StoppedReplyTags.SEND).performClick()
        compose.waitUntil(10_000) { !shown() && computer.calls.any { it.first == Channels.CHAT_SEND } }
        settle()
        shot("6-edited")
        assertEquals(listOf(JsonPrimitive("s1"), JsonPrimitive("u1")), computer.calls.last { it.first == Channels.SESSION_TRUNCATE }.second)
        assertNull(computer.calls.last { it.first == Channels.CHAT_SEND }.second[0].jsonObject["resume"])
        assertTrue(!shown(StoppedReplyTags.EDITOR))
        assertEquals("sent once", 1, computer.calls.count { it.first == Channels.CHAT_SEND })
        compose.onNodeWithText("Check the long chat fade on Android too").assertDoesNotExist()
    }

    @Test fun aSpentLimitSaysWhenItResets() {
        computer.failure = """{"message":"You've hit your 5-hour limit · resets in 3h","afterMessageId":"a1"}"""
        open()
        compose.onNodeWithText("Usage limit reached").assertExists()
        compose.onNodeWithTag(StoppedReplyTags.WHEN).assertExists()
        compose.onNodeWithTag(StoppedReplyTags.RESUME).assertTextEquals("Retry")
        assertTrue("a failure is not edited", !shown(StoppedReplyTags.EDIT))
        shot("7-limit")
    }

    private fun repo(): ComputersRepository {
        val repo = ComputersRepository(
            store = MemoryStore(),
            remotes = { config, _ -> computer.remote(config) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            repo.load()
        }
        return repo
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(700)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        var shot: Bitmap? = null
        for (i in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot for $name")
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "stopped-$name-$device.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private class MemoryStore : SecureStore {
        private val map = HashMap<String, String>()
        override suspend fun get(key: String) = map[key]
        override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
    }

    /** One chat whose last reply stopped; the calls change it as the computer would. */
    private class FakeComputer {
        val calls = CopyOnWriteArrayList<Pair<String, List<JsonElement>>>()
        var failure: String? = """{"message":"Stopped","afterMessageId":"a1"}"""
        private val models = """[{"id":"claude-opus-4-7","name":"Opus 4.7"},{"id":"claude-sonnet-4-6","name":"Sonnet 4.6"}]"""
        private var model = "claude-opus-4-7"
        /** The prompts it took: the outbox lets go of each once the chat lists it. */
        private val ids = ArrayList<JsonElement>()
        private var messages = listOf(
            msg("u0", "user", "Fade the first row of a long chat under the title bar."),
            msg("a0", "assistant", "Done on iPhone. The row fades over 24 points."),
            msg("u1", "user", "Check the long chat fade on Android too"),
            msg("a1", "assistant", "The fade now covers the first row. Next I run the Android tests."),
        )
        private var events: MutableSharedFlow<Pair<String, JsonElement>>? = null

        private fun meta() = """"id":"s1","title":"Long chat fade","providerId":"anthropic","modelId":"$model","updatedAt":1"""

        @Synchronized fun answer(channel: String, args: List<JsonElement>): JsonElement {
            calls += channel to args
            return when (channel) {
                Channels.SETTINGS_GET -> json("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","defaultChatMode":"guardrails","orchestrationStrategy":"solo"}""")
                Channels.SESSIONS_SUMMARIES -> json("[{${meta()}}]")
                Channels.MODELS_LIST -> json(models)
                Channels.SESSION_GET -> json("""{${meta()},"queue":[],"clientMessageIds":${JsonArray(ids.toList())},"messages":[${messages.joinToString(",")}]${failure?.let { ""","turnFailure":$it""" } ?: ""}}""")
                Channels.SESSION_SET_OPTIONS -> { args[1].jsonObject["modelId"]?.let { model = (it as JsonPrimitive).content }; JsonNull }
                Channels.SESSION_TRUNCATE -> { messages = messages.takeWhile { it["id"] != args[1] }; failure = null; JsonNull }
                Channels.CHAT_SEND -> {
                    args[0].jsonObject["clientMessageId"]?.let { ids += it }
                    val said = (args[0].jsonObject["text"] as JsonPrimitive).content
                    if (said.isNotEmpty()) messages = messages + msg("u2", "user", said)
                    messages = messages + msg("a2", "assistant", "The Android tests pass: the fade matches the iPhone.")
                    failure = null
                    events?.tryEmit(com.nekko.protocol.Events.AGENT_EVENT to json("""{"type":"done","sessionId":"s1","messageId":"a2"}"""))
                    JsonNull
                }
                Channels.WORKSPACE_LIST -> JsonArray(emptyList())
                else -> JsonNull
            }
        }

        fun remote(config: RelayConfig): Remote = object : Remote {
            override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
            override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64).also { this@FakeComputer.events = it }
            override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
            override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
            override fun close() { status.value = RelayStatus(RelayState.IDLE) }
            override fun nudge() {}
            override fun reconnect() {}
            override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel, args.toList())
            override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel, args.toList())
        }

        companion object {
            fun json(s: String): JsonElement = com.nekko.protocol.WireJson.parseToJsonElement(s)
            fun msg(id: String, role: String, content: String) = JsonObject(mapOf("id" to JsonPrimitive(id), "role" to JsonPrimitive(role), "content" to JsonPrimitive(content)))
        }
    }
}
