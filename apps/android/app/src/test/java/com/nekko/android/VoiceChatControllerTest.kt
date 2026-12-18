package com.nekko.android

import com.nekko.android.chat.*
import com.nekko.android.data.Outbox
import com.nekko.protocol.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VoiceChatControllerTest {
    private fun session(task: String = "narrate", voiceParams: Boolean = true) = buildJsonObject {
        put("id", "s"); put("chatType", "voice")
        if (voiceParams) put("voiceParams", buildJsonObject { put("task", task); put("speed", 1.25) })
    }
    private val online = ChatEnv(conn = RelayState.ONLINE, canQueue = true)

    @Test fun `a narration goes as a signed turn with the words and no settings, never the text queue or outbox`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        val requests = mutableListOf<JsonElement>()
        val end = CompletableDeferred<JsonElement>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { requests += it; end.await() })
        chat.reload()
        val job = backgroundScope.launch { chat.send("Read this aloud") }
        runCurrent()
        assertTrue(chat.state.value.turn.running)
        val sent = requests.single().jsonObject
        assertEquals(setOf("sessionId", "task", "prompt"), sent.keys)
        assertEquals("narrate", sent["task"]!!.jsonPrimitive.content)
        assertFalse(caller.channels().any { it in listOf(Channels.CHAT_SEND, Channels.CHAT_QUEUE) })
        assertTrue(runCatching { chat.send("another") }.isFailure)
        end.complete(JsonNull); runCurrent(); job.join()
        assertFalse(chat.state.value.turn.running)
    }

    @Test fun `a task on a recording needs no words and carries no path`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session("edit") else JsonNull }
        val requests = mutableListOf<JsonElement>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { requests += it; JsonNull })
        chat.reload()
        chat.send("")
        assertEquals(setOf("sessionId", "task"), requests.single().jsonObject.keys)
        assertEquals("edit", requests.single().jsonObject["task"]!!.jsonPrimitive.content)
    }

    @Test fun `what the computer would refuse is turned down on the phone first`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        var ran = 0
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { ran++; JsonNull })
        chat.reload()
        assertTrue(runCatching { chat.send("") }.isFailure)
        assertTrue(runCatching { chat.send("x", skill = SkillSummary("skill", "", "", "builtin")) }.isFailure)
        assertTrue(runCatching { chat.send("x", images = listOf("data:image/png;base64,AAAA")) }.isFailure)
        assertEquals(0, ran)
        val unsigned = ChatController("s", caller, backgroundScope, { online })
        unsigned.reload()
        assertTrue(runCatching { unsigned.send("x") }.exceptionOrNull()?.message.orEmpty().contains("authorize"))
    }

    @Test fun `offline refuses and nothing waits in the text outbox`() = runTest {
        var env = online
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        val ob = Outbox(null, DraftStore(null, backgroundScope), { caller }, { RemoteDefaults() }, backgroundScope)
        val chat = ChatController("s", caller, backgroundScope, { env }, outbox = ob, voiceTurn = { error("must not send") })
        chat.reload(); env = online.copy(conn = RelayState.OFFLINE)
        assertTrue(runCatching { chat.send("hello") }.isFailure)
        assertTrue(ob.state.value.items.isEmpty())
        assertNotNull(ChatController.project(chat.state.value, env).blocked)
        assertNull(ChatController.project(chat.state.value, env).sendsLater)
    }

    @Test fun `saving settings sends the whole chat options, fractions included, on the plain channel`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        val chat = ChatController("s", caller, backgroundScope, { online })
        chat.reload()
        chat.setVoiceParams(VoiceChatParams(task = VoiceTask.CONVERT, voiceId = "kokoro:af_heart", speed = 1.25))
        assertTrue(caller.channels().contains(Channels.SESSION_SET_OPTIONS))
        assertFalse(caller.channels().contains(Channels.CHAT_VOICE_TURN))
        assertEquals(VoiceChatParams(speed = 1.25, task = VoiceTask.NARRATE), ChatController.project(chat.state.value, online).voiceParams)
    }

    @Test fun `a chat with no saved voice settings reads as unset so the sheet opens by itself`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session(voiceParams = false) else JsonNull }
        val chat = ChatController("s", caller, backgroundScope, { online })
        chat.reload()
        assertNull(ChatController.project(chat.state.value, online).voiceParams)
        assertEquals("voice", ChatController.project(chat.state.value, online).chatType)
    }
}
