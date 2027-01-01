package com.nekko.android.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.chat.MarkdownStyling
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.CopyCheck
import com.nekko.protocol.Keep
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.SharedProblem
import com.nekko.protocol.TextMerge
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The text of a shared file while someone with Can edit changes it (#5727). A pause keeps it on this phone, ten quiet
 * seconds (or Done, or leaving) send it; [SharedEdits] holds those rules. What someone else saved meanwhile goes in
 * under the caret, but never in the middle of a word the keyboard is still composing.
 */
internal class SharedEditing(private val id: String, private val edits: SharedEdits, private val scope: CoroutineScope, text: String, selection: TextRange = TextRange.Zero) {
    var value by mutableStateOf(TextFieldValue(TextMerge.lf(text), selection))
        private set
    /** What the copy held when this text was last in step with it. */
    private var from = value.text
    private val waiting = ArrayDeque<SharedEdits.Arrival>()
    private var pause: Job? = null
    private val listening = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        edits.arrivals.collect { a ->
            if (a.copy.id != id) return@collect
            waiting += a
            if (pause?.isActive != true || value.composition == null) takeIn()
        }
    }

    fun change(next: TextFieldValue) {
        val typed = next.text != value.text
        value = next
        if (value.composition == null) takeIn()
        if (!typed) return
        pause?.cancel()
        pause = scope.launch {
            delay(SharedEdits.KEEP_MS)
            keep()
            edits.sendSoon(id, SharedEdits.SEND_MS)
        }
    }

    private fun takeIn() {
        while (true) {
            val a = waiting.removeFirstOrNull() ?: return
            val was = value.text
            val now = TextMerge.lf(a.written)
            val text = if (was == TextMerge.lf(a.read)) now else TextMerge.merge(TextMerge.lf(a.read), was, now).text
            from = now
            if (text != was) value = TextFieldValue(text, TextRange(TextMerge.follow(was, text, value.selection.start), TextMerge.follow(was, text, value.selection.end)))
        }
    }

    private suspend fun keep() {
        takeIn()
        val text = value.text
        if (edits.type(id, text, from) == text) from = text
    }

    /** Leaving the page, or the app: what is typed is kept and sent now. */
    fun flush() {
        pause?.cancel()
        scope.launch {
            keep()
            if (edits.isUnsent(id)) edits.sendSoon(id, 0)
        }
    }

    /** The file goes live (#5722): lets go of it, answering what the copy held when the text here was last in step with it. */
    fun handOver(): String {
        pause?.cancel()
        listening.cancel()
        return from
    }

    /** Done: keeps and sends, then lets go of the file. */
    suspend fun close() {
        pause?.cancel()
        keep()
        listening.cancel()
        if (edits.isUnsent(id)) edits.sendSoon(id, 0)
    }
}

/**
 * The file's own text, as it is written: what a preview draws from. With [live] the others' carets are over it, and
 * whoever only views can read along. One field throughout, so going live never takes the keyboard away.
 */
@Composable
internal fun SharedEditor(value: TextFieldValue, onChange: (TextFieldValue) -> Unit, live: LiveEditing?, readOnly: Boolean, typing: Boolean, markdown: Boolean, plain: Boolean, still: Boolean) {
    val p = Nekko.palette
    val focus = remember { FocusRequester() }
    val manager = LocalFocusManager.current
    val label = stringResource(R.string.library_edit_field)
    LaunchedEffect(Unit) { if (typing) focus.requestFocus() }
    // Following someone is reading: this phone's own caret must not pull the page back.
    LaunchedEffect(live?.following) { if (live?.following != null) manager.clearFocus() }
    val field: @Composable (Modifier, (TextLayoutResult) -> Unit) -> Unit = { modifier, onLayout ->
        BasicTextField(
            value, onChange, modifier.focusRequester(focus).semantics { contentDescription = label }.testTag("library.edit.field"),
            readOnly = readOnly,
            textStyle = if (markdown || plain) MaterialTheme.typography.bodyLarge.copy(color = p.ink) else MaterialTheme.typography.bodySmall.copy(color = p.ink, fontFamily = FontFamily.Monospace),
            cursorBrush = SolidColor(p.accent),
            keyboardOptions = if (markdown || plain) KeyboardOptions(KeyboardCapitalization.Sentences) else KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false),
            visualTransformation = if (markdown) remember(p) { MarkdownStyling(p.inkFaint, p.accent, p.code) } else VisualTransformation.None,
            onTextLayout = onLayout,
        )
    }
    // A layout this tall is past what Compose can place, so such a file scrolls inside its field, without carets.
    val tall = remember(value.text.length / 512) { value.text.count { it == '\n' } + value.text.length / 24 > MAX_ROWS }
    if (tall) return field(Modifier.fillMaxSize().imePadding().padding(horizontal = 20.dp, vertical = 12.dp)) {}
    val scroll = rememberScrollState()
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val page = maxHeight - 24.dp
        Box(Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 20.dp, vertical = 12.dp)) {
            field(Modifier.fillMaxWidth().heightIn(min = page).liveSelections(live) { layout }) { layout = it }
            live?.let { LiveCarets(it, layout, still) }
        }
        live?.let { LiveFollowing(it, layout, scroll, with(LocalDensity.current) { 12.dp.toPx() }, still) }
    }
}

private const val MAX_ROWS = 2_000

/** Whether an edit made here is waiting on something [check] found. */
internal fun isHeld(check: CopyCheck?, unsent: Boolean) = unsent && (check == CopyCheck.Conflict || check == CopyCheck.Refused || check == CopyCheck.Gone || check is CopyCheck.Unchecked)

/** The line under a shared file's name; null says only that it is shared with you. */
@Composable
internal fun checkLine(check: CopyCheck?, held: Boolean, canEdit: Boolean): String? = when {
    held -> R.string.library_edit_not_sent
    check == CopyCheck.Gone -> R.string.library_edit_gone
    check == CopyCheck.Updated -> R.string.library_edit_updated
    check == CopyCheck.Sending -> R.string.library_edit_sending
    check == CopyCheck.Saved -> R.string.library_edit_saved
    check == CopyCheck.Current && canEdit -> R.string.library_edit_current
    else -> null
}?.let { stringResource(it) }

/** Why an edit is still here, and what can be done about it. */
@Composable
internal fun HeldBanner(check: CopyCheck?, onChoose: (Keep) -> Unit, onSendCopy: () -> Unit) = Banner(
    stringResource(
        when {
            check == CopyCheck.Conflict -> R.string.library_edit_conflict
            check == CopyCheck.Refused || check == CopyCheck.Unchecked(SharedProblem.DENIED) -> R.string.library_edit_refused
            check == CopyCheck.Gone -> R.string.library_edit_gone_unsent
            check == CopyCheck.Unchecked(SharedProblem.SIGN_IN) -> R.string.library_edit_sign_in
            else -> R.string.library_edit_offline
        },
    ),
    "library.edit.held", warn = true,
) {
    if (check == CopyCheck.Conflict) BannerButton(R.string.library_edit_keep_mine, "library.edit.mine") { onChoose(Keep.MINE) }
    if (check == CopyCheck.Conflict || check == CopyCheck.Refused) BannerButton(R.string.library_edit_use_theirs, "library.edit.theirs") { onChoose(Keep.THEIRS) }
    if (check != CopyCheck.Conflict) BannerButton(R.string.library_share_send_copy, "library.edit.copy", onSendCopy)
}

/** On the phone that shared it: what is shown has other people's edits, which the file on the computer doesn't. */
@Composable
internal fun OwnBanner(computer: String, conflict: Boolean, onChoose: (Keep) -> Unit, onComputers: () -> Unit) = Banner(
    stringResource(if (conflict) R.string.library_edit_own_conflict else R.string.library_edit_own, computer), "library.edit.own", warn = conflict,
) {
    if (conflict) {
        BannerButton(R.string.library_edit_computers, "library.edit.mine") { onChoose(Keep.MINE) }
        BannerButton(R.string.library_edit_use_theirs, "library.edit.theirs") { onChoose(Keep.THEIRS) }
    } else BannerButton(R.string.library_edit_computers, "library.edit.computers", onComputers)
}

@Composable
private fun Banner(text: String, tag: String, warn: Boolean, buttons: @Composable () -> Unit) {
    val p = Nekko.palette
    Column(Modifier.fillMaxWidth().background(if (warn) p.warningSoft else p.surface2).padding(start = 20.dp, end = 12.dp, top = 12.dp, bottom = 4.dp)) {
        Text(
            text, style = MaterialTheme.typography.bodyMedium, color = if (warn) p.warning else p.inkSoft,
            modifier = Modifier.padding(end = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag(tag),
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { buttons() }
    }
}

@Composable
private fun BannerButton(text: Int, tag: String, onClick: () -> Unit) =
    TextButton(onClick, Modifier.heightIn(min = 48.dp).testTag(tag), contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 0.dp)) {
        Text(stringResource(text), color = Nekko.palette.accent, modifier = Modifier.padding(end = 12.dp))
    }

/** Remove from Library, when changes made here never went out. */
@Composable
internal fun DiscardDialog(name: String, onRemove: () -> Unit, onKeep: () -> Unit) {
    val p = Nekko.palette
    AlertDialog(
        onKeep, containerColor = p.surface, modifier = Modifier.testTag("library.edit.discard"),
        title = { Text(stringResource(R.string.library_edit_discard_title)) }, text = { Text(stringResource(R.string.library_edit_discard_body, name)) },
        confirmButton = { TextButton(onRemove, Modifier.testTag("library.edit.discard.remove")) { Text(stringResource(R.string.library_share_remove), color = p.danger) } },
        dismissButton = { TextButton(onKeep, Modifier.testTag("library.edit.discard.keep")) { Text(stringResource(R.string.library_edit_discard_keep), color = p.accent) } },
    )
}
