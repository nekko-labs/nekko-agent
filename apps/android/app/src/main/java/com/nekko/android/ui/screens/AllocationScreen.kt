package com.nekko.android.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.beyond.AllocationNotice
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.FleetAllocation
import com.nekko.protocol.FleetAllocation.Change
import com.nekko.protocol.FleetAllocation.Computer
import com.nekko.protocol.FleetAllocation.Hours
import com.nekko.protocol.FleetAllocation.Live
import com.nekko.protocol.FleetAllocation.Next
import com.nekko.protocol.FleetAllocation.Preference
import com.nekko.protocol.FleetAllocation.Size
import com.nekko.protocol.FleetAllocation.When
import java.time.DayOfWeek
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle

/**
 * Fleet's Allocation on the phone (spec/automation/flow-map.md, the iPhone's twin): where the next task of each size
 * goes, each computer's part, opened in place, and who goes first. One column: a phone is too narrow for the
 * desktop's three.
 */
@Composable
internal fun AllocationBody(a: FleetAllocation, notice: AllocationNotice?, computerName: String, onChange: (Change) -> Unit, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        // Above what scrolls: a change low on the screen that was not taken must not go unseen.
        AllocationWarning(notice)
        Column(
            Modifier.widthIn(max = 640.dp).weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 32.dp).testTag("alloc.screen"),
            verticalArrangement = Arrangement.spacedBy(24.dp),
        ) {
            Section(R.string.alloc_next) {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.surface).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Size.entries.forEach { SizeRow(it, a.next[it] ?: Next.Nobody) { id -> a.computers.firstOrNull { c -> c.id == id }?.let { c -> c.name ?: computerName } ?: id } }
                }
            }
            Section(R.string.settings_computers) {
                a.computers.forEach { c -> ComputerPart(c, c.name ?: computerName, open == c.id, { open = if (open == c.id) null else c.id }, onChange) }
            }
            Section(R.string.alloc_first) { WhoGoesFirst(a.preference, onChange) }
        }
    }
}

@Composable
private fun Section(title: Int, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth()) {
    Text(stringResource(title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = Nekko.palette.ink, modifier = Modifier.padding(bottom = 8.dp).semantics { heading() })
    content()
}

@Composable
private fun SizeRow(size: Size, next: Next, name: (String) -> String) {
    val p = Nekko.palette
    val goes = next is Next.To || next is Next.Any
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.testTag("alloc.size.${size.id}"), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(
            if (goes) Icons.AutoMirrored.Outlined.ArrowForward else if (next == Next.Waits) Icons.Outlined.Schedule else Icons.Outlined.RemoveCircleOutline, null,
            tint = if (goes) p.success else if (next == Next.Waits) p.warning else p.inkFaint, modifier = Modifier.padding(top = 2.dp).size(20.dp),
        )
        Column {
            Text(stringResource(tasksRes(size)), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = p.ink)
            Text(
                when (next) {
                    is Next.To -> stringResource(R.string.alloc_goes, name(next.id))
                    is Next.Any -> stringResource(R.string.alloc_any, next.computers)
                    Next.Waits -> stringResource(R.string.alloc_waits)
                    Next.Nobody -> stringResource(R.string.alloc_none)
                },
                style = MaterialTheme.typography.bodyMedium, color = p.inkSoft,
            )
        }
    }
}

@Composable
private fun ComputerPart(c: Computer, name: String, open: Boolean, onOpen: () -> Unit, onChange: (Change) -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).selectable(open, role = Role.Button, onClick = onOpen).heightIn(min = 48.dp).padding(vertical = 10.dp).testTag("alloc.computer.${c.id}"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(if (c.isServer) Icons.Outlined.Dns else Icons.Outlined.Computer, null, tint = p.inkSoft, modifier = Modifier.padding(top = 1.dp).size(22.dp))
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, color = p.ink)
            Text(
                stringResource(liveRes(c.live)), style = MaterialTheme.typography.bodyMedium,
                color = when (c.live) { Live.FREE, Live.WORKING -> p.success; Live.STRAINED -> p.warning; else -> p.inkSoft },
            )
            // Not set up is said once.
            c.model?.let {
                Text(
                    stringResource(when (c.size) { Size.QUICK -> R.string.alloc_quick_with; Size.STANDARD -> R.string.alloc_everyday_with; Size.HEAVY -> R.string.alloc_heavy_with }, it),
                    style = MaterialTheme.typography.bodyMedium, color = p.inkSoft,
                )
            }
        }
        Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, tint = p.inkFaint, modifier = Modifier.size(22.dp))
    }
    if (open) Column(
        Modifier.padding(bottom = 14.dp).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.surface).padding(14.dp).testTag("alloc.part"),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Field(R.string.alloc_model) {
            if (c.models.isEmpty()) Note(stringResource(if (c.live == Live.OFFLINE) R.string.alloc_offline else if (c.loaded == null) R.string.alloc_unknown else R.string.alloc_none_loaded))
            else ModelMenu(c, onChange)
        }
        Field(R.string.alloc_largest) {
            Choices(Size.entries, c.size, "alloc.largest", { it.id }, { sizeRes(it) }) { onChange(Change.Largest(c.id, it)) }
        }
        Field(R.string.alloc_takes) {
            if (c.model == null) Note(stringResource(R.string.alloc_choose_first))
            else {
                Choices(When.entries, c.takes, "alloc.when", { it.id }, { whenRes(it) }) { onChange(Change.Takes(c.id, it)) }
                val h = c.hours
                if (c.takes == When.HOURS && h != null) HoursChoice(h) { onChange(Change.InHours(c.id, it)) }
                Note(stringResource(R.string.alloc_steps_aside))
            }
        }
    }
}

@Composable
private fun Field(title: Int, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Text(stringResource(title), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = Nekko.palette.inkSoft)
    content()
}

@Composable
private fun Note(text: String, color: Color = Nekko.palette.inkSoft) = Text(text, style = MaterialTheme.typography.bodySmall, color = color)

@Composable
private fun ModelMenu(c: Computer, onChange: (Change) -> Unit) {
    val p = Nekko.palette
    var shown by remember { mutableStateOf(false) }
    val loaded = c.loaded
    @Composable fun word(m: String) = if (loaded != null && m !in loaded) stringResource(R.string.alloc_not_loaded, m) else m
    Box {
        Row(
            Modifier.clip(RoundedCornerShape(12.dp)).selectable(false, role = Role.DropdownList) { shown = true }.heightIn(min = 48.dp).padding(end = 8.dp).testTag("alloc.model"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(c.model?.let { word(it) } ?: stringResource(R.string.alloc_no_model), style = MaterialTheme.typography.bodyLarge, color = p.accent, modifier = Modifier.weight(1f, fill = false))
            Icon(Icons.Outlined.UnfoldMore, null, tint = p.accent, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(shown, { shown = false }) {
            (listOf<String?>(null) + c.models).forEach { m ->
                DropdownMenuItem({ Text(m?.let { word(it) } ?: stringResource(R.string.alloc_no_model)) }, onClick = { shown = false; if (m != c.model) onChange(Change.Model(c.id, m)) })
            }
        }
    }
}

/** Words side by side, on more lines when they do not fit: nothing is cut at a large text size or in a long language. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun <T> Choices(all: List<T>, chosen: T, tag: String, id: (T) -> String, word: (T) -> Int, onPick: (T) -> Unit) {
    val p = Nekko.palette
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        all.forEach { v ->
            val on = v == chosen
            Box(
                Modifier.clip(RoundedCornerShape(12.dp)).background(if (on) p.accentSoft else p.surface2).selectable(on, role = Role.RadioButton) { if (!on) onPick(v) }
                    .heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 6.dp).testTag("$tag.${id(v)}"),
                contentAlignment = Alignment.Center,
            ) { Text(stringResource(word(v)), style = MaterialTheme.typography.bodyMedium, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = p.ink) }
        }
    }
}

/** The days and the start and end of a computer's hours, on the clock of the computer running Fleet. */
@Composable
private fun HoursChoice(h: Hours, onChange: (Hours) -> Unit) {
    val p = Nekko.palette
    val locale = LocalConfiguration.current.locales[0]
    var starts by remember { mutableStateOf<Boolean?>(null) }
    Column(Modifier.padding(vertical = 6.dp).testTag("alloc.hours"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // One letter each, so a week always fits one row.
        Row(Modifier.widthIn(max = 400.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            // The week from Monday; the wire counts from Sunday.
            DayOfWeek.entries.forEach { day ->
                val d = day.value % 7
                val on = d in h.days
                val full = day.getDisplayName(TextStyle.FULL_STANDALONE, locale)
                Box(
                    Modifier.clip(RoundedCornerShape(12.dp)).background(if (on) p.accentSoft else p.surface2)
                        .toggleable(on, role = Role.Checkbox) { onChange(h.copy(days = if (on) h.days - d else h.days + d)) }
                        .weight(1f).heightIn(min = 48.dp).semantics { contentDescription = full }.testTag("alloc.day.$d"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        day.getDisplayName(TextStyle.NARROW_STANDALONE, locale), style = MaterialTheme.typography.bodyMedium, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = p.ink,
                        modifier = Modifier.clearAndSetSemantics {},
                    )
                }
            }
        }
        TimeRow(R.string.alloc_starts, h.from, "alloc.starts") { starts = true }
        TimeRow(R.string.alloc_ends, h.to, "alloc.ends") { starts = false }
        if (h.days.isEmpty()) Note(stringResource(R.string.alloc_one_day), p.warning) else if (h.overnight) Note(stringResource(R.string.alloc_overnight))
    }
    starts?.let { first ->
        TimeDialog(if (first) R.string.alloc_starts else R.string.alloc_ends, if (first) h.from else h.to, { starts = null }) {
            starts = null
            val to = if (first) h.copy(from = it) else h.copy(to = it)
            if (to != h) onChange(to)
        }
    }
}

@Composable
private fun TimeRow(label: Int, minutes: Int, tag: String, onClick: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val time = remember(minutes, locale, context) {
        val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, if (android.text.format.DateFormat.is24HourFormat(context)) "Hm" else "hma")
        LocalTime.of(minutes / 60, minutes % 60).format(DateTimeFormatter.ofPattern(pattern, locale))
    }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).selectable(false, role = Role.Button, onClick = onClick).heightIn(min = 48.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(label), style = MaterialTheme.typography.bodyLarge, color = p.ink, modifier = Modifier.weight(1f))
        Text(time, style = MaterialTheme.typography.bodyLarge, color = p.accent)
    }
}

/** Typed, not a clock face: it fits a phone on its side and the largest text. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeDialog(title: Int, minutes: Int, onDismiss: () -> Unit, onDone: (Int) -> Unit) {
    val state = rememberTimePickerState(minutes / 60, minutes % 60, android.text.format.DateFormat.is24HourFormat(LocalContext.current))
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(title)) },
        text = { TimeInput(state) },
        confirmButton = { TextButton(onClick = { onDone(state.hour * 60 + state.minute) }, modifier = Modifier.heightIn(min = 48.dp).testTag("alloc.time.ok")) { Text(stringResource(R.string.settings_ok)) } },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.map_cancel)) } },
    )
}

@Composable
private fun WhoGoesFirst(now: Preference, onChange: (Change) -> Unit) {
    val p = Nekko.palette
    Preference.entries.forEach { v ->
        val (title, why) = when (v) {
            Preference.BALANCED -> R.string.alloc_balanced to R.string.alloc_balanced_why
            Preference.DEDICATED -> R.string.alloc_dedicated to R.string.alloc_dedicated_why
            Preference.PERSONAL -> R.string.alloc_personal to R.string.alloc_personal_why
        }
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).selectable(now == v, role = Role.RadioButton) { if (now != v) onChange(Change.Prefer(v)) }.heightIn(min = 48.dp).padding(vertical = 8.dp).testTag("alloc.first.${v.id}"),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            RadioButton(now == v, onClick = null, modifier = Modifier.padding(top = 2.dp))
            Column {
                Text(stringResource(title), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = p.ink)
                Text(stringResource(why), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            }
        }
    }
    if (now != Preference.BALANCED) {
        Note(stringResource(R.string.alloc_bottleneck), p.warning)
        TextButton(onClick = { onChange(Change.Prefer(Preference.BALANCED)) }, modifier = Modifier.heightIn(min = 48.dp).testTag("alloc.balanced")) { Text(stringResource(R.string.alloc_use_balanced), color = p.accent) }
    }
}

private fun tasksRes(s: Size) = when (s) { Size.QUICK -> R.string.alloc_quick; Size.STANDARD -> R.string.alloc_everyday; Size.HEAVY -> R.string.alloc_heavy }

private fun sizeRes(s: Size) = when (s) { Size.QUICK -> R.string.alloc_size_quick; Size.STANDARD -> R.string.alloc_size_everyday; Size.HEAVY -> R.string.alloc_size_heavy }

private fun whenRes(w: When) = when (w) { When.ALWAYS -> R.string.alloc_always; When.IDLE -> R.string.alloc_idle; When.HOURS -> R.string.alloc_set_hours; When.OFF -> R.string.alloc_never }

private fun liveRes(l: Live) = when (l) {
    Live.FREE -> R.string.alloc_free
    Live.PERSON -> R.string.alloc_person
    Live.WORKING -> R.string.alloc_working
    Live.STRAINED -> R.string.alloc_strained
    Live.HOURS -> R.string.alloc_hours
    Live.UNSET -> R.string.alloc_unset
    Live.PAUSED -> R.string.alloc_paused
    Live.OFFLINE -> R.string.alloc_offline
    Live.UNKNOWN -> R.string.alloc_unknown
}

@Composable
internal fun AllocationWarning(notice: AllocationNotice?) {
    val p = Nekko.palette
    if (notice != null) Text(
        when (notice) {
            AllocationNotice.Offline -> stringResource(R.string.alloc_offline_change)
            AllocationNotice.NotSaved -> stringResource(R.string.alloc_not_saved)
            is AllocationNotice.Refused -> notice.why
        },
        color = p.danger, style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("alloc.notice"),
    )
}
