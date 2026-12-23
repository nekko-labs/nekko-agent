package com.nekko.android.ui.chat

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.AgentRows
import com.nekko.protocol.AgentWatch
import com.nekko.protocol.Watchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.util.Date

/** The watcher's name: its PR, "Timer", or what Claude Code called it. */
@Composable
private fun watcherName(w: AgentWatch): String = when (w.kind) {
    AgentWatch.Kind.PR -> AgentRows.prLabel(w.url)?.first ?: stringResource(R.string.watch_pr)
    AgentWatch.Kind.TIMER -> stringResource(R.string.watch_timer)
    AgentWatch.Kind.CLIP -> stringResource(R.string.watch_clip)
    AgentWatch.Kind.BACKGROUND -> w.name?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.watch_background)
}

/** The scheduler looks every 15 s, so a minute's grace before calling it late. */
private fun late(w: AgentWatch, now: Long) = w.isTimedWakeUp && !w.pending && now - w.deadlineAt > 60_000
private fun left(w: AgentWatch, now: Long) = AgentRows.span(maxOf(0L, w.deadlineAt - now).toDouble())
private fun ran(w: AgentWatch, now: Long) = w.startedAt?.let { AgentRows.span(maxOf(0L, now - it).toDouble()) }

/** How it is doing, beside its name: what the checks do, and the time left or how long it has run. */
@Composable
private fun watcherStatus(w: AgentWatch, now: Long): String = when {
    w.kind == AgentWatch.Kind.BACKGROUND -> ran(w, now).orEmpty()
    w.pending -> stringResource(R.string.watch_waiting)
    w.kind == AgentWatch.Kind.CLIP -> AgentRows.clipStage(w.clipStage)
    else -> listOfNotNull(
        when (w.checks) {
            AgentWatch.Checks.PENDING -> R.string.watch_checks_running
            AgentWatch.Checks.FAILING -> R.string.watch_checks_failing
            AgentWatch.Checks.PASSING -> R.string.watch_checks_passed
            AgentWatch.Checks.NONE -> R.string.watch_checks_none
            null -> null
        }?.let { stringResource(it) },
        if (late(w, now)) stringResource(R.string.watch_overdue) else stringResource(R.string.watch_left, left(w, now)),
    ).joinToString(" · ")
}

@Composable
private fun watcherSubtitle(w: AgentWatch): String = when (w.kind) {
    AgentWatch.Kind.PR -> AgentRows.prLabel(w.url)?.second.orEmpty()
    AgentWatch.Kind.TIMER -> stringResource(R.string.watch_set_by_agent)
    AgentWatch.Kind.CLIP -> stringResource(R.string.watch_made_on_computer)
    AgentWatch.Kind.BACKGROUND -> stringResource(R.string.watch_claude_code)
}

@Composable
private fun watcherFacts(w: AgentWatch, now: Long): List<Pair<String, String>> {
    val context = LocalContext.current
    val at = android.text.format.DateFormat.getTimeFormat(context).format(Date(w.deadlineAt))
    val time = if (late(w, now)) "$at · " + stringResource(R.string.watch_overdue) else stringResource(R.string.watch_at_in, at, left(w, now))
    val wakes = stringResource(R.string.watch_wakes)
    return when (w.kind) {
        AgentWatch.Kind.PR -> listOfNotNull(
            when (w.checks) {
                AgentWatch.Checks.PENDING -> R.string.watch_running
                AgentWatch.Checks.FAILING -> R.string.watch_failing
                AgentWatch.Checks.PASSING -> R.string.watch_passed
                AgentWatch.Checks.NONE -> R.string.watch_none_yet
                null -> null
            }?.let { stringResource(R.string.watch_checks) to stringResource(it) },
            wakes to stringResource(R.string.watch_any_change),
            stringResource(R.string.watch_wakes_by) to time,
        )
        AgentWatch.Kind.TIMER -> listOf(wakes to time)
        AgentWatch.Kind.CLIP -> listOf(stringResource(R.string.watch_progress) to AgentRows.clipStage(w.clipStage), wakes to stringResource(R.string.watch_clip_ready))
        AgentWatch.Kind.BACKGROUND -> listOfNotNull(ran(w, now)?.let { stringResource(R.string.watch_running_for) to it }, wakes to stringResource(R.string.watch_when_ends))
    }
}

private fun watcherWhy(w: AgentWatch): Int = when {
    w.kind == AgentWatch.Kind.PR && w.auto -> R.string.watch_why_auto
    w.isTimedWakeUp -> R.string.watch_why_timed
    w.kind == AgentWatch.Kind.CLIP -> R.string.watch_why_clip
    else -> R.string.watch_why_background
}

/** What to say when a watcher could not be cancelled. */
private fun failure(resources: android.content.res.Resources, e: Exception): String = resources.getString(
    R.string.watch_cancel_failed,
    if (e is Watchers.StillWatching) resources.getString(R.string.watch_not_stopped) else e.message?.takeIf { it.isNotBlank() } ?: resources.getString(R.string.chat_reach_failed),
)

/**
 * What can still wake this chat, above the message box: one quiet line, folded when there are
 * several. Each opens to its details and Cancel (the iPhone's `WatcherLines`).
 */
@Composable
fun WatcherLines(watches: List<AgentWatch>, onCancel: suspend (String) -> Unit) {
    val active = Watchers.active(watches)
    if (active.isEmpty()) return
    var open by rememberSaveable { mutableStateOf(false) }
    var shown by rememberSaveable { mutableStateOf<String?>(null) }
    val now = rememberNow(true)
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        if (active.size == 1) {
            WatcherLine(active[0], now, alone = true) { shown = active[0].id }
        } else {
            val next = Watchers.nextWake(active)?.let { stringResource(R.string.watch_next, AgentRows.span(maxOf(0L, it - now).toDouble())) }
            val state = stringResource(if (open) R.string.chat_expanded else R.string.chat_collapsed)
            LineRow(
                stringResource(R.string.watch_things, active.size), next.takeIf { !open }, turned = open,
                modifier = Modifier.semantics { stateDescription = state }.testTag("chat.watchers"),
            ) { open = !open }
            if (open) active.forEach { w -> WatcherLine(w, now, alone = false) { shown = w.id } }
        }
    }
    active.firstOrNull { it.id == shown }?.let { WatcherSheet(it, now, onCancel) { shown = null } }
}

@Composable
private fun WatcherLine(w: AgentWatch, now: Long, alone: Boolean, onClick: () -> Unit) {
    val name = watcherName(w)
    // A name Claude Code wrote ("Wait for the deploy") already says what it does.
    LineRow(
        if (alone && w.isTimedWakeUp) stringResource(R.string.watch_named, name) else name,
        watcherStatus(w, now), late = late(w, now), icon = alone, label = stringResource(R.string.watch_details), modifier = Modifier.testTag("chat.watcher"), onClick = onClick,
    )
}

@Composable
private fun LineRow(name: String, status: String?, modifier: Modifier, late: Boolean = false, icon: Boolean = true, turned: Boolean = false, label: String? = null, onClick: () -> Unit) {
    val p = Nekko.palette
    val angle by animateFloatAsState(if (turned) 90f else 0f, label = "chevron")
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable(onClickLabel = label, role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp).padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (icon) Icon(Icons.Outlined.Visibility, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(18.dp)) else Spacer(Modifier.width(18.dp))
        // Side by side, or one above the other at large text sizes, where they would not both fit.
        val big = LocalDensity.current.fontScale > 1.3f
        val title: @Composable (Modifier) -> Unit = { m ->
            Text(name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink, maxLines = if (big) 2 else 1, overflow = TextOverflow.Ellipsis, modifier = m)
        }
        val state: @Composable () -> Unit = {
            if (!status.isNullOrEmpty()) Text(status, style = MaterialTheme.typography.bodySmall, color = if (late) p.warning else p.inkSoft, maxLines = if (big) 2 else 1)
        }
        if (big) {
            Column(Modifier.weight(1f).padding(vertical = 6.dp)) { title(Modifier); state() }
        } else {
            title(Modifier.weight(1f))
            state()
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(16.dp).rotate(angle))
    }
}

/** One watcher's facts, why it is there, and Cancel. It stays until the computer says the watcher is gone. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WatcherSheet(w: AgentWatch, now: Long, onCancel: suspend (String) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Nekko.palette.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        WatcherDetails(w, now, onCancel)
    }
}

/** The sheet's content, apart from the sheet so a screenshot test can draw it in place. */
@Composable
internal fun WatcherDetails(w: AgentWatch, now: Long, onCancel: suspend (String) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    val uri = LocalUriHandler.current
    var busy by remember(w.id) { mutableStateOf(false) }
    var failed by remember(w.id) { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp)) {
        Text(watcherName(w), style = MaterialTheme.typography.titleLarge, color = p.ink, modifier = Modifier.semantics { heading() })
        watcherSubtitle(w).takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.padding(top = 2.dp)) }
        Spacer(Modifier.padding(top = 12.dp))
        watcherFacts(w, now).forEach { (label, value) ->
            HorizontalDivider(color = p.line)
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics(mergeDescendants = true) {},
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(label, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
            }
        }
        HorizontalDivider(color = p.line)
        w.url?.takeIf { AgentRows.prLabel(it) != null }?.let { url ->
            TextButton(onClick = { runCatching { uri.openUri(url) } }, contentPadding = PaddingValues(0.dp), modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.watch_open_pr)) }
            HorizontalDivider(color = p.line)
        }
        w.lastError?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.warning, modifier = Modifier.padding(top = 12.dp)) }
        Text(stringResource(watcherWhy(w)), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(top = 12.dp))
        failed?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(top = 12.dp).testTag("watcher.failed")) }
        Button(
            onClick = {
                busy = true
                failed = null
                scope.launch {
                    try {
                        onCancel(w.id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        failed = failure(resources, e)
                    } finally {
                        busy = false
                    }
                }
            },
            enabled = !busy,
            colors = ButtonDefaults.buttonColors(containerColor = p.surface2, contentColor = p.danger, disabledContainerColor = p.surface2, disabledContentColor = p.inkFaint),
            modifier = Modifier.fillMaxWidth().padding(top = 16.dp).heightIn(min = 50.dp).testTag("watcher.cancel"),
        ) {
            Text(
                stringResource(
                    when {
                        busy -> R.string.watch_cancelling
                        failed != null -> R.string.watch_try_again
                        w.kind == AgentWatch.Kind.CLIP -> R.string.watch_cancel_clip
                        else -> R.string.watch_cancel
                    },
                ),
            )
        }
    }
}

/**
 * The chat list menu's **Cancel watchers…**, which opens the chat's watchers in place, each with
 * its own Cancel, and **Mark as done** ([onDone]; null when something else can still wake the chat).
 * [load] and [cancel] go to the chat's own computer; [onGone] runs once none is left.
 */
@Composable
internal fun WatcherMenu(load: suspend () -> List<AgentWatch>, cancel: suspend (String) -> Unit, onDone: (() -> Unit)?, onGone: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var open by remember { mutableStateOf(false) }
    var watches by remember { mutableStateOf<List<AgentWatch>?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    suspend fun read() {
        try {
            watches = load()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failed = e.message?.takeIf { it.isNotBlank() } ?: resources.getString(R.string.chat_reach_failed)
        }
    }
    LaunchedEffect(open) { if (open) { failed = null; read() } }
    Column {
        TextButton(onClick = { open = !open }, modifier = Modifier.testTag("chats.watchers")) {
            Icon(Icons.Filled.Close, contentDescription = null, modifier = Modifier.size(18.dp))
            Text(stringResource(if (open) R.string.watch_hide else R.string.watch_cancel_menu), modifier = Modifier.padding(start = 8.dp))
        }
        if (open) {
            val now = rememberNow(true)
            val list = watches
            if (list == null && failed == null) CircularProgressIndicator(Modifier.padding(start = 38.dp).size(20.dp), color = p.inkSoft, strokeWidth = 2.dp)
            if (list?.isEmpty() == true) Text(stringResource(R.string.watch_nothing), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(start = 38.dp))
            list?.forEach { w ->
                // Claude Code's own name for it is a sentence, so it is quoted.
                val own = w.kind == AgentWatch.Kind.BACKGROUND && !w.name.isNullOrEmpty()
                val label = stringResource(R.string.watch_cancel_named, watcherName(w).let { if (own) "“$it”" else it })
                val status = if (busy == w.id) stringResource(R.string.watch_cancelling) else watcherStatus(w, now)
                Column(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = busy == null, role = Role.Button) {
                        busy = w.id
                        failed = null
                        scope.launch {
                            try {
                                cancel(w.id)
                                read()
                                if (watches?.isEmpty() == true) onGone()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                failed = failure(resources, e)
                            } finally {
                                busy = null
                            }
                        }
                    }.heightIn(min = 48.dp).padding(start = 38.dp, top = 4.dp, bottom = 4.dp).semantics(mergeDescendants = true) { contentDescription = "$label. $status" }.testTag("chats.watcher"),
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(label, style = MaterialTheme.typography.bodyMedium, color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(status, style = MaterialTheme.typography.bodySmall, color = if (late(w, now)) p.warning else p.inkSoft)
                }
            }
            failed?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(start = 38.dp).testTag("chats.watchers.failed")) }
        }
        onDone?.let {
            TextButton(onClick = it, enabled = busy == null, modifier = Modifier.testTag("chats.done")) {
                Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(18.dp))
                Text(stringResource(R.string.watch_mark_done), modifier = Modifier.padding(start = 8.dp))
            }
        }
    }
}
