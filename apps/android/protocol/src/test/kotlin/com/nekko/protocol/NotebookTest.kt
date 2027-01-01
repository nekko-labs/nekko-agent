package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Next up's notebook (#5369): what `notebook:get` answers and what `notebook:update` takes (crates/nekkod/src/notebook.rs). */
class NotebookTest {
    private fun json(s: String) = WireJson.parseToJsonElement(s)

    @Test fun `decodes the notebook and drops entries without an id or text, and repeated ids`() {
        val b = Notebook.from(json("""{
            "todos":[
              {"id":"a","text":"Buy milk","done":false,"createdAt":1},
              {"id":"b","text":"Ship it","done":true,"createdAt":2,"doneAt":5},
              {"id":"a","text":"again","done":false,"createdAt":3},
              {"text":"no id"},{"id":"x"},7
            ],
            "notes":[{"id":"n","text":"Hi","createdAt":1,"updatedAt":4},{"id":"m","text":"Old","createdAt":3}],
            "extra":true
        }"""))
        assertEquals(listOf(NotebookTodo("a", "Buy milk", false, 1), NotebookTodo("b", "Ship it", true, 2, 5)), b.todos)
        assertEquals("a note with no updatedAt counts from when it was made", listOf(NotebookNote("n", "Hi", 1, 4), NotebookNote("m", "Old", 3, 3)), b.notes)
        assertEquals(Notebook(), Notebook.from(null))
        assertEquals(Notebook(), Notebook.from(json("""[]""")))
    }

    @Test fun `open to-dos first in the order added, then done ones, newest done first, and notes newest edited first`() {
        val b = Notebook(
            todos = listOf(
                NotebookTodo("late", "Late", false, 30),
                NotebookTodo("doneOld", "Done old", true, 1, 10),
                NotebookTodo("early", "Early", false, 10),
                NotebookTodo("doneNew", "Done new", true, 2, 20),
                NotebookTodo("doneNoTime", "Done, no time", true, 3),
            ),
            notes = listOf(NotebookNote("a", "A", 1, 5), NotebookNote("b", "B", 2, 9), NotebookNote("c", "C", 3, 3)),
        )
        assertEquals(listOf("early", "late", "doneNew", "doneOld", "doneNoTime"), b.sortedTodos.map { it.id })
        assertEquals(listOf("b", "a", "c"), b.sortedNotes.map { it.id })
    }

    @Test fun `ops encode as the engine reads them`() {
        val ops = listOf(
            NotebookOp.PutTodo(NotebookTodo("a", "Buy milk", true, 1, 5)),
            NotebookOp.PutTodo(NotebookTodo("b", "Open", false, 2, 9)),
            NotebookOp.PutNote(NotebookNote("n", "Hi", 1, 2)),
            NotebookOp.Remove("todo", "c"),
        )
        assertEquals(
            """[{"op":"put","item":{"kind":"todo","id":"a","text":"Buy milk","done":true,"createdAt":1,"doneAt":5}},""" +
                """{"op":"put","item":{"kind":"todo","id":"b","text":"Open","done":false,"createdAt":2}},""" +
                """{"op":"put","item":{"kind":"note","id":"n","text":"Hi","createdAt":1,"updatedAt":2}},""" +
                """{"op":"remove","kind":"todo","id":"c"}]""",
            NotebookOp.args(ops).toString(),
        )
    }

    @Test fun `diff sends only the items that changed, and removes a blanked one`() {
        val prev = Notebook(
            todos = listOf(NotebookTodo("a", "A", false, 1), NotebookTodo("b", "B", false, 2), NotebookTodo("gone", "G", false, 3)),
            notes = listOf(NotebookNote("n", "Note", 1, 1), NotebookNote("blank", "x", 1, 1)),
        )
        val next = Notebook(
            todos = listOf(NotebookTodo("a", "A", false, 1), NotebookTodo("b", "B", true, 2, 7), NotebookTodo("new", "New", false, 8)),
            notes = listOf(NotebookNote("n", "Note", 1, 1), NotebookNote("blank", "   ", 1, 2)),
        )
        assertEquals(
            listOf(
                NotebookOp.PutTodo(NotebookTodo("b", "B", true, 2, 7)),
                NotebookOp.PutTodo(NotebookTodo("new", "New", false, 8)),
                NotebookOp.Remove("todo", "gone"),
                NotebookOp.Remove("note", "blank"),
            ),
            NotebookOp.diff(prev, next),
        )
        assertTrue(NotebookOp.diff(prev, prev).isEmpty())
    }

    @Test fun `the engine's limits hold before anything is sent`() {
        assertTrue(Notebook.validId("a.B-9_z"))
        assertTrue(!Notebook.validId("has space") && !Notebook.validId("") && !Notebook.validId("x".repeat(129)))
        assertNull("a bad id is never sent", NotebookOp.putTodo(NotebookTodo("bad id", "x", false, 1)))
        assertNull(NotebookOp.putNote(NotebookNote("n", " \n", 1, 1)))
        assertEquals("a to-do that is open carries no doneAt", null, NotebookOp.putTodo(NotebookTodo("a", "x", false, 1, 9))!!.todo.doneAt)
        // Cut at a character boundary: 2,000 bytes of three-byte characters is 666 of them.
        val long = NotebookOp.putTodo(NotebookTodo("a", "あ".repeat(1_000), false, 1))!!.todo.text
        assertEquals(666, long.length)
        assertTrue(long.toByteArray(Charsets.UTF_8).size <= Notebook.TODO_BYTES)
        assertEquals("never splits an emoji", "ab", Notebook.fit("ab\uD83D\uDE00", 5))
        assertEquals(20_000, NotebookOp.putNote(NotebookNote("n", "x".repeat(25_000), 1, 1))!!.note.text.length)
        val id = Notebook.newId(now = 1_700_000_000_000, random = kotlin.random.Random(1))
        assertTrue(id, Notebook.validId(id))
    }
}
