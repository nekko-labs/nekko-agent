package com.nekko.android.ui.chat

import android.media.MediaPlayer
import android.widget.MediaController
import android.widget.VideoView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.VoiceChatParams
import com.nekko.protocol.VoiceFile
import com.nekko.protocol.VoiceFit
import com.nekko.protocol.VoiceLanguages
import com.nekko.protocol.VoiceRedo
import com.nekko.protocol.VoiceOptions
import com.nekko.protocol.VoiceReply
import com.nekko.protocol.VoiceTask
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.io.File

/** A voice reply's file, fetched from the computer in pieces into the phone's cache. Null hides the players. */
/** The computer's voices, so a reply can say which voice read it. */
val LocalVoiceOptions = staticCompositionLocalOf<VoiceOptions?> { null }

/** What a reply's Redo controls ask for: read a part or line again, all of them, or switch to an earlier take. */
sealed interface RedoAction {
    data class Redo(val index: Int, val voice: VoiceRedo.Voice, val text: String?, val speedPercent: Int? = null) : RedoAction
    data class RedoAll(val voice: VoiceRedo.Voice, val speedPercent: Int? = null) : RedoAction
    data class Version(val index: Int, val version: Int) : RedoAction
    /** A one-tap fix for lines that run long (`chat:voiceOverFit`); null [lines] is every line the reply lists. */
    data class Fit(val fix: String, val lines: List<Int>?) : RedoAction
}

/** Runs a [RedoAction] on a reply (a narration's parts, or with `voiceOver` a voice over's lines); null hides Redo. */
val LocalVoiceRedo = staticCompositionLocalOf<(suspend (messageId: String, voiceOver: Boolean, action: RedoAction) -> Unit)?> { null }

/** Changes when a reply's recording was made again, so the card fetches it afresh. */
val LocalVoiceRevision = staticCompositionLocalOf { "" }

val LocalVoiceFiles = staticCompositionLocalOf<(suspend (messageId: String, file: VoiceFile) -> File)?> { null }

private fun VoiceTask.label(): Int = when (this) {
    VoiceTask.NARRATE -> R.string.voicechat_task_narrate
    VoiceTask.VOICEOVER -> R.string.voicechat_task_voiceover
    VoiceTask.EDIT -> R.string.voicechat_task_edit
    VoiceTask.CONVERT -> R.string.voicechat_task_convert
    VoiceTask.TRANSCRIBE -> R.string.voicechat_task_transcribe
}

private fun VoiceTask.hint(): Int = when (this) {
    VoiceTask.NARRATE -> R.string.voicechat_hint_narrate
    VoiceTask.VOICEOVER -> R.string.voicechat_hint_voiceover
    VoiceTask.EDIT -> R.string.voicechat_hint_edit
    VoiceTask.CONVERT -> R.string.voicechat_hint_convert
    VoiceTask.TRANSCRIBE -> R.string.voicechat_hint_transcribe
}

/** The mode chip's summary, as the desktop's folded Configurations chip says it: "Heart · Narrate". */
@Composable
fun voiceSummary(params: VoiceChatParams?, options: VoiceOptions?): String {
    val p = params ?: VoiceChatParams()
    val voice = if (p.task.hasVoice) options?.voices?.firstOrNull { it.id == p.voiceId }?.name else null
    return listOfNotNull(voice, stringResource(p.task.label())).joinToString(" · ")
}

/**
 * The Configurations panel on a phone: a bottom sheet with the task row, the persona row (the voice),
 * then only that task's settings, as on the desktop. It opens by itself when a Voice chat is new.
 * Closing it saves, so the chat uses what was chosen.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VoiceSettingsSheet(
    initial: VoiceChatParams,
    /** Nothing has been saved on this chat yet: closing saves what is shown, so the sheet does not open by itself again. */
    isNew: Boolean,
    loadOptions: suspend () -> VoiceOptions,
    onSave: suspend (VoiceChatParams) -> Unit,
    onDismiss: () -> Unit,
    /** The computer's saved Voice configurations; applying one is the computer's write, after which the panel closes. */
    saved: SavedList = SavedList(),
    onApply: suspend (String) -> Unit = {},
    onSaveConfig: suspend (String) -> Unit = {},
    onDefault: suspend (String?) -> Unit = {},
    onDelete: suspend (String) -> Unit = {},
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var params by remember { mutableStateOf(initial) }
    var options by remember { mutableStateOf<VoiceOptions?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableStateOf(0) }
    LaunchedEffect(retry) {
        try { options = loadOptions(); error = null }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = e.message.orEmpty() }
    }
    fun close() {
        scope.launch {
            // Saved on the way out; a failure is not worth stopping the person from leaving.
            try { if (params.valid && (isNew || params != initial)) onSave(params) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
            onDismiss()
        }
    }
    ModalBottomSheet(onDismissRequest = ::close, containerColor = p.paper) {
        Column(
            Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp).verticalScroll(rememberScrollState()).testTag("voicechat.sheet"),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.voicechat_settings), style = MaterialTheme.typography.titleMedium, color = p.ink)
            // The task row.
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                VoiceTask.entries.forEach { t ->
                    FilterChip(
                        selected = params.task == t,
                        // The voice is kept across tasks; Convert only takes Kokoro and made voices.
                        onClick = { params = params.copy(task = t, voiceId = params.voiceId.takeIf { t != VoiceTask.CONVERT || options?.converting?.any { v -> v.id == params.voiceId } == true }) },
                        label = { Text(stringResource(t.label())) }, modifier = Modifier.testTag("voicechat.task.${t.wire}"),
                    )
                }
            }
            Text(stringResource(params.task.hint()), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            // The persona row is the voice.
            if (params.task.hasVoice) PersonaRow(params, options, error, { retry++ }) { params = params.copy(voiceId = it) }
            // Only this task's settings.
            TaskSettings(params, options, { params = it })
            SavedConfigurationsFooter(saved, enabled = params.valid, onApply = onApply, onApplied = onDismiss, onSaveConfig = { name -> onSave(params); onSaveConfig(name) }, onDefault = onDefault, onDelete = onDelete)
            Button(onClick = ::close, enabled = params.valid, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("voicechat.done")) {
                Text(stringResource(R.string.voicechat_done))
            }
        }
    }
}

@Composable
private fun PersonaRow(params: VoiceChatParams, options: VoiceOptions?, error: String?, retry: () -> Unit, pick: (String?) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val convert = params.task == VoiceTask.CONVERT
    val all = if (convert) options?.converting.orEmpty() else options?.speaking.orEmpty()
    // Narrate and Voice over list the voices that speak the language (Kokoro is English only), with the reason.
    val fitting = if (convert) VoiceLanguages.Fit(all) else VoiceLanguages.voicesFor(all, VoiceLanguages.of(params), options?.kokoro == true)
    val choices = fitting.voices
    // A saved voice that does not speak the chosen language no longer counts: the computer's own voice reads.
    val chosen = choices.firstOrNull { it.id == params.voiceId }
    val language = VoiceLanguages.of(params)
    // With a language set and no voice chosen the computer reads in its own voice for it, as the desktop says.
    val computers = !convert && language != null && chosen == null
    val computersVoice = stringResource(R.string.voicechat_voice_computers, language?.let { languageName(it) }.orEmpty())
    val name = chosen?.name ?: if (computers) computersVoice else stringResource(if (convert) R.string.voicechat_voice_choose else R.string.voicechat_voice_default)
    Box {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp).clip(MaterialTheme.shapes.medium).background(p.surface2)
                .clickable(enabled = options != null) { open = true }.padding(horizontal = 12.dp).testTag("voicechat.persona"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.size(36.dp).clip(CircleShape).background(p.accentSoft), contentAlignment = Alignment.Center) {
                Text(name.take(1).uppercase(), color = p.accent, style = MaterialTheme.typography.titleSmall)
            }
            Column(Modifier.weight(1f)) {
                Text(name, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(stringResource(R.string.voicechat_voice), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
            }
            if (options == null && error == null) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp), color = p.accent)
            else Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint)
        }
        DropdownMenu(open, { open = false }) {
            if (!convert) DropdownMenuItem(text = { Text(if (language != null) computersVoice else stringResource(R.string.voicechat_voice_default)) }, modifier = Modifier.testTag("voicechat.voice.default"), onClick = { pick(null); open = false })
            choices.forEach { v ->
                DropdownMenuItem(
                    text = { Column { Text(v.name); v.sample?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) } } },
                    onClick = { pick(v.id); open = false }, modifier = Modifier.testTag("voicechat.voice.${v.id}"),
                )
            }
            if (convert && choices.isEmpty()) DropdownMenuItem(text = { Text(stringResource(R.string.voicechat_convert_none)) }, onClick = { open = false })
        }
    }
    if (options != null) {
        val languageText = language?.let { languageName(it) }.orEmpty()
        when (fitting.note) {
            VoiceLanguages.Note.OWN_ONLY -> VoiceNote(stringResource(R.string.voicechat_voices_own_only, languageText))
            VoiceLanguages.Note.NO_VOICE -> VoiceNote(stringResource(R.string.voicechat_voices_none, languageText))
            VoiceLanguages.Note.NO_ENGLISH -> VoiceNote(stringResource(R.string.voicechat_voices_no_english))
            VoiceLanguages.Note.NONE -> Unit
        }
    }
    if (error != null) {
        Text(stringResource(R.string.voicechat_voices_failed, error), color = p.warning, style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = retry) { Text(stringResource(R.string.image_retry_models)) }
    }
}

@Composable
private fun VoiceNote(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkFaint, modifier = Modifier.testTag("voicechat.languageNote"))

/** A language by its name in the phone's language ("Japanese"), as the desktop names it in English. */
fun languageName(code: String): String {
    val l = java.util.Locale.forLanguageTag(code)
    return l.getDisplayLanguage(java.util.Locale.getDefault()).takeIf { it.isNotBlank() && it != code }?.replaceFirstChar { it.titlecase(java.util.Locale.getDefault()) } ?: code
}

/** One language row: a menu of [auto] (when given a label) and the desktop's fifteen languages. */
@Composable
private fun LanguageRow(label: Int, value: String, autoLabel: Int?, tag: String, pick: (String) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val name = if (value == "auto" && autoLabel != null) stringResource(autoLabel) else languageName(value)
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(label), color = p.inkSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        Box {
            TextButton(onClick = { open = true }, modifier = Modifier.heightIn(min = 48.dp).testTag(tag)) {
                Text(name, color = p.ink); Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint)
            }
            DropdownMenu(open, { open = false }) {
                if (autoLabel != null) DropdownMenuItem(text = { Text(stringResource(autoLabel)) }, onClick = { pick("auto"); open = false }, modifier = Modifier.testTag("$tag.auto"))
                VoiceLanguages.CODES.forEach { c -> DropdownMenuItem(text = { Text(languageName(c)) }, onClick = { pick(c); open = false }, modifier = Modifier.testTag("$tag.$c")) }
            }
        }
    }
}

private fun runsLongLabel(v: String) = when (v) { "speed" -> R.string.voicechat_runs_speed; "trim" -> R.string.voicechat_runs_trim; "over" -> R.string.voicechat_runs_over; else -> R.string.voicechat_runs_ask }

@Composable
private fun TaskSettings(p: VoiceChatParams, options: VoiceOptions?, set: (VoiceChatParams) -> Unit) {
    // A language the chosen voice does not speak clears the voice, so the computer's voice for the language is used.
    val pickLanguage = { language: String -> set(VoiceLanguages.pick(p, language, options?.speaking)) }
    when (p.task) {
        VoiceTask.NARRATE -> {
            LanguageRow(R.string.voicechat_language, p.voiceLanguage, R.string.voicechat_lang_from_text, "voicechat.language", pickLanguage)
            SpeedRow(p.speed) { set(p.copy(speed = it)) }
            Choices(R.string.voicechat_style, VoiceChatParams.STYLES, p.style, ::styleLabel) { set(p.copy(style = it)) }
            Choices(R.string.voicechat_file_type, VoiceChatParams.FORMATS, p.format, { it.uppercase() }) { set(p.copy(format = it)) }
            Toggle(R.string.voicechat_skip_code, p.skipCode) { set(p.copy(skipCode = it)) }
            Toggle(R.string.voicechat_pause_headings, p.pauseAtHeadings) { set(p.copy(pauseAtHeadings = it)) }
        }
        VoiceTask.VOICEOVER -> {
            Choices(R.string.voicechat_script, VoiceChatParams.SCRIPTS, p.script, { stringResource(scriptLabel(it)) }) { set(p.copy(script = it)) }
            if (p.script == "translate") LanguageRow(R.string.voicechat_translate_to, if (p.voiceLanguage == "auto") "en" else p.voiceLanguage, null, "voicechat.language", pickLanguage)
            else LanguageRow(R.string.voicechat_language, p.voiceLanguage, if (p.script == "mine") R.string.voicechat_lang_from_text else R.string.voicechat_lang_same_video, "voicechat.language", pickLanguage)
            if (p.script != "mine") LanguageRow(R.string.voicechat_video_speaks, p.transcribeLanguage, R.string.voicechat_detect, "voicechat.transcribeLanguage") { set(p.copy(transcribeLanguage = it)) }
            Choices(R.string.voicechat_original, VoiceChatParams.ORIGINAL_SOUNDS, p.originalSound, { stringResource(originalLabel(it)) }) { set(p.copy(originalSound = it)) }
            Toggle(R.string.voicechat_subtitles, p.subtitles) { set(p.copy(subtitles = it)) }
            SpeedRow(p.speed) { set(p.copy(speed = it)) }
            Choices(R.string.voicechat_style, VoiceChatParams.STYLES, p.style, ::styleLabel) { set(p.copy(style = it)) }
            Choices(R.string.voicechat_runs_long, VoiceChatParams.RUNS_LONG, p.runsLong, { stringResource(runsLongLabel(it)) }) { set(p.copy(runsLong = it)) }
        }
        VoiceTask.EDIT -> {
            Toggle(R.string.voicechat_denoise, p.denoise) { set(p.copy(denoise = it)) }
            // A strength or pause row is drawn only while its step is on.
            if (p.denoise) Choices(R.string.voicechat_noise_strength, VoiceChatParams.NOISE, p.noiseStrength, { stringResource(noiseLabel(it)) }) { set(p.copy(noiseStrength = it)) }
            Toggle(R.string.voicechat_highpass, p.highPass) { set(p.copy(highPass = it)) }
            Toggle(R.string.voicechat_shorten_pauses, p.shortenPauses) { set(p.copy(shortenPauses = it)) }
            if (p.shortenPauses) Choices(R.string.voicechat_max_pause, VoiceChatParams.PAUSES, p.maxPause, { stringResource(R.string.voicechat_seconds, if (it % 1 == 0.0) it.toInt().toString() else it.toString()) }) { set(p.copy(maxPause = it)) }
            Choices(R.string.voicechat_loudness, VoiceChatParams.LOUDNESS, p.loudness, { stringResource(loudnessLabel(it)) }) { set(p.copy(loudness = it)) }
            Choices(R.string.voicechat_file_type, VoiceChatParams.FORMATS, p.format, { it.uppercase() }) { set(p.copy(format = it)) }
        }
        VoiceTask.CONVERT -> Choices(R.string.voicechat_file_type, VoiceChatParams.FORMATS, p.format, { it.uppercase() }) { set(p.copy(format = it)) }
        VoiceTask.TRANSCRIBE -> {
            Toggle(R.string.voicechat_speakers, p.speakers) { set(p.copy(speakers = it)) }
            if (p.speakers) Choices(R.string.voicechat_speaker_count, listOf(0, 2, 3, 4, 5, 6), p.speakerCount, { if (it == 0) stringResource(R.string.voicechat_auto) else it.toString() }) { set(p.copy(speakerCount = it)) }
            Toggle(R.string.voicechat_timestamps, p.timestamps) { set(p.copy(timestamps = it)) }
            Choices(R.string.voicechat_language, VoiceChatParams.LANGUAGES, p.transcribeLanguage, { if (it == "auto") stringResource(R.string.voicechat_auto) else it.uppercase() }) { set(p.copy(transcribeLanguage = it)) }
            Choices(R.string.voicechat_save_as, VoiceChatParams.FILES, p.transcriptFiles, { stringResource(filesLabel(it)) }) { set(p.copy(transcriptFiles = it)) }
        }
    }
}

private fun scriptLabel(v: String) = when (v) { "mine" -> R.string.voicechat_script_mine; "translate" -> R.string.voicechat_script_translate; else -> R.string.voicechat_script_write }
private fun originalLabel(v: String) = when (v) { "mute" -> R.string.voicechat_original_mute; "keep" -> R.string.voicechat_original_keep; else -> R.string.voicechat_original_lower }
private fun noiseLabel(v: String) = when (v) { "light" -> R.string.voicechat_noise_light; "strong" -> R.string.voicechat_noise_strong; else -> R.string.voicechat_noise_medium }
private fun loudnessLabel(v: String) = when (v) { "video" -> R.string.voicechat_loudness_video; "none" -> R.string.voicechat_loudness_none; else -> R.string.voicechat_loudness_podcast }
private fun filesLabel(v: String) = when (v) { "txt" -> R.string.voicechat_files_txt; "srt" -> R.string.voicechat_files_srt; else -> R.string.voicechat_files_both }

@Composable
private fun styleLabel(v: String) = stringResource(when (v) {
    "warm" -> R.string.voicechat_style_warm; "bright" -> R.string.voicechat_style_bright; "calm" -> R.string.voicechat_style_calm; else -> R.string.voicechat_style_neutral
})

@Composable
private fun <T> Choices(label: Int, values: List<T>, selected: T, name: @Composable (T) -> String, pick: (T) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(label), style = MaterialTheme.typography.bodySmall, color = Nekko.palette.inkSoft)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            values.forEach { v -> FilterChip(selected = v == selected, onClick = { pick(v) }, label = { Text(name(v)) }, modifier = Modifier.testTag("voicechat.$label.$v")) }
        }
    }
}

@Composable
private fun Toggle(label: Int, on: Boolean, change: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(label), color = Nekko.palette.ink, modifier = Modifier.weight(1f))
        Switch(checked = on, onCheckedChange = change, modifier = Modifier.testTag("voicechat.switch.$label"))
    }
}

@Composable
private fun SpeedRow(speed: Double, change: (Double) -> Unit) {
    Column {
        Row {
            Text(stringResource(R.string.voicechat_speed), color = Nekko.palette.inkSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            Text("${"%.2f".format(speed).trimEnd('0').trimEnd('.')}x", color = Nekko.palette.ink, style = MaterialTheme.typography.bodySmall)
        }
        Slider(speed.toFloat(), { change((Math.round(it * 20) / 20.0).coerceIn(0.5, 2.0)) }, valueRange = 0.5f..2f, modifier = Modifier.testTag("voicechat.speed"))
    }
}

/**
 * A voice chat's reply: the recording with Play and Save, the narration's parts folded under it,
 * the transcript, and one Save per download. Files are fetched from the computer when asked for
 * (a reply can be much larger than a screen of text), never at open.
 */
@Composable
fun VoiceReplyCard(messageId: String, reply: VoiceReply, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val voiceName = reply.voiceId?.let { id -> LocalVoiceOptions.current?.voices?.firstOrNull { it.id == id }?.name ?: id.substringAfter(':') }
    val files = LocalVoiceFiles.current
    Column(modifier.fillMaxWidth().testTag("voicechat.reply"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      CompositionLocalProvider(LocalVoiceRevision provides reply.revision) {
        reply.player?.let { VoicePlayer(messageId, it, files) }
        val line = listOfNotNull(voiceName, reply.detail.takeIf { it.isNotBlank() }).joinToString(" · ")
        if (line.isNotBlank()) Text(line, style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        reply.files.filter { it !== reply.player && it.kind != "saved" }.forEach { SaveRow(messageId, it, files) }
        val redo = LocalVoiceRedo.current
        if (reply.parts.size > 1) {
            ScriptSection(messageId, voiceOver = false, items = reply.parts.map { ScriptItem(it.index, it.title, it.text, it.start, it.versions, it.version) }, redo = redo)
        }
        if (reply.lines.isNotEmpty() && reply.task == VoiceTask.VOICEOVER) {
            ScriptSection(messageId, voiceOver = true, items = reply.lines.map { ScriptItem(it.index, null, it.text, it.start, it.versions, it.version) }, redo = redo)
        }
        if (reply.task == VoiceTask.VOICEOVER) RunsLongList(messageId, reply, redo)
        if (reply.paragraphs.isNotEmpty()) {
            var open by remember(messageId) { mutableStateOf(true) }
            TextButton(onClick = { open = !open }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.voicechat_transcript), color = p.inkSoft) }
            if (open) reply.paragraphs.forEach { para ->
                Column(Modifier.padding(start = 8.dp, bottom = 6.dp)) {
                    Text(listOfNotNull(para.speaker, clock(para.start)).joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
                    Text(para.text, style = MaterialTheme.typography.bodyMedium, color = p.ink)
                }
            }
        }
      }
    }
}

@Composable
private fun misfitNote(m: VoiceReply.Misfit): String =
    if (m.cut) stringResource(R.string.voicechat_misfit_cut, m.line, clock(m.start))
    else stringResource(R.string.voicechat_misfit_over, m.line, clock(m.start), if (m.over % 1 == 0.0) m.over.toLong().toString() else m.over.toString())

/**
 * The lines of a voice over that run long. When it was made on Ask me each comes with Shorten, Speed up and
 * Let it run over (and the same for all of them); an older reply, or another Runs long, shows the list alone.
 */
@Composable
private fun RunsLongList(messageId: String, reply: VoiceReply, redo: (suspend (String, Boolean, RedoAction) -> Unit)?) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var busy by remember(messageId) { mutableStateOf(false) }
    var error by remember(messageId) { mutableStateOf<String?>(null) }
    val long = reply.stillLong
    if (long.isEmpty() && reply.runsLongNote == null) return
    val ask = reply.canFit && redo != null
    fun go(fix: String, lines: List<Int>?) {
        val run = redo ?: return
        busy = true; error = null
        scope.launch {
            try { run(messageId, true, RedoAction.Fit(fix, lines)) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message.orEmpty() }
            finally { busy = false }
        }
    }
    val fixes = listOf(
        Triple("trim", R.string.voicechat_fit_trim, R.string.voicechat_fit_trim_all),
        Triple("speed", R.string.voicechat_fit_speed, R.string.voicechat_fit_speed_all),
        Triple("over", R.string.voicechat_fit_over, R.string.voicechat_fit_over_all),
    )
    Column(Modifier.testTag("voicechat.runsLong"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        reply.runsLongNote?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) }
        long.forEach { m ->
            Column {
                Text(misfitNote(m), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                if (ask) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    fixes.forEach { (fix, label, _) ->
                        TextButton(onClick = { go(fix, listOf(m.line - 1)) }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.fit.$fix.${m.line}")) { Text(stringResource(label), color = p.accent) }
                    }
                }
            }
        }
        if (busy) Text(stringResource(R.string.voicechat_fit_working), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        if (ask && long.size > 1) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            fixes.forEach { (fix, _, all) ->
                TextButton(onClick = { go(fix, null) }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.fitAll.$fix")) { Text(stringResource(all), color = p.accent) }
            }
        }
        error?.let { Text(stringResource(R.string.voicechat_redo_failed, it), style = MaterialTheme.typography.bodySmall, color = p.danger) }
    }
}

/** A narration part or a voice over line, as the script list draws it. */
private class ScriptItem(val index: Int, val title: String?, val text: String, val start: Double?, val versions: List<VoiceReply.Version>, val version: Int?) {
    val canRedo: Boolean get() = versions.isNotEmpty()
    val active: VoiceReply.Version? get() = versions.firstOrNull { it.n == version } ?: versions.lastOrNull()
}

/**
 * Under a reply: "Script · N parts" folded, each part (or line) with Redo (its words, the voice, Read again) and,
 * once it has two takes, v1 v2 chips that make an earlier take the one in the recording. Redo all reads every one
 * again with one voice and an optional whole-percent speed.
 */
@Composable
private fun ScriptSection(messageId: String, voiceOver: Boolean, items: List<ScriptItem>, redo: (suspend (String, Boolean, RedoAction) -> Unit)?) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var open by remember(messageId, voiceOver) { mutableStateOf(false) }
    var editing by remember(messageId, voiceOver) { mutableStateOf<Int?>(null) }
    var all by remember(messageId, voiceOver) { mutableStateOf(false) }
    var busy by remember(messageId, voiceOver) { mutableStateOf(false) }
    var error by remember(messageId, voiceOver) { mutableStateOf<String?>(null) }
    fun run(action: RedoAction, done: () -> Unit = {}) {
        val go = redo ?: return
        busy = true; error = null
        scope.launch {
            try { go(messageId, voiceOver, action); done() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message.orEmpty() }
            finally { busy = false }
        }
    }
    val canRedo = redo != null && items.any { it.canRedo }
    TextButton(onClick = { open = !open }, modifier = Modifier.heightIn(min = 48.dp).testTag(if (voiceOver) "voicechat.lines" else "voicechat.parts")) {
        Text(stringResource(if (voiceOver) R.string.voicechat_lines else R.string.voicechat_parts, items.size), color = p.inkSoft)
    }
    if (!open) return
    if (canRedo && items.count { it.canRedo } > 1) {
        if (all) RedoEditor(initialText = null, busy = busy, onCancel = { all = false }, onGo = { voice, _, speed -> run(RedoAction.RedoAll(voice, speed)) { all = false } })
        else TextButton(onClick = { all = true; editing = null }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.redoAll")) {
            Text(stringResource(if (voiceOver) R.string.voicechat_redo_all_lines else R.string.voicechat_redo_all_parts), color = p.accent)
        }
    }
    error?.let { Text(stringResource(R.string.voicechat_redo_failed, it), style = MaterialTheme.typography.bodySmall, color = p.danger) }
    items.forEach { item ->
        Column(Modifier.padding(start = 8.dp, bottom = 6.dp)) {
            item.title?.let { Text(it, style = MaterialTheme.typography.titleSmall, color = p.ink) }
            item.start?.let { Text(stringResource(R.string.voicechat_part_starts, clock(it)), style = MaterialTheme.typography.labelSmall, color = p.inkFaint) }
            Text(item.active?.text?.takeIf { it.isNotBlank() } ?: item.text, style = MaterialTheme.typography.bodyMedium, color = p.ink)
            if (redo != null && item.canRedo) {
                Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { editing = if (editing == item.index) null else item.index; all = false }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.redo.${item.index}")) {
                        Text(stringResource(R.string.voicechat_redo), color = p.accent)
                    }
                    // Two takes or more: pick which one is in the recording.
                    if (item.versions.size > 1) item.versions.forEach { v ->
                        FilterChip(
                            selected = v.n == (item.active?.n),
                            onClick = { if (v.n != item.active?.n) run(RedoAction.Version(item.index, v.n)) },
                            enabled = !busy, label = { Text(stringResource(R.string.voicechat_version, v.n)) },
                            modifier = Modifier.testTag("voicechat.version.${item.index}.${v.n}"),
                        )
                    }
                }
                if (item.versions.size > 1) item.active?.let { v ->
                    val voice = v.voiceId?.let { id -> LocalVoiceOptions.current?.voices?.firstOrNull { it.id == id }?.name ?: id.substringAfter(':') }
                    Text(listOfNotNull(voice, v.speed?.let { "${"%.2f".format(it).trimEnd('0').trimEnd('.')}x" }).joinToString(" · "), style = MaterialTheme.typography.labelSmall, color = p.inkFaint)
                }
                if (editing == item.index) RedoEditor(
                    initialText = item.active?.text?.takeIf { it.isNotBlank() } ?: item.text, busy = busy, onCancel = { editing = null },
                    onGo = { voice, text, speed -> run(RedoAction.Redo(item.index, voice, text?.takeIf { it != (item.active?.text ?: item.text) }, speed)) { editing = null } },
                )
            }
        }
    }
}

/** The words (when [initialText] is given), the voice and Read again. Absent voice means the part keeps its own. */
@Composable
private fun RedoEditor(initialText: String?, busy: Boolean, onCancel: () -> Unit, onGo: (VoiceRedo.Voice, String?, Int?) -> Unit) {
    val p = Nekko.palette
    var text by remember { mutableStateOf(initialText.orEmpty()) }
    var voice by remember { mutableStateOf<VoiceRedo.Voice>(VoiceRedo.Voice.Keep) }
    var menu by remember { mutableStateOf(false) }
    var speed by remember { mutableStateOf<Int?>(null) }
    var speedMenu by remember { mutableStateOf(false) }
    val options = LocalVoiceOptions.current
    val name = when (val v = voice) {
        VoiceRedo.Voice.Keep -> stringResource(R.string.voicechat_voice_keep)
        VoiceRedo.Voice.Default -> stringResource(R.string.voicechat_voice_default)
        is VoiceRedo.Voice.Id -> options?.voices?.firstOrNull { it.id == v.id }?.name ?: v.id
    }
    Column(Modifier.fillMaxWidth().padding(top = 4.dp).testTag("voicechat.redoEditor"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (initialText != null) OutlinedTextField(
            text, { text = it.take(VoiceRedo.TEXT_CHARS) }, label = { Text(stringResource(R.string.voicechat_redo_words)) },
            enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("voicechat.redoText"),
        )
        Box {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(MaterialTheme.shapes.medium).background(p.surface2)
                    .clickable(enabled = !busy && options != null) { menu = true }.padding(horizontal = 12.dp).testTag("voicechat.redoVoice"),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.voicechat_voice), color = p.inkSoft, style = MaterialTheme.typography.bodySmall)
                Text(name, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint)
            }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(stringResource(R.string.voicechat_voice_keep)) }, onClick = { voice = VoiceRedo.Voice.Keep; menu = false })
                DropdownMenuItem(text = { Text(stringResource(R.string.voicechat_voice_default)) }, onClick = { voice = VoiceRedo.Voice.Default; menu = false })
                options?.speaking.orEmpty().forEach { v ->
                    DropdownMenuItem(text = { Text(v.name) }, onClick = { voice = VoiceRedo.Voice.Id(v.id); menu = false }, modifier = Modifier.testTag("voicechat.redoVoice.${v.id}"))
                }
            }
        }
        Box {
            FilterChip(
                selected = speed != null, onClick = { speedMenu = true }, enabled = !busy,
                label = { Text(speed?.let { "${it}%" } ?: "Keep speed") },
                trailingIcon = { Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null) },
                modifier = Modifier.testTag("voicechat.redoSpeed"),
            )
            DropdownMenu(speedMenu, { speedMenu = false }) {
                DropdownMenuItem(text = { Text("Keep speed") }, onClick = { speed = null; speedMenu = false }, modifier = Modifier.testTag("voicechat.redoSpeed.keep"))
                VoiceRedo.SPEED_PERCENTS.forEach { percent ->
                    DropdownMenuItem(text = { Text("${percent}%") }, onClick = { speed = percent; speedMenu = false }, modifier = Modifier.testTag("voicechat.redoSpeed.$percent"))
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onCancel, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.voicechat_cancel)) }
            Button(
                onClick = { onGo(voice, text.takeIf { initialText != null && it.isNotBlank() }, speed) },
                enabled = !busy && (initialText == null || text.isNotBlank()), modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.readAgain"),
            ) { Text(stringResource(if (busy) R.string.voicechat_reading_again else R.string.voicechat_read_again)) }
        }
    }
}

private fun clock(seconds: Double): String {
    val s = seconds.toInt()
    return "%d:%02d".format(s / 60, s % 60)
}

/** Fetch [file] once and keep going with what was fetched; the state says what the buttons show. */
private class Fetched(val get: suspend () -> File) {
    var file by mutableStateOf<File?>(null)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)

    suspend fun ensure(): File? {
        file?.let { return it }
        busy = true; error = null
        return try { get().also { file = it } }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = e.message.orEmpty(); null }
        finally { busy = false }
    }
}

@Composable
private fun rememberFetched(messageId: String, file: VoiceFile, files: (suspend (String, VoiceFile) -> File)?): Fetched =
    remember(messageId, file.kind, file.index, LocalVoiceRevision.current) { Fetched { files?.invoke(messageId, file) ?: error("not available") } }

@Composable
private fun VoicePlayer(messageId: String, file: VoiceFile, files: (suspend (String, VoiceFile) -> File)?) {
    val p = Nekko.palette
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val fetched = rememberFetched(messageId, file, files)
    var playing by remember { mutableStateOf(false) }
    var player by remember { mutableStateOf<MediaPlayer?>(null) }
    DisposableEffect(messageId, file.index, LocalVoiceRevision.current) { onDispose { player?.release(); player = null } }
    val save = rememberSaveAs(fetched, file)
    if (file.isVideo && fetched.file != null) {
        val f = fetched.file!!
        AndroidView(
            factory = { c -> VideoView(c).apply { setMediaController(MediaController(c).also { it.setAnchorView(this) }); setVideoPath(f.path); seekTo(1) } },
            modifier = Modifier.fillMaxWidth().heightIn(min = 200.dp).testTag("voicechat.video"),
        )
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (!file.isVideo || fetched.file == null) {
            IconButton(
                onClick = {
                    scope.launch {
                        val f = fetched.ensure() ?: return@launch
                        if (file.isVideo) return@launch
                        val existing = player
                        if (existing == null) {
                            // Prepared off the main thread: opening a decoder must never hold the screen.
                            player = MediaPlayer().apply {
                                setDataSource(f.path)
                                setOnPreparedListener { it.start(); playing = true }
                                setOnCompletionListener { playing = false }
                                setOnErrorListener { _, _, _ -> playing = false; fetched.error = "?"; true }
                                prepareAsync()
                            }
                        } else if (existing.isPlaying) { existing.pause(); playing = false } else { existing.start(); playing = true }
                    }
                },
                modifier = Modifier.size(48.dp).testTag("voicechat.play"),
            ) {
                if (fetched.busy) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(20.dp), color = p.accent)
                else Icon(if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow, contentDescription = stringResource(if (playing) R.string.voicechat_pause else R.string.voicechat_play), tint = p.accent)
            }
        }
        Text(file.name, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        TextButton(onClick = { save() }, enabled = !fetched.busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.save")) {
            Icon(Icons.Outlined.Download, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
            Text(stringResource(R.string.voicechat_save), color = p.accent, modifier = Modifier.padding(start = 6.dp))
        }
    }
    if (fetched.busy) Text(stringResource(R.string.voicechat_loading), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
    fetched.error?.let { Text(stringResource(R.string.voicechat_failed, it), style = MaterialTheme.typography.bodySmall, color = p.danger) }
}

@Composable
private fun SaveRow(messageId: String, file: VoiceFile, files: (suspend (String, VoiceFile) -> File)?) {
    val p = Nekko.palette
    val fetched = rememberFetched(messageId, file, files)
    val save = rememberSaveAs(fetched, file)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(file.name, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        TextButton(onClick = { save() }, enabled = !fetched.busy, modifier = Modifier.heightIn(min = 48.dp).testTag("voicechat.saveFile")) {
            Text(stringResource(if (fetched.busy) R.string.voicechat_loading else R.string.voicechat_save), color = p.accent)
        }
    }
    fetched.error?.let { Text(stringResource(R.string.voicechat_failed, it), style = MaterialTheme.typography.bodySmall, color = p.danger) }
}

/** Save: fetch the file if needed, then the system's "save as" writes it where the person chooses. */
@Composable
private fun rememberSaveAs(fetched: Fetched, file: VoiceFile): () -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val mime = file.mime.ifBlank { "application/octet-stream" }
    val target = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(mime)) { uri ->
        val src = fetched.file ?: return@rememberLauncherForActivityResult
        if (uri != null) scope.launch(kotlinx.coroutines.Dispatchers.IO) {
            context.contentResolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } }
        }
    }
    return { scope.launch { if (fetched.ensure() != null) target.launch(file.name) } }
}
