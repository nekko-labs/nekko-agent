package com.nekko.android.ui.chat

import androidx.compose.foundation.layout.*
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

private data class Control(val id: String, val value: String, val choices: Map<String, String>?, val bounds: LongRange?) {
    fun valid(text: String) = text.isEmpty() || choices?.containsKey(text) ?: (text.toLongOrNull()?.let { bounds?.contains(it) } == true)
}

private fun controls(reply: JsonElement) = reply.jsonObject.getValue("fields").jsonArray.mapNotNull { field ->
    val row = field.jsonObject
    val id = row.getValue("key").jsonPrimitive.content
    if (id !in labels) return@mapNotNull null
    val choices = row["choices"]?.jsonObject?.mapValues { it.value.jsonPrimitive.content }
    val bounds = if (choices == null) row.getValue("min").jsonPrimitive.long..row.getValue("max").jsonPrimitive.long else null
    Control(id, row.getValue("value").jsonPrimitive.content, choices, bounds)
}

@Composable
internal fun ModelSetupEditor(computer: String, model: String, call: ModelSetupCall) {
    val scope = rememberCoroutineScope()
    val p = Nekko.palette
    var fields by remember { mutableStateOf(emptyList<Control>()) }
    val edits = remember { mutableStateMapOf<String, String>() }
    var more by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf(false) }
    suspend fun request(changes: Map<String, String>?) {
        busy = true
        error = false
        try {
            fields = controls(call(computer, model, changes))
            edits.clear()
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { error = true }
        finally { busy = false }
    }
    LaunchedEffect(computer, model) { request(null) }
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (error) Text(stringResource(R.string.setup_failed), color = p.danger)
    fields.forEachIndexed { index, field ->
        if (index == 4) TextButton(onClick = { more = !more }) { Text(stringResource(R.string.setup_more)) }
        if (index >= 4 && !more) return@forEachIndexed
        val text = edits[field.id] ?: field.value
        val label = stringResource(labels.getValue(field.id))
        val set: (String) -> Unit = { if (it == field.value) edits.remove(field.id) else edits[field.id] = it }
        if (field.choices == null) {
            OutlinedTextField(text, { if (it.length <= 10 && it.all(Char::isDigit)) set(it) },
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
                        Text(options[text] ?: stringResource(R.string.picker_auto))
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        options.forEach { (key, value) -> DropdownMenuItem(text = { Text(value) }, onClick = { set(key); open = false }) }
                    }
                }
            }
        }
    }
    if (fields.isNotEmpty()) Button(onClick = { scope.launch { request(edits.toMap()) } },
        enabled = !busy && edits.isNotEmpty() && fields.all { f -> edits[f.id]?.let(f::valid) != false },
        modifier = Modifier.testTag("setup.save")) { Text(stringResource(R.string.setup_apply)) }
}
