package com.nekko.android.ui.screens

import android.text.format.DateUtils
import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.R
import com.nekko.android.beyond.WaitingAutomationsController
import com.nekko.android.data.ComputersRepository
import com.nekko.android.ui.previews.PreviewWindow
import com.nekko.android.ui.security.PendingStepUp
import com.nekko.android.ui.security.StepUpSheet
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.WaitingAutomation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** [computerId]'s waiting automations, read now, on reconnect and on every change there. */
@Composable
internal fun rememberWaiting(repo: ComputersRepository, computerId: String?): WaitingAutomationsController {
    val w = remember(repo, computerId) {
        WaitingAutomationsController(
            repo.chatCaller(computerId),
            { repo.state.value.let { it.activeId == computerId && it.conn == RelayState.ONLINE } },
            { channel, args, stepUp -> repo.changeOn(computerId.orEmpty(), channel, args, stepUp) },
        )
    }
    val c by repo.state.collectAsStateWithLifecycle()
    val online = c.activeId == computerId && c.conn == RelayState.ONLINE
    LaunchedEffect(w, online) { if (online) w.load() }
    LaunchedEffect(w) { repo.automationChanges.collect { (id, _) -> if (id == computerId) w.load() } }
    return w
}

/** One waiting automation, on top of the Automations list. */
@Composable
internal fun WaitingRow(q: WaitingAutomation, onOpen: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.surface).clickable(onClick = onOpen).padding(12.dp)
            .testTag("automations.waiting"),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = p.warning)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(q.name.ifEmpty { stringResource(R.string.automation_unnamed) }, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = p.ink)
            if (q.step.isNotEmpty()) Text(q.step, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(stringResource(R.string.automation_see_question), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = p.accent,
                modifier = Modifier.padding(top = 4.dp))
        }
    }
}

/**
 * What one run asks before it goes on: all of it, then yes or not now (#5806,
 * the iPhone's `AutomationQuestionView`). The answer names the exact question
 * on screen, and what is on screen never changes by itself: a new question is
 * shown only when the person asks for it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AutomationQuestionScreen(repo: ComputersRepository, computerId: String, runId: String, onBack: () -> Unit) {
    val p = Nekko.palette
    val res = LocalResources.current
    val scope = rememberCoroutineScope()
    val c by repo.state.collectAsStateWithLifecycle()
    val computer = c.computers.firstOrNull { it.id == computerId }?.name ?: stringResource(R.string.your_computer)
    val w = rememberWaiting(repo, computerId)
    val s by w.state.collectAsStateWithLifecycle()
    // The notification can be about another paired computer than the one in use.
    LaunchedEffect(computerId, c.ready) { if (c.ready && repo.state.value.activeId != computerId) repo.connect(computerId) }

    /** The question on screen: what an answer is given to. */
    var shown by remember(w) { mutableStateOf<WaitingAutomation?>(null) }
    var over by remember(w) { mutableStateOf<WaitingAutomation.Reply?>(null) }
    var busy by remember(w) { mutableStateOf(false) }
    var failed by remember { mutableStateOf<String?>(null) }
    var stepUp by remember { mutableStateOf<PendingStepUp?>(null) }
    var file by remember(w) { mutableStateOf<WaitingAutomation.File?>(null) }
    var text by rememberSaveable(shown?.hash) { mutableStateOf(shown?.text.orEmpty()) }
    val now = s.runs.firstOrNull { it.runId == runId }
    // It asks about something else now than what is on screen.
    val moved = shown != null && now != null && now.hash != shown?.hash
    // The first question shows by itself. After that a new one waits to be looked at, and one that is gone says so.
    LaunchedEffect(s, busy) {
        if (over != null || !s.loaded || s.error != null || !s.supported) return@LaunchedEffect
        if (shown == null) { if (now != null) shown = now else over = WaitingAutomation.Reply.ANSWERED }
        else if (now == null && !busy) over = WaitingAutomation.Reply.ANSWERED
    }

    fun answer(q: WaitingAutomation, yes: Boolean) {
        if (busy || moved) return
        busy = true
        val send: suspend (StepUpProof?) -> Unit = { proof ->
            when (val reply = w.answer(q, yes, text, proof)) {
                WaitingAutomation.Reply.COUNTED -> onBack()
                WaitingAutomation.Reply.CHANGED -> Unit // The question there now is read again: [moved] says so.
                else -> over = reply
            }
        }
        scope.launch {
            try {
                send(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if ((e as? RelayException)?.refusal?.asksForStepUp == true) {
                    stepUp = PendingStepUp(res.getString(R.string.automation_step_up, computer)) { proof -> send(proof) }
                } else {
                    failed = e.message.orEmpty()
                    w.load()
                }
            } finally {
                busy = false
            }
        }
    }

    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                title = {
                    Text(shown?.name?.ifEmpty { null } ?: stringResource(R.string.automation_unnamed), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() })
                },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.settings_back)) } },
            )
        },
        bottomBar = {
            val q = shown
            if (q != null && over == null) Column(
                Modifier.fillMaxWidth().background(p.paper).navigationBarsPadding().imePadding().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (moved) {
                    Text(stringResource(R.string.automation_changed), style = MaterialTheme.typography.bodyMedium, color = p.ink)
                    Button(onClick = { shown = now }, colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("question.look")) { Text(stringResource(R.string.automation_look_again)) }
                } else {
                    q.block?.let {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Icon(Icons.Outlined.VisibilityOff, contentDescription = null, tint = p.inkSoft)
                            Text(reason(it, computer), style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f).testTag("question.blocked"))
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(onClick = { answer(q, false) }, enabled = !busy, modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("question.no")) {
                            Text(stringResource(R.string.automation_no), color = p.ink)
                        }
                        if (q.block == null) Button(
                            onClick = { answer(q, true) }, enabled = !busy && !(q.editable && text.isBlank()),
                            colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk),
                            modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("question.yes"),
                        ) { if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = p.accentInk, strokeWidth = 2.dp) else Text(stringResource(R.string.automation_yes)) }
                    }
                }
            }
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(pad), contentAlignment = Alignment.TopCenter) {
            val q = shown
            when {
                over != null -> Ended(over == WaitingAutomation.Reply.EXPIRED)
                q != null -> Question(q, text, enabled = !busy && !moved, onText = { text = it }, onFile = { file = it })
                !s.supported -> Note(stringResource(R.string.automation_answer_on, computer), stringResource(R.string.automation_needs_newer, computer))
                s.error != null -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Note(stringResource(R.string.automation_read_failed), s.error.orEmpty())
                    TextButton(onClick = { scope.launch { w.load() } }) { Text(stringResource(R.string.automation_try_again)) }
                }
                else -> CircularProgressIndicator(Modifier.padding(24.dp), color = p.accent)
            }
        }
    }
    file?.let { f ->
        val q = shown ?: return@let
        val loader = remember(w, q.hash) { w.files(q) }
        PreviewWindow(f.link.copy(detail = Formatter.formatShortFileSize(LocalContext.current, f.size)), q.runId, loader, onDismiss = { file = null })
    }
    stepUp?.let { pending -> StepUpSheet(repo, pending, onDone = { stepUp = null }, onDismiss = { stepUp = null }) }
    failed?.let { m ->
        AlertDialog(
            onDismissRequest = { failed = null },
            title = { Text(stringResource(R.string.automation_not_sent)) },
            text = { Text(m) },
            confirmButton = { TextButton(onClick = { failed = null }) { Text(stringResource(R.string.settings_ok)) } },
        )
    }
}

@Composable
private fun Question(q: WaitingAutomation, text: String, enabled: Boolean, onText: (String) -> Unit, onFile: (WaitingAutomation.File) -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    Column(
        Modifier.widthIn(max = 720.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = p.warning, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.automation_waiting_for_you), style = MaterialTheme.typography.labelLarge, color = p.warning)
        }
        Text(q.step.ifEmpty { stringResource(R.string.automation_needs_yes) }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, color = p.ink,
            modifier = Modifier.semantics { heading() })
        if (q.changed) Text(stringResource(R.string.automation_file_changed), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
        if (q.editable && q.block == null) {
            val label = stringResource(R.string.automation_will_use)
            OutlinedTextField(text, onText, enabled = enabled, minLines = 6, modifier = Modifier.fillMaxWidth().testTag("question.edit").semantics { contentDescription = label })
        } else if (q.text.isNotEmpty()) SelectionContainer {
            Text(q.text, style = MaterialTheme.typography.bodyLarge, color = p.ink,
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.surface).padding(14.dp).testTag("question.text"))
        }
        q.files.forEach { f ->
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.surface).clickable(enabled = enabled && f.block == null) { onFile(f) }
                    .heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp).testTag("question.file"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(if (f.block == null) Icons.Outlined.Description else Icons.Outlined.VisibilityOff, contentDescription = null, tint = p.inkSoft)
                Column(Modifier.weight(1f)) {
                    Text(f.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink)
                    Text(Formatter.formatShortFileSize(context, f.size), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                }
                if (f.block == null) Text(stringResource(R.string.automation_open), style = MaterialTheme.typography.labelLarge, color = p.accent)
            }
        }
        q.expiresAt?.let {
            val at = DateUtils.formatDateTime(context, it, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_NO_YEAR)
            Text(stringResource(R.string.automation_deadline, at), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
    }
}

@Composable
private fun reason(why: WaitingAutomation.Block, computer: String): String = when (why) {
    WaitingAutomation.Block.Hidden -> stringResource(R.string.automation_block_hidden, computer)
    WaitingAutomation.Block.Size -> stringResource(R.string.automation_block_size, computer)
    is WaitingAutomation.Block.Kind -> stringResource(R.string.automation_block_kind, why.name, computer)
    WaitingAutomation.Block.Other -> stringResource(R.string.automation_block_other, computer)
}

@Composable
private fun Ended(expired: Boolean) = Note(
    stringResource(if (expired) R.string.automation_expired else R.string.automation_gone),
    stringResource(if (expired) R.string.automation_expired_detail else R.string.automation_gone_detail),
)

@Composable
private fun Note(title: String, detail: String) {
    val p = Nekko.palette
    Column(Modifier.fillMaxWidth().padding(24.dp).testTag("question.note"), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, color = p.ink, textAlign = TextAlign.Center)
        Text(detail, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, textAlign = TextAlign.Center)
    }
}
