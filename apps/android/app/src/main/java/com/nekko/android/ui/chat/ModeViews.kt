package com.nekko.android.ui.chat

import com.nekko.android.ui.components.PermissionIcon

import androidx.compose.ui.platform.LocalResources
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.RichTooltip
import androidx.compose.material3.TooltipAnchorPosition
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.setProgress
import com.nekko.android.ui.simple.rememberReduceMotion
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AssistChip
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.IconButton
import androidx.compose.material.icons.outlined.Close
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nekko.android.R
import com.nekko.android.chat.ChatController
import com.nekko.android.chat.ChatUi
import com.nekko.android.data.ComputersState
import com.nekko.android.data.ModelPick
import com.nekko.android.data.modelGroups
import com.nekko.android.monitors.HardwareState
import com.nekko.android.ui.screens.ModelList
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ContextGauge
import com.nekko.android.chat.contextGauge
import com.nekko.protocol.Effort
import com.nekko.protocol.ModelEffort
import com.nekko.protocol.catalogEffort
import com.nekko.protocol.EngineStatus
import com.nekko.protocol.MonitorFormat
import com.nekko.protocol.MonitorTone
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.RunOption
import com.nekko.protocol.ModelServerSettings
import com.nekko.android.monitors.ServerActions
import com.nekko.protocol.ToolInfo
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Test tags the instrumented tests find the controls by. */
object ModeTags {
    const val MODEL_EFFORT = "chat.modelEffort"
    const val CONTEXT = "chat.context"
    const val CONTEXT_SHEET = "chat.context.sheet"
    const val LONG_CHAT = "chat.longChat"
    const val MONITOR = "chat.monitor"
    const val MONITOR_SHEET = "monitor.sheet"
    fun effort(e: Effort) = "modelEffort.${e.wire}"
}

// ---------------------------------------------------------------------------
// Gauges
// ---------------------------------------------------------------------------

/** A gauge's arc: [fraction] of a 240° sweep, open at the bottom. */
private fun DrawScope.gaugeArc(fraction: Float, color: Color, width: Float) {
    val inset = width / 2
    drawArc(
        color, startAngle = 150f, sweepAngle = 240f * fraction.coerceIn(0f, 1f), useCenter = false,
        topLeft = Offset(inset, inset), size = Size(size.width - width, size.height - width),
        style = Stroke(width, cap = StrokeCap.Round),
    )
}

@Composable
private fun toneColor(t: MonitorTone): Color = when (t) {
    MonitorTone.OK -> Nekko.palette.accent
    MonitorTone.WARN -> Nekko.palette.warning
    MonitorTone.HOT -> Nekko.palette.danger
}

/** Effort runs cool to hot: sky, indigo, violet, pink, amber. The desktop Effort slider's ramp (`EFFORT_RAMP` in ChatMetrics.tsx). */
private val EFFORT_RAMP = listOf(Color(0xFF38BDF8), Color(0xFF818CF8), Color(0xFFA855F7), Color(0xFFEC4899), Color(0xFFF97316))

/** Lit segments take the ramp colour at their own place on it; the rest are null. No level lights none. */
fun effortBarColors(level: Int?, count: Int): List<Color?> = List(count) { i ->
    if (level != null && i <= level) EFFORT_RAMP[Math.round((if (count > 1) i / (count - 1f) else 0f) * (EFFORT_RAMP.size - 1))] else null
}

private fun DrawScope.effortSegments(colors: List<Color?>, unlit: Color, top: Float) {
    if (colors.isEmpty()) return
    val gap = 2.dp.toPx()
    val h = 1.5.dp.toPx()
    val w = (size.width - gap * (colors.size - 1)) / colors.size
    if (w <= 0f) return
    colors.forEachIndexed { i, c ->
        drawRoundRect(c?.copy(alpha = 0.6f) ?: unlit, Offset(i * (w + gap), top), Size(w, h), CornerRadius(1.dp.toPx()))
    }
}

/**
 * How hard the model works, as a thin bar under the model chip's name: one
 * segment per level the model takes, lit in the Effort slider's colours. It
 * costs the chip no width, and stays thin and soft so it doesn't pull the eye. Put it after the chip's padding so it spans the content.
 */
@Composable
fun Modifier.effortUnderline(level: Int?, count: Int): Modifier {
    val unlit = Nekko.palette.inkFaint.copy(alpha = 0.2f)
    val colors = effortBarColors(level, count)
    return drawBehind { effortSegments(colors, unlit, size.height / 2 + 9.5.dp.toPx()) }
}

/** The effort bar on its own, for a chip that shows effort without a model name. */
@Composable
fun EffortBar(level: Int?, count: Int, width: Dp = 28.dp) {
    val unlit = Nekko.palette.inkFaint.copy(alpha = 0.2f)
    val colors = effortBarColors(level, count)
    Canvas(Modifier.size(width, 1.5.dp)) { effortSegments(colors, unlit, 0f) }
}

/** One reading as a dial: the arc fills with the load, the value in the middle, a caption (a temperature) under it. */
@Composable
fun RingDial(fraction: Double?, value: String, label: String, caption: String? = null, captionTone: MonitorTone = MonitorTone.OK, size: Dp = 64.dp) {
    val p = Nekko.palette
    val fill by animateFloatAsState((fraction ?: 0.0).toFloat(), label = "ring")
    val tone = toneColor(MonitorTone.of(fraction))
    val px = size.value
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.semantics(mergeDescendants = true) {
            contentDescription = label
            stateDescription = caption?.let { "$value, $it" } ?: value
        },
    ) {
        Box(Modifier.size(size), contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(size)) {
                val w = this.size.minDimension * 0.1f
                gaugeArc(1f, p.surface2, w)
                if (fraction != null) gaugeArc(fill, tone, w)
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(value, fontSize = (px * 0.22f).sp, fontWeight = FontWeight.SemiBold, color = if (fraction == null) p.inkFaint else p.ink, maxLines = 1)
                caption?.let {
                    Text(it, fontSize = (px * 0.16f).sp, color = if (captionTone == MonitorTone.OK) p.inkSoft else toneColor(captionTone), maxLines = 1)
                }
            }
        }
        Text(label, style = MaterialTheme.typography.labelSmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = size + 24.dp))
    }
}

@Composable
fun effortLabel(e: Effort): String = stringResource(
    when (e) {
        Effort.LOW -> R.string.effort_low
        Effort.MEDIUM -> R.string.effort_medium
        Effort.NORMAL -> R.string.effort_normal
        Effort.HIGH -> R.string.effort_high
        Effort.XHIGH -> R.string.effort_xhigh
        Effort.MAX -> R.string.effort_max
    },
)

// ---------------------------------------------------------------------------
// Model, effort and context: the row under the message box
// ---------------------------------------------------------------------------

/** The tool policy in plain words, as Simple shows it. Same values as the computer's own. */
fun asksTitleRes(mode: ChatMode) = when (mode) {
    ChatMode.ASK -> R.string.permission_simple_always_ask
    ChatMode.GUARDRAILS -> R.string.permission_simple_ask_when_matters
    ChatMode.YOLO -> R.string.permission_simple_no_restrictions
}

fun asksDetailRes(mode: ChatMode) = when (mode) {
    ChatMode.ASK -> R.string.simple_asks_detail_first
    ChatMode.GUARDRAILS -> R.string.simple_asks_detail_matters
    ChatMode.YOLO -> R.string.simple_asks_detail_own
}

/** Which halves of the model and effort control show: a chat with no model yet still offers the picker, whatever Simple hides. */
@Composable
private fun modelEffortShown(chat: ChatUi): Pair<Boolean, Boolean> {
    val simple = LocalSimple.current
    return (simple.shown("model") || chat.modelId == null) to simple.shown("effort")
}

private val RUN_OPTION_TITLES = mapOf(
    "autoModel" to "Choose the model automatically",
    "offline" to "Offline",
    "cloudOnly" to "Cloud only",
    "incognito" to "Incognito",
    "gitIsolation" to "Separate Git branch",
    "workMode" to "Work mode",
    "orchestrate" to "Orchestrate",
    "toolApproach" to "Tool style",
    "memory" to "Memory",
    "guidance" to "Project rules",
    "privacy" to "Privacy Shield",
)

private val RUN_VALUE_LABELS = mapOf(
    "default" to "Default",
    "better-review" to "Better review",
    "design" to "Design",
    "best-output" to "Best output",
    "list" to "List",
    "code" to "Code",
    "all" to "Everything",
    "project" to "Project",
    "off" to "Off",
    "rules" to "Rules",
    "root" to "Root files",
    "redact" to "On",
)

/** Incognito on reads as a warning, as on the desktop (#2600). It stays with this chat: a new chat never starts in it. */
internal fun runOptionWarns(option: RunOption, value: JsonElement?): Boolean = option.key == "incognito" && option.isOn(value)

/** One run setting: a switch, or a choice of its values. */
@Composable
internal fun RunOptionRow(option: RunOption, value: JsonElement?, onSet: (JsonElement) -> Unit) {
    val p = Nekko.palette
    val title = RUN_OPTION_TITLES[option.key] ?: option.key
    if (option.values.isEmpty()) {
        val warns = runOptionWarns(option, value)
        val row = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("run.${option.key}")
        Row(
            if (warns) row.background(p.warningSoft, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp) else row,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = MaterialTheme.typography.bodyMedium, color = if (warns) p.warning else p.ink, modifier = Modifier.weight(1f))
            Switch(
                checked = option.isOn(value),
                onCheckedChange = { onSet(JsonPrimitive(it)) },
                colors = if (warns) SwitchDefaults.colors(checkedTrackColor = p.warning) else SwitchDefaults.colors(),
                modifier = Modifier.semantics { contentDescription = title },
            )
        }
    } else {
        val current = option.shown(value) ?: option.values.first()
        Text(title, style = MaterialTheme.typography.bodyMedium, color = p.ink)
        Row(Modifier.fillMaxWidth().testTag("run.${option.key}"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            option.values.forEach { v ->
                FilterChip(selected = v == current, onClick = { onSet(option.wire(v, value)) }, label = { Text(RUN_VALUE_LABELS[v] ?: v) })
            }
        }
    }
}

/** The model and effort control beside Add; Simple may hide either part. */
@Composable
fun ChatModelControl(chat: ChatUi, enabled: Boolean, open: Boolean = false, modelEffort: ModelEffort?, onClick: () -> Unit) {
    val (model, effort) = modelEffortShown(chat)
    val levels = modelEffort?.levels.orEmpty()
    val showEffort = effort && levels.isNotEmpty() && (LocalSimple.current.expert || !model)
    if (model || showEffort) ModelEffortButton(chat, enabled, onClick, model, showEffort, open, levels)
}

/**
 * Simple's slim line above the message box once the chat fills most of its window: how many
 * tokens starting fresh saves, Start fresh (a new chat on the same model), and dismiss.
 */
@Composable
fun LongChatNudge(tokens: Long, onStartFresh: (() -> Unit)?, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    Row(
        modifier.fillMaxWidth().background(p.surface).padding(start = 16.dp, end = 4.dp).heightIn(min = 40.dp).testTag(ModeTags.LONG_CHAT),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            stringResource(R.string.simple_long_note, MonitorFormat.tokens(tokens)),
            style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.weight(1f).padding(vertical = 6.dp),
        )
        if (onStartFresh != null) TextButton(onClick = onStartFresh) { Text(stringResource(R.string.simple_start_fresh), color = p.accent) }
        IconButton(onClick = onDismiss) { Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.simple_dismiss), tint = p.inkFaint, modifier = Modifier.size(16.dp)) }
    }
}

/** The model's name over an effort bar (either can be hidden by Simple); opens the model and effort sheet. */
@Composable
private fun ModelEffortButton(chat: ChatUi, enabled: Boolean, onClick: () -> Unit, showModel: Boolean, showEffort: Boolean, open: Boolean, levels: List<Effort>) {
    val p = Nekko.palette
    val level = chat.effort?.let { levels.indexOf(it) }?.takeIf { it >= 0 }
    val name = chat.modelName ?: stringResource(R.string.model_choose)
    val label = stringResource(if (!showEffort) R.string.model_section else if (!showModel) R.string.effort_section else R.string.model_effort)
    val effort = level?.let { effortLabel(levels[it]) } ?: stringResource(R.string.effort_computer_default)
    Row(
        Modifier
            .liftedChip(open)
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp)
            .then(if (showEffort && showModel) Modifier.effortUnderline(level, levels.size) else Modifier)
            .testTag(ModeTags.MODEL_EFFORT)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = listOfNotNull(name.takeIf { showModel }, effort.takeIf { showEffort }).joinToString(", ")
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (showEffort && !showModel) EffortBar(level, levels.size)
        if (showModel) Text(name, style = Nekko.chip, color = if (enabled) p.ink else p.inkFaint, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
        ChipCaret()
    }
}

/** The chat's model, and its effort on a large dial with one stop per level. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ModelEffortSheet(
    chat: ChatUi,
    computers: ComputersState,
    onSet: suspend (providerId: String?, modelId: String?, effort: Effort?) -> Unit,
    onLoadModels: suspend () -> Unit,
    /** A provider's limits on the computer, under its name in the picker (#2950). */
    onLoadLimits: (suspend (String) -> com.nekko.protocol.ProviderLimits?)? = null,
    onRunOption: suspend (key: String, value: JsonElement) -> Unit,
    onLoadTools: suspend () -> List<ToolInfo>,
    onSetTool: suspend (name: String, on: Boolean) -> Unit,
    onDismiss: () -> Unit,
    onRevokeTool: suspend (tool: String) -> Unit = {},
    onForgetRecipient: suspend (recipient: String) -> Unit = {},
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var picking by remember { mutableStateOf(true) }
    var choosingTools by remember { mutableStateOf(false) }
    var choosingGrants by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf<Effort?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    val (showModel, allowEffort) = modelEffortShown(chat)
    val modelEffort = computers.models.catalogEffort(chat.providerId, chat.modelId)
    val showEffort = allowEffort && modelEffort?.levels.orEmpty().isNotEmpty()
    fun run(effort: Effort?, pick: ModelPick?) {
        if (saving) return
        saving = true
        error = null
        busy = effort
        scope.launch {
            try {
                onSet(pick?.providerId, pick?.modelId, effort)
                if (pick != null) {
                    val proposed = computers.models.catalogEffort(pick.providerId, pick.modelId)
                    if (!allowEffort || proposed?.levels.orEmpty().isEmpty()) onDismiss()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message ?: resources.getString(R.string.chat_change_failed)
            } finally {
                busy = null
                saving = false
            }
        }
    }
    LaunchedEffect(picking) { if (picking) runCatching { onLoadModels() } }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 20.dp, vertical = 8.dp)) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(stringResource(if (!showEffort) R.string.model_section else if (!showModel) R.string.effort_section else R.string.model_effort), style = MaterialTheme.typography.titleMedium, color = p.ink)
                if (showModel) {
                    SectionTitle(stringResource(R.string.model_section))
                    Row(
                        Modifier.fillMaxWidth().clip16().background(p.surface).clickable(role = Role.Button) { picking = !picking }.heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(chat.modelName ?: stringResource(R.string.model_choose), style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            chat.modelId?.takeIf { it != chat.modelName }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
                    }
                    if (picking) {
                        ModelList(
                            groups = modelGroups(computers),
                            favorites = computers.defaults.favoriteModels,
                            query = query,
                            onQuery = { query = it },
                            selected = chat.providerId?.let { pr -> chat.modelId?.let { ModelPick(pr, it) } },
                            onPick = { run(null, it) },
                            onRetry = { scope.launch { runCatching { onLoadModels() } } },
                            loadLimits = onLoadLimits,
                        )
                    }
                }
                if (LocalSimple.current.shown("run-settings")) {
                    Text("Run settings", style = MaterialTheme.typography.titleSmall, color = p.ink)
                    val (approach, otherOptions) = RunOption.all.partition { it.isApproach }
                    (otherOptions + approach).forEach { option ->
                        if (option == approach.firstOrNull()) SectionTitle("Approach")
                        RunOptionRow(option, chat.runOptions[option.key]) { value ->
                            error = null
                            scope.launch {
                                try {
                                    onRunOption(option.key, value)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    error = e.message ?: resources.getString(R.string.chat_change_failed)
                                }
                            }
                        }
                    }
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { choosingTools = true }.testTag("run.disabledTools"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Tools", style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
                        if (chat.disabledTools.isNotEmpty()) Text("${chat.disabledTools.size} off", style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                    }
                }
                // What this chat stopped asking about (decisions 0054, 0063), whatever the controls
                // shown: taking one back is a safety action, not a run setting.
                if (chat.allowedMcpTools.isNotEmpty() || chat.knownRecipients.isNotEmpty()) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { choosingGrants = true }.testTag("run.grants"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(stringResource(R.string.grants_title), style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
                        Text("${chat.allowedMcpTools.size + chat.knownRecipients.size}", style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                    }
                }
            }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
            if (showEffort) chat.modelId?.let { model ->
                PickerEffort(model, chat.effort, busy, enabled = !saving, modelEffort = modelEffort) { run(it, null) }
            }
        }
    }
    if (choosingTools) ToolsSheet(chat.disabledTools, onLoadTools, onSetTool, onDismiss = { choosingTools = false })
    if (choosingGrants) GrantsSheet(chat.allowedMcpTools, chat.knownRecipients, onRevokeTool, onForgetRecipient, onDismiss = { choosingGrants = false })
}

/**
 * The stop of [count] evenly spaced stops on a track from [start] to [end] nearest a touch at [x].
 * A touch past either end snaps to that end.
 */
internal fun effortStop(x: Float, start: Float, end: Float, count: Int): Int {
    if (count <= 1 || end <= start) return 0
    return Math.round((x - start) / (end - start) * (count - 1)).coerceIn(0, count - 1)
}

/**
 * Effort as a short track that snaps to the model's levels, their names under it and the current
 * one's name over it. The filled part is a gradient that deepens toward the thumb, deeper for higher
 * levels, with light streaks drifting through it (faster for higher levels, still when motion is off).
 * Every other level is a dot on the track, on both sides of the thumb.
 * No level (the computer's own setting) leaves the track empty and the thumb faint in the middle.
 */
@Composable
internal fun PickerEffort(model: String, effort: Effort?, busy: Effort? = null, enabled: Boolean = true, modelEffort: ModelEffort?, onPick: (Effort) -> Unit) {
    val levels = modelEffort?.levels.orEmpty()
    if (levels.isEmpty()) return
    androidx.compose.runtime.key(model, modelEffort) {
        HorizontalDivider(color = Nekko.palette.line)
        EffortSlider(levels, effort?.let(levels::indexOf)?.takeIf { it >= 0 }, busy, enabled, onPick)
        modelEffort?.default?.takeIf { it in levels }?.let { default ->
            Text(stringResource(R.string.effort_recommended, effortLabel(default)),
                style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft)
        }
    }
}

@Composable
private fun EffortSlider(levels: List<Effort>, level: Int?, busy: Effort?, enabled: Boolean, onPick: (Effort) -> Unit) {
    val p = Nekko.palette
    val n = levels.size
    var dragging by remember { mutableStateOf<Int?>(null) }
    val shown = dragging ?: busy?.let(levels::indexOf)?.takeIf { it >= 0 } ?: level
    val still = rememberReduceMotion()
    val pick by androidx.compose.runtime.rememberUpdatedState<(Int) -> Unit>({ i ->
        if (enabled && i != level) onPick(levels[i])
    })
    val name = shown?.let { effortLabel(levels[it]) } ?: stringResource(R.string.effort_computer_default)
    val sectionLabel = stringResource(R.string.effort_section)
    // How intense the fill is: 0 at the lowest level, 1 at the highest.
    val intensity = shown?.let { if (n > 1) it.toFloat() / (n - 1) else 1f }
    val phase = if (still || intensity == null) 0.35f else {
        val speed = (1600 - 1000 * intensity).toInt()
        val t by rememberInfiniteTransition(label = "effort-streaks").animateFloat(
            0f, 1f, infiniteRepeatable(tween(speed, easing = LinearEasing)), label = "effort-phase",
        )
        t
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SectionTitle(sectionLabel)
            Spacer(Modifier.weight(1f))
            if (busy != null) CircularProgressIndicator(strokeWidth = 2.dp, color = p.accent, modifier = Modifier.padding(end = 6.dp).size(14.dp))
        }
        // The track's ends sit over the first and last names' centres, so each stop is over its name.
        Canvas(
            Modifier
                .fillMaxWidth()
                .height(48.dp)
                .pointerInput(levels, enabled, level) {
                    if (!enabled) return@pointerInput
                    val inset = size.width / (2f * n)
                    detectTapGestures { pick(effortStop(it.x, inset, size.width - inset, n)) }
                }
                .pointerInput(levels, enabled, level) {
                    if (!enabled) return@pointerInput
                    val inset = size.width / (2f * n)
                    detectHorizontalDragGestures(
                        onDragStart = { dragging = effortStop(it.x, inset, size.width - inset, n) },
                        onDragEnd = { dragging?.let(pick); dragging = null },
                        onDragCancel = { dragging = null },
                    ) { change, _ -> dragging = effortStop(change.position.x, inset, size.width - inset, n) }
                }
                .semantics {
                    contentDescription = sectionLabel
                    stateDescription = name
                    progressBarRangeInfo = ProgressBarRangeInfo((level ?: 0).toFloat(), 0f..(n - 1).coerceAtLeast(1).toFloat(), steps = (n - 2).coerceAtLeast(0))
                    if (enabled) setProgress { v -> pick(Math.round(v).coerceIn(0, n - 1)); true }
                },
        ) {
            val inset = size.width / (2f * n)
            val trackH = 12.dp.toPx()
            val top = (size.height - trackH) / 2
            val radius = CornerRadius(trackH / 2)
            val x = { i: Int -> if (n > 1) inset + i * (size.width - 2 * inset) / (n - 1) else size.width / 2 }
            drawRoundRect(p.surface2, Offset(inset - trackH / 2, top), Size(size.width - 2 * inset + trackH, trackH), radius)
            if (shown == null || intensity == null) {
                for (i in 0 until n) drawCircle(p.line, 2.dp.toPx(), Offset(x(i), size.height / 2))
                drawCircle(p.inkFaint.copy(alpha = 0.45f), 9.dp.toPx(), Offset(size.width / 2, size.height / 2))
                return@Canvas
            }
            val thumb = x(shown)
            val strong = p.accent.copy(alpha = 0.72f + 0.28f * intensity)
            val left = inset - trackH / 2
            val fillW = thumb - left
            drawRoundRect(
                Brush.horizontalGradient(listOf(p.accent.copy(alpha = 0.40f + 0.28f * intensity), strong), startX = left, endX = thumb),
                Offset(left, top), Size(fillW, trackH), radius,
            )
            // Speed lines: short light streaks drifting left to right inside the filled part.
            clipRect(left, top, thumb, top + trackH) {
                val count = 2 + (7 * intensity).toInt()
                for (k in 0 until count) {
                    val streak = (8 + 14 * ((k * 0.618f) % 1f)).dp.toPx()
                    val at = (phase + k * 0.618f) % 1f
                    val sx = left + at * (fillW + streak) - streak
                    val sy = top + trackH * (0.25f + 0.5f * ((k * 0.37f) % 1f))
                    drawLine(Color.White.copy(alpha = 0.52f + 0.38f * intensity), Offset(sx, sy), Offset(sx + streak * (0.6f + 0.4f * (k % 2)), sy), 1.5.dp.toPx(), StrokeCap.Round)
                }
            }
            // Every level but the thumb's. Behind it, over the fill and its streaks, a small copy of the thumb.
            for (i in 0 until n) {
                if (i == shown) continue
                val at = Offset(x(i), size.height / 2)
                if (i < shown) drawCircle(p.accent, 3.dp.toPx(), at)
                drawCircle(if (i < shown) p.paper else p.inkFaint.copy(alpha = .6f), (if (i < shown) 1.75f else 2f).dp.toPx(), at)
            }
            drawCircle(strong.copy(alpha = 1f), 9.dp.toPx(), Offset(thumb, size.height / 2))
            drawCircle(p.paper, 3.5.dp.toPx(), Offset(thumb, size.height / 2))
        }
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            levels.forEachIndexed { i, e ->
                val on = i == level
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .selectable(on, enabled = enabled, role = Role.RadioButton) { pick(i) }
                        .testTag(ModeTags.effort(e)),
                    contentAlignment = Alignment.TopCenter,
                ) {
                    Text(
                        effortLabel(e), style = MaterialTheme.typography.labelSmall, color = if (i == shown) p.ink else p.inkSoft,
                        fontWeight = if (i == shown) FontWeight.SemiBold else null, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        // The current level reads right under the slider, not off at the far end of the title row.
        Text(name, style = MaterialTheme.typography.titleSmall, color = if (shown == null) p.inkSoft else p.ink)
    }
}

@Composable
private fun SectionTitle(text: String) =
    Text(text, style = MaterialTheme.typography.labelMedium, color = Nekko.palette.inkFaint)

private fun Modifier.clip16() = clip(RoundedCornerShape(16.dp))

/** The desktop's ring tones (`fillTone`): success, warning from 60%, danger from 85%. */
@Composable
private fun contextTone(t: MonitorTone): Color = when (t) {
    MonitorTone.OK -> Nekko.palette.success
    MonitorTone.WARN -> Nekko.palette.warning
    MonitorTone.HOT -> Nekko.palette.danger
}

/**
 * The context window as the desktop's composer shows it: a 16dp ring that fills as the window
 * does and the count (`12k / 200k`, `~` before a guessed window); [ringOnly] (Simple) leaves the
 * count to the breakdown. A tap opens the breakdown in a bottom sheet. [note] adds a line under
 * the provenance (New chat says what it can't count yet).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContextRing(gauge: ContextGauge?, ringOnly: Boolean = false, note: String? = null) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val tone = gauge?.tone ?: MonitorTone.OK
    val fill by animateFloatAsState(((gauge?.percent ?: 0.0) / 100).toFloat(), label = "context")
    val color = contextTone(tone)
    val label = stringResource(R.string.context_window)
    val description = contextDescription(gauge?.used, gauge?.window)
    Row(
        Modifier
            .heightIn(min = 48.dp)
            .clickable(enabled = gauge != null, role = Role.Button) { open = true }
            .padding(horizontal = 6.dp)
            .testTag(ModeTags.CONTEXT)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                stateDescription = description
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // The desktop's ring: r 6.5 and a 3-wide stroke on a 16 grid.
        Canvas(Modifier.size(16.dp)) {
            val w = size.width * 3f / 16f
            val inset = size.width * 1.5f / 16f
            val arc = Size(size.width - inset * 2, size.height - inset * 2)
            drawArc(p.surface2, 0f, 360f, false, Offset(inset, inset), arc, style = Stroke(w))
            if (gauge?.percent != null) drawArc(color, -90f, 360f * fill, false, Offset(inset, inset), arc, style = Stroke(w, cap = StrokeCap.Round))
        }
        if (!ringOnly) Text(
            gauge?.count ?: "\u2013", style = MaterialTheme.typography.labelMedium,
            color = if (tone == MonitorTone.OK) p.inkSoft else color, maxLines = 1,
        )
    }
    if (open && gauge != null) {
        ModalBottomSheet(onDismissRequest = { open = false }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = p.surface) {
            ContextBreakdown(gauge, Modifier.padding(start = 20.dp, end = 20.dp, bottom = 24.dp).testTag(ModeTags.CONTEXT_SHEET), note)
        }
    }
}

@Composable
private fun contextDescription(used: Long?, window: Long?): String = when {
    used == null -> stringResource(R.string.context_unknown)
    window == null -> stringResource(R.string.context_tokens, MonitorFormat.tokens(used))
    else -> stringResource(R.string.context_tokens_of, MonitorFormat.tokens(used), MonitorFormat.tokens(window))
}

@Composable
private fun contextSourceName(s: String): String = when (s) {
    "system" -> stringResource(R.string.context_system)
    "conversation" -> stringResource(R.string.context_conversation)
    "attached-file" -> stringResource(R.string.context_attached)
    "guideline" -> stringResource(R.string.context_guideline)
    "memory" -> stringResource(R.string.context_memory)
    "connector" -> stringResource(R.string.context_connector)
    "index-snippet" -> stringResource(R.string.context_index)
    "skill" -> stringResource(R.string.context_skill)
    "draft" -> stringResource(R.string.context_draft)
    "reply" -> stringResource(R.string.context_reply)
    "claude-code" -> "Claude Code"
    else -> s
}

/** The desktop's source colours (contextSources.ts, `--cat-*`), shared with its Context Inspector. */
@Composable
private fun contextSourceColor(s: String): Color {
    val p = Nekko.palette
    return when (s) {
        "system" -> p.neutral
        "conversation", "claude-code", "draft" -> p.accent
        "guideline" -> p.catGuideline
        "memory" -> p.warning
        "attached-file", "reply" -> p.info
        "connector" -> p.success
        "index-snippet" -> p.catIndex
        "skill" -> p.danger
        else -> p.neutral
    }
}

/**
 * The desktop gauge's breakdown: the total against the window, where the numbers come from, a
 * bar in the sources' colours, a row per source with its share, Free space and Total in use.
 */
@Composable
fun ContextBreakdown(gauge: ContextGauge, modifier: Modifier = Modifier, note: String? = null) {
    val p = Nekko.palette
    val nf = remember { java.text.NumberFormat.getIntegerInstance() }
    val resources = LocalResources.current
    val tok: (Long) -> String = { resources.getString(R.string.context_tok, nf.format(it)) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Text(stringResource(R.string.context_window), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.weight(1f))
            val w = gauge.window
            Text(
                if (w != null) "${nf.format(gauge.used)} / ${nf.format(w)} (${Math.round(gauge.percent ?: 0.0)}%)" else nf.format(gauge.used),
                style = MaterialTheme.typography.bodySmall, color = p.inkFaint,
            )
        }
        Text(
            stringResource(when (gauge.provenance) {
                ContextGauge.Provenance.CLAUDE_CODE -> R.string.context_from_claude_code
                ContextGauge.Provenance.CLAUDE_CODE_GUESSED_WINDOW -> R.string.context_from_claude_code_guessed
                ContextGauge.Provenance.CATALOG -> R.string.context_from_catalog
                ContextGauge.Provenance.GUESSED -> R.string.context_from_guess
            }),
            style = MaterialTheme.typography.bodySmall, color = p.inkFaint,
        )
        note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint) }
        Spacer(Modifier.height(8.dp))
        if (gauge.window != null) {
            val colors = gauge.rows.map { contextSourceColor(it.source) }
            Canvas(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)).testTag("context.bar")) {
                drawRect(p.surface2)
                var x = 0f
                gauge.rows.forEachIndexed { i, r ->
                    val w = size.width * ((r.percent ?: 0.0) / 100).toFloat()
                    drawRect(colors[i], Offset(x, 0f), Size(w, size.height))
                    x += w
                }
            }
            Spacer(Modifier.height(8.dp))
        }
        if (gauge.rows.isEmpty()) Text(stringResource(R.string.context_empty), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        gauge.rows.forEach { r ->
            SourceRow(contextSourceColor(r.source), contextSourceName(r.source), tok(r.tokens), r.percent?.let { "${ContextGauge.share(it)}%" })
        }
        gauge.free?.let { free ->
            SourceRow(null, stringResource(R.string.context_free), tok(free), String.format(java.util.Locale.ROOT, "%.1f%%", gauge.freePercent ?: 0.0))
        }
        HorizontalDivider(color = p.line, modifier = Modifier.padding(top = 4.dp))
        Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.context_total), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink, modifier = Modifier.weight(1f))
            Text(tok(gauge.used), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink)
        }
    }
}

/** One source in the breakdown: its dot (Free space's is hollow), name, tokens and share. */
@Composable
private fun SourceRow(dot: Color?, name: String, tokens: String, share: String?) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Canvas(Modifier.size(8.dp)) {
            if (dot != null) drawCircle(dot)
            else {
                drawCircle(p.surface2)
                drawCircle(p.line, style = Stroke(1.dp.toPx()))
            }
        }
        Text(name, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(tokens, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        if (share != null) Text(share, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, textAlign = androidx.compose.ui.text.style.TextAlign.End, modifier = Modifier.width(52.dp))
    }
}

@Composable
private fun BreakdownRow(name: String, value: String, share: String?, bold: Boolean = false) {
    val p = Nekko.palette
    val style = if (bold) MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold) else MaterialTheme.typography.bodySmall
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = style, color = p.ink, modifier = Modifier.weight(1f))
        Text(value, style = style, color = p.inkSoft)
        if (share != null) Text(share, style = style, color = p.inkFaint, modifier = Modifier.widthIn(min = 40.dp).padding(start = 8.dp))
    }
}

// ---------------------------------------------------------------------------
// Expert monitor
// ---------------------------------------------------------------------------

/** One hardware reading in the desktop Hardware monitor's order: CPU, memory, each GPU, then GPU memory. */
data class HardwareRow(val label: String, val fraction: Double?, val value: String, val temp: Double?, val detail: String? = null)

@Composable
fun hardwareRows(s: HardwareState): List<HardwareRow> {
    val cpu = s.system?.let { (it.cpuPct / 100).coerceIn(0.0, 1.0) }
    val memory = s.system?.takeIf { it.memTotalMB > 0 }?.let { MonitorFormat.memory(it.memUsedMB, it.memTotalMB) }
    val rows = mutableListOf(
        HardwareRow(stringResource(R.string.hw_cpu), cpu, MonitorFormat.percent(cpu), s.system?.cpuC, s.system?.cpuCores?.takeIf { it > 0 }?.let { stringResource(R.string.hw_cores, it) }),
        HardwareRow(stringResource(R.string.hw_memory), s.system?.memFraction, MonitorFormat.percent(s.system?.memFraction), s.system?.memoryC, memory),
    )
    val gpuMemory = s.gpu?.takeIf { it.totalMB > 0 }?.let { g -> stringResource(if (g.unified) R.string.hw_gpu_memory else R.string.hw_vram) to MonitorFormat.memory(g.usedMB, g.totalMB) }
    val devices = s.gpu?.devices.orEmpty()
    devices.forEach { d ->
        val f = d.utilizationPct?.let { (it / 100).coerceIn(0.0, 1.0) }
        val name = if (devices.size == 1) stringResource(R.string.hw_gpu) else stringResource(R.string.hw_gpu_n, d.index + 1)
        // The board's sensor fills in for the only GPU, as on the desktop.
        val temp = d.temperatureC ?: s.system?.gpuC?.takeIf { devices.size == 1 }
        val detail = listOfNotNull(temp?.let { "${Math.round(it)}°C" }, gpuMemory?.let { (label, used) -> "$label $used" }).joinToString(" · ").ifEmpty { null }
        rows += HardwareRow(name, f, MonitorFormat.percent(f), temp, detail)
    }
    s.gpu?.takeIf { it.totalMB > 0 }?.let { g ->
        rows += HardwareRow(gpuMemory!!.first, g.memFraction, MonitorFormat.percent(g.memFraction), null, gpuMemory.second)
    }
    return rows
}

@Composable
private fun HardwareDials(rows: List<HardwareRow>, size: Dp) {
    rows.forEach { r ->
        RingDial(r.fraction, r.value, r.label, r.temp?.let { "${Math.round(it)}°C" }, r.temp?.let(MonitorTone::temperature) ?: MonitorTone.OK, size)
    }
}

/** A thin ring, about the size of a letter: the minimal monitor's gauge. */
@Composable
private fun ThinRing(fraction: Double?, size: Dp = 18.dp) {
    val p = Nekko.palette
    val fill by animateFloatAsState((fraction ?: 0.0).toFloat(), label = "mini-ring")
    val tone = toneColor(MonitorTone.of(fraction))
    Canvas(Modifier.size(size)) {
        val w = 2.dp.toPx()
        val inset = w / 2
        val arc = Size(this.size.width - w, this.size.height - w)
        drawArc(p.surface2, 0f, 360f, false, Offset(inset, inset), arc, style = Stroke(w))
        if (fraction != null) drawArc(tone, -90f, 360f * fill, false, Offset(inset, inset), arc, style = Stroke(w, cap = StrokeCap.Round))
    }
}

/** One gauge of the minimal monitor and what its tooltip says in full. */
private data class MiniGauge(val name: String, val fraction: Double?, val value: String, val detail: String?, val spoken: String = "$name, $value", val models: Boolean = false)

/**
 * The minimal monitor in the mode pill: a thin ring and its percentage for the CPU, memory and
 * the first GPU, and how many models the Model Server holds. Tap for the agent's details; a mouse
 * resting on a gauge shows that reading in full (a long press moves the pill instead).
 * [compact] (a folding phone's pane) drops the percentages; [vertical] stacks the gauges, each
 * percentage under its ring (the pill docked on a side).
 */
@Composable
fun MiniMonitor(state: HardwareState, onOpen: () -> Unit, modifier: Modifier = Modifier, compact: Boolean = false, vertical: Boolean = false, modelName: (String) -> String = { it }) {
    val rows = hardwareRows(state)
    val loaded = state.engine?.resident.orEmpty()
    val models = MiniGauge(
        stringResource(R.string.monitor_loaded_models), null, "${loaded.size}",
        loaded.joinToString(", ") { modelName(it.id) }.ifEmpty { stringResource(R.string.monitor_none_loaded) },
        spoken = stringResource(R.string.monitor_models_loaded, loaded.size), models = true,
    )
    val label = stringResource(R.string.monitor)
    val gauges = (rows.take(2) + rows.drop(2).take(1)).map { MiniGauge(it.label, it.fraction, it.value, it.detail) } + models
    // The gauges sit edge to edge (no gaps), so a touch anywhere on the monitor lands on one.
    val group = Modifier.testTag(ModeTags.MONITOR).semantics { isTraversalGroup = true; contentDescription = label }
    if (vertical) {
        Column(modifier.then(group), horizontalAlignment = Alignment.CenterHorizontally) {
            gauges.forEach { g -> MiniGaugeView(g, compact = false, vertical = true, anyLoaded = loaded.isNotEmpty(), onOpen = onOpen) }
        }
    } else {
        Row(modifier.heightIn(min = 48.dp).padding(horizontal = 4.dp).then(group), verticalAlignment = Alignment.CenterVertically) {
            gauges.forEach { g -> MiniGaugeView(g, compact, vertical = false, anyLoaded = loaded.isNotEmpty(), onOpen = onOpen) }
        }
    }
}

/** A pointer resting on (or leaving) this element: a mouse, trackpad or stylus, never a finger. */
private fun Modifier.onHover(set: (Boolean) -> Unit) = pointerInput(Unit) {
    awaitPointerEventScope {
        while (true) {
            val e = awaitPointerEvent()
            if (e.changes.firstOrNull()?.type == PointerType.Touch) continue
            when (e.type) {
                PointerEventType.Enter -> set(true)
                PointerEventType.Exit -> set(false)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, FlowPreview::class)
@Composable
private fun MiniGaugeView(g: MiniGauge, compact: Boolean, vertical: Boolean, anyLoaded: Boolean, onOpen: () -> Unit) {
    val p = Nekko.palette
    val tip = rememberTooltipState(isPersistent = true)
    var overGauge by remember { mutableStateOf(false) }
    var overTip by remember { mutableStateOf(false) }
    // A mouse on the gauge or its tooltip keeps it open; moving from one to the other doesn't close it.
    LaunchedEffect(tip) {
        snapshotFlow { overGauge || overTip }.debounce(250).distinctUntilChanged().collectLatest { if (it) tip.show() }
    }
    val details = stringResource(R.string.details)
    TooltipBox(
        positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Below),
        tooltip = {
            RichTooltip(
                modifier = Modifier.onHover { overTip = it },
                title = { Text("${g.name} · ${g.value}") },
                action = {
                    TextButton(onClick = { tip.dismiss(); onOpen() }, modifier = Modifier.heightIn(min = 48.dp)) { Text(details) }
                },
            ) { g.detail?.let { Text(it) } }
        },
        state = tip,
        // Focusable so Back and a tap outside close it, and a screen reader reaches Details.
        focusable = true,
        enableUserInput = false,
        hasAction = true,
    ) {
        val gauge = Modifier
            .heightIn(min = 48.dp)
            .widthIn(min = if (vertical) 48.dp else 0.dp)
            .clickable(role = Role.Button, onClickLabel = details, onClick = onOpen)
            .onHover { overGauge = it }
            .semantics(mergeDescendants = true) { contentDescription = g.spoken }
        val content: @Composable () -> Unit = {
            if (g.models) {
                Icon(Icons.Outlined.ViewInAr, contentDescription = null, tint = if (anyLoaded) p.accent else p.inkFaint, modifier = Modifier.size(15.dp))
                Text(g.value, style = MaterialTheme.typography.labelSmall, color = p.inkSoft)
            } else {
                ThinRing(g.fraction)
                if (!compact) Text(g.value, style = MaterialTheme.typography.labelSmall, color = if (g.fraction == null) p.inkFaint else p.inkSoft, maxLines = 1)
            }
        }
        if (vertical) {
            Column(gauge.padding(vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically)) { content() }
        } else {
            Row(
                gauge.padding(horizontal = if (compact) 3.dp else 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(if (g.models) 3.dp else 4.dp),
            ) { content() }
        }
    }
}

/**
 * The agent's details, in the card the mode pill opens into: the hardware on larger dials with
 * temperatures, the models the Model Server holds (with Unload), and, in a chat, its model and
 * effort and where its context goes.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AgentDetails(
    state: HardwareState,
    chat: ChatUi?,
    computer: String,
    modelName: (String) -> String,
    onUnload: suspend (String) -> String,
    server: ServerActions? = null,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var notice by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    Column(Modifier.testTag(ModeTags.MONITOR_SHEET), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(R.string.monitor_hardware))
        if (state.system == null && state.gpu == null) {
            Footnote(state.error ?: stringResource(R.string.monitor_reading, computer))
        } else {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                HardwareDials(hardwareRows(state), 56.dp)
            }
        }
        state.system?.takeIf { it.memTotalMB > 0 }?.let { s ->
            val mem = MonitorFormat.memory(s.memUsedMB, s.memTotalMB)
            Footnote(if (s.cpuCores > 0) stringResource(R.string.monitor_cores_memory, s.cpuCores, mem) else stringResource(R.string.monitor_memory, mem))
        }
        SectionTitle(stringResource(R.string.monitor_loaded_models))
        Models(state, computer, modelName) { id ->
            notice = null
            scope.launch {
                notice = try {
                    onUnload(id) to true
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    (e.message ?: resources.getString(R.string.chat_unload_failed)) to false
                }
            }
        }
        if (state.engine?.resident?.isNotEmpty() == true) Footnote(stringResource(R.string.monitor_unload_footer, computer))
        notice?.let { (text, ok) -> Text(text, style = MaterialTheme.typography.bodySmall, color = if (ok) p.ink else p.danger) }
        val e = state.engine
        val settings = e?.server
        if (server != null && e != null && e.installed && e.running && settings != null) {
            SectionTitle("Model Server")
            ModelServerControls(state, settings, server, computer, modelName) { notice = it }
        }
        if (chat != null) {
            SectionTitle(stringResource(R.string.monitor_this_chat))
            BreakdownRow(stringResource(R.string.model_section), chat.modelName ?: chat.modelId ?: stringResource(R.string.model_choose), null)
            BreakdownRow(stringResource(R.string.effort_section), chat.effort?.let { effortLabel(it) } ?: stringResource(R.string.effort_computer_default), null)
            chat.contextGauge()?.let { ContextBreakdown(it, Modifier.clip16().background(p.surface).padding(12.dp)) }
        }
    }
}

@Composable
private fun Footnote(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft)

@Composable
private fun Models(state: HardwareState, computer: String, modelName: (String) -> String, onUnload: (String) -> Unit) {
    val p = Nekko.palette
    val e = state.engine
    if (e == null) {
        if (state.loaded) Footnote(stringResource(R.string.monitor_no_engine, computer))
        else CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
        return
    }
    when {
        !e.installed -> Footnote(stringResource(R.string.monitor_no_server, computer))
        !e.running -> Footnote(stringResource(R.string.monitor_stopped))
        e.resident.isEmpty() && e.loading.isEmpty() -> Footnote(stringResource(R.string.monitor_none_loaded))
    }
    e.resident.forEach { r -> ResidentRow(r, modelName(r.id), e.budgetBytes, state.unloading == r.id) { onUnload(r.id) } }
    e.loading.forEach { l ->
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row {
                Text(modelName(l.id), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1, modifier = Modifier.weight(1f))
                Text(stringResource(if (l.phase == "loading") R.string.monitor_loading else R.string.monitor_queued), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            }
            val progress = l.progress
            if (progress != null) LinearProgressIndicator(progress = { progress.toFloat() }, modifier = Modifier.fillMaxWidth(), color = p.accent)
            else LinearProgressIndicator(Modifier.fillMaxWidth(), color = p.accent)
        }
    }
    val budget = e.budgetBytes?.takeIf { it > 0 } ?: return
    val used = e.resident.sumOf { it.bytes ?: 0 }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row {
            Text(
                stringResource(
                    when (e.memoryKind) {
                        "unified" -> R.string.monitor_mem_shared
                        "ram" -> R.string.monitor_mem_ram
                        else -> R.string.monitor_mem_vram
                    },
                ),
                style = MaterialTheme.typography.bodySmall, color = p.ink, modifier = Modifier.weight(1f),
            )
            Text(stringResource(R.string.monitor_of, MonitorFormat.bytes(used), MonitorFormat.bytes(budget)), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
        LinearProgressIndicator(progress = { (e.memFraction ?: 0.0).toFloat() }, modifier = Modifier.fillMaxWidth(), color = toneColor(MonitorTone.of(e.memFraction)))
    }
}

/** Load a model, unload them all, and how the Model Server keeps models, while it lets devices choose. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ModelServerControls(
    state: HardwareState,
    settings: ModelServerSettings,
    server: ServerActions,
    computer: String,
    modelName: (String) -> String,
    report: (Pair<String, Boolean>?) -> Unit,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val enabled = !busy && settings.devicesChoose
    LaunchedEffect(Unit) { server.loadLibrary() }
    fun run(work: suspend () -> Unit) {
        busy = true
        report(null)
        scope.launch {
            try { work() } catch (e: CancellationException) { throw e } catch (e: Exception) { report((e.message ?: "Couldn’t change that.") to false) } finally { busy = false }
        }
    }
    if (state.loadable.isNotEmpty()) {
        Text("Load a model", style = MaterialTheme.typography.bodyMedium, color = p.ink)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.testTag("monitor.load")) {
            state.loadable.forEach { m -> AssistChip(enabled = enabled, onClick = { run { server.load(m.id) } }, label = { Text(modelName(m.id).takeIf { it != m.id } ?: m.name) }) }
        }
    }
    if (state.engine?.resident?.isNotEmpty() == true) {
        TextButton(enabled = enabled, onClick = { run { server.unloadAll() } }, modifier = Modifier.testTag("monitor.unloadAll")) { Text("Unload all", color = p.danger) }
    }
    val kept = settings.maxLoaded ?: 1
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("monitor.maxLoaded"), verticalAlignment = Alignment.CenterVertically) {
        Text("Models kept loaded", style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
        TextButton(enabled = enabled && kept > 1, onClick = { run { server.set(buildJsonObject { put("maxLoaded", kept - 1) }) } }) { Text("−") }
        Text("$kept", style = MaterialTheme.typography.bodyMedium, color = p.ink)
        TextButton(enabled = enabled && kept < 8, onClick = { run { server.set(buildJsonObject { put("maxLoaded", kept + 1) }) } }) { Text("+") }
    }
    Text("Unload when idle", style = MaterialTheme.typography.bodyMedium, color = p.ink)
    Row(Modifier.fillMaxWidth().testTag("monitor.idleTtl"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        ModelServerSettings.IDLE_CHOICES.forEach { t ->
            FilterChip(enabled = enabled, selected = t == (settings.idleTtlSeconds ?: 900), onClick = { run { server.set(buildJsonObject { put("idleTtlSeconds", t) }) } },
                label = { Text(when (t) { 0 -> "Never"; 300 -> "5 min"; 3600 -> "1 hour"; else -> "15 min" }) })
        }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("monitor.jitLoad"), verticalAlignment = Alignment.CenterVertically) {
        Text("Load when a chat asks", style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.weight(1f))
        Switch(enabled = enabled, checked = settings.jitLoad ?: true, onCheckedChange = { on -> run { server.set(buildJsonObject { put("jitLoad", on) }) } })
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("monitor.overloadGuard"), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Overload protection", style = MaterialTheme.typography.bodyMedium, color = p.ink)
            Text(
                "Stops a load before it leaves less than ${settings.overloadReserveMB ?: ModelServerSettings.OVERLOAD_RESERVE_DEFAULT_MB} MB of memory free.",
                style = MaterialTheme.typography.bodySmall,
                color = p.inkSoft,
            )
        }
        Switch(enabled = enabled, checked = settings.overloadGuard ?: true, onCheckedChange = { on -> run { server.set(buildJsonObject { put("overloadGuard", on) }) } })
    }
    Footnote(if (settings.devicesChoose) "Each change asks for your screen lock." else "$computer’s Model Server keeps its own model settings. Change them there, or turn on Connected devices choose model settings.")
}

/** One model the Model Server holds: where it runs, its context and memory, and Unload. */
@Composable
private fun ResidentRow(model: EngineStatus.Resident, name: String, budget: Long?, unloading: Boolean, onUnload: () -> Unit) {
    val p = Nekko.palette
    val details = buildList {
        when (model.loadedOn) {
            "gpu" -> add(stringResource(R.string.run_gpu))
            "gpu+cpu" -> add(
                if (model.gpuLayers != null && model.totalLayers != null) stringResource(R.string.run_split_layers, model.gpuLayers!!, model.totalLayers!!)
                else stringResource(R.string.run_split),
            )
            "cpu" -> add(stringResource(R.string.run_cpu))
        }
        model.contextLength?.let { add(stringResource(R.string.model_context, MonitorFormat.tokens(it))) }
        model.bytes?.let { add(MonitorFormat.bytes(it)) }
    }.joinToString(" · ")
    val unloadLabel = stringResource(R.string.unload_named, name)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                Text(details, style = MaterialTheme.typography.bodySmall, color = if (model.split) p.warning else p.inkSoft)
            }
            TextButton(onClick = onUnload, enabled = !unloading, modifier = Modifier.heightIn(min = 48.dp).semantics { contentDescription = unloadLabel }) {
                if (unloading) CircularProgressIndicator(strokeWidth = 2.dp, color = p.danger, modifier = Modifier.size(16.dp))
                else Text(stringResource(R.string.unload), color = p.danger)
            }
        }
        val bytes = model.bytes
        if (budget != null && budget > 0 && bytes != null) {
            LinearProgressIndicator(progress = { min(1f, bytes.toFloat() / budget) }, modifier = Modifier.fillMaxWidth(), color = p.accent)
        }
    }
}

/**
 * What a chat no longer asks about: the MCP tools the user chose "Always allow this tool" for
 * (decision 0054) and the recipients it has written to (decision 0063), each with a remove button.
 * Removing one makes the next call ask again, in this chat only. A change asks for the screen lock.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GrantsSheet(
    tools: List<String>,
    recipients: List<String>,
    onRevokeTool: suspend (String) -> Unit,
    onForgetRecipient: suspend (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(tools.isEmpty() && recipients.isEmpty()) { if (tools.isEmpty() && recipients.isEmpty()) onDismiss() }
    @Composable
    fun row(label: String, key: String, remove: String, action: suspend () -> Unit) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(key), verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (busy == key) {
                CircularProgressIndicator(color = p.accent, modifier = Modifier.size(20.dp))
            } else {
                IconButton(
                    onClick = {
                        error = null
                        busy = key
                        scope.launch {
                            try { action() } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message ?: resources.getString(R.string.chat_change_failed) }
                            busy = null
                        }
                    },
                    enabled = busy == null,
                    modifier = Modifier.semantics { contentDescription = remove }.testTag("$key.remove"),
                ) { Icon(Icons.Outlined.Close, contentDescription = null, tint = p.inkFaint) }
            }
        }
    }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 24.dp).verticalScroll(rememberScrollState())) {
            Text(stringResource(R.string.grants_title), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(bottom = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
            if (tools.isNotEmpty()) {
                Text(stringResource(R.string.grants_tools), style = MaterialTheme.typography.labelMedium, color = p.inkFaint, modifier = Modifier.padding(top = 8.dp))
                tools.forEach { t ->
                    val label = ChatController.mcpToolLabel(t)
                    row(label, "grants.tool.$t", stringResource(R.string.grants_remove_tool, label)) { onRevokeTool(t) }
                }
            }
            if (recipients.isNotEmpty()) {
                Text(stringResource(R.string.grants_recipients), style = MaterialTheme.typography.labelMedium, color = p.inkFaint, modifier = Modifier.padding(top = 8.dp))
                recipients.forEach { r -> row(r, "grants.recipient.$r", stringResource(R.string.grants_remove_recipient, r)) { onForgetRecipient(r) } }
            }
            Text(stringResource(R.string.grants_note), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(top = 12.dp))
        }
    }
}

/** The tools a chat may call, each with a switch, from the computer's own list. A change asks for the screen lock. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ToolsSheet(disabled: List<String>, onLoad: suspend () -> List<ToolInfo>, onSet: suspend (name: String, on: Boolean) -> Unit, onDismiss: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var tools by remember { mutableStateOf<List<ToolInfo>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        try { tools = onLoad() } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message ?: "Could not read the tools." }
    }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 24.dp).verticalScroll(rememberScrollState())) {
            Text("Tools this chat can use", style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(bottom = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger) }
            val list = tools
            if (list == null && error == null) CircularProgressIndicator(color = p.accent, modifier = Modifier.padding(16.dp))
            list?.forEach { tool ->
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).testTag("run.tool.${tool.name}"), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(tool.name, style = MaterialTheme.typography.bodyMedium.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = p.ink)
                        if (tool.description.isNotEmpty()) Text(tool.description, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Switch(checked = tool.name !in disabled, onCheckedChange = { on ->
                        error = null
                        scope.launch {
                            try { onSet(tool.name, on) } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message ?: "Could not change that tool." }
                        }
                    })
                }
            }
        }
    }
}
