package com.nekko.android

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.Events
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** #5932 in the real chat screen, over a fake computer: which chats draw the card, and when it changes. */
class SecureRunChatDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val fence = "```secure-run\nCheck the Stripe key\nsecret STRIPE_KEY: Secret key\nrun curl https://api.stripe.com/v1/balance --config -\ninput\noauth2-bearer = {{STRIPE_KEY}}\n```"
    private val computer = FakeComputer()

    /** The card asks, then says how it ended once the person's message is in the chat. */
    @Test fun asksThenSaysHowItEnded() {
        open(reply = fence)
        waitFor("secureRun.notice")
        computer.say("u2", "user", "Ran: Check the Stripe key. It worked.")
        waitFor("secureRun.outcome")
        assertTrue(!shown("secureRun.notice"))
        assertTrue(shows("It worked."))
    }

    /** A block still arriving is code, even with its closing fence, and a card once the reply is saved. */
    @Test fun aReplyStillArrivingIsCode() {
        open(reply = "Which key?")
        computer.stream(fence)
        compose.waitUntil(10_000) { shows("run curl https://api.stripe.com") }
        assertTrue(!shown("secureRun"))
        computer.say("a2", "assistant", fence)
        waitFor("secureRun.notice")
    }

    @Test fun aSandboxChatKeepsCode() = keepsCode(""","executionMode":"sandbox"""")
    @Test fun aSubAgentsChatKeepsCode() = keepsCode(""","parentSessionId":"p1"""")

    private fun keepsCode(session: String) {
        open(reply = fence, session = session)
        compose.waitUntil(10_000) { shows("run curl https://api.stripe.com") }
        assertTrue(!shown("secureRun"))
    }

    private fun open(reply: String, session: String = "") {
        computer.session = session
        computer.messages += computer.msg("u1", "user", "Is my Stripe key good?")
        computer.messages += computer.msg("a1", "assistant", reply)
        val repo = ComputersRepository(
            store = MemoryStore(),
            remotes = { config, _ -> computer.remote(config) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking { repo.pair(testPairing()); repo.load() }
        val vm = ChatViewModel("s1", repo, null, null)
        compose.setContent { NekkoTheme(dark = false) { ChatScreen(vm, onBack = {}) } }
        compose.waitUntil(10_000) { shows("Is my Stripe key good?") }
    }

    private fun waitFor(tag: String) = compose.waitUntil(10_000) { shown(tag) }
    private fun shown(tag: String) = compose.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun shows(words: String) = compose.onAllNodes(hasText(words, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private class MemoryStore : SecureStore {
        private val map = HashMap<String, String>()
        override suspend fun get(key: String) = map[key]
        override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
    }

    private class FakeComputer {
        @Volatile var messages: List<JsonElement> = emptyList()
        @Volatile var session = ""
        private val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)

        fun msg(id: String, role: String, content: String): JsonElement =
            buildJsonObject { put("id", id); put("role", role); put("content", content) }

        /** Saves a message and ends the turn, which has the phone read the chat again. */
        fun say(id: String, role: String, content: String) {
            messages += msg(id, role, content)
            emit(buildJsonObject { put("type", "done"); put("sessionId", "s1"); put("messageId", id) })
        }

        fun stream(text: String) = emit(buildJsonObject { put("type", "text"); put("sessionId", "s1"); put("delta", text) })

        private fun emit(event: JsonElement) = check(events.tryEmit(Events.AGENT_EVENT to event))

        private fun meta() = """"id":"s1","title":"Stripe key","providerId":"anthropic","modelId":"claude-opus-4-7","updatedAt":1$session"""

        private fun answer(channel: String): JsonElement = when (channel) {
            Channels.SETTINGS_GET -> json("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","defaultChatMode":"guardrails","orchestrationStrategy":"solo"}""")
            Channels.SESSIONS_SUMMARIES -> json("[{${meta()}}]")
            Channels.MODELS_LIST -> json("""[{"id":"claude-opus-4-7","name":"Opus 4.7"}]""")
            Channels.SESSION_GET -> json("""{${meta()},"queue":[],"messages":${JsonArray(messages)}}""")
            Channels.WORKSPACE_LIST -> JsonArray(emptyList())
            else -> JsonNull
        }

        private fun json(s: String): JsonElement = WireJson.parseToJsonElement(s)

        fun remote(config: RelayConfig): Remote = object : Remote {
            override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
            override val events = this@FakeComputer.events
            override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
            override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
            override fun close() { status.value = RelayStatus(RelayState.IDLE) }
            override fun nudge() {}
            override fun reconnect() {}
            override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel)
            override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel)
        }
    }
}
