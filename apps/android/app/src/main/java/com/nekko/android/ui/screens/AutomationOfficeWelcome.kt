package com.nekko.android.ui.screens

import android.animation.ValueAnimator
import android.content.ClipData
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.nekko.android.R
import com.nekko.android.beyond.AutomationsState
import com.nekko.android.data.PhonePrefs
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs

internal object AutomationWelcome {
    val dismissed = PhonePrefs.boolean("automation_office_dismissed", default = false)
    fun isAvailable(state: AutomationsState) = state.loaded && !state.loading && state.error == null && state.isEmpty

    // The overview is a sixth stop, between the last and first examples.
    fun swipe(selected: Int?, forward: Boolean): Int? =
        (if (selected == null) (if (forward) 0 else 4) else selected + if (forward) 1 else -1)
            .takeIf { it in jobs.indices }
}

private data class Job(@StringRes val title: Int, @StringRes val request: Int, val rows: List<List<Int>>, val run: List<Int> = rows.indices.toList(), val approval: Int = -1, val retry: Int = -1)
private fun row(vararg labels: Int) = labels.toList()
private val jobs = listOf(
    Job(R.string.office_job_0, R.string.office_request_0, listOf(row(R.string.office_0_0), row(R.string.office_0_1), row(R.string.office_0_2), row(R.string.office_0_3))),
    Job(R.string.office_job_1, R.string.office_request_1, listOf(row(R.string.office_1_0), row(R.string.office_1_1), row(R.string.office_1_2), row(R.string.office_1_3))),
    Job(R.string.office_job_2, R.string.office_request_2, listOf(row(R.string.office_2_0), row(R.string.office_2_1), row(R.string.office_2_2, R.string.office_2_3, R.string.office_2_4), row(R.string.office_2_5), row(R.string.office_wait_ok), row(R.string.office_2_7)), approval = 4),
    Job(R.string.office_job_3, R.string.office_request_3, listOf(row(R.string.office_3_0), row(R.string.office_3_1, R.string.office_3_2), row(R.string.office_3_3), row(R.string.office_3_4), row(R.string.office_3_5), row(R.string.office_3_6))),
    Job(R.string.office_job_4, R.string.office_request_4, listOf(row(R.string.office_4_0), row(R.string.office_4_1), row(R.string.office_4_2), row(R.string.office_4_3), row(R.string.office_wait_ok), row(R.string.office_4_4), row(R.string.office_4_5)), run = listOf(0, 1, 2, 3, 2, 3, 4, 5, 6), approval = 4, retry = 3),
)

@Composable
internal fun AutomationOfficeWelcome(pausedNote: String?, onDismiss: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val duration = scope.coroutineContext[MotionDurationScale]
    var foreground by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        foreground = true
        onPauseOrDispose { foreground = false }
    }
    val still = duration?.scaleFactor == 0f || !ValueAnimator.areAnimatorsEnabled() || !foreground
    var selected by rememberSaveable { mutableStateOf<Int?>(null) }
    // Setup text is intentionally not persisted, sent to a computer, or attached to an automation.
    var request by remember { mutableStateOf<String?>(null) }
    val title = stringResource(selected?.let { jobs[it].title } ?: R.string.office_welcome)
    val starter = selected?.let { stringResource(jobs[it].request) }.orEmpty()
    BackHandler(selected != null && request == null) { selected = null }

    BoxWithConstraints(Modifier.fillMaxSize().testTag("automations.office")) {
        val artHeight = if (selected == null) (maxHeight * .49f).coerceIn(120.dp, 330.dp)
            else (maxHeight - 376.dp).coerceIn(64.dp, 230.dp)
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            pausedNote?.let { Notice(it, Tone.WARNING) }
            AutomationOfficeArt(selected, still, Modifier.fillMaxWidth().height(artHeight)
                .clip(RoundedCornerShape(12.dp)).testTag("automations.art")
                .pointerInput(selected) {
                    var distance = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { distance = 0f },
                        onDragEnd = { if (abs(distance) >= 40.dp.toPx()) selected = AutomationWelcome.swipe(selected, distance < 0f) },
                    ) { _, delta -> distance += delta }
                }, onRoom = { selected = it })
            Row(Modifier.selectableGroup(), horizontalArrangement = Arrangement.Center) {
                val accents = officeJobColors
                jobs.forEachIndexed { i, job ->
                    val name = stringResource(job.title)
                    Box(
                        Modifier.size(48.dp).selectable(selected == i, role = Role.Tab, onClick = { selected = i })
                            .semantics { contentDescription = name }.testTag("automations.example.$i"),
                        contentAlignment = Alignment.Center,
                    ) {
                        Canvas(Modifier.size(20.dp)) {
                            if (selected == i) drawCircle(p.accentSoft)
                            drawCircle(accents[i], radius = if (selected == i) 5.dp.toPx() else 3.dp.toPx())
                        }
                    }
                }
            }
            Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold, color = p.ink)
            val index = selected
            if (index == null) {
                Text(stringResource(R.string.office_intro), Modifier.padding(top = 8.dp),
                    style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            } else {
                key(index) { OfficeFlow(jobs[index], still, Modifier.padding(top = 4.dp)) }
            }
            Button(onClick = { request = starter }, modifier = Modifier.padding(top = 8.dp).heightIn(min = 48.dp)) {
                Text(stringResource(if (index == null) R.string.office_make_first else R.string.office_start_example))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (index != null) {
                    TextButton(onClick = { request = "" }) { Text(stringResource(R.string.office_start_own)) }
                }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.office_not_now)) }
            }
        }
    }
    request?.let { initial -> OfficeSetupRequest(initial) { request = null } }
}

@Composable
private fun OfficeFlow(job: Job, still: Boolean, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    var current by remember { mutableIntStateOf(-1) }
    LaunchedEffect(job, still) {
        if (still) {
            current = job.run.size
        } else {
            current = -1
            delay(650)
            for ((index, step) in job.run.withIndex()) {
                current = index
                delay(if (step == job.approval) 1700 else 850)
            }
            current = job.run.size
        }
    }
    Column(modifier.fillMaxWidth().testTag("automations.flow"), horizontalAlignment = Alignment.CenterHorizontally) {
        job.rows.forEachIndexed { index, labels ->
            val active = !still && job.run.getOrNull(current) == index
            val finished = still || index in job.run.take(current.coerceAtLeast(0))
            val color = when {
                active && index == job.approval -> p.warning
                active -> p.accent
                finished -> p.info
                else -> p.line
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally)) {
                labels.forEach { res ->
                    Surface(
                        modifier = Modifier.weight(1f, fill = labels.size > 1), shape = RoundedCornerShape(8.dp),
                        color = if (active) p.accentSoft else p.surface2,
                    ) {
                        Text(stringResource(res), Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            color = p.ink, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            if (index < job.rows.lastIndex) {
                if (index == job.retry) {
                    Text(stringResource(R.string.office_retry), color = p.inkSoft, style = MaterialTheme.typography.labelSmall)
                } else {
                    val nextCount = job.rows[index + 1].size
                    Canvas(Modifier.fillMaxWidth().height(4.dp)) {
                        val count = maxOf(labels.size, nextCount)
                        for (i in 0 until count) {
                            val branch = size.width * (i + .5f) / count
                            drawLine(color, androidx.compose.ui.geometry.Offset(if (labels.size == 1) center.x else branch, 0f),
                                androidx.compose.ui.geometry.Offset(if (nextCount == 1) center.x else branch, size.height), 1.dp.toPx())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OfficeSetupRequest(initial: String, onClose: () -> Unit) {
    var draft by remember { mutableStateOf(initial) }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val title = stringResource(R.string.office_setup_title)
    var copied by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.office_setup_help))
                OutlinedTextField(draft, { draft = it; copied = false }, Modifier.fillMaxWidth().testTag("automations.request"),
                    label = { Text(stringResource(R.string.office_request_label)) }, minLines = 3, maxLines = 5)
            }
        },
        confirmButton = {
            TextButton(enabled = draft.isNotBlank(), onClick = {
                val text = draft
                scope.launch {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(title, text)))
                    copied = true
                }
            }) { Text(stringResource(if (copied) R.string.settings_copied else R.string.office_copy)) }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.office_close)) } },
    )
}
