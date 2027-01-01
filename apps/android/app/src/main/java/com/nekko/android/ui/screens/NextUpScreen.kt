package com.nekko.android.ui.screens

import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.beyond.NextUpController
import com.nekko.android.beyond.NextUpState
import com.nekko.android.data.ComputersRepository
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.NotebookNote
import com.nekko.protocol.NotebookTodo
import com.nekko.protocol.RelayState
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How long Undo stays after a delete. */
private const val UNDO_MS = 6_000L

/**
 * Next up (#5369, spec/agents/next-up-panel.md "To-dos and notes everywhere"): the paired
 * computer's own to-dos and notes, added, ticked off, edited and deleted from the phone.
 * The computer keeps them; this screen reads them when it opens or reconnects, follows
 * `notebook:changed`, and sends each change as the items it touched.
 */
@Composable
fun NextUpScreen(repo: ComputersRepository, onClose: () -> Unit) {
    val c by repo.state.collectAsStateWithLifecycle()
    val online = c.conn == RelayState.ONLINE
    // A new computer is a new notebook.
    val ctl = remember(c.activeId) { NextUpController(repo.caller, { repo.state.value.conn == RelayState.ONLINE }) }
    LaunchedEffect(ctl, online) { if (online) ctl.load() }
    LaunchedEffect(ctl) { repo.notebookChanges.collect { ctl.onChanged(it) } }
    val s by ctl.state.collectAsStateWithLifecycle()
    NextUpContent(s, ctl, computer = c.active?.name ?: stringResource(R.string.your_computer), online = online, onClose = onClose)
}

/** The page for a [NextUpController]'s state: what the screen draws, apart from where the notebook comes from. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NextUpContent(s: NextUpState, ctl: NextUpController, computer: String, online: Boolean, onClose: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var notesTab by rememberSaveable { mutableStateOf(false) }
    fun act(block: suspend NextUpController.() -> Unit) { scope.launch { ctl.block() } }
    // Undo stays a few seconds, then goes.
    LaunchedEffect(s.deleted) { if (s.deleted != null) { delay(UNDO_MS); ctl.dismissUndo() } }
    Scaffold(
        containerColor = p.surface,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.surface),
                title = { Text(stringResource(R.string.next_up_title), modifier = Modifier.semantics { heading() }) },
                windowInsets = WindowInsets(0, 0, 0, 0),
                actions = {
                    IconButton(onClick = { act { load() } }, enabled = online, modifier = Modifier.testTag("nextUp.refresh")) {
                        Icon(Icons.Outlined.Refresh, contentDescription = stringResource(R.string.next_up_refresh), tint = p.inkSoft)
                    }
                    IconButton(onClick = onClose, modifier = Modifier.testTag("nextUp.close")) {
                        Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.next_up_close), tint = p.inkSoft)
                    }
                },
            )
        },
    ) { padding ->
        // On an open folding phone, keep the list a readable width.
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            Column(Modifier.widthIn(max = 720.dp).fillMaxSize()) {
                Tabs(notesTab) { notesTab = it }
                val error = s.error?.let { errorText(it) }
                LazyColumn(
                    Modifier.fillMaxSize().testTag("nextUp.list"),
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (error != null) item(key = "error") { Notice(error, Tone.DANGER, Modifier.testTag("nextUp.error")) }
                    s.deleted?.let { d ->
                        item(key = "undo") { UndoLine(if (d is NextUpState.Deleted.Todo) R.string.next_up_todo_deleted else R.string.next_up_note_deleted) { act { undo() } } }
                    }
                    if (!notesTab) {
                        item(key = "capture.todo") { Capture(stringResource(R.string.next_up_add_todo), multiline = false, enabled = online, tag = "nextUp.addTodo") { t -> act { addTodo(t) } } }
                        val todos = s.book.sortedTodos
                        if (s.loaded && todos.isEmpty()) item(key = "todos.empty") { Empty(stringResource(R.string.next_up_no_todos)) }
                        items(todos, key = { "todo:${it.id}" }) { t ->
                            TodoRow(t, enabled = online, modifier = Modifier.animateItem(),
                                onToggle = { act { toggle(t.id) } }, onEdit = { text -> act { editTodo(t.id, text) } }, onDelete = { act { deleteTodo(t.id) } })
                        }
                    } else {
                        item(key = "capture.note") { Capture(stringResource(R.string.next_up_write_note), multiline = true, enabled = online, tag = "nextUp.addNote") { t -> act { addNote(t) } } }
                        val notes = s.book.sortedNotes
                        if (s.loaded && notes.isEmpty()) item(key = "notes.empty") { Empty(stringResource(R.string.next_up_no_notes, computer)) }
                        items(notes, key = { "note:${it.id}" }) { n ->
                            NoteRow(n, enabled = online, modifier = Modifier.animateItem(),
                                onSave = { text -> act { editNote(n.id, text) } }, onDelete = { act { deleteNote(n.id) } })
                        }
                    }
                    if (!s.loaded && s.loading) item(key = "loading") { com.nekko.android.ui.components.RowsSkeleton(rows = 4) }
                }
            }
        }
    }
}

@Composable
private fun errorText(e: String): String = when (e) {
    NextUpController.OFFLINE -> stringResource(R.string.next_up_offline)
    NextUpController.FULL -> stringResource(R.string.next_up_full)
    NextUpController.READ_FAILED -> stringResource(R.string.next_up_read_failed)
    NextUpController.CHANGE_FAILED -> stringResource(R.string.next_up_change_failed)
    else -> e
}

/** To-dos and Notes, as the Library's kind chips are drawn. */
@Composable
private fun Tabs(notes: Boolean, onPick: (Boolean) -> Unit) {
    val p = Nekko.palette
    Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(false to R.string.next_up_todos, true to R.string.next_up_notes).forEach { (isNotes, label) ->
            val on = isNotes == notes
            Box(
                Modifier
                    .heightIn(min = 48.dp)
                    .clip(RoundedCornerShape(24.dp))
                    .background(if (on) p.accentSoft else p.surface2)
                    .clickable(role = Role.Tab) { onPick(isNotes) }
                    .padding(horizontal = 16.dp)
                    .semantics { selected = on }
                    .testTag(if (isNotes) "nextUp.tab.notes" else "nextUp.tab.todos"),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(label), style = MaterialTheme.typography.labelLarge, color = if (on) p.accent else p.inkSoft) }
        }
    }
}

@Composable
private fun Empty(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = Nekko.palette.inkSoft, modifier = Modifier.padding(vertical = 8.dp).testTag("nextUp.empty"))
}

/** "To-do deleted." and Undo, for a few seconds at the top of the list. */
@Composable
private fun UndoLine(message: Int, undo: () -> Unit) {
    val p = Nekko.palette
    Row(Modifier.heightIn(min = 48.dp).testTag("nextUp.undoLine"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(message), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        TextButton(onClick = undo, modifier = Modifier.testTag("nextUp.undo")) {
            Text(stringResource(R.string.next_up_undo), style = MaterialTheme.typography.labelMedium, color = p.accent)
        }
    }
}

@Composable
private fun quietFieldColors() = Nekko.palette.let { p ->
    TextFieldDefaults.colors(
        focusedContainerColor = p.surface2, unfocusedContainerColor = p.surface2, disabledContainerColor = p.surface2,
        focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent,
        cursorColor = p.accent,
    )
}

/** Where a new to-do or note is typed: Enter adds a to-do; a note has its own Save note. */
@Composable
private fun Capture(placeholder: String, multiline: Boolean, enabled: Boolean, tag: String, onAdd: (String) -> Unit) {
    val p = Nekko.palette
    var text by rememberSaveable { mutableStateOf("") }
    fun submit() {
        if (text.isBlank()) return
        onAdd(text)
        text = ""
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextField(
            value = text,
            onValueChange = { text = it },
            placeholder = { Text(placeholder) },
            singleLine = !multiline,
            minLines = if (multiline) 3 else 1,
            maxLines = if (multiline) 8 else 1,
            enabled = enabled,
            keyboardOptions = if (multiline) KeyboardOptions.Default else KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            colors = quietFieldColors(),
            shape = RoundedCornerShape(if (multiline) 16.dp else 24.dp),
            trailingIcon = if (multiline) null else ({
                AnimatedVisibility(text.isNotBlank(), enter = fadeIn(), exit = fadeOut()) {
                    TextButton(onClick = { submit() }, modifier = Modifier.testTag("$tag.add")) {
                        Text(stringResource(R.string.next_up_add), color = p.accent)
                    }
                }
            }),
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag),
        )
        if (multiline) {
            AnimatedVisibility(text.isNotBlank(), enter = fadeIn(), exit = fadeOut()) {
                TextButton(onClick = { submit() }, enabled = enabled, modifier = Modifier.testTag("$tag.save")) {
                    Text(stringResource(R.string.next_up_save_note), color = p.accent)
                }
            }
        }
    }
}

@Composable
private fun TodoRow(t: NotebookTodo, enabled: Boolean, modifier: Modifier, onToggle: () -> Unit, onEdit: (String) -> Unit, onDelete: () -> Unit) {
    val p = Nekko.palette
    var editing by rememberSaveable(t.id) { mutableStateOf(false) }
    var draft by rememberSaveable(t.id) { mutableStateOf(t.text) }
    val deleteCd = stringResource(R.string.next_up_delete_cd, t.text)
    val editCd = stringResource(R.string.next_up_edit_cd, t.text)
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("nextUp.todo.${t.id}"), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(
            checked = t.done, onCheckedChange = { onToggle() }, enabled = enabled,
            colors = CheckboxDefaults.colors(checkedColor = p.accent, uncheckedColor = p.inkSoft, checkmarkColor = p.accentInk),
            modifier = Modifier.semantics { contentDescription = t.text }.testTag("nextUp.todo.check"),
        )
        if (editing) {
            TextField(
                value = draft, onValueChange = { draft = it }, singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { if (draft.isNotBlank() && draft.trim() != t.text) onEdit(draft); editing = false }),
                colors = quietFieldColors(), shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f).testTag("nextUp.todo.field"),
            )
        } else {
            Text(
                t.text,
                style = MaterialTheme.typography.bodyLarge,
                color = if (t.done) p.inkFaint else p.ink,
                textDecoration = if (t.done) TextDecoration.LineThrough else null,
                modifier = Modifier.weight(1f).clickable(enabled = enabled && !t.done, onClickLabel = editCd) { draft = t.text; editing = true }.padding(vertical = 8.dp),
            )
        }
        IconButton(onClick = onDelete, enabled = enabled, modifier = Modifier.testTag("nextUp.todo.delete")) {
            Icon(Icons.Outlined.Close, contentDescription = deleteCd, tint = p.inkSoft)
        }
    }
}

@Composable
private fun NoteRow(n: NotebookNote, enabled: Boolean, modifier: Modifier, onSave: (String) -> Unit, onDelete: () -> Unit) {
    val p = Nekko.palette
    var editing by rememberSaveable(n.id) { mutableStateOf(false) }
    var draft by rememberSaveable(n.id) { mutableStateOf(n.text) }
    val editCd = stringResource(R.string.next_up_edit_cd, n.text.lineSequence().first())
    Column(modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("nextUp.note.${n.id}"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (editing) {
            TextField(
                value = draft, onValueChange = { draft = it }, minLines = 2, maxLines = 12,
                colors = quietFieldColors(), shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth().testTag("nextUp.note.field"),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = { onSave(draft); editing = false }, enabled = enabled && draft.isNotBlank(), modifier = Modifier.testTag("nextUp.note.save")) {
                    Text(stringResource(R.string.next_up_save), color = p.accent)
                }
                TextButton(onClick = { draft = n.text; editing = false }) { Text(stringResource(R.string.next_up_cancel), color = p.inkSoft) }
            }
        } else {
            Text(
                n.text, style = MaterialTheme.typography.bodyLarge, color = p.ink,
                modifier = Modifier.fillMaxWidth().clickable(enabled = enabled, onClickLabel = editCd) { draft = n.text; editing = true },
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(ago(n.updatedAt), style = MaterialTheme.typography.labelSmall, color = p.inkFaint, modifier = Modifier.weight(1f))
            TextButton(onClick = onDelete, enabled = enabled, modifier = Modifier.testTag("nextUp.note.delete")) {
                Text(stringResource(R.string.next_up_delete), style = MaterialTheme.typography.labelMedium, color = p.inkSoft)
            }
        }
    }
}

private fun ago(ms: Long): String =
    DateUtils.getRelativeTimeSpanString(ms, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()
