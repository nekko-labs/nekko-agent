package com.nekko.android.ui.chat

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.HourglassEmpty
import androidx.compose.material.icons.outlined.PauseCircle
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ChatMessage
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.StoppedReply
import com.nekko.protocol.UsageLimit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

object StoppedReplyTags {
    const val CARD = "stoppedReply"
    const val WHEN = "stoppedReply.when"
    const val RESUME = "stoppedReply.resume"
    const val EDIT = "stoppedReply.edit"
    const val EDITOR = "stoppedReply.editor"
    const val SEND = "stoppedReply.send"
}

/**
 * Why the chat's last reply ended early, under the transcript: the usage limit, a stop, a cut-off or an
 * error, with when the limit resets and the way on (the iPhone's `StoppedReplyNotice`, the desktop's
 * `describeInterruption`). [onResume] and [onEdit] are null where the chat only shows here (a saved copy,
 * a sub-agent's chat, an archived one) or, for [onEdit], where there is no prompt of the person's to edit.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StoppedReplyCard(
    stopped: StoppedReply,
    /** The chat's settings were changed since the stopped turn began. */
    changed: Boolean,
    prompt: ChatMessage?,
    onResume: (() -> Unit)?,
    onEdit: (suspend (ChatMessage, String) -> Unit)?,
    loadLimits: suspend () -> ProviderLimits?,
    clock: () -> Long = System::currentTimeMillis,
) {
    val p = Nekko.palette
    val context = LocalContext.current
    val failedWords = stringResource(R.string.chat_stopped_failed)
    var now by remember { mutableLongStateOf(clock()) }
    var limits by remember(stopped.message) { mutableStateOf<ProviderLimits?>(null) }
    var failure by remember(stopped) { mutableStateOf<String?>(null) }
    var editing by rememberSaveable(prompt?.id) { mutableStateOf(false) }
    val limit = stopped.kind == StoppedReply.Kind.LIMIT
    LaunchedEffect(stopped) {
        // A limit whose message names no reset time asks for the provider's own windows, once.
        if (limit && stopped.resetAt == null && !stopped.hasReset && onResume != null) limits = loadLimits()
        // The words change when the reset time comes.
        while (limit) {
            delay(30_000)
            now = clock()
        }
    }
    val named = stopped.resetAt ?: if (limit && !stopped.hasReset) UsageLimit.resetAt(stopped.message, limits, now) else null
    val hasReset = stopped.hasReset || (stopped.resetAt?.let { it <= now } ?: false)
    val resetAt = named?.takeIf { !hasReset }
    val tone = if (stopped.continues) p.warning else p.danger
    fun time(at: Long): String = DateUtils.formatDateTime(
        context, at,
        DateUtils.FORMAT_SHOW_TIME or if (DateUtils.isToday(at)) 0 else DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_ALL,
    )

    NCard(Modifier.testTag(StoppedReplyTags.CARD), border = tone.copy(alpha = 0.35f)) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    when (stopped.kind) {
                        StoppedReply.Kind.LIMIT -> Icons.Outlined.HourglassEmpty
                        StoppedReply.Kind.PAUSED -> Icons.Outlined.PauseCircle
                        else -> Icons.Outlined.ErrorOutline
                    },
                    contentDescription = null, tint = tone, modifier = Modifier.size(20.dp),
                )
                Text(
                    stringResource(
                        when (stopped.kind) {
                            StoppedReply.Kind.LIMIT -> R.string.chat_stopped_limit
                            StoppedReply.Kind.PAUSED -> R.string.chat_stopped_paused
                            StoppedReply.Kind.INTERRUPTED -> R.string.chat_stopped_interrupted
                            StoppedReply.Kind.FAILED -> R.string.chat_stopped_failed
                        },
                    ),
                    style = MaterialTheme.typography.titleSmall, color = tone, modifier = Modifier.semantics { heading() },
                )
            }
            SelectionContainer {
                Text(
                    when (stopped.kind) {
                        StoppedReply.Kind.PAUSED ->
                            stringResource(if (stopped.nothingWritten) R.string.chat_stopped_nothing_detail else R.string.chat_stopped_paused_detail)
                        StoppedReply.Kind.INTERRUPTED -> stringResource(R.string.chat_stopped_interrupted_detail)
                        else -> stopped.message
                    },
                    style = MaterialTheme.typography.bodySmall, color = p.inkSoft,
                )
            }
            val on = stopped.continueAt
            val whenWords = when {
                on != null -> stringResource(R.string.chat_stopped_by_itself, time(on))
                hasReset -> stringResource(R.string.chat_stopped_has_reset)
                resetAt != null -> stringResource(R.string.chat_stopped_resets, time(resetAt))
                else -> null
            }
            whenWords?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = p.ink, fontWeight = FontWeight.Medium, modifier = Modifier.testTag(StoppedReplyTags.WHEN))
            }
            failure?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
        }
        if (onResume != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val resume = {
                    failure = null
                    try { onResume() } catch (e: Exception) { failure = e.message ?: failedWords }
                }
                val label = stringResource(
                    when {
                        !stopped.continues -> R.string.chats_retry
                        changed -> R.string.chat_stopped_continue_changes
                        else -> R.string.chats_continue
                    },
                )
                val size = Modifier.heightIn(min = 48.dp).testTag(StoppedReplyTags.RESUME)
                // Before the limit resets a retry most likely stops again, so it stays quiet.
                if (resetAt != null) OutlinedButton(onClick = resume, modifier = size) { Text(label) } else Button(onClick = resume, modifier = size) { Text(label) }
                if (prompt != null && onEdit != null) {
                    OutlinedButton(onClick = { editing = true }, modifier = Modifier.heightIn(min = 48.dp).testTag(StoppedReplyTags.EDIT)) {
                        Text(stringResource(R.string.chat_stopped_edit))
                    }
                }
            }
        }
    }
    if (editing && prompt != null && onEdit != null) EditPromptDialog(prompt, onEdit) { editing = false }
}

/** The prompt's words, to change and send again in its place. Closes once the computer has cut the chat and taken it. */
@Composable
private fun EditPromptDialog(prompt: ChatMessage, onSend: suspend (ChatMessage, String) -> Unit, onClose: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var text by rememberSaveable(prompt.id) { mutableStateOf(prompt.skill?.second ?: prompt.content) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(stringResource(R.string.chat_stopped_edit)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                prompt.skill?.let { Text("/${it.first}", style = MaterialTheme.typography.labelLarge, color = p.accent) }
                OutlinedTextField(text, { text = it }, enabled = !busy, minLines = 3, maxLines = 10, modifier = Modifier.fillMaxWidth().testTag(StoppedReplyTags.EDITOR))
                Text(stringResource(R.string.chat_stopped_edit_note), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                failure?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    busy = true
                    failure = null
                    scope.launch {
                        try {
                            onSend(prompt, text.trim())
                            onClose()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            failure = e.message ?: resources.getString(R.string.chat_stopped_failed)
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy && (text.isNotBlank() || prompt.images.isNotEmpty() || prompt.skill != null),
                modifier = Modifier.testTag(StoppedReplyTags.SEND),
            ) { Text(stringResource(R.string.chat_stopped_save_send)) }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text(stringResource(R.string.chat_cancel)) } },
    )
}
