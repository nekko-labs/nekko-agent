package com.nekko.android

import com.nekko.android.beyond.NextUpController
import com.nekko.android.beyond.NextUpState
import com.nekko.protocol.Channels
import com.nekko.protocol.Notebook
import com.nekko.protocol.NotebookNote
import com.nekko.protocol.NotebookTodo
import com.nekko.protocol.RelayException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Next up on the phone (#5369): the computer keeps the notebook; each change goes up as the items it touched. */
class NextUpControllerTest {
    /** A computer that keeps a notebook the way the engine does (crates/nekkod/src/notebook.rs). */
    private class Computer(var refuse: String? = null) {
        val todos = linkedMapOf<String, JsonObject>()
        val notes = linkedMapOf<String, JsonObject>()
        fun book(): JsonElement = buildJsonObject {
            put("todos", JsonArray(todos.values.toList()))
            put("notes", JsonArray(notes.values.toList()))
        }
        val caller = FakeCaller { c ->
            when (c.channel) {
                Channels.NOTEBOOK_GET -> book()
                Channels.NOTEBOOK_UPDATE -> {
                    refuse?.let { throw RelayException(it) }
                    for (op in c.args.single().jsonArray.map { it.jsonObject }) {
                        when (op["op"]!!.jsonPrimitive.content) {
                            "put" -> {
                                val item = op["item"]!!.jsonObject
                                val list = if (item["kind"]!!.jsonPrimitive.content == "todo") todos else notes
                                list[item["id"]!!.jsonPrimitive.content] = JsonObject(item - "kind")
                            }
                            "remove" -> (if (op["kind"]!!.jsonPrimitive.content == "todo") todos else notes).remove(op["id"]!!.jsonPrimitive.content)
                        }
                    }
                    book()
                }
                else -> error("unexpected ${c.channel}")
            }
        }
        /** Each `notebook:update` call's args as sent: `[[op, ...]]`. */
        fun updates() = caller.calls.filter { it.channel == Channels.NOTEBOOK_UPDATE }.map { JsonArray(it.args).toString() }
    }

    private fun controller(pc: Computer, online: () -> Boolean = { true }): NextUpController {
        var t = 100L
        var n = 0
        return NextUpController(pc.caller, online, now = { t++ }, newId = { "id${++n}" })
    }

    @Test fun `reads the notebook, adds, ticks off and edits to-dos as single-item changes`() = runTest {
        val pc = Computer()
        pc.todos["old"] = buildJsonObject { put("id", "old"); put("text", "Old"); put("done", false); put("createdAt", 1) }
        val ctl = controller(pc)
        ctl.load()
        assertEquals(listOf("Old"), ctl.state.value.book.todos.map { it.text })
        assertTrue(ctl.state.value.loaded)

        ctl.addTodo("  Buy milk  ")
        ctl.addTodo("   ")
        assertEquals(
            listOf("""[[{"op":"put","item":{"kind":"todo","id":"id1","text":"Buy milk","done":false,"createdAt":100}}]]"""),
            pc.updates(),
        )
        ctl.toggle("old")
        assertEquals("""[[{"op":"put","item":{"kind":"todo","id":"old","text":"Old","done":true,"createdAt":1,"doneAt":101}}]]""", pc.updates().last())
        assertEquals("done goes below open", listOf("id1", "old"), ctl.state.value.book.sortedTodos.map { it.id })
        ctl.toggle("old")
        assertEquals("ticked back on, it carries no doneAt", """[[{"op":"put","item":{"kind":"todo","id":"old","text":"Old","done":false,"createdAt":1}}]]""", pc.updates().last())
        ctl.editTodo("id1", "Buy oat milk")
        assertEquals("Buy oat milk", ctl.state.value.book.todos.first { it.id == "id1" }.text)
        assertEquals(4, pc.updates().size)
    }

    @Test fun `delete comes with Undo, which puts the item back as it was`() = runTest {
        val pc = Computer()
        val ctl = controller(pc)
        ctl.load()
        ctl.addTodo("Call Sam")
        ctl.deleteTodo("id1")
        assertEquals(NextUpState.Deleted.Todo(NotebookTodo("id1", "Call Sam", false, 100)), ctl.state.value.deleted)
        assertTrue(ctl.state.value.book.todos.isEmpty())
        assertEquals("""[[{"op":"remove","kind":"todo","id":"id1"}]]""", pc.updates().last())
        ctl.undo()
        assertNull(ctl.state.value.deleted)
        assertEquals(listOf(NotebookTodo("id1", "Call Sam", false, 100)), ctl.state.value.book.todos)
        assertTrue(pc.todos.containsKey("id1"))

        ctl.addNote("Line one\nLine two")
        ctl.deleteNote("id2")
        assertTrue(ctl.state.value.deleted is NextUpState.Deleted.Note)
        ctl.undo()
        assertEquals(listOf("id2"), ctl.state.value.book.notes.map { it.id })
    }

    @Test fun `notes are edited in place, newest edited first, and unchanged or blank text sends nothing`() = runTest {
        val pc = Computer()
        val ctl = controller(pc)
        ctl.load()
        ctl.addNote("First")
        ctl.addNote("Second")
        assertEquals(listOf("id2", "id1"), ctl.state.value.book.sortedNotes.map { it.id })
        ctl.editNote("id1", "First, edited")
        assertEquals(listOf("id1", "id2"), ctl.state.value.book.sortedNotes.map { it.id })
        assertEquals("""[[{"op":"put","item":{"kind":"note","id":"id1","text":"First, edited","createdAt":100,"updatedAt":102}}]]""", pc.updates().last())
        val sent = pc.updates().size
        ctl.editNote("id1", "First, edited  ")
        ctl.editNote("id1", "  ")
        assertEquals(sent, pc.updates().size)
    }

    @Test fun `offline nothing changes or waits, and a refusal shows why and what the computer kept`() = runTest {
        val pc = Computer()
        var online = true
        val ctl = controller(pc) { online }
        ctl.load()
        online = false
        ctl.addTodo("Later")
        assertEquals(NextUpController.OFFLINE, ctl.state.value.error)
        assertTrue(ctl.state.value.book.todos.isEmpty())
        assertTrue(pc.updates().isEmpty())

        online = true
        pc.refuse = "Changes from this phone are turned off on Desk. Turn them on in Remote access → What phones can do."
        ctl.addTodo("Refused")
        assertEquals(pc.refuse, ctl.state.value.error)
        assertTrue("the computer's notebook is read again", ctl.state.value.book.todos.isEmpty())
        ctl.dismissError()
        assertNull(ctl.state.value.error)
    }

    @Test fun `a change from elsewhere shows at once`() = runTest {
        val pc = Computer()
        val ctl = controller(pc)
        ctl.load()
        ctl.onChanged(Notebook(notes = listOf(NotebookNote("w", "From the desktop", 1, 9))))
        assertEquals(listOf("From the desktop"), ctl.state.value.book.notes.map { it.text })
    }

    @Test fun `a read that fails says so`() = runTest {
        val ctl = NextUpController(FakeCaller { throw RelayException("timed out") }, { true })
        ctl.load()
        assertEquals("timed out", ctl.state.value.error)
        assertTrue(ctl.state.value.loaded)
    }
}
