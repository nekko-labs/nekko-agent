package com.nekko.android.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.Loop
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.Widgets
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.nekko.android.R
import com.nekko.android.beyond.AutomationMapController
import com.nekko.android.beyond.DRAFT_KEY
import com.nekko.android.beyond.FleetAllocationController
import com.nekko.android.beyond.MapState
import com.nekko.android.beyond.WaitingState
import com.nekko.android.ui.chat.MicUi
import com.nekko.android.ui.components.ComputerTileIcon
import com.nekko.android.ui.components.StatusGlyph
import com.nekko.android.ui.components.StatusGlyphIcon
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.AutomationProposal
import com.nekko.protocol.StopReason
import com.nekko.protocol.StepRan
import com.nekko.protocol.NeedKind
import com.nekko.protocol.FlowProblem
import com.nekko.protocol.FlowFacts
import com.nekko.protocol.FactValue
import com.nekko.protocol.Fact
import com.nekko.protocol.AutomationFlow
import com.nekko.protocol.FlowApps
import com.nekko.protocol.FlowComputer
import com.nekko.protocol.FlowItem
import com.nekko.protocol.FlowKind
import com.nekko.protocol.FlowModel
import com.nekko.protocol.FlowPage
import com.nekko.protocol.FlowScope
import com.nekko.protocol.FlowState
import com.nekko.protocol.ScopeWords
import com.nekko.protocol.Say
import com.nekko.protocol.Stop
import com.nekko.protocol.StopChange
import com.nekko.protocol.StopDid
import com.nekko.protocol.StopRole
import com.nekko.protocol.TagKind
import com.nekko.protocol.Tags
import com.nekko.protocol.Words
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** The map shows rows folded to headings past this many (spec: more than 40). */
internal const val FOLD_AFTER = 40

internal sealed interface MapRow {
    val key: String

    data class Question(val q: com.nekko.protocol.WaitingAutomation) : MapRow { override val key get() = "q:${q.runId}" }

    data class Heading(
        val id: String, val computer: FlowComputer?, val kind: FlowKind?, val counts: List<Pair<FlowState, Int>>, val total: Int,
        val folded: Boolean, val open: Boolean,
    ) : MapRow { override val key get() = "h:$id" }

    data class Item(val item: FlowItem, val computer: FlowComputer?, val open: Boolean) : MapRow { override val key get() = "i:${item.key}" }

    data class Line(val item: FlowItem) : MapRow { override val key get() = "l:${item.key}" }

    data class Empty(val tagged: Boolean) : MapRow { override val key get() = "empty" }

    data class Silent(val computer: FlowComputer) : MapRow { override val key get() = "n:${computer.id}" }
}

/** The item a new draft is drawn as until it is turned on: all new. */
internal fun draftItem(p: AutomationProposal.New, computerId: String): FlowItem {
    val stops = FlowModel.stopsWith(p, null)
    val starts = (p.draft["triggers"] as? kotlinx.serialization.json.JsonArray).orEmpty().mapNotNull { it as? kotlinx.serialization.json.JsonObject }
        .map { ((it["kind"] as? kotlinx.serialization.json.JsonPrimitive)?.content.orEmpty()) to null as String? }
    return FlowItem(
        key = DRAFT_KEY, id = DRAFT_KEY, kind = if (starts.isEmpty()) FlowKind.HAND else FlowModel.kindOf(starts), title = p.name, computerId = computerId,
        state = FlowState.OFF, note = Words(Say.NOTE_OFF), stops = stops, apps = FlowModel.appsOf(stops), enabled = false,
    )
}

private fun List<FlowItem>.counts(): List<Pair<FlowState, Int>> =
    listOf(FlowState.NEEDS, FlowState.RUNNING, FlowState.WAITING).map { s -> s to count { it.state == s } }.filter { it.second > 0 }

/**
 * What the list shows: the questions first, then groups (computers on Fleet, kinds on Automations) with their
 * rows, folded to headings past [FOLD_AFTER] rows. An open automation stands on its own, with its line beneath
 * it, unless the screen is wide enough to hold the line beside the list.
 */
internal fun mapRows(s: MapState, wide: Boolean, openGroup: String?, waiting: WaitingState): List<MapRow> {
    val out = ArrayList<MapRow>()
    val draftNew = (s.draft?.proposal as? AutomationProposal.New)
    val activeId = s.computers.firstOrNull { it.active }?.id.orEmpty()
    val open = s.openItem ?: draftNew?.let { draftItem(it, activeId) }.takeIf { s.open == DRAFT_KEY }
    if (open != null && !wide) {
        out += MapRow.Item(open, s.computers.firstOrNull { it.id == open.computerId }, open = true)
        out += MapRow.Line(open)
        return out
    }
    if (s.open == null) waiting.runs.forEach { out += MapRow.Question(it) }
    val shown = s.computers.map { c -> c to c.items.filter { s.tags.hits(it) } }
    val total = shown.sumOf { it.second.size } + (if (draftNew != null) 1 else 0)
    val fold = total > FOLD_AFTER
    if (draftNew != null) out += MapRow.Item(draftItem(draftNew, activeId), s.computers.firstOrNull { it.active }, open = s.open == DRAFT_KEY)
    if (total == 0 && s.loaded) {
        if (s.page == FlowPage.FLEET && !s.tags.any) shown.forEach { (c, _) -> out += MapRow.Heading("c:${c.id}", c, null, emptyList(), 0, folded = false, open = true); out += MapRow.Silent(c) }
        else out += MapRow.Empty(s.tags.any)
        return out
    }
    if (s.page == FlowPage.FLEET) {
        for ((c, list) in shown) {
            if (list.isEmpty() && s.tags.any) continue
            val gid = "c:${c.id}"
            val isOpen = !fold || openGroup == gid
            out += MapRow.Heading(gid, c, null, list.counts(), list.size, folded = fold && !isOpen, open = isOpen)
            if (list.isEmpty()) out += MapRow.Silent(c)
            else if (isOpen) list.forEach { out += MapRow.Item(it, c, open = it.key == s.open) }
        }
    } else {
        val all = shown.flatMap { (c, list) -> list.map { it to c } }
        for (kind in FlowKind.entries) {
            val list = all.filter { it.first.kind == kind }
            if (list.isEmpty()) continue
            val gid = "k:${kind.id}"
            val isOpen = !fold || openGroup == gid
            out += MapRow.Heading(gid, null, kind, list.map { it.first }.counts(), list.size, folded = fold && !isOpen, open = isOpen)
            if (isOpen) list.forEach { (item, c) -> out += MapRow.Item(item, c, open = item.key == s.open) }
        }
    }
    return out
}

private val RAIL_WIDTH = 52.dp
private val GUTTER = 28.dp

/**
 * The Automations map (spec/automation/flow-map.md, the phone design): Fleet or Automations, filters, the list,
 * the apps on a rail at the trailing edge with a line to each, the message box, and a draft docked above it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AutomationMapBody(
    c: AutomationMapController,
    computerName: String,
    waiting: WaitingState,
    onQuestion: (String) -> Unit,
    onConnect: (String) -> Unit,
    onOpenChat: (String) -> Unit,
    mic: MicUi?,
    modifier: Modifier = Modifier,
    allocation: FleetAllocationController? = null,
    /** Said above the rows: automations are paused, or the computer needs an update. */
    notes: List<String> = emptyList(),
    onExamples: (() -> Unit)? = null,
) {
    val s by c.state.collectAsStateWithLifecycle()
    val p = Nekko.palette
    val res = LocalResources.current
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    var text by rememberSaveable { mutableStateOf("") }
    var openGroup by rememberSaveable { mutableStateOf<String?>(null) }
    var connectTo by remember { mutableStateOf<FlowComputer?>(null) }
    // Allocation takes the place of the rows, as a filter does: the switch and the filters stay.
    var allocating by rememberSaveable { mutableStateOf(false) }
    val alloc = allocation?.state?.collectAsStateWithLifecycle()?.value
    val offered = s.page == FlowPage.FLEET && alloc?.allocation != null
    val shown = alloc?.allocation.takeIf { allocating && offered }
    val chip: (@Composable () -> Unit)? = if (!offered) null else {
        {
            FilterChipButton(shown != null, "map.filter.allocation", { allocating = !allocating }) {
                Text(stringResource(R.string.alloc_title), style = MaterialTheme.typography.bodyMedium, color = if (shown != null) p.ink else p.inkSoft)
            }
        }
    }
    // From Allocation, a filter goes back to the rows it filters; one that was already on stays on.
    val filter: (TagKind, Any) -> Unit = { kind, v ->
        val back = shown != null && v == (if (kind == TagKind.STATE) s.tags.state else s.tags.kind)
        allocating = false
        if (!back) c.tap(kind, v)
    }
    BackHandler(enabled = s.open != null || s.tags.any || s.draft != null || s.saying != null || s.step != null) { c.out() }
    // Last, so it goes first: back leaves Allocation before anything under it.
    BackHandler(enabled = shown != null) { allocating = false }
    // On Fleet, as often as the desktop looks: someone starts using a computer, a task ends, or Fleet is turned on there.
    if (s.page == FlowPage.FLEET && allocation != null) LifecycleResumeEffect(allocation) {
        val job = lifecycleScope.launch { while (true) { allocation.load(); delay(15_000) } }
        onPauseOrDispose { job.cancel() }
    }

    BoxWithConstraints(modifier.fillMaxSize().testTag("map.body")) {
        val wide = maxWidth >= 720.dp
        Column(Modifier.fillMaxSize()) {
            // On a short screen (a phone on its side) the switch and the filters share one row.
            val compact = this@BoxWithConstraints.maxHeight < 480.dp
            if (compact) Row(verticalAlignment = Alignment.CenterVertically) {
                SwitchRow(s.page) { c.page(it) }
                FilterRow(s, c, filter, chip, rows = shown == null, modifier = Modifier.weight(1f))
            } else {
                SwitchRow(s.page) { c.page(it) }
                FilterRow(s, c, filter, chip, rows = shown == null)
            }
            if (s.page == FlowPage.FLEET && alloc?.allocation == null) AllocationWarning(alloc?.notice)
            if (shown != null && allocation != null) {
                AllocationBody(shown, alloc?.notice, computerName, allocation::change, Modifier.weight(1f))
                return@Column
            }
            Row(Modifier.weight(1f).fillMaxWidth()) {
                MapPane(
                    s, c, wide, openGroup, waiting, Modifier.weight(1f).fillMaxHeight(),
                    onGroup = { openGroup = if (openGroup == it) null else it },
                    onQuestion = onQuestion, onOpenChat = onOpenChat,
                    onRemote = { connectTo = it }, notes = notes, onExamples = onExamples,
                )
                if (wide && s.open != null) {
                    Column(Modifier.width(380.dp).fillMaxHeight().verticalScroll(rememberScrollState()).padding(end = 16.dp, top = 8.dp).testTag("map.detail")) {
                        val item = s.openItem ?: (s.draft?.proposal as? AutomationProposal.New)?.let { draftItem(it, s.computers.firstOrNull { c -> c.active }?.id.orEmpty()) }
                        if (item != null) {
                            Text(item.title, style = MaterialTheme.typography.titleLarge, color = p.ink, modifier = Modifier.semantics { heading() })
                            Spacer(Modifier.height(8.dp))
                            OpenLine(s, c, item, computerName, onOpenChat, full = true)
                        }
                    }
                }
            }
            BottomDock(s, c, computerName, text, { text = it }, mic, onOpenChat, compact = compact, maxUpper = run {
                val ime = with(androidx.compose.ui.platform.LocalDensity.current) { WindowInsets.ime.getBottom(this).toDp() }
                // With the keyboard up and a draft to decide, the map keeps the room: the reply waits behind Open chat.
                if ((ime > 0.dp || compact) && s.draft != null) 0.dp else ((this@BoxWithConstraints.maxHeight - ime - (if (s.draft != null) 400.dp else 230.dp)) * 0.5f).coerceAtLeast(72.dp)
            }) { send(c, s, text, res) { text = ""; focus.clearFocus() } }
        }
    }
    connectTo?.let { target ->
        AlertDialog(
            onDismissRequest = { connectTo = null },
            title = { Text(stringResource(R.string.map_connect_title, target.name)) },
            text = { Text(stringResource(R.string.map_connect_body)) },
            confirmButton = { TextButton(onClick = { connectTo = null; onConnect(target.id) }, modifier = Modifier.heightIn(min = 48.dp).testTag("map.connect")) { Text(stringResource(R.string.map_connect)) } },
            dismissButton = { TextButton(onClick = { connectTo = null }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.map_cancel)) } },
        )
    }
}

/** Fleet groups by computer, Automations by kind. Same rows. */
@Composable
private fun SwitchRow(page: FlowPage, onPage: (FlowPage) -> Unit) {
    val p = Nekko.palette
    Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).selectableGroup().semantics { contentDescription = "" }, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        listOf(FlowPage.FLEET to R.string.map_switch_fleet, FlowPage.AUTOMATIONS to R.string.map_switch_automations).forEach { (v, label) ->
            val on = page == v
            Box(
                Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(if (on) p.surface2 else Color.Transparent)
                    .selectable(selected = on, role = Role.RadioButton, onClick = { onPage(v) }).padding(horizontal = 14.dp)
                    .testTag(if (v == FlowPage.FLEET) "map.switch.fleet" else "map.switch.automations"),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(label), style = MaterialTheme.typography.bodyLarge, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = if (on) p.ink else p.inkSoft) }
        }
    }
}

private fun stateColor(s: FlowState, p: com.nekko.android.ui.theme.Palette): Color = when (s) {
    FlowState.NEEDS -> p.attention
    FlowState.RUNNING -> p.success
    FlowState.WAITING -> p.warning
    FlowState.OFF -> p.inkFaint
    FlowState.READY -> p.inkSoft
}

private fun stateGlyph(s: FlowState): StatusGlyph = when (s) {
    FlowState.NEEDS -> StatusGlyph.QUESTION
    FlowState.RUNNING -> StatusGlyph.ROCKET
    FlowState.WAITING -> StatusGlyph.CLOCK
    FlowState.OFF -> StatusGlyph.SLEEP
    FlowState.READY -> StatusGlyph.CHECK
}

/** One scrolling row of filters: Needs you, Running, Waiting with their counts (hidden at zero), then the kinds present. */
@Composable
private fun FilterRow(s: MapState, c: AutomationMapController, tap: (TagKind, Any) -> Unit, first: (@Composable () -> Unit)?, rows: Boolean, modifier: Modifier = Modifier.fillMaxWidth()) {
    val p = Nekko.palette
    val cd = stringResource(R.string.map_filters_cd)
    Row(modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp).semantics { contentDescription = cd }.testTag("map.filters"), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        first?.invoke()
        listOf(FlowState.NEEDS, FlowState.RUNNING, FlowState.WAITING).forEach { st ->
            val n = c.count(st, s)
            val on = rows && s.tags.state == st
            if (n > 0 || on) FilterChipButton(on, "map.filter.${st.id}", { tap(TagKind.STATE, st) }) {
                StatusGlyphIcon(stateGlyph(st), stateColor(st, p), size = 16.dp)
                Text(stringResource(R.string.map_filter_count, stringResource(stateRes(st)), n), style = MaterialTheme.typography.bodyMedium, color = if (on) p.ink else p.inkSoft)
            }
        }
        FlowKind.entries.filter { k -> s.items.any { it.kind == k } }.forEach { k ->
            val on = rows && s.tags.kind == k
            FilterChipButton(on, "map.filter.${k.id}", { tap(TagKind.KIND, k) }) {
                Text(stringResource(kindRes(k)), style = MaterialTheme.typography.bodyMedium, color = if (on) p.ink else p.inkSoft)
            }
        }
    }
}

@Composable
private fun FilterChipButton(on: Boolean, tag: String, onClick: () -> Unit, content: @Composable () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp)).background(if (on) p.accentSoft else Color.Transparent)
            .selectable(selected = on, role = Role.Button, onClick = onClick).padding(horizontal = 10.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) { content() }
}

/** The list with the rail beside it, and one canvas for every line. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MapPane(
    s: MapState,
    c: AutomationMapController,
    wide: Boolean,
    openGroup: String?,
    waiting: WaitingState,
    modifier: Modifier,
    onGroup: (String) -> Unit,
    onQuestion: (String) -> Unit,
    onOpenChat: (String) -> Unit,
    onRemote: (FlowComputer) -> Unit,
    notes: List<String>,
    onExamples: (() -> Unit)?,
) {
    val p = Nekko.palette
    val rows = remember(s.computers, s.tags, s.page, s.open, s.draft?.callId, openGroup, wide, waiting.runs, s.loaded) { mapRows(s, wide, openGroup, waiting) }
    val listState = rememberLazyListState()
    val density = LocalDensity.current
    val reduce = rememberReduceMotion()
    val haptic = LocalHapticFeedback.current
    // The line of each row to its apps: by the key of the row's item.
    val openLineApps = remember(s.draft, s.flow, s.open) { if (s.open != null) FlowModel.appsOf(c.draftStops(s)) else null }
    val rowApps = remember(rows, openLineApps, s.open) {
        rows.filterIsInstance<MapRow.Item>().associate { it.key to (if (it.open && openLineApps != null) openLineApps else it.item.apps) }
    }
    val running = remember(rows) { rows.filterIsInstance<MapRow.Item>().filter { it.item.state == FlowState.RUNNING && !it.item.remote }.map { it.key }.toSet() }
    val dim = remember(rows) { rows.filterIsInstance<MapRow.Item>().filter { it.item.remote }.map { it.key }.toSet() }
    // The apps on the rail: everything the other tags leave, most used first.
    val railApps = remember(s.computers, s.tags, rows, openLineApps) {
        if (s.open != null) (openLineApps ?: emptyList()).map { it to 1 }
        else s.computers.flatMap { it.items }.filter { s.tags.set(TagKind.APP, null).hits(it) }.flatMap { it.apps }.groupingBy { it }.eachCount().toList().sortedWith(compareBy({ -it.second }, { FlowApps.name(it.first) }))
    }
    var held by remember { mutableStateOf<String?>(null) }
    val lit = held ?: s.tags.app
    val appY = remember { mutableStateMapOf<String, Float>() }
    var origin by remember { mutableStateOf(Offset.Zero) }
    val live = rows.any { it is MapRow.Item && it.key in running } && !reduce
    val phase = if (live) {
        val t = rememberInfiniteTransition(label = "map.dots")
        t.animateFloat(0f, 1f, infiniteRepeatable(tween(2800, easing = LinearEasing), RepeatMode.Restart), label = "map.dots.phase").value
    } else 0f
    val gutterPx = with(density) { GUTTER.toPx() }
    val railPx = with(density) { RAIL_WIDTH.toPx() }
    val line = p.inkFaint
    val accent = p.accent
    val dot = p.success

    Box(modifier.onGloballyPositioned { origin = it.positionInRoot() }.testTag("map.pane")) {
        LazyColumn(
            Modifier.fillMaxSize().padding(end = if (railApps.isEmpty()) 0.dp else RAIL_WIDTH).testTag("automations.list"), state = listState,
            contentPadding = androidx.compose.foundation.layout.PaddingValues(start = 16.dp, end = if (railApps.isEmpty()) 16.dp else GUTTER, top = 4.dp, bottom = 24.dp),
        ) {
            notes.forEach { note -> item("note:$note") { Text(note, color = p.warning, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 8.dp).testTag("map.note")) } }
            if (!s.loaded) item("loading") { CircularProgressIndicator(color = p.accent, modifier = Modifier.padding(16.dp)) }
            if (s.error != null && s.loaded) item("error") { Text(s.error.orEmpty(), color = p.danger, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 8.dp)) }
            rows.forEach { row ->
                item(key = row.key) {
                    val modifierRow = if (reduce) Modifier else Modifier.animateItem()
                    Box(modifierRow) {
                        when (row) {
                            is MapRow.Question -> WaitingRow(row.q) { onQuestion(row.q.runId) }
                            is MapRow.Heading -> GroupHeading(row, s, c) { onGroup(row.id) }
                            is MapRow.Item -> AutomationMapRow(
                                named(row.item, s), row.computer, s.page, row.open, dimmed = row.item.remote, lit = lit, apps = rowApps[row.key].orEmpty(),
                                onClick = {
                                    when {
                                        row.item.key == DRAFT_KEY -> Unit
                                        row.item.remote -> onRemote(row.computer ?: return@AutomationMapRow)
                                        else -> c.open(row.item.key)
                                    }
                                },
                            )
                            is MapRow.Line -> Box(Modifier.padding(start = 4.dp, bottom = 8.dp)) {
                                OpenLine(s, c, row.item, s.computers.firstOrNull { it.id == row.item.computerId }?.name.orEmpty(), onOpenChat)
                            }
                            is MapRow.Empty -> Text(
                                stringResource(if (row.tagged) R.string.map_none_matching else R.string.map_none), color = p.inkSoft,
                                style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 16.dp),
                            )
                            is MapRow.Silent -> Text(stringResource(R.string.map_no_list), color = p.inkFaint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 4.dp, bottom = 8.dp))
                        }
                    }
                }
            }
            if (onExamples != null && s.loaded) item("examples") { TextButton(onClick = onExamples, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.automation_show_examples)) } }
        }
        if (railApps.isNotEmpty()) {
            // One canvas for every line of the rows on screen, never one view per line.
            Canvas(Modifier.matchParentSize().testTag("map.lines")) {
                val x0 = size.width - railPx - gutterPx + 4.dp.toPx()
                val x1 = size.width - railPx + 8.dp.toPx()
                listState.layoutInfo.visibleItemsInfo.forEach { info ->
                    val key = info.key as? String ?: return@forEach
                    val apps = rowApps[key] ?: return@forEach
                    val y0 = info.offset + minOf(info.size, 56.dp.roundToPx()) / 2f
                    apps.forEach { app ->
                        val y1 = appY[app]?.minus(origin.y) ?: return@forEach
                        val path = Path().apply {
                            moveTo(x0, y0)
                            val mid = (x0 + x1) / 2
                            cubicTo(mid, y0, mid, y1, x1, y1)
                        }
                        val on = lit == app
                        val off = lit != null && !on
                        drawPath(path, if (on) accent else line.copy(alpha = if (off) 0.1f else 0.4f), style = Stroke(width = if (on) 2.dp.toPx() else 1.3.dp.toPx()))
                        if (key in running && live) {
                            val measure = PathMeasure().apply { setPath(path, false) }
                            listOf(phase, (phase + 0.5f) % 1f).forEach { f -> drawCircle(dot, 3.dp.toPx(), measure.getPosition(measure.length * f)) }
                        }
                    }
                }
            }
            AppRail(
                railApps, lit, held, Modifier.align(Alignment.CenterEnd).testTag("map.rail"),
                onPos = { app, y -> appY[app] = y }, onHold = { new ->
                    if (new != held && new != null) haptic.performHapticFeedback(HapticFeedbackType.SegmentTick)
                    held = new
                },
                onTap = { app -> c.tap(TagKind.APP, app) },
            )
            held?.let { app ->
                val uses = railApps.firstOrNull { it.first == app }?.second ?: 0
                val y = (appY[app] ?: 0f) - origin.y
                Surface(
                    Modifier.align(Alignment.TopEnd).offset { IntOffset(-(railPx + 12.dp.toPx()).roundToInt(), (y - 28.dp.toPx()).roundToInt()) }.testTag("map.lens"),
                    shape = RoundedCornerShape(14.dp), color = p.surface, shadowElevation = 8.dp,
                ) { Text(railText(app, uses), modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp), color = p.ink, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

/** A brand mark on a quiet tile, or the first letter of the app's name when there is none. */
@Composable
internal fun AppMark(app: String, size: Dp = 32.dp, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val res = when (app) {
        "github" -> R.drawable.connector_github
        "gitlab" -> R.drawable.connector_gitlab
        "bitbucket" -> R.drawable.connector_bitbucket
        "linear" -> R.drawable.connector_linear
        "jira" -> R.drawable.connector_jira
        "floop" -> R.drawable.connector_floop
        "asana" -> R.drawable.connector_asana
        "clickup" -> R.drawable.connector_clickup
        "trello" -> R.drawable.connector_trello
        "todoist" -> R.drawable.connector_todoist
        "slack" -> R.drawable.connector_slack
        "gmail" -> R.drawable.connector_gmail
        "gdrive" -> R.drawable.connector_gdrive
        "gdocs" -> R.drawable.connector_gdocs
        "gcal" -> R.drawable.connector_gcal
        "discord" -> R.drawable.connector_discord
        "teams" -> R.drawable.connector_teams
        "gitea" -> R.drawable.connector_gitea
        "forgejo" -> R.drawable.connector_forgejo
        "azure" -> R.drawable.connector_azure
        "outlook" -> R.drawable.connector_outlook
        "outlookcal" -> R.drawable.connector_outlookcal
        "onedrive" -> R.drawable.connector_onedrive
        "applenotes" -> R.drawable.connector_applenotes
        "applereminders" -> R.drawable.connector_applereminders
        "tasksfile" -> R.drawable.connector_tasksfile
        else -> null
    }
    // Marks drawn in the theme's ink, as the desktop draws them: the rest keep their own colours.
    val tint = when (app) {
        "github", "linear" -> p.ink
        "azure" -> p.accent
        "outlook", "outlookcal", "onedrive", "applenotes", "applereminders", "tasksfile" -> p.inkSoft
        else -> null
    }
    Box(modifier.size(size).clip(RoundedCornerShape(size * 0.28f)).background(p.surface2), contentAlignment = Alignment.Center) {
        if (res != null) Image(painterResource(res), null, Modifier.size(size * 0.6f), colorFilter = tint?.let { ColorFilter.tint(it) })
        else Text(FlowApps.name(app).take(1).uppercase(), color = p.ink, fontWeight = FontWeight.Bold, style = TextStyle(fontSize = (size.value * 0.46f).sp))
    }
}

/**
 * The apps at the trailing edge, as buttons. Sliding a thumb along them lights each with a label and a light
 * tick; letting go keeps that app as a tag. Tapping one does the same. Too many to fit: they scroll, and tapping stays.
 */
@Composable
private fun AppRail(
    apps: List<Pair<String, Int>>,
    lit: String?,
    held: String?,
    modifier: Modifier,
    onPos: (String, Float) -> Unit,
    onHold: (String?) -> Unit,
    onTap: (String) -> Unit,
) {
    val p = Nekko.palette
    val buttonPx = with(LocalDensity.current) { 48.dp.toPx() }
    val cd = stringResource(R.string.map_rail_cd)
    BoxWithConstraints(modifier.width(RAIL_WIDTH).fillMaxHeight().padding(bottom = 8.dp), contentAlignment = Alignment.Center) {
        val fits = apps.size * 48 <= maxHeight.value
        val column = Modifier.then(if (fits) Modifier.pointerInput(apps) {
            var last: String? = null
            detectVerticalDragGestures(
                onDragStart = { o -> last = apps.getOrNull((o.y / buttonPx).toInt().coerceIn(0, apps.size - 1))?.first; onHold(last) },
                onVerticalDrag = { change, _ ->
                    val app = apps.getOrNull((change.position.y / buttonPx).toInt().coerceIn(0, apps.size - 1))?.first
                    if (app != last) { last = app; onHold(app) }
                },
                onDragEnd = { last?.let(onTap); last = null; onHold(null) },
                onDragCancel = { last = null; onHold(null) },
            )
        } else Modifier.verticalScroll(rememberScrollState()))
        Column(column.semantics { contentDescription = cd }.selectableGroup(), horizontalAlignment = Alignment.CenterHorizontally) {
            apps.forEach { (app, uses) ->
                val label = railText(app, uses)
                val on = lit == app
                Box(
                    Modifier.size(48.dp).onGloballyPositioned { onPos(app, it.positionInRoot().y + it.size.height / 2f) }
                        .clip(RoundedCornerShape(14.dp)).background(if (on) p.accentSoft else Color.Transparent)
                        .then(if (held == app) Modifier.offset(x = (-10).dp) else Modifier)
                        .clickable(role = Role.Button, onClick = { onTap(app) })
                        .semantics { contentDescription = label; selected = on }.testTag("map.app.$app"),
                    contentAlignment = Alignment.Center,
                ) { AppMark(app, if (held == app) 40.dp else 32.dp) }
            }
        }
    }
}

@Composable
private fun GroupHeading(h: MapRow.Heading, s: MapState, c: AutomationMapController, onFold: () -> Unit) {
    val p = Nekko.palette
    val computer = h.computer
    val name = computer?.name ?: stringResource(kindRes(h.kind!!))
    val on = computer != null && s.tags.computer == computer.id || h.kind != null && s.tags.kind == h.kind
    val onlyCd = stringResource(R.string.map_tag_remove, name).takeIf { on } ?: name
    val counts = h.counts.map { (st, n) -> stringResource(R.string.map_filter_count, stringResource(stateRes(st)), n) }.joinToString(" · ")
    val summary = listOfNotNull(
        computer?.let { if (it.active) stringResource(R.string.map_pc_here) else if (it.online) stringResource(R.string.map_pc_on) else stringResource(R.string.map_pc_off) },
        computer?.takeIf { !it.active }?.asOf?.let { stringResource(R.string.map_as_of, momentText(it)) },
        counts.takeIf { it.isNotEmpty() },
    ).joinToString(" · ")
    val folded = h.folded || !h.open
    val foldable = (s.computers.sumOf { it.items.size } > FOLD_AFTER)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(top = 10.dp).testTag("map.heading.${h.id}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            Modifier.weight(1f).heightIn(min = 48.dp).clickable(role = Role.Button, onClick = {
                if (foldable && !s.tags.any) onFold()
                else if (computer != null) c.tap(TagKind.COMPUTER, computer.id) else c.tap(TagKind.KIND, h.kind!!)
            }).semantics(mergeDescendants = true) { heading(); contentDescription = listOf(name, summary, h.total.toString()).filter { it.isNotEmpty() }.joinToString(". ") },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (computer != null) ComputerTileIcon(computer.icon, 18.dp, p.inkSoft)
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = if (on) p.accent else p.ink)
                if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            }
            if (foldable) Text(h.total.toString(), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
        }
        if (foldable && folded) IconButton(onClick = { if (computer != null) c.tap(TagKind.COMPUTER, computer.id) else c.tap(TagKind.KIND, h.kind!!) }, modifier = Modifier.size(48.dp)) {
            Icon(Icons.Outlined.FilterList, contentDescription = stringResource(R.string.map_tag_remove, name).takeIf { on } ?: onlyCd, tint = p.inkSoft)
        }
    }
}

/** A list only says what kind of thing is missing. Once the automation is read, its row says the name. */
private fun named(item: FlowItem, s: MapState): FlowItem {
    val needs = s.flow?.takeIf { it.key == item.key }?.flow?.let { FlowFacts.needs(it) }.orEmpty()
    return if (needs.isEmpty() || item.note.say != Say.NOTE_NEEDS) item else item.copy(note = Words(Say.NOTE_NEEDS, needs = needs))
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AutomationMapRow(
    item: FlowItem,
    computer: FlowComputer?,
    page: FlowPage,
    open: Boolean,
    dimmed: Boolean,
    lit: String?,
    apps: List<String>,
    onClick: () -> Unit,
) {
    val p = Nekko.palette
    val faded = lit != null && lit !in apps && apps.isNotEmpty()
    val stateWord = if (item.key == DRAFT_KEY) stringResource(R.string.map_state_draft) else stringResource(stateRes(item.state))
    val kindWord = stringResource(kindRes(item.kind))
    // A state is said once: the note and the start are left out when they only say it again.
    val restates = (item.state == FlowState.RUNNING && (item.note.say == Say.NOTE_RUNNING || item.note.say == Say.NOTE_STARTED)) ||
        (item.state == FlowState.OFF && item.note.say == Say.NOTE_OFF)
    val note = if (restates) null else wordsText(item.note)
    val next = item.next?.takeIf { it.say != Say.NOTE_OFF && !(it.say == Say.START_SCHEDULE && item.kind == FlowKind.SCHEDULED) }?.let { wordsText(it) }
        ?.takeIf { it != note && it != stateWord && it != kindWord }
    val uses = if (apps.isEmpty()) null else stringResource(R.string.map_uses, apps.joinToString(", ") { FlowApps.name(it) })
    val asOf = if (dimmed) computer?.asOf?.let { stringResource(R.string.map_as_of, momentText(it)) } else null
    val spoken = listOfNotNull(item.title, kindWord, stateWord, note, next, asOf, uses).joinToString(". ")
    Row(
        Modifier.fillMaxWidth().alpha(if (dimmed) 0.55f else if (faded) 0.4f else 1f).heightIn(min = 56.dp)
            .clickable(role = Role.Button, onClick = onClick).semantics(mergeDescendants = true) { contentDescription = spoken }
            .padding(vertical = 8.dp).testTag("map.row.${item.id}"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        StatusGlyphIcon(stateGlyph(item.state), stateColor(item.state, p), Modifier.padding(top = 4.dp), size = 18.dp)
        Column(Modifier.weight(1f)) {
            Text(
                item.title, style = if (open) MaterialTheme.typography.titleLarge else MaterialTheme.typography.bodyLarge,
                fontWeight = if (open) FontWeight.SemiBold else FontWeight.Medium, color = p.ink,
            )
            FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(stateWord, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = stateColor(item.state, p))
                Text(kindWord, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                if (note != null) Text(note, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                if (next != null && item.state != FlowState.RUNNING) Text(next, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                if (page == FlowPage.AUTOMATIONS && computer != null) Text(computer.name, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                if (asOf != null) Text(asOf, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            }
        }
    }
}

/** An opened automation as stops down one line, with a draft laid over it and what was said beside a stop. */
@Composable
private fun OpenLine(s: MapState, c: AutomationMapController, item: FlowItem, computer: String, onOpenChat: (String) -> Unit, /** Beside the list there is room for every step in full. */ full: Boolean = false) {
    val p = Nekko.palette
    val flow = s.flow
    val stops = if (s.draft != null && s.open == item.key) c.draftStops(s) else flow?.stops ?: item.stops
    Column(Modifier.fillMaxWidth().testTag("map.line")) {
        when {
            flow?.loading == true && stops.isEmpty() -> Text(stringResource(R.string.map_flow_loading), color = p.inkSoft, style = MaterialTheme.typography.bodyMedium)
            flow?.error == "gone" -> Text(stringResource(R.string.map_flow_gone), color = p.inkSoft, style = MaterialTheme.typography.bodyMedium)
            flow?.error != null && stops.isEmpty() -> Text(stringResource(R.string.map_flow_error), color = p.inkSoft, style = MaterialTheme.typography.bodyMedium)
        }
        if (flow?.denied == true) Text(
            stringResource(R.string.map_open_on_computer_named, computer.ifEmpty { stringResource(R.string.your_computer) }), color = p.inkSoft,
            style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(bottom = 6.dp).testTag("map.open_on_computer"),
        )
        val read = flow?.flow
        val problems = s.problems
        if (read != null && problems.isNotEmpty()) ProblemBlock(problems, read, computer.ifEmpty { stringResource(R.string.your_computer) }, s.draftBusy) { c.turnBackOn() }
        stops.forEachIndexed { i, stop ->
            StopRow(stop, first = i == 0, last = i == stops.lastIndex, selected = s.step == stop.key, flow = read, full = full, onOpenChat = onOpenChat, onClick = { c.pickStep(stop.key) })
            s.saying?.takeIf { it.atStop == stop.key }?.let { Box(Modifier.padding(start = 40.dp, bottom = 8.dp)) { SayingBubble(it, onOpenChat) { c.stop() } } }
        }
        s.results[item.id]?.takeIf { item.task && !item.remote }?.let {
            Text(it, color = p.inkSoft, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 6.dp).testTag("map.result"))
        }
        if (s.draft == null && !item.remote && (item.enabled || item.state == FlowState.NEEDS || item.task)) {
            val started = item.key in s.started
            TextButton(onClick = { c.runNow(item) }, enabled = !started, modifier = Modifier.heightIn(min = 48.dp).testTag("map.run")) {
                Text(stringResource(if (started) R.string.settings_started else R.string.settings_run_now), color = if (started) p.inkSoft else p.accent)
            }
        }
    }
}

private fun roleIcon(r: StopRole): ImageVector = when (r) {
    StopRole.START -> Icons.Outlined.PlayArrow
    StopRole.AGENT -> Icons.Outlined.AutoAwesome
    StopRole.APP -> Icons.Outlined.Widgets
    StopRole.ASK -> Icons.AutoMirrored.Outlined.HelpOutline
    StopRole.COMMAND -> Icons.Outlined.Terminal
    StopRole.AUTOMATION -> Icons.Outlined.Loop
}

@Composable
private fun StopRow(stop: Stop, first: Boolean, last: Boolean, selected: Boolean, flow: AutomationFlow?, full: Boolean, onOpenChat: (String) -> Unit, onClick: () -> Unit) {
    val p = Nekko.palette
    val role = stringResource(roleRes(stop.role))
    val roleColor = when (stop.role) {
        StopRole.START -> p.warning
        StopRole.AGENT -> p.success
        StopRole.APP -> p.info
        StopRole.ASK -> p.attention
        else -> p.inkSoft
    }
    val kept = stringResource(R.string.map_kept_on_computer)
    val name = stop.name ?: if (stop.hidden) kept else stop.words?.let { wordsText(it) } ?: stringResource(R.string.map_stop_unnamed)
    val removed = stop.change == StopChange.REMOVED
    val lineColor = p.accent.copy(alpha = if (removed) 0.25f else 0.55f)
    val dashed = stop.change == StopChange.NEW
    val did = when (stop.did) {
        StopDid.RUNNING -> stringResource(R.string.map_stop_did_running)
        StopDid.DONE -> stringResource(R.string.map_stop_did_done)
        StopDid.FAILED -> stringResource(R.string.map_stop_did_failed)
        StopDid.ASKS -> stringResource(R.string.map_stop_did_asks)
        null -> null
    }
    val badge = when (stop.change) {
        StopChange.NEW -> stringResource(R.string.map_stop_new)
        StopChange.REMOVED -> stringResource(R.string.map_stop_removed)
        StopChange.CHANGED -> stringResource(R.string.map_stop_changed)
        null -> null
    }
    val was = stop.was?.let { stringResource(R.string.map_stop_was, it) }
        ?: stop.wasWords.takeIf { it.isNotEmpty() }?.let { w -> stringResource(R.string.map_stop_was, w.map { wordsText(it) }.joinToString(", ")) }
    // A step a draft changes says what it will do, not what it waits for.
    val needs = if (stop.change == null && flow != null) FlowFacts.needs(flow).filter { stop.stepId != null && stop.stepId in it.stepIds } else emptyList()
    val waits = if (needs.isEmpty()) null else stringResource(R.string.map_waits_for, needs.map { needText(it) }.joinToString(", "))
    val spoken = listOfNotNull(role, name, badge, was, did, waits).joinToString(". ")
    val lineX = with(LocalDensity.current) { 13.dp.toPx() }
    val cap = with(LocalDensity.current) { 18.dp.toPx() }
    val showsMade = stringResource(R.string.map_shows_made, "\u0001")
    val facts = remember(flow, stop, showsMade) { if (flow == null || stop.change != null) emptyList() else FlowFacts.facts(flow, stop.stepId) { showsMade.replace("\u0001", it) } }
    // A tapped step low on the screen opens below the message box: move just enough to show it.
    val view = remember { BringIntoViewRequester() }
    LaunchedEffect(selected) {
        if (!selected || full) return@LaunchedEffect
        // Once the step is open and its tag has made the message box taller.
        repeat(2) { withFrameNanos { } }
        view.bringIntoView()
    }
    Column(
        Modifier.fillMaxWidth().bringIntoViewRequester(view).drawBehind {
            val top = if (first) cap else 0f
            val bottom = if (last) cap else size.height
            if (bottom > top) drawLine(lineColor, Offset(lineX, top), Offset(lineX, bottom), strokeWidth = 1.5.dp.toPx(), pathEffect = if (dashed) PathEffect.dashPathEffect(floatArrayOf(10f, 10f)) else null)
        },
    ) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onClick).semantics(mergeDescendants = true) { contentDescription = spoken; this.selected = selected }
            .padding(bottom = 10.dp).testTag("map.stop.${stop.key}"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(26.dp).clip(RoundedCornerShape(13.dp)).background(p.paper).then(if (selected) Modifier.background(p.accentSoft) else Modifier),
            contentAlignment = Alignment.Center,
        ) { if (stop.app != null) AppMark(stop.app!!, 22.dp) else Icon(roleIcon(stop.role), null, tint = roleColor, modifier = Modifier.size(19.dp)) }
        Column(Modifier.weight(1f)) {
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(color = roleColor, fontWeight = FontWeight.SemiBold)) { append(role) }
                    append("  ")
                    withStyle(SpanStyle(color = if (stop.change != null && !removed || selected) p.accent else if (removed) p.inkFaint else p.ink, textDecoration = if (removed) TextDecoration.LineThrough else null)) { append(name) }
                },
                style = MaterialTheme.typography.bodyLarge,
            )
            if (badge != null) Text(badge, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = if (removed) p.danger else p.accent)
            if (was != null) Text(was, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, textDecoration = TextDecoration.LineThrough)
            if (did != null) Text(did, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = if (stop.did == StopDid.FAILED) p.danger else p.inkSoft)
            if (waits != null) Text(waits, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = p.attention)
        }
    }
    if (selected || full) Box(Modifier.padding(start = 38.dp, bottom = 14.dp)) {
        if (facts.isNotEmpty()) StepInFull(facts, FlowFacts.ran(flow!!, stop.stepId), onOpenChat)
        else (if (stop.detailHidden) kept else stop.detail)?.let {
            SelectionContainer { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("map.stop.detail")) }
        }
    }
    }
}

/** What a step does, field by field, and beneath it how it went the last time with everything it made. */
@Composable
private fun StepInFull(facts: List<Fact>, ran: StepRan?, onOpenChat: (String) -> Unit) {
    val p = Nekko.palette
    val label = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
    Surface(shape = RoundedCornerShape(12.dp), color = p.surface, modifier = Modifier.fillMaxWidth().testTag("map.stop.full")) {
        SelectionContainer {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                facts.forEach { f ->
                    val v = f.value
                    Column(Modifier.semantics(mergeDescendants = true) {}) {
                        Text(factLabel(f), style = label, color = p.inkSoft)
                        Text(
                            factText(v), color = if (v is FactValue.Hidden) p.inkSoft else p.ink,
                            style = if (v is FactValue.Text && v.code) MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace) else MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                HorizontalDivider(color = p.inkFaint.copy(alpha = 0.3f))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.map_last_run), style = label, color = p.inkSoft, modifier = Modifier.semantics { heading() })
                    if (ran == null) Text(stringResource(R.string.map_note_not_run), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                    else {
                        Text(ranText(ran), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = if (ran.status == "failure") p.danger else p.ink)
                        ran.error?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.danger, modifier = Modifier.testTag("map.stop.error")) }
                        ran.output?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.ink, modifier = Modifier.testTag("map.stop.output")) }
                        ran.sessionId?.let { id ->
                            TextButton(onClick = { onOpenChat(id) }, modifier = Modifier.heightIn(min = 48.dp).testTag("map.stop.chat")) { Text(stringResource(R.string.map_open_chat), color = p.accent) }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Why an open automation stopped and the one thing to do about it, above its steps. A missing account or key is
 * connected at the computer: a phone never sees one, so it says where and what.
 */
@Composable
private fun ProblemBlock(problems: List<FlowProblem>, flow: AutomationFlow, computer: String, busy: Boolean, onTurnBackOn: () -> Unit) {
    val p = Nekko.palette
    val context = androidx.compose.ui.platform.LocalContext.current
    val title = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
    val steps = remember(flow) { FlowModel.stopsOf(flow.workflow).filter { it.stepId != null }.associateBy { it.stepId } }
    @Composable fun note(t: String) = Text(t, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
    @Composable fun act(t: String) = Text(t, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = p.ink)
    @Composable fun nameOf(stop: Stop): String = stop.name ?: if (stop.hidden) stringResource(R.string.map_kept_on_computer) else stop.words?.let { wordsText(it) }.orEmpty()
    Surface(shape = RoundedCornerShape(14.dp), color = p.surface, modifier = Modifier.fillMaxWidth().padding(bottom = 14.dp).testTag("map.problem")) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            problems.forEach { problem ->
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    when (problem) {
                        is FlowProblem.PausedItself -> {
                            Text(stringResource(R.string.map_paused_title, problem.failures), style = title, color = p.ink)
                            if (problem.worked) note(stringResource(R.string.map_paused_worked))
                            else problem.since?.let { note(stringResource(R.string.map_paused_since, dayText(context, it))) }
                            TextButton(onClick = onTurnBackOn, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("map.turn_back_on")) {
                                if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = p.accent) else Text(stringResource(R.string.map_turn_back_on), color = p.accent)
                            }
                        }
                        is FlowProblem.Needs -> {
                            val n = problem.needs.size
                            Text(if (n == 1) stringResource(R.string.map_needs_one) else stringResource(R.string.map_needs_many, n), style = title, color = p.ink)
                            problem.needs.forEach { need ->
                                Row(Modifier.padding(vertical = 4.dp).semantics(mergeDescendants = true) {}.testTag("map.need"), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                                        if (need.app != null) AppMark(need.app!!, 28.dp)
                                        else Icon(if (need.kind == NeedKind.MODEL) Icons.Outlined.Memory else Icons.Outlined.Key, null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
                                    }
                                    Column(Modifier.weight(1f)) {
                                        Text(needName(need), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = p.ink)
                                        val waiting = need.stepIds.mapNotNull { steps[it] }.map { nameOf(it) }
                                        if (waiting.isNotEmpty()) note(stringResource(R.string.map_need_for, waiting.joinToString(", ")))
                                        act(needAction(need, computer))
                                    }
                                }
                            }
                            note(stringResource(R.string.map_need_then))
                        }
                        is FlowProblem.Stopped -> {
                            Text(stoppedText(problem, problem.step?.let { nameOf(it) }), style = title, color = if (problem.reason == null) p.danger else p.ink)
                            if (problem.reason == StopReason.NETWORK) note(stringResource(R.string.map_stopped_network_why))
                            if (problem.reason == StopReason.INTERRUPTED) note(stringResource(R.string.map_stopped_interrupted_why))
                            if (problem.restDidNotRun) note(stringResource(R.string.map_stopped_rest))
                            problem.need?.let { act(if (problem.reason == StopReason.SIGN_IN) stringResource(R.string.map_need_sign_in, needName(it), computer) else needAction(it, computer)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SayingBubble(say: com.nekko.android.beyond.Saying, onOpenChat: (String) -> Unit, notice: (@Composable () -> Unit)? = null, onStop: () -> Unit) {
    val p = Nekko.palette
    Surface(shape = RoundedCornerShape(topStart = 4.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 16.dp), color = p.surface, shadowElevation = 4.dp, modifier = Modifier.fillMaxWidth().testTag("map.saying")) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (say.busy && say.text.isEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = p.accent)
                Text(stringResource(R.string.map_working), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.weight(1f))
                TextButton(onClick = onStop, modifier = Modifier.heightIn(min = 48.dp).testTag("map.stop")) { Text(stringResource(R.string.map_stop), color = p.accent, fontWeight = FontWeight.SemiBold) }
            }
            val body = when (say.note) {
                com.nekko.android.beyond.SayNote.CANNOT_DRAFT -> stringResource(R.string.map_cannot_draft, say.name.orEmpty())
                com.nekko.android.beyond.SayNote.NO_ANSWER -> stringResource(R.string.map_no_answer)
                com.nekko.android.beyond.SayNote.STOPPED -> stringResource(R.string.map_stopped)
                null -> if (say.asks && say.text.isEmpty()) stringResource(R.string.map_needs_answer) else say.text
            }
            notice?.invoke()
            if (body.isNotEmpty()) Text(body, style = MaterialTheme.typography.bodyMedium, color = if (say.error) p.danger else p.ink)
            say.chatId?.let { chat -> TextButton(onClick = { onOpenChat(chat) }, modifier = Modifier.heightIn(min = 48.dp).testTag("map.open_chat")) { Text(stringResource(R.string.map_open_chat), color = p.accent, fontWeight = FontWeight.SemiBold) } }
        }
    }
}

private fun send(c: AutomationMapController, s: MapState, text: String, res: android.content.res.Resources, done: () -> Unit) {
    val t = text.trim()
    if (t.isEmpty()) return
    val item = s.openItem ?: (s.draft?.proposal as? AutomationProposal.New)?.let { draftItem(it, "") }.takeIf { s.open == DRAFT_KEY }
    val step = s.step?.let { k -> (s.flow?.stops.orEmpty() + item?.stops.orEmpty()).firstOrNull { it.key == k } }?.let { it.name ?: it.words?.say?.name }
    val words = ScopeWords(
        about = { n, i -> res.getString(R.string.map_about, n, i) },
        aboutAt = { n, i, st -> res.getString(R.string.map_about_at, n, i, st) },
        looking = { w -> res.getString(R.string.map_looking, w) },
        onMap = { res.getString(R.string.map_on_map) },
    )
    // A draft that was turned down: said once, or the model drafts it again.
    val lead = if (c.tookBack(s.open ?: "map")) res.getString(R.string.map_took_back) + "\n" else ""
    val scoped = FlowScope.withScope(
        lead + t, s.tags, item, step, { id -> s.computers.firstOrNull { it.id == id }?.name }, FlowApps::name,
        { res.getString(kindRes(it)) }, { res.getString(stateRes(it)) }, words,
    )
    c.ask(scoped, item?.title ?: res.getString(R.string.map_chat_all), s.open ?: "map")
    done()
}

/** The reply, a draft's Undo and Keep, then the message box with its tags. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BottomDock(
    s: MapState,
    c: AutomationMapController,
    computer: String,
    text: String,
    onText: (String) -> Unit,
    mic: MicUi?,
    onOpenChat: (String) -> Unit,
    compact: Boolean,
    maxUpper: androidx.compose.ui.unit.Dp,
    onSend: () -> Unit,
) {
    val p = Nekko.palette
    // The page already stands clear of the navigation bar, so only what the keyboard adds beyond it is made room for.
    Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime.exclude(WindowInsets.navigationBars)).padding(horizontal = 12.dp).padding(bottom = 10.dp, top = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.widthIn(max = 720.dp).align(Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // The reply and the notice scroll inside a share of the screen, so the map and the box always keep room.
            if (maxUpper > 0.dp) Column(Modifier.heightIn(max = maxUpper).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val said = s.saying?.takeIf { it.atStop == null || s.openItem == null && s.open != DRAFT_KEY }
            val notice: (@Composable () -> Unit)? = s.notice?.let { n -> {
                Text(noticeText(n, computer), style = MaterialTheme.typography.bodyMedium, color = if (n.kind == com.nekko.android.beyond.MapNotice.SAVED || n.kind == com.nekko.android.beyond.MapNotice.ON) p.success else p.ink, modifier = Modifier.testTag("map.notice"))
            } }
            // With nothing else said, what became of the draft and the way to its chat are one thing.
            val together = said != null && !said.busy && !said.asks && said.note == null && said.text.isEmpty()
            said?.let { SayingBubble(it, onOpenChat, notice = notice.takeIf { together }) { c.stop() } }
            if (!together) notice?.invoke()
            }
            // Undo and Keep stay in view whatever the reply says.
            s.draft?.let { DraftDock(s, it.proposal, c, computer, compact) }
            MessageBox(s, c, text, onText, mic, compact, onSend)
        }
    }
}

@Composable
private fun DraftDock(s: MapState, proposal: AutomationProposal, c: AutomationMapController, computer: String, compact: Boolean) {
    val p = Nekko.palette
    val name = (proposal as? AutomationProposal.New)?.name ?: (proposal as? AutomationProposal.Change)?.name.orEmpty()
    val title = if (proposal is AutomationProposal.New) stringResource(R.string.map_draft_new, name.ifEmpty { stringResource(R.string.map_draft_unnamed) })
    else stringResource(R.string.map_draft_change, name.ifEmpty { stringResource(R.string.map_draft_unnamed) })
    Surface(shape = RoundedCornerShape(20.dp), color = p.surface, shadowElevation = 6.dp, modifier = Modifier.fillMaxWidth().semantics { contentDescription = "" }.testTag("map.draft")) {
        val words: @Composable () -> Unit = {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, color = p.ink)
            if (proposal.atComputer) Text(stringResource(R.string.map_at_computer, computer), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("map.at_computer"))
            (proposal as? AutomationProposal.New)?.refused?.let { Text(stringResource(R.string.map_refused_there, it, computer), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, modifier = Modifier.testTag("map.refused")) }
        }
        val buttons: @Composable () -> Unit = {
            OutlinedButton(onClick = { c.dismiss() }, modifier = Modifier.heightIn(min = 48.dp).testTag("map.undo"), enabled = !s.draftBusy) {
                Text(stringResource(if (proposal is AutomationProposal.New) R.string.map_not_now else R.string.map_undo), color = p.ink)
            }
            val canSave = !proposal.atComputer && (proposal as? AutomationProposal.New)?.refused == null
            if (canSave) Button(
                onClick = { if (proposal is AutomationProposal.New) c.turnOn() else c.keep() }, enabled = !s.draftBusy,
                colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.accentInk), modifier = Modifier.heightIn(min = 48.dp).testTag("map.keep"),
            ) {
                if (s.draftBusy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = p.accentInk)
                else Text(stringResource(if (proposal is AutomationProposal.New) R.string.map_turn_on else R.string.map_keep))
            }
        }
        // On a short screen the words and the two buttons share a row.
        if (compact) Row(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f)) { words() }
            buttons()
        } else Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            words()
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { buttons() }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MessageBox(s: MapState, c: AutomationMapController, text: String, onText: (String) -> Unit, mic: MicUi?, compact: Boolean, onSend: () -> Unit) {
    val p = Nekko.palette
    val hint = stringResource(R.string.map_ask_hint)
    Surface(shape = RoundedCornerShape(20.dp), color = p.surface, shadowElevation = 8.dp, modifier = Modifier.fillMaxWidth().testTag("map.box")) {
        Column(Modifier.padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp)) {
            val tags = ArrayList<Triple<String, String, () -> Unit>>()
            val t = s.tags
            t.computer?.let { id -> tags += Triple("computer", s.computers.firstOrNull { it.id == id }?.name.orEmpty()) { c.drop(TagKind.COMPUTER) } }
            t.kind?.let { k -> tags += Triple("kind", stringResource(kindRes(k))) { c.drop(TagKind.KIND) } }
            t.app?.let { a -> tags += Triple("app", FlowApps.name(a)) { c.drop(TagKind.APP) } }
            t.state?.let { st -> tags += Triple("state", stringResource(stateRes(st))) { c.drop(TagKind.STATE) } }
            s.openItem?.let { i -> tags += Triple("open", i.title) { c.open(i.key) } }
            s.step?.let { k ->
                val stop = (s.flow?.stops.orEmpty()).firstOrNull { it.key == k }
                val name = stop?.name ?: stop?.words?.let { wordsText(it) } ?: ""
                tags += Triple("step", stringResource(R.string.map_tag_step, name)) { c.pickStep(k) }
            }
            val chips: @Composable () -> Unit = {
                tags.forEach { (kind, label, remove) ->
                    Row(
                        Modifier.clip(RoundedCornerShape(12.dp)).background(p.accentSoft).padding(start = 11.dp).testTag("map.tag.$kind"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(label, style = MaterialTheme.typography.bodyMedium, color = p.ink)
                        IconButton(onClick = remove, modifier = Modifier.size(48.dp, 40.dp).testTag("map.tag.$kind.remove")) {
                            Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.map_tag_remove, label), tint = p.inkSoft, modifier = Modifier.size(16.dp))
                        }
                    }
                }
                        }
            if (tags.isNotEmpty() && !compact) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(bottom = 4.dp)) { chips() }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (compact && tags.isNotEmpty()) Row(Modifier.widthIn(max = 260.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { chips() }
                Box(Modifier.weight(1f).heightIn(min = 48.dp).padding(start = if (compact && tags.isNotEmpty()) 8.dp else 0.dp), contentAlignment = Alignment.CenterStart) {
                    if (text.isEmpty()) Text(hint, color = p.inkFaint, style = MaterialTheme.typography.bodyLarge)
                    BasicTextField(
                        text, onText, Modifier.fillMaxWidth().testTag("map.input").semantics { contentDescription = hint }, textStyle = MaterialTheme.typography.bodyLarge.copy(color = p.ink),
                        cursorBrush = SolidColor(p.accent), maxLines = 5,
                    )
                }
                if (mic != null) IconButton(onClick = { mic.onTap { w -> onText((text + " " + w).trim()) } }, modifier = Modifier.size(48.dp).testTag("map.mic")) {
                    Icon(Icons.Outlined.Mic, contentDescription = stringResource(R.string.map_dictate), tint = if (mic.state is com.nekko.android.voice.MicState.Idle) p.inkSoft else p.accent)
                }
                IconButton(onClick = onSend, enabled = text.isNotBlank(), modifier = Modifier.size(48.dp).testTag("map.send")) {
                    Icon(Icons.AutoMirrored.Outlined.Send, contentDescription = stringResource(R.string.map_send), tint = if (text.isNotBlank()) p.accent else p.inkFaint)
                }
            }
        }
    }
}
