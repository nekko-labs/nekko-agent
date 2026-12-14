package com.nekko.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Mirrors apps/mobile/src/lib/transcript.test.ts. */
class TranscriptTest {
    @Test fun compactionKeepsEmptySummaryAndEventTime() {
        val message = ChatMessage.from(kotlinx.serialization.json.Json.parseToJsonElement(
            """{"id":"c","role":"assistant","createdAt":10,"compaction":{"completedAt":20,"summarized":7,"tokensBefore":900,"tokensAfter":120,"estimated":true}}"""
        ))!!
        assertEquals(Block.Compaction("c", "", 20L, 7L, 900L, 120L, true), Transcript.fromMessages(listOf(message)).single())
    }

    private fun call(id: String, name: String = "bash", vararg kv: Pair<String, String>) =
        ToolCall(id, name, JsonObject(kv.associate { it.first to JsonPrimitive(it.second) }))

    @Test fun `saved messages attach tool results to their calls`() {
        val blocks = Transcript.fromMessages(listOf(
            ChatMessage("u", "user", "list files"),
            ChatMessage("a", "assistant", "Sure", toolCalls = listOf(call("c1", "bash", "command" to "ls -la"))),
            ChatMessage("t", "tool", "", toolResult = ToolResult("c1", "a\nb", isError = true)),
            ChatMessage("a2", "assistant", "  "),
            ChatMessage("u2", "user", "", skill = "review" to "this"),
        ))
        assertEquals(4, blocks.size)
        val tool = blocks[2] as Block.Tool
        assertEquals("Run ls -la", tool.label)
        assertEquals(ToolStatus.ERROR, tool.status)
        assertEquals("/review this", (blocks[3] as Block.User).text)
    }

    @Test fun `streams text, runs a tool through approval, and settles on done`() {
        var t = LiveTurn(running = true, blocks = listOf(Block.User("p", "go")))
        t = Transcript.apply(t, AgentEvent.Reasoning("s", "think"))
        t = Transcript.apply(t, AgentEvent.Text("s", "Hel"))
        t = Transcript.apply(t, AgentEvent.Text("s", "lo"))
        val a = t.blocks[1] as Block.Assistant
        assertEquals("Hello", a.text); assertEquals("think", a.reasoning); assertTrue(a.streaming)

        val c = call("c1", "write_file", "path" to "/tmp/x")
        t = Transcript.apply(t, AgentEvent.ToolCallStarted("s", c))
        assertFalse((t.blocks[1] as Block.Assistant).streaming)
        t = Transcript.apply(t, AgentEvent.ApprovalRequired("s", Approval(c, "writes", Severity.MEDIUM)))
        assertEquals(ToolStatus.WAITING, (t.blocks[2] as Block.Tool).status)
        assertEquals("c1", t.approval!!.call.id)
        t = Transcript.apply(t, AgentEvent.ToolResultReady("s", ToolResult("c1", "ok", false)))
        assertNull(t.approval)
        assertEquals(ToolStatus.OK, (t.blocks[2] as Block.Tool).status)

        t = Transcript.apply(t, AgentEvent.Usage("s", 100, 2000))
        assertEquals(50.0, t.rate!!, 0.001)
        t = Transcript.apply(t, AgentEvent.Done("s", "m"))
        assertFalse(t.running)
    }

    @Test fun `a user stop is not an error, a failure is`() {
        assertNull(Transcript.apply(LiveTurn(running = true), AgentEvent.Error("s", "Stopped")).error)
        assertEquals("boom", Transcript.apply(LiveTurn(running = true), AgentEvent.Error("s", "boom")).error)
    }

    @Test fun `questions open and resolve by call id`() {
        val q = AskRequest("q1", emptyList(), 0)
        var t = Transcript.apply(LiveTurn(), AgentEvent.Question("s", q))
        assertEquals(q, t.question)
        t = Transcript.apply(t, AgentEvent.QuestionResolved("s", "other"))
        assertEquals(q, t.question)
        t = Transcript.apply(t, AgentEvent.QuestionResolved("s", "q1"))
        assertNull(t.question)
    }

    @Test fun `retry drops text streamed since the last tool`() {
        var t = LiveTurn(running = true, blocks = listOf(Block.User("p", "go")))
        t = Transcript.apply(t, AgentEvent.ToolCallStarted("s", call("c1")))
        t = Transcript.apply(t, AgentEvent.Text("s", "half a rep"))
        t = Transcript.apply(t, AgentEvent.Retry("s"))
        assertEquals(2, t.blocks.size)
        assertTrue(t.blocks.last() is Block.Tool)
    }

    @Test fun `a claude code compaction holds the status until it ends and keeps a failure's reason`() {
        val running = AgentEvent.ClaudeCodeCompacting("s", CompactingState.RUNNING, null)
        // Before the first call it opens the live run.
        var t = Transcript.apply(LiveTurn(), running)
        assertTrue(t.running)
        assertTrue(t.compacting)
        assertEquals(mapOf("s" to Activity.RUNNING), ActivityTracker.next(emptyMap(), running))
        t = Transcript.apply(t, AgentEvent.ClaudeCodeCompacting("s", CompactingState.DONE, null))
        assertFalse(t.compacting)
        assertNull(t.compactionError)
        assertTrue("the turn carries on after the compaction", t.running)

        t = Transcript.apply(Transcript.apply(t, running), AgentEvent.ClaudeCodeCompacting("s", CompactingState.FAILED, "Too long"))
        assertFalse(t.compacting)
        assertEquals("Too long", t.compactionError)
        assertEquals(
            "Claude Code could not compact the conversation.",
            Transcript.apply(LiveTurn(), AgentEvent.ClaudeCodeCompacting("s", CompactingState.FAILED, null)).compactionError,
        )
        // The end of the turn ends a compaction that never reported its end.
        t = Transcript.apply(t, running)
        assertFalse(Transcript.apply(t, AgentEvent.Done("s", null)).compacting)
        assertFalse(Transcript.apply(t, AgentEvent.Error("s", "Stopped")).compacting)
    }

    @Test fun `merge appends the overlay when the prompt is not saved yet`() {
        val saved = listOf(Block.User("u1", "old"), Block.Assistant("a1", "old reply"))
        val live = listOf(Block.User("p", "new"), Block.Assistant("l", "streaming", streaming = true))
        assertEquals(saved + live, Transcript.mergeLive(saved, live))
    }

    @Test fun `merge hides what the re-read session already holds`() {
        val saved = listOf(
            Block.User("u1", "same"), Block.Assistant("a0", "Done."),
            Block.User("u2", "go"), Block.Assistant("a1", "Done."), Block.Tool("c1", "bash", "Run ls", ToolStatus.OK),
        )
        val live = listOf(
            Block.User("p", "go"), Block.Assistant("l0", "Done."),
            Block.Tool("c1", "bash", "Run ls", ToolStatus.WAITING), Block.Assistant("l1", "More", streaming = true),
        )
        val merged = Transcript.mergeLive(saved, live)
        assertEquals(listOf("u1", "a0", "u2", "a1", "c1", "l1"), merged.map { it.id })
        assertEquals(ToolStatus.WAITING, (merged[4] as Block.Tool).status)
    }

    @Test fun `activity follows the event stream`() {
        var a = emptyMap<String, Activity>()
        a = ActivityTracker.next(a, AgentEvent.Text("s", "x"))
        assertEquals(Activity.RUNNING, a["s"])
        a = ActivityTracker.next(a, AgentEvent.Question("s", AskRequest("q", emptyList(), 0)))
        assertEquals(Activity.NEEDS_YOU, a["s"])
        val same = ActivityTracker.next(a, AgentEvent.Other("s", "compaction"))
        assertTrue(same === a)
        a = ActivityTracker.next(a, AgentEvent.Done("s", null))
        assertTrue(a.isEmpty())
    }

    @Test fun `long tool output is clipped`() {
        val c = Transcript.clip("x".repeat(4010))
        assertTrue(c.endsWith("(10 more characters, on the computer)"))
    }

    @Test fun `output the computer cut for the phone says how much is on the computer`() {
        // The computer sent 4000 of 9000 characters and left out two screenshots.
        val c = Transcript.clip("o".repeat(4000), full = 9000, images = 2)
        assertTrue(c.startsWith("o".repeat(4000) + "\n"))
        assertTrue(c.contains("… (5000 more characters, on the computer)"))
        assertTrue(c.endsWith("2 images, on the computer"))
        assertEquals("ok\n1 image, on the computer", Transcript.clip("ok", images = 1))
        assertEquals("short", Transcript.clip("short"))
        // Shown apart from the output, so a 40-line limit never hides them.
        assertEquals("o".repeat(4000) to listOf("… (5000 more characters, on the computer)", "2 images, on the computer"), Transcript.splitNotes(c))
        assertEquals("plain\n2 images" to emptyList<String>(), Transcript.splitNotes("plain\n2 images"))
    }

    @Test fun `a phone-sized session reads the cut and the left-out parts`() {
        val s = Session.from(WireJson.parseToJsonElement("""
            {"id":"s1","title":"T","omittedMessages":120,"messages":[
              {"id":"a","role":"assistant","content":"","toolCalls":[{"id":"c1","name":"bash","input":{"command":"ls"}}]},
              {"id":"t","role":"tool","content":"","toolResult":{"toolCallId":"c1","output":"abc","truncated":true,"outputChars":9000,"omittedImages":3}}
            ]}
        """.trimIndent()))!!
        assertEquals(120, s.omittedMessages)
        val r = s.messages[1].toolResult!!
        assertEquals(9000, r.outputChars)
        assertEquals(3, r.omittedImages)
        val tool = Transcript.fromMessages(s.messages).single() as Block.Tool
        assertTrue(tool.output!!.contains("8997 more characters, on the computer"))
        assertTrue(tool.output!!.endsWith("3 images, on the computer"))
    }

    @Test fun `a picture tool's result keeps its message and picture count, other tools keep the note`() {
        val s = Session.from(WireJson.parseToJsonElement("""
            {"id":"s1","title":"T","messages":[
              {"id":"a","role":"assistant","content":"","toolCalls":[{"id":"c1","name":"generate_image","input":{}},{"id":"c2","name":"computer_screenshot","input":{}}]},
              {"id":"t1","role":"tool","content":"","toolResult":{"toolCallId":"c1","output":"Saved","omittedImages":2}},
              {"id":"t2","role":"tool","content":"","toolResult":{"toolCallId":"c2","output":"ok","omittedImages":1}}
            ]}
        """.trimIndent()))!!
        val (pic, shot) = Transcript.fromMessages(s.messages).map { it as Block.Tool }
        assertEquals("t1", pic.resultMessageId)
        assertEquals(2, pic.pictures)
        assertEquals("Saved", pic.output)
        assertEquals(0, shot.pictures)
        assertTrue(shot.output!!.endsWith("1 image, on the computer"))
        assertTrue(Transcript.makesPictures("edit_image"))
        assertFalse(Transcript.makesPictures("computer_screenshot"))
    }

    @Test fun `a prompt keeps its thumbnails, one per photo, blank where the phone has none`() {
        val s = Session.from(WireJson.parseToJsonElement("""
            {"id":"s1","messages":[{"id":"u","role":"user","content":"look","images":["data:image/jpeg;base64,QQ==","",7]}]}
        """.trimIndent()))!!
        val u = Transcript.fromMessages(s.messages).single() as Block.User
        assertEquals(listOf("data:image/jpeg;base64,QQ==", "", ""), u.thumbs)
        assertEquals(3, u.images)
    }

    @Test fun `a full session from an older computer reads as before`() {
        val s = Session.from(WireJson.parseToJsonElement("""{"id":"s1","messages":[]}"""))!!
        assertEquals(0, s.omittedMessages)
        val r = ToolResult.from(WireJson.parseToJsonElement("""{"toolCallId":"c","output":"x","outputChars":99}"""))!!
        assertEquals(null, r.outputChars) // only when the computer says it cut it
    }
}
