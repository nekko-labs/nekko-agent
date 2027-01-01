package com.nekko.android

import com.nekko.android.data.ModelPick
import com.nekko.android.data.NewChatSpec
import com.nekko.android.data.Outbox
import com.nekko.android.data.OutboxItem
import com.nekko.protocol.Channels
import com.nekko.protocol.Draft
import com.nekko.protocol.DraftStore
import com.nekko.protocol.NewChatStart
import com.nekko.protocol.OfflineFiles
import com.nekko.protocol.PcSettings
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.Session
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** New chat's Advanced settings from the draft to the started chat, waiting included (#5724). The iPhone's NewChatSettingsTests. */
@OptIn(ExperimentalCoroutinesApi::class)
class NewChatSettingsTest {
    private class Files : OfflineFiles {
        val map = HashMap<String, JsonElement>()
        override fun load(computerId: String, name: String) = map["$computerId/$name"]
        override fun save(computerId: String, name: String, value: JsonElement) { map["$computerId/$name"] = value }
        override fun remove(computerId: String) { map.keys.removeAll { it.startsWith("$computerId/") } }
    }

    /** A computer whose gate wants a signature for the guarded settings and folders, as `PHONE_GUARDED_OPTION_KEYS` does. */
    private class GuardedComputer {
        val chats = HashMap<String, MutableMap<String, JsonElement>>()
        val sent = ArrayList<Pair<String, String>>()
        val ids = HashMap<String, MutableList<String>>()
        val signed = ArrayList<String>()
        var created = 0

        fun answer(channel: String, args: List<JsonElement>, proof: Boolean): JsonElement {
            fun id() = args[0].jsonPrimitive.content
            fun session(id: String) = JsonObject(chats[id].orEmpty() + ("id" to JsonPrimitive(id)) + ("clientMessageIds" to JsonArray(ids[id].orEmpty().map(::JsonPrimitive))))
            return when (channel) {
                Channels.SESSION_CREATE -> { created++; chats["made-$created"] = mutableMapOf("executionMode" to JsonPrimitive("worktree")); session("made-$created") }
                Channels.SESSION_GET -> session(id())
                Channels.SESSION_SET_OPTIONS, Channels.SESSION_SET_SUPPORTING_WORKSPACES -> {
                    val patch = if (channel == Channels.SESSION_SET_OPTIONS) args[1].jsonObject else buildJsonObject { put("supportingWorkspaceIds", args[1]) }
                    if ((NewChatStart.needsConfirming(patch) || "supportingWorkspaceIds" in patch) && !proof) {
                        throw RelayException("Not allowed from a paired phone (proof-required): $channel", PhoneRefusal("proof-required", channel))
                    }
                    val chat = chats.getOrPut(id()) { mutableMapOf() }
                    chat += patch
                    patch["gitIsolation"]?.let { chat["executionMode"] = JsonPrimitive(if (it.jsonPrimitive.boolean) "worktree" else "unified") }
                    JsonNull
                }
                Channels.CHAT_SEND -> args[0].jsonObject.let { o ->
                    val id = o["sessionId"]!!.jsonPrimitive.content
                    ids.getOrPut(id) { mutableListOf() } += o["clientMessageId"]!!.jsonPrimitive.content
                    sent += id to o.toString()
                    JsonNull
                }
                else -> JsonNull
            }
        }

        val caller = FakeCaller { answer(it.channel, it.args, proof = false) }
        val sign: suspend (String, List<JsonElement>) -> JsonElement = { channel, args -> signed += channel; answer(channel, args, proof = true) }
    }

    private val chosen: Map<String, JsonElement> = mapOf(
        "gitIsolation" to JsonPrimitive(false), "memory" to JsonPrimitive("off"), "readOtherChats" to JsonPrimitive(false),
        "savedPromptIds" to JsonArray(listOf(JsonPrimitive("p1"))), "toolApproach" to JsonPrimitive("list"),
    )
    private val spec = NewChatSpec("p", "m", "app", mode = "ask", supportingWorkspaceIds = listOf("docs"), options = chosen)

    private fun TestScope.drafts(files: OfflineFiles) = DraftStore(files, backgroundScope, debounceMs = 0).apply { load("c1") }

    private fun TestScope.outbox(pc: GuardedComputer?, files: OfflineFiles, drafts: DraftStore): Outbox {
        var n = 0
        return Outbox(
            files, drafts, caller = { pc?.caller }, defaults = { RemoteDefaults("p", "m") }, scope = backgroundScope,
            newId = { "id-${++n}" }, now = { 7L }, pollMs = 10, confirmTimeoutMs = 100, modelEffort = { _, _: ModelPick -> null },
        ).apply { sign = pc?.sign; load("c1") }
    }

    @Test fun `the draft keeps its settings through a restart and a return from the outbox`() = runTest {
        val files = Files()
        val d = drafts(files)
        d.set(DraftStore.NEW_CHAT, Draft(options = chosen))
        d.flush()
        assertEquals("settings alone are worth keeping", chosen, drafts(files).draft(DraftStore.NEW_CHAT).options)
        d.clear(DraftStore.NEW_CHAT)
        outbox(null, files, d).add(null, "Look at both", newChat = spec)
        val again = outbox(null, files, d)
        assertEquals("a waiting chat is on disk with its settings", spec, again.state.value.items.single().newChat)
        assertEquals(DraftStore.NEW_CHAT, again.takeBack("id-1"))
        val back = d.draft(DraftStore.NEW_CHAT)
        assertEquals(chosen, back.options)
        assertEquals(listOf("docs"), back.supportingWorkspaceIds)
        assertEquals("app", back.workspaceId)
    }

    @Test fun `a waiting chat starts with every setting, signed`() = runTest {
        val pc = GuardedComputer()
        val files = Files()
        val o = outbox(pc, files, drafts(files))
        o.add(null, "Look at both", newChat = spec)
        o.flush()
        assertTrue(o.state.value.items.isEmpty())
        val chat = Session.from(JsonObject(pc.chats.getValue("made-1") + ("id" to JsonPrimitive("made-1"))))!!
        assertEquals("unified", chat.executionMode)
        assertEquals(JsonPrimitive("off"), chat.runOptions["memory"])
        assertEquals(false, chat.readOtherChats)
        assertEquals(listOf("p1"), chat.savedPromptIds)
        assertEquals(PcSettings.ChatMode.ASK, chat.mode)
        assertEquals(listOf("docs"), chat.supportingWorkspaceIds)
        assertEquals("one signature for the settings, one for the folders", listOf(Channels.SESSION_SET_OPTIONS, Channels.SESSION_SET_SUPPORTING_WORKSPACES), pc.signed)
        assertEquals(1, pc.sent.size)
    }

    @Test fun `a prompt never goes out without its settings, and holds back only its own chat`() = runTest {
        val pc = GuardedComputer()
        pc.chats["other"] = mutableMapOf()
        val files = Files()
        val o = outbox(pc, files, drafts(files))
        var asked = 0
        var allow = false
        var here = false
        o.sign = { channel, args ->
            asked++
            // What the phone's key throws when the fingerprint is cancelled.
            if (!allow) throw RelayException("Not confirmed, so nothing changed on your computer.")
            pc.sign(channel, args)
        }
        o.canAsk = { here }
        val item = o.add(null, "private", newChat = spec)
        o.add("other", "unrelated")
        o.flush()
        assertEquals("nobody is there to ask", 0, asked)
        assertEquals("no chat is made until its settings can be confirmed", 0, pc.created)
        assertEquals("the other chat's prompt went", listOf("other"), pc.sent.map { it.first })
        assertEquals(Outbox.NEEDS_CONFIRMING, o.state.value.items.single().lastError)
        assertEquals(setOf(item.id), o.state.value.unconfirmed)

        // In front of the app: asked once, and a no is not asked again until Send now.
        here = true
        o.flush()
        o.flush()
        assertEquals(1, asked)
        assertEquals(1, pc.sent.size)
        assertEquals("its chat has none of the settings yet: Edit goes back to New chat", DraftStore.NEW_CHAT, o.state.value.items.single().draftKey)
        assertEquals(chosen, o.state.value.items.single().asDraft().options)
        o.add("made-1", "and then this")
        o.flush()
        assertEquals("a later prompt waits behind it", 2, o.state.value.items.size)

        allow = true
        o.flush(asking = true)
        assertTrue(o.state.value.items.isEmpty())
        assertTrue(o.state.value.unconfirmed.isEmpty())
        assertEquals(listOf("other", "made-1", "made-1"), pc.sent.map { it.first })
        assertEquals(1, pc.created)
    }

    @Test fun `an already delivered prompt asks for nothing`() = runTest {
        val pc = GuardedComputer()
        pc.chats["made-1"] = mutableMapOf()
        pc.ids["made-1"] = mutableListOf("cm-x")
        val files = Files()
        files.save("c1", Outbox.FILE, buildJsonObject {
            put("v", Outbox.VERSION)
            put("items", JsonArray(listOf(OutboxItem("cm-x", "new-cm-x", "made-1", "once", newChat = spec, createdAt = 1).json())))
        })
        val o = outbox(pc, files, drafts(files))
        assertEquals(1, o.state.value.items.size)
        o.flush()
        assertTrue(o.state.value.items.isEmpty())
        assertTrue(pc.signed.isEmpty())
        assertTrue(pc.sent.isEmpty())
    }

    @Test fun `settings that need no signature go with the model`() = runTest {
        val pc = GuardedComputer()
        val files = Files()
        val o = outbox(pc, files, drafts(files))
        o.sign = null
        o.add(null, "go", newChat = NewChatSpec("p", "m", options = mapOf("toolApproach" to JsonPrimitive("list"))))
        o.flush()
        assertTrue(o.state.value.items.isEmpty())
        val patch = pc.caller.calls.single { it.channel == Channels.SESSION_SET_OPTIONS }.args[1]
        assertEquals("""{"toolApproach":"list","providerId":"p","modelId":"m"}""", patch.toString())
        assertNull(pc.chats.getValue("made-1")["memory"])
    }
}
