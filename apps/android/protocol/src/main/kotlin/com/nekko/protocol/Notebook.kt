package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Next up's own to-dos and notes (#5366), kept by the computer's engine
// (crates/nekkod/src/notebook.rs). `notebook:get` answers the whole notebook,
// `notebook:update` takes per-item changes ([NotebookOp]) and answers it again,
// and `notebook:changed` brings every change, from any window, phone or sync.
// Mirrors `Notebook` / `NotebookOp` in packages/shared/src/ipc.ts and the
// desktop's `notebookOps` / `sortTodos` (apps/desktop/src/renderer/nextUp.ts).

data class NotebookTodo(val id: String, val text: String, val done: Boolean, val createdAt: Long, val doneAt: Long? = null)

data class NotebookNote(val id: String, val text: String, val createdAt: Long, val updatedAt: Long)

data class Notebook(val todos: List<NotebookTodo> = emptyList(), val notes: List<NotebookNote> = emptyList()) {
    /** Open to-dos first in the order added, then done ones, the newest done first. */
    val sortedTodos: List<NotebookTodo>
        get() = todos.filter { !it.done }.sortedBy { it.createdAt } + todos.filter { it.done }.sortedByDescending { it.doneAt ?: 0 }

    /** The newest edited first. */
    val sortedNotes: List<NotebookNote> get() = notes.sortedByDescending { it.updatedAt }

    companion object {
        /** The longest to-do and note the engine keeps, in UTF-8 bytes (`NOTEBOOK_LIMITS`). */
        const val TODO_BYTES = 2_000
        const val NOTE_BYTES = 20_000
        /** The most to-dos, and the most notes, one notebook keeps. */
        const val MAX_ITEMS = 2_000

        private val ID = Regex("^[A-Za-z0-9._-]{1,128}$")

        fun validId(id: String): Boolean = ID.matches(id)

        /** The notebook as the computer sent it; an entry without an id or text is left out, as is a repeated id. */
        fun from(e: JsonElement?): Notebook {
            val o = e.obj() ?: return Notebook()
            val todos = o["todos"].arr().orEmpty().mapNotNull { t ->
                val x = t.obj() ?: return@mapNotNull null
                NotebookTodo(
                    id = x.str("id") ?: return@mapNotNull null,
                    text = x.str("text") ?: return@mapNotNull null,
                    done = x.bool("done"),
                    createdAt = x.long("createdAt") ?: 0,
                    doneAt = x.long("doneAt"),
                )
            }.distinctBy { it.id }
            val notes = o["notes"].arr().orEmpty().mapNotNull { n ->
                val x = n.obj() ?: return@mapNotNull null
                val created = x.long("createdAt") ?: 0
                NotebookNote(
                    id = x.str("id") ?: return@mapNotNull null,
                    text = x.str("text") ?: return@mapNotNull null,
                    createdAt = created,
                    updatedAt = x.long("updatedAt") ?: created,
                )
            }.distinctBy { it.id }
            return Notebook(todos, notes)
        }

        /** [text] cut to at most [max] UTF-8 bytes, never mid-character (the desktop's `fitText`). */
        fun fit(text: String, max: Int): String {
            if (text.toByteArray(Charsets.UTF_8).size <= max) return text
            val out = StringBuilder()
            var used = 0
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                val n = when {
                    cp < 0x80 -> 1
                    cp < 0x800 -> 2
                    cp < 0x10000 -> 3
                    else -> 4
                }
                if (used + n > max) break
                used += n
                out.appendCodePoint(cp)
                i += Character.charCount(cp)
            }
            return out.toString()
        }

        /** A new id the engine accepts: time then a few random letters, as the desktop's `newId`. */
        fun newId(now: Long = System.currentTimeMillis(), random: kotlin.random.Random = kotlin.random.Random.Default): String {
            val alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
            return now.toString(36) + (1..6).map { alphabet[random.nextInt(alphabet.length)] }.joinToString("")
        }
    }
}

/** One change to the notebook: an item added or replaced by id, or one removed. */
sealed class NotebookOp {
    abstract fun wire(): JsonObject

    data class PutTodo(val todo: NotebookTodo) : NotebookOp() {
        override fun wire() = buildJsonObject {
            put("op", "put")
            put("item", buildJsonObject {
                put("kind", "todo")
                put("id", todo.id)
                put("text", todo.text)
                put("done", todo.done)
                put("createdAt", todo.createdAt.coerceAtLeast(0))
                if (todo.done && todo.doneAt != null) put("doneAt", todo.doneAt.coerceAtLeast(0))
            })
        }
    }

    data class PutNote(val note: NotebookNote) : NotebookOp() {
        override fun wire() = buildJsonObject {
            put("op", "put")
            put("item", buildJsonObject {
                put("kind", "note")
                put("id", note.id)
                put("text", note.text)
                put("createdAt", note.createdAt.coerceAtLeast(0))
                put("updatedAt", note.updatedAt.coerceAtLeast(0))
            })
        }
    }

    data class Remove(val kind: String, val id: String) : NotebookOp() {
        override fun wire() = buildJsonObject {
            put("op", "remove")
            put("kind", kind)
            put("id", id)
        }
    }

    companion object {
        /** `notebook:update`'s one argument: the list of changes. */
        fun args(ops: List<NotebookOp>): JsonArray = buildJsonArray { ops.forEach { add(it.wire()) } }

        /**
         * A to-do as the engine takes it: text cut to the limit, or null when it can't be
         * sent (a bad id or blank text). A to-do that is not done carries no `doneAt`.
         */
        fun putTodo(t: NotebookTodo): PutTodo? {
            val text = Notebook.fit(t.text, Notebook.TODO_BYTES)
            if (!Notebook.validId(t.id) || text.isBlank()) return null
            return PutTodo(t.copy(text = text, doneAt = t.doneAt.takeIf { t.done }))
        }

        fun putNote(n: NotebookNote): PutNote? {
            val text = Notebook.fit(n.text, Notebook.NOTE_BYTES)
            if (!Notebook.validId(n.id) || text.isBlank()) return null
            return PutNote(n.copy(text = text))
        }

        /**
         * The changes that turn [prev] into [next], item by item, so two windows or a phone
         * editing different items never undo each other (the desktop's `notebookOps`).
         * An item that became blank is removed.
         */
        fun diff(prev: Notebook, next: Notebook): List<NotebookOp> {
            val ops = mutableListOf<NotebookOp>()
            fun <T> each(kind: String, a: List<T>, b: List<T>, id: (T) -> String, put: (T) -> NotebookOp?) {
                val before = a.associateBy(id)
                val after = HashSet<String>()
                for (x in b) {
                    after += id(x)
                    val old = before[id(x)]
                    if (old == x) continue
                    val op = put(x)
                    if (op != null) ops += op else if (old != null) ops += Remove(kind, id(x))
                }
                for (x in a) if (id(x) !in after) ops += Remove(kind, id(x))
            }
            each("todo", prev.todos, next.todos, { it.id }, ::putTodo)
            each("note", prev.notes, next.notes, { it.id }, ::putNote)
            return ops
        }
    }
}
