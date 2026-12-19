package com.nekko.android.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ImageChatModel
import com.nekko.protocol.ImageChatParams
import com.nekko.protocol.ImageShape
import com.nekko.protocol.MediaConfiguration
import com.nekko.protocol.MediaMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** What the Saved list of a panel shows: that mode's configurations and the starred one. */
data class SavedList(val configurations: List<MediaConfiguration> = emptyList(), val defaultId: String? = null)

private fun shapeLabel(key: String) = when (key) {
    "wide" -> R.string.media_shape_wide
    "tall" -> R.string.media_shape_tall
    "landscape" -> R.string.media_shape_landscape
    "portrait" -> R.string.media_shape_portrait
    else -> R.string.media_shape_square
}

/** The folded chip's words: the model and the shape ("FLUX.2 klein 4B · Wide"), as the desktop says it. */
@Composable
fun mediaSummary(params: ImageChatParams?, models: List<ImageChatModel>): String {
    val p = params ?: ImageChatParams()
    val model = models.firstOrNull { it.id == p.modelId }?.name ?: p.modelId?.substringAfterLast('/')
    val shape = ImageShape.of(p.width, p.height)?.let { stringResource(shapeLabel(it.key)) }
        ?: stringResource(R.string.media_shape_custom, "${p.width.toLong()}x${p.height.toLong()}")
    return listOfNotNull(model ?: stringResource(R.string.media_choose_model), shape).joinToString(" · ")
}

/**
 * The Saved footer of a Configurations panel: "Applies to this chat" and, once the computer has configurations for
 * this mode, **Saved · n**, a list that applies one (the computer writes the chat's settings). The starred default
 * has a star. A phone only lists and applies them; saving and deleting stay on the computer.
 */
@Composable
fun SavedConfigurationsFooter(saved: SavedList, enabled: Boolean, onApply: suspend (String) -> Unit, onApplied: () -> Unit, onSaveConfig: suspend (String) -> Unit, onDefault: suspend (String?) -> Unit, onDelete: suspend (String) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var naming by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<MediaConfiguration?>(null) }
    fun run(block: suspend () -> Unit) {
        busy = true; error = null
        scope.launch {
            try { block() } catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message.orEmpty() } finally { busy = false }
        }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.voicechat_applies), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.weight(1f))
        TextButton(onClick = { naming = true }, enabled = enabled && !busy && saved.configurations.size < MediaConfiguration.MAX_PER_MODE, modifier = Modifier.testTag("media.save")) { Text("Save") }
        if (saved.configurations.isNotEmpty()) Box {
            TextButton(onClick = { open = true }, enabled = enabled && !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("media.saved")) {
                Text(stringResource(R.string.media_saved, saved.configurations.size), color = p.accent)
            }
            DropdownMenu(open, { open = false }, modifier = Modifier.testTag("media.saved.list")) {
                saved.configurations.forEach { c ->
                    DropdownMenuItem(
                        text = { Text(c.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        trailingIcon = if (c.id == saved.defaultId) ({
                            Icon(Icons.Filled.Star, contentDescription = stringResource(R.string.media_saved_default), tint = p.accent, modifier = Modifier.size(18.dp))
                        }) else null,
                        onClick = {
                            open = false; busy = true; error = null
                            scope.launch {
                                try { onApply(c.id); onApplied() }
                                catch (e: CancellationException) { throw e }
                                catch (e: Exception) { error = e.message.orEmpty() }
                                finally { busy = false }
                            }
                        },
                        modifier = Modifier.testTag("media.saved.${c.id}"),
                    )
                    DropdownMenuItem(text = { Text(if (c.id == saved.defaultId) "Clear default: ${c.name}" else "Make default: ${c.name}") }, onClick = { open = false; run { onDefault(if (c.id == saved.defaultId) null else c.id) } }, modifier = Modifier.testTag("media.star.${c.id}"))
                    DropdownMenuItem(text = { Text("Delete: ${c.name}") }, onClick = { open = false; deleting = c }, modifier = Modifier.testTag("media.delete.${c.id}"))
                }
            }
        }
    }
    if (naming) AlertDialog(onDismissRequest = { naming = false }, title = { Text("Save configuration") }, text = { OutlinedTextField(name, { name = it.take(40) }, label = { Text("Name") }, singleLine = true, modifier = Modifier.testTag("media.save.name")) }, confirmButton = { TextButton(enabled = MediaConfiguration.nameOk(name) && !busy, onClick = { val n = name; naming = false; name = ""; run { onSaveConfig(n) } }) { Text("Save") } }, dismissButton = { TextButton(onClick = { naming = false }) { Text("Cancel") } })
    deleting?.let { c -> AlertDialog(onDismissRequest = { deleting = null }, title = { Text("Delete ${c.name}?") }, text = { Text("This removes the saved configuration.") }, confirmButton = { TextButton(onClick = { deleting = null; run { onDelete(c.id) } }) { Text("Delete") } }, dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } }) }
    error?.let { Text(stringResource(R.string.media_saved_failed, it), color = p.warning, style = MaterialTheme.typography.bodySmall) }
}

/**
 * The Configurations panel of a Photo or Video chat, the same look as the Voice one: a task row (chosen for you
 * from whether a photo is attached), the model as the persona row, Shape as boxes at their own proportions, and
 * for Photo a folded Advanced. Video keeps its model and shape only. Done saves; a saved configuration is applied
 * by the computer, which closes the panel.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MediaSettingsSheet(
    mode: MediaMode,
    initial: ImageChatParams,
    /** A photo is in the message box: Photo edits it, Video animates it. */
    hasPhoto: Boolean,
    enabled: Boolean,
    saved: SavedList,
    loadModels: suspend () -> List<ImageChatModel>,
    onSave: suspend (ImageChatParams) -> Unit,
    onApply: suspend (String) -> Unit,
    onSaveConfig: suspend (String) -> Unit,
    onDefault: suspend (String?) -> Unit,
    onDelete: suspend (String) -> Unit,
    onDismiss: () -> Unit,
) {
    require(mode != MediaMode.VOICE)
    val video = mode == MediaMode.VIDEO
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var params by remember { mutableStateOf(initial) }
    var models by remember { mutableStateOf<List<ImageChatModel>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableStateOf(0) }
    var advanced by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(enabled, retry) {
        if (!enabled) return@LaunchedEffect
        try {
            val all = loadModels()
            models = if (video) all.filter { it.video } else all
            error = null
            // A new chat starts on the first model rather than on nothing, as the desktop does.
            if (models!!.isNotEmpty() && models!!.none { it.id == params.modelId }) params = params.copy(modelId = models!!.first().id)
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = e.message.orEmpty(); models = models ?: emptyList() }
    }
    val valid = if (video) params.videoValid else params.valid
    fun close() {
        scope.launch {
            // Saved on the way out; a failure is not worth stopping the person from leaving.
            try { if (valid && params != initial && enabled) onSave(params) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
            onDismiss()
        }
    }
    ModalBottomSheet(onDismissRequest = ::close, containerColor = p.paper, sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp).verticalScroll(rememberScrollState()).testTag(if (video) "video.sheet" else "photo.sheet"),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.media_configurations), style = MaterialTheme.typography.titleMedium, color = p.ink)
            // The task follows whether a photo is attached; it is shown, not chosen.
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val tasks = if (video) listOf(R.string.media_task_words to !hasPhoto, R.string.media_task_photo to hasPhoto)
                else listOf(R.string.media_task_create to !hasPhoto, R.string.media_task_edit to hasPhoto)
                tasks.forEach { (label, on) -> FilterChip(selected = on, onClick = {}, label = { Text(stringResource(label)) }, modifier = Modifier.testTag("media.task.$label")) }
            }
            Text(stringResource(R.string.media_task_auto), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            val list = models
            if (list != null && list.isEmpty() && error == null) {
                // No model: a setup card, as the desktop's.
                Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.medium).background(p.surface2).padding(12.dp).testTag("media.setup"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(if (video) R.string.media_no_model_video else R.string.media_no_model_photo), color = p.ink, style = MaterialTheme.typography.titleSmall)
                    Text(stringResource(if (video) R.string.media_no_model_video_note else R.string.media_no_model_photo_note), color = p.inkSoft, style = MaterialTheme.typography.bodySmall)
                }
            } else {
                // The persona row is the model.
                val name = list?.firstOrNull { it.id == params.modelId }?.name ?: params.modelId?.substringAfterLast('/') ?: stringResource(R.string.media_choose_model)
                Box {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 56.dp).clip(MaterialTheme.shapes.medium).background(p.surface2)
                            .clickable(enabled = enabled && list != null) { menu = true }.padding(horizontal = 12.dp).testTag("media.persona"),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Box(Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(p.accentSoft), contentAlignment = Alignment.Center) {
                            Text(name.take(1).uppercase(), color = p.accent, style = MaterialTheme.typography.titleSmall)
                        }
                        Column(Modifier.weight(1f)) {
                            Text(name, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(stringResource(if (video) R.string.media_persona_video else R.string.media_persona_photo), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (list == null && enabled && error == null) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp), color = p.accent)
                        else Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint)
                    }
                    DropdownMenu(menu, { menu = false }) {
                        list.orEmpty().forEach { m ->
                            DropdownMenuItem(
                                text = { Text(listOfNotNull(m.name, m.state?.takeIf { it == "error" }).joinToString(" · ")) },
                                onClick = { params = params.copy(modelId = m.id); menu = false }, modifier = Modifier.testTag("media.model.${m.id}"),
                            )
                        }
                    }
                }
                if (error != null) {
                    Text(stringResource(R.string.voicechat_voices_failed, error.orEmpty()), color = p.warning, style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { retry++ }) { Text(stringResource(R.string.image_retry_models)) }
                }
            }
            // Shape: five boxes at their own proportions.
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.media_shape), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ImageShape.ALL.forEach { s ->
                        ShapeButton(s, selected = params.width == s.width.toDouble() && params.height == s.height.toDouble()) { params = params.copy(width = s.width.toDouble(), height = s.height.toDouble()) }
                    }
                    if (ImageShape.of(params.width, params.height) == null) {
                        FilterChip(selected = true, onClick = {}, label = { Text(stringResource(R.string.media_shape_custom, "${params.width.toLong()}x${params.height.toLong()}")) })
                    }
                }
            }
            if (!video) {
                TextButton(onClick = { advanced = !advanced }, modifier = Modifier.heightIn(min = 48.dp).testTag("media.advanced")) {
                    Text(stringResource(R.string.media_advanced), color = p.inkSoft)
                    Icon(if (advanced) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint)
                }
                if (advanced) {
                    NumberRow(params.steps, R.string.image_steps, "image.steps") { params = params.copy(steps = it) }
                    NumberRow(params.cfgScale, R.string.image_cfg, "image.cfg") { params = params.copy(cfgScale = it) }
                    NumberRow(params.seed, R.string.image_seed, "image.seed") { params = params.copy(seed = it) }
                    if (!params.valid) Text(stringResource(R.string.image_integer_settings), color = p.warning, style = MaterialTheme.typography.bodySmall)
                }
            }
            SavedConfigurationsFooter(saved, enabled && valid, onApply, onApplied = onDismiss, onSaveConfig = { name -> onSave(params); onSaveConfig(name) }, onDefault = onDefault, onDelete = onDelete)
            Button(onClick = ::close, enabled = valid, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("media.done")) {
                Text(stringResource(R.string.voicechat_done))
            }
        }
    }
}

@Composable
private fun ShapeButton(shape: ImageShape, selected: Boolean, pick: () -> Unit) {
    val p = Nekko.palette
    val label = stringResource(shapeLabel(shape.key))
    Column(
        Modifier.width(72.dp).heightIn(min = 72.dp).clip(MaterialTheme.shapes.medium)
            .border(BorderStroke(if (selected) 2.dp else 1.dp, if (selected) p.accent else p.line), MaterialTheme.shapes.medium)
            .clickable(onClick = pick).padding(8.dp).semantics { contentDescription = label }.testTag("media.shape.${shape.key}"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // The shape itself, drawn at its ratio inside a 28 dp box.
        Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
            val long = maxOf(shape.width, shape.height).toFloat()
            Box(Modifier.size((28 * shape.width / long).dp, (28 * shape.height / long).dp).border(BorderStroke(1.5.dp, if (selected) p.accent else p.inkSoft), RoundedCornerShape(3.dp)))
        }
        Text(label, style = MaterialTheme.typography.labelSmall, color = if (selected) p.accent else p.inkSoft, maxLines = 1)
    }
}

@Composable
private fun NumberRow(value: Double, label: Int, tag: String, change: (Double) -> Unit) {
    var text by remember { mutableStateOf(if (value.isFinite() && value % 1 == 0.0) value.toLong().toString() else value.toString()) }
    OutlinedTextField(
        text, { text = it; change(it.toDoubleOrNull() ?: Double.NaN) }, label = { Text(stringResource(label)) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth().testTag(tag),
    )
}
