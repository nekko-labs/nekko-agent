package com.nekko.android

import com.nekko.android.chat.ChatController
import com.nekko.android.chat.ChatEnv
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.BegunTurns
import com.nekko.protocol.Channels
import com.nekko.protocol.Effort
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.StoppedReply
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** A reply that stopped (#5593): the chat says why, Continue carries it on, and Edit message sends other words in its place. */
@OptIn(ExperimentalCoroutinesApi::class)
class StoppedReplyTest {
    private var env = ChatEnv(RelayState.ONLINE, null, RemoteDefaults("p", "m"), "Mac")
    private val begun = BegunTurns()
    private val back = mutableListOf<Pair<String, List<String>>>()

    private fun json(s: String): JsonElement = Json.parseToJsonElement(s)

    /** The computer: one stopped chat, whose options and transcript the calls change. */
    private var chat = json(
        """{"id":"s1","title":"T","providerId":"p","modelId":"m","messages":[
            {"id":"u0","role":"user","content":"Hi"},{"id":"a0","role":"assistant","content":"Hello"},
            {"id":"u1","role":"user","content":"Go","images":["data:image/jpeg;base64,small",""]},{"id":"a1","role":"assistant","content":"Half","interrupted":true}],
            "turnFailure":{"message":"Stopped","afterMessageId":"a1"}}""",
    ).jsonObject
    private var refuse: Pair<String, String>? = null

    private val caller = FakeCaller { c ->
        refuse?.let { (channel, why) -> if (c.channel == channel) throw RelayException(why, fromComputer = true) }
        when (c.channel) {
            Channels.SESSION_GET -> chat
            Channels.SESSION_PHOTO -> if (c.args[2] == JsonPrimitive(0)) JsonPrimitive("data:image/jpeg;base64,full") else JsonNull
            Channels.SESSION_SET_OPTIONS -> { chat = JsonObject(chat + c.args[1].jsonObject); JsonNull }
            Channels.SESSION_TRUNCATE -> {
                val kept = (chat["messages"] as kotlinx.serialization.json.JsonArray).takeWhile { it.jsonObject["id"] != c.args[1] }
                chat = JsonObject(chat + ("messages" to kotlinx.serialization.json.JsonArray(kept)))
                JsonNull
            }
            else -> JsonNull
        }
    }

    private fun TestScope.controller() = ChatController(
        "s1", caller, backgroundScope, { env }, now = { 42L }, newId = { "id-1" }, begun = begun,
        onEditRefused = { text, _, images -> back += text to images },
    )

    private fun ui(c: ChatController) = ChatController.project(c.state.value, env, begun = begun, now = 42L)

    @Test fun `a chat opened later says it was stopped and can go on`() = runTest {
        val c = controller()
        c.reload()
        val ui = ui(c)
        assertEquals(StoppedReply.Kind.PAUSED, ui.stopped?.kind)
        assertTrue(ui.canCarryOn)
        assertFalse(ui.optionsChanged)
        assertEquals("u1", ui.promptToEdit?.id)
        env = env.copy(conn = RelayState.OFFLINE)
        assertNotNull("still says why", ui(c).stopped)
        assertFalse(ui(c).canCarryOn)
    }

    @Test fun `the notice replaces the live error that says the same`() = runTest {
        val c = controller()
        c.reload()
        c.onEvent(AgentEvent.Error("s1", "Stopped"))
        assertNull(ui(c).error)
        c.onEvent(AgentEvent.Error("s1", "The model is not available"))
        assertEquals("The model is not available", ui(c).error)
    }

    @Test fun `a sub-agent's chat only shows why`() = runTest {
        chat = JsonObject(chat + ("parentSessionId" to JsonPrimitive("parent")))
        val c = controller()
        c.reload()
        assertNotNull(ui(c).stopped)
        assertFalse(ui(c).canCarryOn)
    }

    @Test fun `a failure offers no edit`() = runTest {
        chat = JsonObject(chat + ("turnFailure" to json("""{"message":"terminated","afterMessageId":"a1"}""")))
        val c = controller()
        c.reload()
        assertEquals(StoppedReply.Kind.FAILED, ui(c).stopped?.kind)
        assertNull(ui(c).promptToEdit)
    }

    @Test fun `continue resumes without a message`() = runTest {
        val c = controller()
        c.reload()
        c.resume()
        assertTrue(ui(c).running)
        assertNull("nothing to say while it runs", ui(c).stopped)
        runCurrent()
        val sent = caller.calls.single { it.channel == Channels.CHAT_SEND }.args[0].jsonObject
        assertEquals(json("""{"sessionId":"s1","providerId":"p","modelId":"m","text":"","resume":true}"""), sent)
    }

    @Test fun `a refused continue is said, and offline it is never kept for later`() = runTest {
        val c = controller()
        c.reload()
        refuse = Channels.CHAT_SEND to "No such model"
        c.resume()
        runCurrent()
        assertEquals("No such model", ui(c).error)
        assertNotNull(ui(c).stopped)
        env = env.copy(conn = RelayState.OFFLINE)
        val before = caller.calls.size
        try { c.resume(); fail() } catch (e: RelayException) { assertEquals(ChatController.RECONNECT_TO_CARRY_ON, e.message) }
        assertEquals(before, caller.calls.size)
    }

    @Test fun `a changed option makes it continue with changes, and changing it back undoes that`() = runTest {
        val c = controller()
        c.reload()
        c.setOptions(modelId = "m2")
        assertTrue(ui(c).optionsChanged)
        // Leaving the chat and coming back keeps it.
        val again = controller()
        again.reload()
        assertTrue(ui(again).optionsChanged)
        again.setOptions(modelId = "m")
        assertFalse(ui(again).optionsChanged)
    }

    @Test fun `edit cuts the chat at the prompt, then sends the new words with its photos`() = runTest {
        val c = controller()
        c.reload()
        c.editPrompt(ui(c).promptToEdit!!, "Go slower")
        runCurrent()
        val order = caller.calls.map { it.channel }.filter { it == Channels.SESSION_TRUNCATE || it == Channels.CHAT_SEND }
        assertEquals(listOf(Channels.SESSION_TRUNCATE, Channels.CHAT_SEND), order)
        assertEquals("""["s1","u1"]""", kotlinx.serialization.json.JsonArray(caller.calls.first { it.channel == Channels.SESSION_TRUNCATE }.args).toString())
        val sent = caller.calls.first { it.channel == Channels.CHAT_SEND }.args[0].jsonObject
        assertEquals(JsonPrimitive("Go slower"), sent["text"])
        assertEquals(json("""["data:image/jpeg;base64,full"]"""), sent["images"])
        assertNull(sent["resume"])
        assertTrue(back.isEmpty())
    }

    @Test fun `a refused cut changes nothing and sends nothing`() = runTest {
        val c = controller()
        c.reload()
        refuse = Channels.SESSION_TRUNCATE to "Not allowed from a paired phone (channel-denied): session:truncate"
        try { c.editPrompt(ui(c).promptToEdit!!, "Go slower"); fail() } catch (_: RelayException) {}
        runCurrent()
        assertTrue(caller.calls.none { it.channel == Channels.CHAT_SEND })
        assertEquals(4, c.state.value.session!!.messages.size)
        assertTrue("the words are still in the editor", back.isEmpty())
    }

    @Test fun `words refused after the cut go back to the message box`() = runTest {
        val c = controller()
        c.reload()
        refuse = Channels.CHAT_SEND to "No such model"
        c.editPrompt(ui(c).promptToEdit!!, "Go slower")
        runCurrent()
        assertEquals(listOf("Go slower" to listOf("data:image/jpeg;base64,full")), back)
    }

    @Test fun `edit needs a model before it cuts anything`() = runTest {
        chat = JsonObject(chat - "providerId" - "modelId")
        env = env.copy(defaults = RemoteDefaults())
        val c = controller()
        c.reload()
        try { c.editPrompt(ui(c).promptToEdit!!, "Go"); fail() } catch (_: IllegalStateException) {}
        assertTrue(caller.calls.none { it.channel == Channels.SESSION_TRUNCATE })
    }
}
