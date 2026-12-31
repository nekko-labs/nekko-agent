package com.nekko.android

import com.nekko.android.beyond.WaitingAutomationsController
import com.nekko.android.connection.AutomationNotices
import com.nekko.protocol.Channels
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.WaitingAutomation
import com.nekko.protocol.WaitingAutomation.Block
import com.nekko.protocol.WaitingAutomation.Reply
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Answering a waiting automation from the phone (#5806), with the iPhone's WaitingAutomationsTests data. */
class WaitingAutomationsTest {
    private fun json(s: String): JsonElement = Json.parseToJsonElement(s)

    private fun question(id: String = "r1", files: String = """[{"name":"invoice.pdf","size":12}]""", text: String = "\"To Dana\"", more: String = "", askedAt: Long = 5) =
        """{"runId":"$id","workflowId":"w1","name":"Send the invoice","step":"Send it?","hash":"h-$id","text":$text,"askedAt":$askedAt,"expiresAt":9,"files":$files$more}"""

    private fun one(s: String) = checkNotNull(WaitingAutomation.from(json(s)))

    private inner class Computer(var list: String = "[]", var reply: String = """{"ok":true}""") {
        var online = true
        val changes = mutableListOf<String>()
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.AUTOMATIONS_WAITING -> json(list)
                Channels.AUTOMATIONS_FILE -> json("""{"path":"invoice.pdf","name":"invoice.pdf","size":4,"kind":"binary","base64":"JVBERg=="}""")
                else -> error(c.channel)
            }
        }
        val waiting = WaitingAutomationsController(caller, { online }, { channel, args, _ ->
            changes += "$channel ${JsonArray(args)}"
            json(reply)
        })
    }

    @Test fun `anything not shown whole offers no yes`() {
        assertNull(one(question()).block)
        assertEquals(Block.Hidden, one(question(more = ""","blocked":"hidden"""")).block)
        assertEquals(Block.Size, one(question(more = ""","blocked":"size"""")).block)
        assertEquals(Block.Other, one(question(more = ""","blocked":"something new"""")).block)
        assertEquals(Block.Size, one(question(files = """[{"name":"a.pdf","size":1,"blocked":"size"}]""")).block)
        assertEquals(Block.Kind("app.zip"), one(question(files = """[{"name":"app.zip","size":1}]""")).block)
        assertEquals("a file without a name is never skipped", Block.Kind(""), one(question(files = """[{"size":1}]""")).block)
        assertEquals(Block.Other, one(question(files = "null")).block)
        assertEquals(Block.Other, one(question(text = "null")).block)
        assertNull("nothing to answer to", WaitingAutomation.from(json("""{"runId":"r1","hash":"","text":"","files":[]}""")))
    }

    @Test fun `the answer names the question and carries only an allowed change`() {
        assertEquals("""{"runId":"r1","hash":"h-r1","yes":true}""", one(question()).answer(true, "To Eve").toString())
        val edits = one(question(more = ""","editable":true"""))
        assertEquals("""{"runId":"r1","hash":"h-r1","yes":true,"text":"To Eve"}""", edits.answer(true, "To Eve").toString())
        assertEquals("""{"runId":"r1","hash":"h-r1","yes":true}""", edits.answer(true, "To Dana").toString())
        assertEquals("""{"runId":"r1","hash":"h-r1","yes":false}""", edits.answer(false, "To Eve").toString())
    }

    @Test fun `an answer is a change and says what became of it`() = runTest {
        val c = Computer(list = "[${question()}]")
        c.waiting.load()
        val q = c.waiting.state.value.runs.single()
        c.list = "[]"
        assertEquals(Reply.COUNTED, c.waiting.answer(q, true))
        assertEquals(listOf("""workflow:answer [{"runId":"r1","hash":"h-r1","yes":true}]"""), c.changes)
        assertTrue(c.waiting.state.value.runs.isEmpty())
        for ((why, want) in listOf("answered" to Reply.ANSWERED, "expired" to Reply.EXPIRED, "changed" to Reply.CHANGED)) {
            c.reply = """{"ok":false,"why":"$why"}"""
            assertEquals(want, c.waiting.answer(q, false))
        }
        val sent = c.changes.size
        assertNotNull(runCatching { c.waiting.answer(one(question(more = ""","blocked":"hidden"""")), true) }.exceptionOrNull())
        c.online = false
        assertEquals(WaitingAutomationsController.ANSWER_OFFLINE, runCatching { c.waiting.answer(q, true) }.exceptionOrNull()?.message)
        assertEquals("never sent later", sent, c.changes.size)
    }

    @Test fun `an older computer is answered there`() = runTest {
        val c = Computer()
        c.caller.handler = { throw RelayException("no", PhoneRefusal("channel-denied", "automations:waiting")) }
        c.waiting.load()
        val s = c.waiting.state.value
        assertFalse(s.supported)
        assertTrue(s.loaded)
        assertNull(s.error)
    }

    @Test fun `only the question's own files open`() = runTest {
        val c = Computer()
        val q = one(question())
        val loader = c.waiting.files(q)
        assertEquals("%PDF", loader.artifact(q.runId, q.files[0].path).data.toString(Charsets.UTF_8))
        assertEquals("""["r1","h-r1",0]""", JsonArray(c.caller.calls.single().args).toString())
        assertNotNull(runCatching { loader.artifact(q.runId, "/etc/passwd") }.exceptionOrNull())
        assertNotNull(runCatching { loader.fetch(q.runId, "http://localhost:3000/") }.exceptionOrNull())
        assertEquals(1, c.caller.calls.size)
    }

    @Test fun `each question is told once and goes when it is answered`() {
        val n = AutomationNotices { 1_000_000 }
        val fresh = one(question("new", askedAt = 990_000))
        val old = one(question("old", askedAt = 1_000))
        assertFalse(n.has("mac"))
        assertEquals(listOf(fresh), n.next("mac", listOf(fresh, old), tell = true).fresh)
        assertTrue(n.has("mac"))
        assertEquals(AutomationNotices.Change(emptyList(), emptyList()), n.next("mac", listOf(fresh, old), tell = true))
        assertEquals("another computer's stay", emptyList<String>(), n.next("mini", emptyList(), tell = true).gone)
        assertEquals(listOf("new"), n.next("mac", listOf(old), tell = true).gone)
        assertFalse(n.has("mac"))
        val seen = one(question("seen", askedAt = 990_000))
        assertTrue("seen in the app", n.next("mac", listOf(seen), tell = false).fresh.isEmpty())
        assertTrue("not told on leaving", n.next("mac", listOf(seen), tell = true).fresh.isEmpty())
    }
}
