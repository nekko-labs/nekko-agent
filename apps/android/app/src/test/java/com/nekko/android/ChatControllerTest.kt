package com.nekko.android

import com.nekko.android.chat.ChatController
import com.nekko.android.chat.ChatEnv
import com.nekko.android.chat.TURN_TIMEOUT_MS
import com.nekko.protocol.AUTO_MODEL_ID
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Approval
import com.nekko.protocol.AskAnswer
import com.nekko.protocol.AskOption
import com.nekko.protocol.AskQuestion
import com.nekko.protocol.AskRequest
import com.nekko.protocol.Block
import com.nekko.protocol.Channels
import com.nekko.protocol.DenyReason
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.RelayException
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayState
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.Severity
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.ToolCall
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ChatControllerTest {
    private val sid = "s1"
    private val online = ChatEnv(RelayState.ONLINE, null, RemoteDefaults("openai", "gpt-x"), "Mac")

    private fun session(
        messages: List<JsonObject> = emptyList(),
        queue: List<String> = emptyList(),
        providerId: String? = null,
        modelId: String? = null,
    ): JsonObject = buildJsonObject {
        put("id", sid)
        put("title", "**Fix** the build")
        providerId?.let { put("providerId", it) }
        modelId?.let { put("modelId", it) }
        put("messages", JsonArray(messages))
        put("queue", buildJsonArray { queue.forEach { add(JsonPrimitive(it)) } })
        put("updatedAt", 1)
    }

    private fun msg(id: String, role: String, content: String) = buildJsonObject {
        put("id", id); put("role", role); put("content", content)
    }

    private fun TestScope.controller(caller: FakeCaller, env: ChatEnv = online) =
        ChatController(sid, caller, backgroundScope, { env }, now = { 42L }, newId = { "m1" })

    @Test
    fun `pages keep the prefix on refresh and reject a changed boundary`() = runTest {
        var newest = "b"
        val caller = object : FakeCaller({ c ->
            if (c.channel != Channels.SESSION_PAGE) JsonNull else {
                val older = c.args.size > 1
                val id = if (older) "a" else newest
                JsonObject(session(listOf(msg(id, "user", id))) + ("omittedMessages" to JsonPrimitive(if (older) 0 else 1)))
            }
        }) { override val sessionPages = true }
        val chat = controller(caller)
        chat.reload()
        chat.loadEarlier()
        chat.reload()
        assertEquals(listOf("a", "b"), chat.state.value.session!!.messages.map { it.id })
        newest = "replacement"
        chat.reload()
        assertEquals(listOf("replacement"), chat.state.value.session!!.messages.map { it.id })
        assertTrue(caller.calls.none { it.channel == Channels.SESSION_GET })
    }

    @Test
    fun `one load reads on until there are several prompts, and keeps what arrived when a read fails`() = runTest {
        // Every tenth message is a prompt, the rest tool steps; the computer sends 20 a page.
        var broken = false
        fun page(before: Int): JsonObject {
            val start = maxOf(0, before - 20)
            return JsonObject(session((start until before).map { msg("$it", if (it % 10 == 0) "user" else "tool", "") }) + ("omittedMessages" to JsonPrimitive(start)))
        }
        val caller = object : FakeCaller({ c ->
            val before = c.args.getOrNull(1)?.jsonPrimitive?.content?.toInt()
            when {
                c.channel != Channels.SESSION_PAGE -> JsonNull
                broken && before == 100 -> error("busy")
                else -> page(before ?: 200)
            }
        }) { override val sessionPages = true }
        val chat = controller(caller)
        chat.reload()
        chat.loadEarlier()
        assertEquals((120 until 200).map { "$it" }, chat.state.value.session!!.messages.map { it.id })
        broken = true
        chat.loadEarlier()
        assertEquals(100, chat.state.value.session!!.omittedMessages)
        assertTrue(chat.state.value.earlierFailed)
        assertFalse(chat.state.value.loadingEarlier)
    }

    private val approval = Approval(ToolCall("call-1", "bash", buildJsonObject { put("command", "rm -rf build") }), "deletes files", Severity.HIGH)
    private val question = AskRequest(
        "ask-1",
        listOf(AskQuestion("q1", "Scope", "Which?", listOf(AskOption("A", null), AskOption("B", "bee")), multiSelect = false)),
        0,
    )

    @Test
    fun modelSwitchesUseEffortPublishedByTheExactTarget() = runTest {
        val model = "claude-opus-5-5"
        val models = ModelInfo.list(kotlinx.serialization.json.Json.parseToJsonElement("""
            [{"id":"$model","providerId":"a","effort":{"levels":[{"effort":"max"}]}},
             {"id":"$model","providerId":"b","effort":{"levels":[{"effort":"low"}],"default":"low"}}]
        """)).groupBy { it.providerId }
        val caller = FakeCaller { c ->
            if (c.channel == Channels.SESSION_GET) {
                JsonObject(session(providerId = "a", modelId = model) + ("effort" to JsonPrimitive("max")))
            } else JsonNull
        }
        val chat = controller(caller, online.copy(models = models))
        chat.reload()
        chat.setOptions(providerId = "b", modelId = model)
        chat.setOptions(providerId = "a", modelId = model)
        chat.setOptions(providerId = "missing", modelId = model)
        chat.setOptions(effort = Effort.LOW) // Not valid for the current account.
        chat.setOptions(effort = Effort.MAX)
        val patches = caller.calls.filter { it.channel == Channels.SESSION_SET_OPTIONS }.map { it.args[1].jsonObject }
        assertEquals(listOf(null, "max", null, "max"), patches.map { it["effort"]?.jsonPrimitive?.content })
    }

    @Test
    fun `send while idle adds the prompt optimistically and starts a long chat send`() = runTest {
        val turnEnd = CompletableDeferred<JsonElement>()
        val caller = FakeCaller { c -> if (c.channel == Channels.CHAT_SEND) turnEnd.await() else JsonNull }
        val chat = controller(caller)

        chat.send("hello")
        runCurrent()

        val turn = chat.state.value.turn
        assertTrue(turn.running)
        val user = turn.blocks.single() as Block.User
        assertEquals("hello", user.text)
        assertEquals("pending-42", user.id)

        val send = caller.calls.single()
        assertEquals(Channels.CHAT_SEND, send.channel)
        assertEquals(TURN_TIMEOUT_MS, send.timeoutMs)
        val opts = send.args.single().jsonObject
        assertEquals(sid, opts["sessionId"]!!.jsonPrimitive.content)
        assertEquals("openai", opts["providerId"]!!.jsonPrimitive.content)
        assertEquals("gpt-x", opts["modelId"]!!.jsonPrimitive.content)
        assertEquals("hello", opts["text"]!!.jsonPrimitive.content)
        // send() returned without waiting for the turn to end.
        assertFalse(turnEnd.isCompleted)
    }

    @Test
    fun `a skill turn sends the skill and shows it as the computer will save it`() = runTest {
        val turnEnd = CompletableDeferred<JsonElement>()
        val caller = FakeCaller { c -> if (c.channel == Channels.CHAT_SEND) turnEnd.await() else JsonNull }
        val chat = controller(caller)

        chat.send("this file", SkillSummary("review", "", "", "builtin"))
        runCurrent()

        assertEquals("/review this file", (chat.state.value.turn.blocks.single() as Block.User).text)
        val opts = caller.calls.single().args.single().jsonObject
        assertEquals("this file", opts["text"]!!.jsonPrimitive.content)
        assertEquals("review", opts["skill"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        assertEquals("this file", opts["skill"]!!.jsonObject["input"]!!.jsonPrimitive.content)
    }

    @Test
    fun `photos go with the prompt and the bubble shows them`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == Channels.CHAT_SEND) CompletableDeferred<JsonElement>().await() else JsonNull }
        val chat = controller(caller)
        val img = "data:image/jpeg;base64,AAAA"

        chat.send("what is this", images = listOf(img, img))
        runCurrent()

        assertEquals(listOf(img, img), (chat.state.value.turn.blocks.single() as Block.User).thumbs)
        val opts = caller.calls.single().args.single().jsonObject
        assertEquals(listOf(img, img), opts["images"]!!.jsonArray.map { it.jsonPrimitive.content })

        chat.send("", images = listOf(img))
        assertEquals("""{"text":"","images":["$img"],"clientMessageId":"m1"}""", caller.calls.last().args[1].toString())
    }

    @Test
    fun `a skill sent while running is queued as a skill`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == Channels.CHAT_SEND) CompletableDeferred<JsonElement>().await() else JsonNull }
        val chat = controller(caller)
        chat.send("first")
        runCurrent()
        chat.send("", SkillSummary("plan", "", "", "builtin"))

        val q = caller.calls.last()
        assertEquals(Channels.CHAT_QUEUE, q.channel)
        assertEquals("""{"text":"","skill":{"name":"plan","input":""},"clientMessageId":"m1"}""", q.args[1].toString())
    }

    @Test
    fun `reload reads the computer's skills and keeps them when a later read fails`() = runTest {
        var fail = false
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> session()
                Channels.SKILLS_RUNNABLE -> if (fail) throw RelayException("unknown channel") else buildJsonArray {
                    add(buildJsonObject { put("name", "review"); put("description", "Review"); put("category", "Code quality"); put("source", "builtin") })
                }
                else -> JsonNull
            }
        }
        val chat = controller(caller)
        chat.reload()
        runCurrent()
        assertEquals(listOf("review"), ChatController.project(chat.state.value, online).skills.map { it.name })

        fail = true
        chat.reload()
        runCurrent()
        assertEquals(listOf("review"), chat.state.value.skills.map { it.name })
    }

    @Test
    fun `a re-read does not read the runnable skills again, a reconnect and an earlier failure do`() = runTest {
        var fail = true
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> session()
                Channels.SKILLS_RUNNABLE -> if (fail) throw RelayException("unknown channel") else buildJsonArray {
                    add(buildJsonObject { put("name", "review"); put("description", "Review"); put("category", "Code quality"); put("source", "builtin") })
                }
                else -> JsonNull
            }
        }
        val skillReads = { caller.calls.count { it.channel == Channels.SKILLS_RUNNABLE } }
        val chat = controller(caller)
        // The first read fails: the next re-read tries again.
        chat.reload(); runCurrent()
        chat.reload(); runCurrent()
        assertEquals(2, skillReads())
        fail = false
        chat.reload(); runCurrent()
        assertEquals(3, skillReads())
        assertEquals(listOf("review"), chat.state.value.skills.map { it.name })
        // Read once: a turn ending, an answered card or a setting change re-read the chat, not the skills.
        repeat(4) { chat.reload(); runCurrent() }
        assertEquals(3, skillReads())
        assertEquals(7, caller.calls.count { it.channel == Channels.SESSION_GET })
        // The connection came back: read them again.
        chat.reload(refreshSkills = true); runCurrent()
        assertEquals(4, skillReads())
    }

    @Test
    fun `one open and four re-reads read the skills once, where reading them every time read them five times`() = runTest {
        suspend fun reads(refreshEvery: Boolean): Int {
            val caller = FakeCaller { c -> if (c.channel == Channels.SESSION_GET) session() else if (c.channel == Channels.SKILLS_RUNNABLE) buildJsonArray { } else JsonNull }
            val chat = controller(caller)
            repeat(5) { chat.reload(refreshSkills = refreshEvery); runCurrent() }
            return caller.calls.count { it.channel == Channels.SKILLS_RUNNABLE }
        }
        assertEquals(5, reads(refreshEvery = true))
        assertEquals(1, reads(refreshEvery = false))
    }

    @Test
    fun `the session's own model wins over defaults, but never the auto sentinel`() {
        val s = com.nekko.protocol.Session.from(session(providerId = "local", modelId = "qwen-7b"))
        assertEquals("local" to "qwen-7b", ChatController.resolveModel(s, online.defaults))
        val auto = com.nekko.protocol.Session.from(session(providerId = "local", modelId = AUTO_MODEL_ID))
        assertEquals("local" to "gpt-x", ChatController.resolveModel(auto, online.defaults))
    }

    @Test
    fun `send while running queues the prompt and shows the queue`() = runTest {
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.CHAT_SEND -> CompletableDeferred<JsonElement>().await()
                Channels.CHAT_QUEUE -> session(queue = listOf("next one"))
                else -> JsonNull
            }
        }
        val chat = controller(caller)
        chat.send("first")
        runCurrent()
        chat.send("next one")

        val q = caller.calls.last()
        assertEquals(Channels.CHAT_QUEUE, q.channel)
        assertEquals(listOf(JsonPrimitive(sid), buildJsonObject { put("text", "next one"); put("clientMessageId", "m1") }), q.args)
        assertEquals(listOf("next one"), ChatController.project(chat.state.value, online).queued)
        assertEquals(1, caller.channels().count { it == Channels.CHAT_SEND })
    }

    @Test
    fun `send without any model throws and sends nothing`() = runTest {
        val caller = FakeCaller()
        val chat = controller(caller, online.copy(defaults = RemoteDefaults()))
        try {
            chat.send("hi")
            fail("expected an error")
        } catch (e: IllegalStateException) {
            assertEquals("Choose a default model on your computer first.", e.message)
        }
        assertTrue(caller.calls.isEmpty())
        assertFalse(chat.state.value.turn.running)
    }

    @Test
    fun `a failed chat send ends the turn with the error`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == Channels.CHAT_SEND) throw RelayException("connection lost") else JsonNull }
        val chat = controller(caller)
        chat.send("hello")
        runCurrent()
        assertFalse(chat.state.value.turn.running)
        assertEquals("connection lost", ChatController.project(chat.state.value, online).error)
    }

    @Test
    fun `events fold into the live turn and done asks for a reload`() = runTest {
        val chat = controller(FakeCaller())
        assertFalse(chat.onEvent(AgentEvent.Text("other", "nope")))
        assertFalse(chat.onEvent(AgentEvent.Text(sid, "Hel")))
        assertFalse(chat.onEvent(AgentEvent.Text(sid, "lo")))
        val reply = chat.state.value.turn.blocks.single() as Block.Assistant
        assertEquals("Hello", reply.text)
        assertTrue(reply.streaming)
        assertFalse(chat.onEvent(AgentEvent.ApprovalRequired(sid, approval)))
        assertEquals(approval, chat.state.value.turn.approval)
        assertTrue(chat.onEvent(AgentEvent.Done(sid, null)))
        assertTrue(chat.onEvent(AgentEvent.Error(sid, "boom")))
        assertTrue(chat.onEvent(AgentEvent.SessionMeta(sid)))
    }

    @Test
    fun `reload picks up pending approvals and questions`() = runTest {
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> session(messages = listOf(msg("u1", "user", "hi"), msg("a1", "assistant", "hey")))
                Channels.CHAT_PENDING -> buildJsonObject {
                    put(sid, buildJsonObject {
                        put("question", buildJsonObject {
                            put("callId", "ask-1"); put("askedAt", 0)
                            put("questions", buildJsonArray {
                                add(buildJsonObject {
                                    put("id", "q1"); put("header", "Scope"); put("question", "Which?")
                                    put("options", buildJsonArray { add(buildJsonObject { put("label", "A") }) })
                                })
                            })
                        })
                    })
                }
                else -> JsonNull
            }
        }
        val chat = controller(caller)
        chat.reload()
        val ui = ChatController.project(chat.state.value, online)
        assertTrue(ui.ready)
        assertEquals("Fix the build", ui.title)
        assertEquals("gpt-x · Mac", ui.subtitle)
        assertEquals(2, ui.blocks.size)
        assertTrue(ui.running)
        assertEquals("ask-1", ui.question?.callId)
        assertNull(ui.approval)
        assertNull(ui.blocked)
    }

    private val savedModes = com.nekko.protocol.SavedMode.list(kotlinx.serialization.json.Json.parseToJsonElement(
        """[{"id":"phils","name":"Phil's","icon":"bolt","options":{"executionMode":"worktree","mode":"yolo","offline":false,"incognito":false,"effort":"high"}},
            {"id":"night","name":"Night shift","icon":"cloud","options":{"executionMode":"worktree","mode":"guardrails","offline":false,"incognito":false}}]""",
    ))

    @Test
    fun `the mode line names the mode the chat was put in, and edited once a setting moves`() = runTest {
        var effort = "high"
        var mode = "phils"
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> buildJsonObject {
                    put("id", sid); put("title", "t"); put("messages", JsonArray(emptyList())); put("queue", JsonArray(emptyList()))
                    put("mode", "yolo"); put("effort", effort); put("savedModeId", mode)
                }
                else -> JsonNull
            }
        }
        val env = online.copy(savedModes = savedModes)
        val chat = controller(caller, env)
        chat.reload()
        assertEquals("Phil's", ChatController.project(chat.state.value, env).modeState?.name)
        effort = "max"
        chat.reload()
        val edited = ChatController.project(chat.state.value, env).modeState!!
        assertEquals("Phil's (edited)", edited.name)
        assertEquals(listOf("effort"), edited.changed)
        // A computer that sends no saved modes: no name, the line reads Custom.
        assertNull(ChatController.project(chat.state.value, online).modeState?.name)
    }

    @Test
    fun `changing the mode mid-reply shows on the line at once while the running reply is untouched`() = runTest {
        var mode = "phils"
        var guardrails = false
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> buildJsonObject {
                    put("id", sid); put("title", "t"); put("messages", JsonArray(listOf(msg("u1", "user", "go")))); put("queue", JsonArray(emptyList()))
                    put("activeRun", buildJsonObject { put("startedAt", 1) })
                    put("mode", if (guardrails) "guardrails" else "yolo"); put("effort", if (guardrails) "normal" else "high"); put("savedModeId", mode)
                }
                Channels.SAVED_MODES_APPLY -> { mode = "night"; guardrails = true; JsonNull }
                else -> JsonNull
            }
        }
        val env = online.copy(savedModes = savedModes)
        val chat = controller(caller, env)
        chat.reload()
        // The reply is streaming.
        chat.onEvent(AgentEvent.Text(sid, "Working on it"))
        val running = ChatController.project(chat.state.value, env)
        assertTrue(running.running)
        assertEquals("Phil's", running.modeState?.name)
        // The sheet applies the mode and the chat is read again: no abort, and the line shows the new mode now.
        caller.call(Channels.SAVED_MODES_APPLY, JsonPrimitive(sid), JsonPrimitive("night"))
        chat.reload()
        val after = ChatController.project(chat.state.value, env)
        assertEquals("Night shift", after.modeState?.name)
        assertTrue("the reply still runs", after.running)
        assertFalse("nothing stopped the reply", caller.calls.any { it.channel == Channels.CHAT_ABORT })
    }

    @Test
    fun `reload of a deleted chat says so`() = runTest {
        val chat = controller(FakeCaller { JsonNull })
        chat.reload()
        val ui = ChatController.project(chat.state.value, online)
        assertTrue(ui.ready)
        assertEquals("This chat was deleted on your computer.", ui.error)
    }

    @Test
    fun `approve clears the card and answers the host`() = runTest {
        val caller = FakeCaller()
        val chat = controller(caller)
        chat.onEvent(AgentEvent.ApprovalRequired(sid, approval))
        chat.approve(true)
        assertNull(chat.state.value.turn.approval)
        val c = caller.calls.single()
        assertEquals(Channels.TOOL_APPROVE, c.channel)
        assertEquals(listOf(JsonPrimitive(sid), JsonPrimitive("call-1"), JsonPrimitive(true)), c.args)

        // Nothing pending: nothing sent.
        chat.approve(false)
        assertEquals(1, caller.calls.size)
    }

    private val mcpApproval = Approval(
        ToolCall("call-9", "mcp__github__create_issue", buildJsonObject { put("title", "Bug") }),
        "this chat read web content",
        Severity.HIGH,
    )

    /** Guarded calls as the view model sends them, recorded with the step-up they carried. */
    private class Guarded(val fail: Exception? = null) {
        val calls = mutableListOf<Triple<String, List<JsonElement>, com.nekko.protocol.StepUpProof?>>()
        val call: suspend (String, List<JsonElement>, com.nekko.protocol.StepUpProof?) -> JsonElement = { channel, args, stepUp ->
            calls += Triple(channel, args, stepUp)
            fail?.let { throw it }
            JsonNull
        }
    }

    private fun TestScope.guardedController(caller: FakeCaller, guarded: Guarded) =
        ChatController(sid, caller, backgroundScope, { online }, now = { 42L }, newId = { "m1" }, guarded = guarded.call)

    @Test
    fun `only MCP tools offer always allow`() {
        assertTrue(ChatController.offersToolScope("mcp__github__create_issue"))
        assertFalse(ChatController.offersToolScope("bash"))
        assertFalse(ChatController.offersToolScope("web_fetch"))
        assertFalse(ChatController.offersToolScope("xmcp__a__b"))
    }

    @Test
    fun `names an MCP tool as the desktop does`() {
        assertEquals("Post message (Slack)", ChatController.mcpToolLabel("mcp__slack__post_message"))
        assertEquals("Create Issue (Github)", ChatController.mcpToolLabel("mcp__github__createIssue"))
        assertEquals("Bash", ChatController.mcpToolLabel("bash"))
    }

    @Test
    fun `the chat shows what it no longer asks about`() = runTest {
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> buildJsonObject {
                    put("id", sid); put("title", "t"); put("messages", JsonArray(emptyList())); put("updatedAt", 1)
                    put("allowedMcpTools", buildJsonArray { add(JsonPrimitive("mcp__slack__post_message")) })
                    put("knownRecipients", buildJsonArray { add(JsonPrimitive("general")); add(JsonPrimitive("ann@example.com")) })
                }
                else -> JsonNull
            }
        }
        val chat = guardedController(caller, Guarded())
        chat.reload()
        val ui = ChatController.project(chat.state.value, online)
        assertEquals(listOf("mcp__slack__post_message"), ui.allowedMcpTools)
        assertEquals(listOf("general", "ann@example.com"), ui.knownRecipients)
    }

    @Test
    fun `always allow saves the merged list through the guarded call, then approves`() = runTest {
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.SESSION_GET -> buildJsonObject {
                    put("id", sid); put("title", "t"); put("messages", JsonArray(emptyList())); put("updatedAt", 1)
                    put("allowedMcpTools", buildJsonArray { add(JsonPrimitive("mcp__slack__post")); add(JsonPrimitive("mcp__github__create_issue")) })
                }
                else -> JsonNull
            }
        }
        val guarded = Guarded()
        val chat = guardedController(caller, guarded)
        chat.reload()
        caller.calls.clear()
        chat.onEvent(AgentEvent.ApprovalRequired(sid, mcpApproval))
        chat.alwaysAllowTool()

        val (channel, args, stepUp) = guarded.calls.single()
        assertEquals(Channels.SESSION_SET_OPTIONS, channel)
        assertEquals(JsonPrimitive(sid), args[0])
        // What the chat already allowed, plus this tool, once.
        assertEquals(
            listOf("mcp__slack__post", "mcp__github__create_issue"),
            args[1].jsonObject["allowedMcpTools"]!!.jsonArray.map { it.jsonPrimitive.content },
        )
        assertEquals(setOf("allowedMcpTools"), args[1].jsonObject.keys)
        assertNull(stepUp)
        // Never the plain path, never YOLO; then the call is released.
        val c = caller.calls.single()
        assertEquals(Channels.TOOL_APPROVE, c.channel)
        assertEquals(listOf(JsonPrimitive(sid), JsonPrimitive("call-9"), JsonPrimitive(true)), c.args)
        assertNull(chat.state.value.turn.approval)
    }

    @Test
    fun `always allow on a chat with none adds just this tool and carries the step-up`() = runTest {
        val caller = FakeCaller()
        val guarded = Guarded()
        val chat = guardedController(caller, guarded)
        chat.onEvent(AgentEvent.ApprovalRequired(sid, mcpApproval))
        val proof = com.nekko.protocol.StepUpProof.Totp("123456")
        chat.alwaysAllowTool(proof)
        assertEquals(listOf("mcp__github__create_issue"), guarded.calls.single().second[1].jsonObject["allowedMcpTools"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(proof, guarded.calls.single().third)
        assertEquals(listOf(Channels.TOOL_APPROVE), caller.channels())
    }

    @Test
    fun `a refused save approves nothing and keeps the card`() = runTest {
        val caller = FakeCaller()
        val guarded = Guarded(fail = RelayException("Confirm with your security key or a code.", PhoneRefusal("step-up-required", "session:setOptions")))
        val chat = guardedController(caller, guarded)
        chat.onEvent(AgentEvent.ApprovalRequired(sid, mcpApproval))
        try {
            chat.alwaysAllowTool()
            fail("expected the refusal")
        } catch (e: RelayException) {
            assertEquals("step-up-required", e.refusal?.code)
        }
        assertTrue(caller.calls.isEmpty())
        assertEquals(mcpApproval, chat.state.value.turn.approval)
    }

    @Test
    fun `always allow is refused for a tool that is not MCP`() = runTest {
        val caller = FakeCaller()
        val guarded = Guarded()
        val chat = guardedController(caller, guarded)
        chat.onEvent(AgentEvent.ApprovalRequired(sid, approval))
        try {
            chat.alwaysAllowTool()
            fail("expected a refusal")
        } catch (_: IllegalArgumentException) {
        }
        assertTrue(guarded.calls.isEmpty())
        assertTrue(caller.calls.isEmpty())
        assertEquals(approval, chat.state.value.turn.approval)
    }

    @Test
    fun `answer sends the answers as a JSON array`() = runTest {
        val caller = FakeCaller()
        val chat = controller(caller)
        chat.onEvent(AgentEvent.Question(sid, question))
        chat.answer(listOf(AskAnswer("q1", listOf("B"), "and also C")))
        assertNull(chat.state.value.turn.question)
        val c = caller.calls.single()
        assertEquals(Channels.CHAT_ANSWER, c.channel)
        assertEquals(JsonPrimitive(sid), c.args[0])
        assertEquals(JsonPrimitive("ask-1"), c.args[1])
        val a = c.args[2].jsonArray.single().jsonObject
        assertEquals("q1", a["questionId"]!!.jsonPrimitive.content)
        assertEquals(listOf("B"), a["labels"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("and also C", a["note"]!!.jsonPrimitive.content)
    }

    @Test
    fun `stop aborts the session`() = runTest {
        val caller = FakeCaller()
        val chat = controller(caller)
        chat.stop()
        runCurrent()
        assertEquals(Channels.CHAT_ABORT, caller.calls.single().channel)
        assertEquals(listOf(JsonPrimitive(sid)), caller.calls.single().args)
    }

    @Test
    fun `offers a subagent only while the computer can say delegation will run`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == Channels.SESSION_GET) session(listOf(msg("a", "assistant", "Done"))) else JsonNull }
        val chat = controller(caller)
        chat.reload()
        runCurrent()
        val st = chat.state.value
        assertTrue(ChatController.project(st, online).offersSubagent)
        assertFalse(ChatController.project(st, online.copy(strategy = "solo")).offersSubagent)
        assertFalse("blocked", ChatController.project(st, online.copy(conn = RelayState.OFFLINE)).offersSubagent)
        assertFalse("waits in the outbox", ChatController.project(st, online.copy(conn = RelayState.OFFLINE, canQueue = true)).offersSubagent)
    }

    @Test
    fun `blocked messages follow the connection`() = runTest {
        val st = controller(FakeCaller()).state.value
        fun blocked(env: ChatEnv) = ChatController.project(st, env).blocked
        assertNull(blocked(online))
        assertEquals("This phone is no longer paired.", blocked(online.copy(conn = RelayState.DENIED)))
        assertEquals("This phone is no longer paired.", blocked(online.copy(conn = RelayState.IDLE, denied = DenyReason.REVOKED)))
        assertEquals("Mac is offline.", blocked(online.copy(conn = RelayState.OFFLINE)))
        assertEquals("Mac is reconnecting.", blocked(online.copy(conn = RelayState.CONNECTING)))
        assertEquals(
            "No model chosen for this chat. Set a default model on your computer.",
            blocked(online.copy(defaults = RemoteDefaults())),
        )
    }

    @Test
    fun `usage reports a tokens per second rate`() = runTest {
        val chat = controller(FakeCaller())
        chat.onEvent(AgentEvent.Usage(sid, 200, 4000))
        assertEquals(50.0, ChatController.project(chat.state.value, online).rate!!, 0.001)
    }

    @Test
    fun `every prompt carries its clientMessageId, and an older computer gets it without`() = runTest {
        var old = true
        val caller = FakeCaller { c ->
            val opts = c.args.single().jsonObject
            if (c.channel == Channels.CHAT_SEND && old && opts["clientMessageId"] != null) {
                throw RelayException("Not allowed from a paired phone (option-denied): clientMessageId", PhoneRefusal("option-denied", "clientMessageId"))
            }
            CompletableDeferred<JsonElement>().await()
        }
        val chat = controller(caller)
        chat.send("hello")
        runCurrent()
        val (first, second) = caller.calls.filter { it.channel == Channels.CHAT_SEND }
        assertEquals("m1", first.args.single().jsonObject["clientMessageId"]!!.jsonPrimitive.content)
        assertNull("sent again without it", second.args.single().jsonObject["clientMessageId"])
        assertTrue(chat.state.value.turn.running)
    }

    @Test
    fun `a refusal that isn't about the id is not sent twice`() = runTest {
        val caller = FakeCaller { c ->
            if (c.channel == Channels.CHAT_SEND) throw RelayException("No such chat", fromComputer = true)
            JsonNull
        }
        val chat = controller(caller)
        chat.send("hello")
        runCurrent()
        assertEquals(1, caller.calls.count { it.channel == Channels.CHAT_SEND })
        assertEquals("No such chat", chat.state.value.turn.error)
    }
}
