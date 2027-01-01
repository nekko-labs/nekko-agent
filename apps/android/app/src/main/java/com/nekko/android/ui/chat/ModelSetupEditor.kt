package com.nekko.android.ui.chat

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.*
import kotlin.math.roundToInt
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

internal typealias ModelSetupCall = suspend (String, String, Map<String, String>?) -> JsonElement

private val labels = mapOf(
    "engine" to R.string.setup_engine,
    "draftModelId" to R.string.setup_draftmodelid,
    "contextTokens" to R.string.setup_contexttokens,
    "parallelSlots" to R.string.setup_parallelslots,
    "gpuLayers" to R.string.setup_gpulayers,
    "kvCacheDtype" to R.string.setup_kvcachedtype,
    "threads" to R.string.setup_threads,
    "threadsBatch" to R.string.setup_threadsbatch,
    "batchSize" to R.string.setup_batchsize,
    "ubatchSize" to R.string.setup_ubatchsize,
    "cpuMoeLayers" to R.string.setup_cpumoelayers,
    "cpuFfnLayers" to R.string.setup_cpuffnlayers,
    "moeCacheMiB" to R.string.setup_moecachemib,
    "seed" to R.string.setup_seed,
    "flashAttention" to R.string.setup_flashattention,
    "mmap" to R.string.setup_mmap,
    "mlock" to R.string.setup_mlock,
    "kvOnGpu" to R.string.setup_kvongpu,
    "lazyTables" to R.string.setup_lazytables,
    "ttlSeconds" to R.string.setup_ttlseconds,
    "thinking" to R.string.setup_thinking,
)

private data class Control(
    val id: String, val value: String, val choices: Map<String, String>?, val bounds: LongRange?,
    val requiresResolution: Boolean,
) {
    fun valid(text: String) = text.isEmpty() || choices?.containsKey(text) ?: (text.toLongOrNull()?.let { bounds?.contains(it) } == true)
}

private fun controls(reply: JsonElement) = reply.jsonObject.getValue("fields").jsonArray.mapNotNull { field ->
    val row = field.jsonObject
    val id = row.getValue("key").jsonPrimitive.content
    if (id !in labels) return@mapNotNull null
    val choices = row["choices"]?.jsonObject?.mapValues { it.value.jsonPrimitive.content }
    val bounds = if (choices == null) row.getValue("min").jsonPrimitive.long..row.getValue("max").jsonPrimitive.long else null
    Control(id, row.getValue("value").jsonPrimitive.content, choices, bounds,
        row["requiresResolution"]?.jsonPrimitive?.booleanOrNull == true)
}

@Composable
internal fun ModelSetupEditor(computer: String, model: String, call: ModelSetupCall, details: @Composable () -> Unit) {
    val scope = rememberCoroutineScope()
    val p = Nekko.palette
    var fields by remember { mutableStateOf(emptyList<Control>()) }
    val edits = remember { mutableStateMapOf<String, String>() }
    var more by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf(false) }
    var savedEngine by remember { mutableStateOf("") }
    var supportsPreview by remember { mutableStateOf(false) }
    suspend fun request(changes: Map<String, String>?, engine: String? = null) {
        busy = true
        error = false
        try {
            val preview = engine?.takeIf { it != savedEngine }?.let { mapOf("previewEngine" to it) }
            val reply = call(computer, model, preview ?: changes)
            fields = controls(reply)
            supportsPreview = reply.jsonObject["supportsEnginePreview"]?.jsonPrimitive?.booleanOrNull == true
            if (engine == null) {
                savedEngine = fields.firstOrNull { it.id == "engine" }?.value.orEmpty()
                edits.clear()
            } else if (engine == savedEngine) {
                edits.remove("engine")
            } else {
                edits["engine"] = engine
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { error = true }
        finally { busy = false }
    }
    LaunchedEffect(computer, model) { request(null) }
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (error) Text(stringResource(R.string.setup_failed), color = p.danger)
    val (main, advanced) = fields.partition { it.id in listOf("engine", "draftModelId", "contextTokens", "parallelSlots") }
    (main + advanced).forEach { field ->
        if (field == advanced.firstOrNull()) SetupDisclosure(R.string.setup_more, more) { more = !more }
        if (!more && field in advanced) return@forEach
        val text = edits[field.id]?.takeIf { field.choices == null || field.valid(it) } ?: field.value
        val label = stringResource(labels.getValue(field.id))
        val set: (String) -> Unit = { next ->
            if (field.id == "engine" && supportsPreview) {
                if (next != field.value) scope.launch { request(null, engine = next) }
            } else if (next == field.value) edits.remove(field.id) else edits[field.id] = next
        }
        val stops = remember(field) { field.bounds?.let { setupStops(field.id, it, field.value.toLongOrNull()) } }
        if (!stops.isNullOrEmpty()) {
            SetupSlider(field.id, label, stops, text, !busy, set)
        } else if (field.choices == null) {
            TextField(text, { if (it.length <= 10 && it.all(Char::isDigit)) set(it) },
                modifier = Modifier.fillMaxWidth().testTag("setup.${field.id}"), label = { Text(label) },
                placeholder = { Text(stringResource(R.string.picker_auto)) }, singleLine = true, enabled = !busy,
                isError = !field.valid(text), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        } else {
            var open by remember(field.id) { mutableStateOf(false) }
            val options = mapOf("" to stringResource(R.string.picker_auto)) + field.choices.mapValues { (key, value) ->
                when (key) {
                    "true" -> stringResource(R.string.picker_on)
                    "false" -> stringResource(R.string.picker_off)
                    "none" -> stringResource(R.string.setup_none)
                    else -> value
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = p.ink, modifier = Modifier.weight(1f))
                Box(Modifier.widthIn(max = 180.dp)) {
                    TextButton(onClick = { open = true }, enabled = !busy, modifier = Modifier.testTag("setup.${field.id}")) {
                        Text(options[text] ?: stringResource(R.string.picker_auto), color = p.ink, modifier = Modifier.weight(1f, fill = false))
                        Icon(Icons.Outlined.KeyboardArrowDown, null, tint = p.inkSoft)
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        options.forEach { (key, value) -> DropdownMenuItem(text = { Text(value) }, onClick = { set(key); open = false }) }
                    }
                }
            }
        }
    }
    val incompatible = edits.filter { (key, text) ->
        key != "engine" && fields.none { it.id == key && (it.choices == null || it.valid(text)) }
    }.keys
    val needsDraft = fields.any { it.requiresResolution } && edits["draftModelId"].isNullOrEmpty()
    if (incompatible.isNotEmpty()) {
        Text(stringResource(R.string.setup_incompatible_edits), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = { incompatible.forEach { edits.remove(it) } }, enabled = !busy,
            modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.setup_discard_incompatible)) }
    }
    if (needsDraft) Text(stringResource(R.string.setup_resolve_draft), style = MaterialTheme.typography.bodySmall)
    var showDetails by remember { mutableStateOf(false) }
    if (fields.isNotEmpty()) SetupDisclosure(R.string.setup_details, showDetails) { showDetails = !showDetails }
    if (showDetails || (error && fields.isEmpty())) details()
    if (fields.isNotEmpty()) Button(onClick = { scope.launch { request(edits.toMap()) } },
        enabled = !busy && edits.isNotEmpty() && incompatible.isEmpty() && !needsDraft && fields.all { f -> edits[f.id]?.let(f::valid) != false },
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("setup.save")) { Text(stringResource(R.string.setup_apply)) }
}

@Composable
private fun SetupDisclosure(label: Int, expanded: Boolean, toggle: () -> Unit) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(onClick = toggle), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(label), color = p.ink, modifier = Modifier.weight(1f))
        Icon(if (expanded) Icons.Outlined.KeyboardArrowDown else Icons.Outlined.ChevronRight, null, tint = p.inkSoft)
    }
}

// Match loadSettings.contextStops. Keep a nonstandard preset selectable without rounding it on open.
internal fun setupStops(id: String, bounds: LongRange, saved: Long?): List<Long> {
    if (bounds.isEmpty()) return emptyList()
    if (id == "parallelSlots" || id == "gpuLayers") return if (bounds.last in 0..4096 && bounds.first >= 0) bounds.toList() else emptyList()
    if (id != "contextTokens" || bounds.first < 1 || bounds.last > 16_777_216) return emptyList()
    val values = sortedSetOf(4096L.coerceIn(bounds), bounds.last)
    for (n in 10240L..(bounds.last - 5120) step 10240) if (n in bounds) values.add(n)
    if (saved != null && saved in bounds) values.add(saved)
    return values.toList()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SetupSlider(id: String, label: String, stops: List<Long>, text: String, enabled: Boolean, set: (String) -> Unit) {
    val p = Nekko.palette
    val index = stops.indexOf(text.toLongOrNull())
    val auto = stringResource(R.string.picker_auto)
    fun display(n: Long) = if (id == "contextTokens" && n % 1024 == 0L) "${n / 1024}k" else n.toString()
    val current = text.toLongOrNull()?.let(::display) ?: auto
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = MaterialTheme.typography.titleSmall, color = p.ink, modifier = Modifier.weight(1f))
            Text(current, color = p.ink)
            if (text.isNotEmpty()) TextButton(onClick = { set("") }, enabled = enabled) { Text(auto) }
        }
        val last = stops.lastIndex.coerceAtLeast(1)
        // Material suppresses changes at the current stop. While Auto is active,
        // the invisible thumb sits at zero, so a tap there must still set the minimum.
        var moved by remember(id) { mutableStateOf(false) }
        Slider(value = index.coerceAtLeast(0).toFloat(), valueRange = 0f..last.toFloat(), steps = last - 1,
            onValueChange = {
                moved = true
                set(stops[it.roundToInt().coerceIn(stops.indices)].toString())
            },
            onValueChangeFinished = {
                if (!moved && index < 0) set(stops.first().toString())
                moved = false
            }, enabled = enabled,
            modifier = Modifier.fillMaxWidth().testTag("setup.$id").semantics {
                contentDescription = label
                stateDescription = current
            },
            thumb = { Spacer(Modifier.width(20.dp)) },
            track = {
                Canvas(Modifier.fillMaxWidth().height(24.dp)) {
                    val x = size.width * index.coerceAtLeast(0) / last
                    val gap = 8.dp.toPx()
                    fun segment(from: Float, to: Float, filled: Boolean) {
                        if (from < to) drawLine(if (filled) p.accent else p.inkFaint.copy(alpha = .3f),
                            Offset(from, center.y), Offset(to, center.y), 6.dp.toPx(), StrokeCap.Round)
                    }
                    if (index >= 0) {
                        segment(0f, x - gap, true)
                        drawLine(p.accent, Offset(x, center.y - gap), Offset(x, center.y + gap), 4.dp.toPx(), StrokeCap.Round)
                    }
                    segment(if (index < 0) 0f else x + gap, size.width, false)
                }
            })
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(display(stops.first()), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            if (stops.size > 1) Text(display(stops.last()), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
    }
}
