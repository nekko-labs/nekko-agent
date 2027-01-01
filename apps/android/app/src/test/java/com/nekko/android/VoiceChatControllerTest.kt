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

    private fun withFiles(task: String, vararg paths: String) = buildJsonObject {
        put("id", "s"); put("chatType", "voice")
        put("voiceParams", buildJsonObject { put("task", task) })
        put("attachedPaths", buildJsonArray { paths.forEach { add(it) } })
    }

    @Test fun `narrate with no words reads the newest attached text file by name`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) withFiles("narrate", "/d/a/old.md", "/d/a/talk.m4a", "/d/a/new.txt") else JsonNull }
        val requests = mutableListOf<JsonElement>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { requests += it; JsonNull })
        chat.reload()
        chat.send("")
        val sent = requests.single().jsonObject
        assertEquals(setOf("sessionId", "task", "attachment"), sent.keys)
        assertEquals("new.txt", sent["attachment"]!!.jsonPrimitive.content)
        // Typed words win and carry no file.
        requests.clear(); chat.send("Read this")
        assertEquals(setOf("sessionId", "task", "prompt"), requests.single().jsonObject.keys)
    }

    @Test fun `narrate with no words and no text file is turned down on the phone`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) withFiles("narrate", "/d/a/talk.m4a") else JsonNull }
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { error("must not send") })
        chat.reload()
        assertTrue(runCatching { chat.send("") }.isFailure)
    }

    @Test fun `an earlier upload picked from the chat is sent by name, the newest otherwise`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) withFiles("edit", "/d/a/first.m4a", "/d/a/second.m4a") else JsonNull }
        val requests = mutableListOf<JsonElement>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceTurn = { requests += it; JsonNull })
        chat.reload()
        chat.send("")
        assertEquals(setOf("sessionId", "task"), requests.single().jsonObject.keys)
        requests.clear(); chat.chooseUpload("first.m4a")
        chat.send("")
        assertEquals("first.m4a", requests.single().jsonObject["attachment"]!!.jsonPrimitive.content)
        assertEquals("first.m4a", ChatController.project(chat.state.value, online).voiceUpload)
        // A name that is no longer attached is dropped rather than sent.
        requests.clear(); chat.chooseUpload("gone.m4a")
        chat.send("")
        assertEquals(setOf("sessionId", "task"), requests.single().jsonObject.keys)
    }

    @Test fun `redo goes signed on its own channel, then the chat is read again`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        val sent = mutableListOf<Pair<String, JsonElement>>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceRedo = { c, r -> sent += c to r; JsonNull })
        chat.reload()
        val before = caller.channels().count { it == Channels.SESSION_GET }
        chat.redoVoice(VoiceRedo.redo(false, "s", "m", 1, VoiceRedo.Voice.Keep, "Fixed"))
        assertEquals(Channels.CHAT_NARRATE_REDO, sent.single().first)
        assertEquals("Fixed", sent.single().second.jsonObject["text"]!!.jsonPrimitive.content)
        assertEquals(before + 1, caller.channels().count { it == Channels.SESSION_GET })
        val unsigned = ChatController("s", caller, backgroundScope, { online })
        unsigned.reload()
        assertTrue(runCatching { unsigned.redoVoice(VoiceRedo.version(false, "s", "m", 0, 1)) }.exceptionOrNull()?.message.orEmpty().contains("authorize"))
        val away = ChatController("s", caller, backgroundScope, { online.copy(conn = RelayState.OFFLINE) }, voiceRedo = { _, _ -> error("must not send") })
        away.reload()
        assertTrue(runCatching { away.redoVoice(VoiceRedo.version(false, "s", "m", 0, 1)) }.isFailure)
    }

    @Test fun `a voice over fix goes signed on its own channel, then the chat is read again`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session("voiceover") else JsonNull }
        val sent = mutableListOf<Pair<String, JsonElement>>()
        val chat = ChatController("s", caller, backgroundScope, { online }, voiceRedo = { c, r -> sent += c to r; JsonNull })
        chat.reload()
        val before = caller.channels().count { it == Channels.SESSION_GET }
        chat.redoVoice(VoiceFit.fit("s", "m", "trim", listOf(1)))
        assertEquals(Channels.CHAT_VOICE_OVER_FIT, sent.single().first)
        assertEquals("trim", sent.single().second.jsonObject["fix"]!!.jsonPrimitive.content)
        assertEquals(before + 1, caller.channels().count { it == Channels.SESSION_GET })
        // Not while this phone cannot sign, and not while the computer is out of reach.
        val unsigned = ChatController("s", caller, backgroundScope, { online })
        unsigned.reload()
        assertTrue(runCatching { unsigned.redoVoice(VoiceFit.fit("s", "m", "over")) }.exceptionOrNull()?.message.orEmpty().contains("authorize"))
        val away = ChatController("s", caller, backgroundScope, { online.copy(conn = RelayState.OFFLINE) }, voiceRedo = { _, _ -> error("must not send") })
        away.reload()
        assertTrue(runCatching { away.redoVoice(VoiceFit.fit("s", "m", "speed")) }.isFailure)
    }

    @Test fun `a saved configuration is applied by the computer on the plain channel`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) session() else JsonNull }
        val chat = ChatController("s", caller, backgroundScope, { online })
        chat.reload()
        chat.applyConfiguration("podcast")
        val apply = caller.calls.single { it.channel == Channels.MEDIA_CONFIGURATIONS_APPLY }
        assertEquals(listOf("s", "podcast"), apply.args.map { it.jsonPrimitive.content })
        assertFalse(caller.channels().contains(Channels.SESSION_SET_OPTIONS))
        val agent = ChatController("s", FakeCaller { buildJsonObject { put("id", "s") } }, backgroundScope, { online })
        agent.reload()
        assertTrue(runCatching { agent.applyConfiguration("x") }.isFailure)
    }

    @Test fun `a video chat saves model and shape and remembers its panel as left`() = runTest {
        val caller = FakeCaller { if (it.channel == Channels.SESSION_GET) buildJsonObject { put("id", "s"); put("chatType", "video"); put("configurationsOpen", false) } else JsonNull }
        val chat = ChatController("s", caller, backgroundScope, { online })
        chat.reload()
        assertEquals(false, ChatController.project(chat.state.value, online).configurationsOpen)
        chat.setVideoParams(ImageChatParams("image/x/wan", 576.0, 1024.0))
        val opts = caller.calls.last { it.channel == Channels.SESSION_SET_OPTIONS }.args[1].jsonObject
        assertEquals(setOf("chatType", "imageParams"), opts.keys)
        assertEquals(setOf("modelId", "width", "height"), opts["imageParams"]!!.jsonObject.keys)
        chat.setConfigurationsOpen(true)
        assertEquals(true, caller.calls.last { it.channel == Channels.SESSION_SET_OPTIONS }.args[1].jsonObject["configurationsOpen"]!!.jsonPrimitive.boolean)
    }
}
