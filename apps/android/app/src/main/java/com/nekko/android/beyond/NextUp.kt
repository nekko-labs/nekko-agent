package com.nekko.android.beyond

import com.nekko.android.data.Caller
import com.nekko.protocol.Channels
import com.nekko.protocol.Notebook
import com.nekko.protocol.NotebookNote
import com.nekko.protocol.NotebookOp
import com.nekko.protocol.NotebookTodo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** What the Next up screen draws. */
data class NextUpState(
    val book: Notebook = Notebook(),
    val loading: Boolean = false,
    val loaded: Boolean = false,
    /** The last read or change failed: why, in words to show. */
    val error: String? = null,
    /** The item just deleted, for Undo. */
    val deleted: Deleted? = null,
) {
    sealed class Deleted {
        data class Todo(val todo: NotebookTodo) : Deleted()
        data class Note(val note: NotebookNote) : Deleted()
    }
}

/**
 * Next up's to-dos and notes on the phone (#5369): the paired computer keeps them
 * (`notebook:get`), every change goes up as the items it touched (`notebook:update`,
 * agent class, so the Change switch on the computer applies) and shows at once, and
 * `notebook:changed` brings everyone else's ([onChanged]). A refused change shows what
 * the computer kept instead. Mirrors the desktop panel's `useNotebook`.
 */
class NextUpController(
    private val caller: Caller,
    private val online: () -> Boolean,
    private val now: () -> Long = System::currentTimeMillis,
    private val newId: () -> String = { Notebook.newId() },
) {
    private val _state = MutableStateFlow(NextUpState())
    val state: StateFlow<NextUpState> = _state.asStateFlow()

    /** One change on the wire at a time, so they reach the computer in the order they were made. */
    private val sending = Mutex()
    /** Changes shown here and not yet answered: until they are, a notebook from the computer would undo them on screen. */
    private var pending = 0

    suspend fun load() {
        _state.update { it.copy(loading = true) }
        try {
            val book = Notebook.from(caller.call(Channels.NOTEBOOK_GET))
            _state.update { if (pending == 0) it.copy(book = book, error = null) else it.copy(error = null) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(error = e.message ?: READ_FAILED) }
        }
        _state.update { it.copy(loading = false, loaded = true) }
    }

    /** The computer's notebook changed (`notebook:changed`). */
    fun onChanged(book: Notebook) {
        if (pending == 0) _state.update { it.copy(book = book, loaded = true) }
    }

    fun dismissError() = _state.update { it.copy(error = null) }
    fun dismissUndo() = _state.update { it.copy(deleted = null) }

    suspend fun addTodo(text: String) {
        val t = text.trim()
        if (t.isEmpty()) return
        val at = now()
        edit { it.copy(todos = it.todos + NotebookTodo(newId(), Notebook.fit(t, Notebook.TODO_BYTES), false, at)) }
    }

    /** Tick a to-do off, or back on. */
    suspend fun toggle(id: String) {
        val at = now()
        edit { b -> b.copy(todos = b.todos.map { if (it.id == id) it.copy(done = !it.done, doneAt = if (it.done) null else at) else it }) }
    }

    suspend fun editTodo(id: String, text: String) {
        val t = Notebook.fit(text.trim(), Notebook.TODO_BYTES)
        if (t.isEmpty()) return
        edit { b -> b.copy(todos = b.todos.map { if (it.id == id) it.copy(text = t) else it }) }
    }

    suspend fun deleteTodo(id: String) {
        val gone = _state.value.book.todos.firstOrNull { it.id == id } ?: return
        _state.update { it.copy(deleted = NextUpState.Deleted.Todo(gone)) }
        edit { b -> b.copy(todos = b.todos.filter { it.id != id }) }
    }

    suspend fun addNote(text: String) {
        val t = text.trim()
        if (t.isEmpty()) return
        val at = now()
        edit { it.copy(notes = it.notes + NotebookNote(newId(), Notebook.fit(t, Notebook.NOTE_BYTES), at, at)) }
    }

    /** A note's new text; blank or unchanged text changes nothing (delete is its own action). */
    suspend fun editNote(id: String, text: String) {
        val t = Notebook.fit(text.trim(), Notebook.NOTE_BYTES)
        val old = _state.value.book.notes.firstOrNull { it.id == id } ?: return
        if (t.isEmpty() || t == old.text) return
        val at = now()
        edit { b -> b.copy(notes = b.notes.map { if (it.id == id) it.copy(text = t, updatedAt = at) else it }) }
    }

    suspend fun deleteNote(id: String) {
        val gone = _state.value.book.notes.firstOrNull { it.id == id } ?: return
        _state.update { it.copy(deleted = NextUpState.Deleted.Note(gone)) }
        edit { b -> b.copy(notes = b.notes.filter { it.id != id }) }
    }

    /** Put the item just deleted back, as it was. */
    suspend fun undo() {
        val d = _state.value.deleted ?: return
        _state.update { it.copy(deleted = null) }
        when (d) {
            is NextUpState.Deleted.Todo -> edit { b -> if (b.todos.any { it.id == d.todo.id }) b else b.copy(todos = b.todos + d.todo) }
            is NextUpState.Deleted.Note -> edit { b -> if (b.notes.any { it.id == d.note.id }) b else b.copy(notes = b.notes + d.note) }
        }
    }

    /**
     * Show [change] now and send the items it touched. Offline nothing changes: a change is
     * never queued for later. Refused, the screen says why and shows what the computer kept.
     */
    private suspend fun edit(change: (Notebook) -> Notebook) {
        if (!online()) {
            _state.update { it.copy(error = OFFLINE, deleted = null) }
            return
        }
        val prev = _state.value.book
        val next = change(prev)
        val ops = NotebookOp.diff(prev, next)
        if (ops.isEmpty()) return
        if (next.todos.size > Notebook.MAX_ITEMS || next.notes.size > Notebook.MAX_ITEMS) {
            _state.update { it.copy(error = FULL, deleted = null) }
            return
        }
        pending++
        _state.update { it.copy(book = next, error = null) }
        var answer: Notebook? = null
        var failed: String? = null
        try {
            sending.withLock { answer = Notebook.from(caller.call(Channels.NOTEBOOK_UPDATE, NotebookOp.args(ops))) }
        } catch (e: CancellationException) {
            pending--
            throw e
        } catch (e: Exception) {
            failed = e.message ?: CHANGE_FAILED
        }
        pending--
        if (failed != null) {
            _state.update { it.copy(error = failed, deleted = null) }
            // What the computer kept instead.
            runCatching { reread() }
        } else if (pending == 0) {
            answer?.let { a -> _state.update { it.copy(book = a) } }
        }
    }

    private suspend fun reread() {
        if (pending != 0) return
        val book = Notebook.from(caller.call(Channels.NOTEBOOK_GET))
        if (pending == 0) _state.update { it.copy(book = book) }
    }

    companion object {
        const val READ_FAILED = "Couldn’t read the to-dos and notes."
        const val CHANGE_FAILED = "Couldn’t save that change."
        const val OFFLINE = "Reconnect to change your to-dos and notes. Nothing is saved for later."
        const val FULL = "That list is full: 2,000 is the most it keeps."
    }
}
