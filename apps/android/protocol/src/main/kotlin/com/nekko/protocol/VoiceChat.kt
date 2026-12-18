package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put

/**
 * Voice chats on the phone (spec/phone/voice-chats.md). The work runs on the computer; the phone
 * names a task and the chat's settings, attaches a recording through `attachment:upload` and plays
 * or saves what comes back. It never names a path, makes or deletes a voice, or installs a download.
 */
enum class VoiceTask(val wire: String) {
    NARRATE("narrate"), VOICEOVER("voiceover"), EDIT("edit"), CONVERT("convert"), TRANSCRIBE("transcribe");

    /** Everything but Narrate works on a recording or video the phone has uploaded. */
    val needsRecording: Boolean get() = this != NARRATE

    /** Only Narrate and Voice over speak with a chosen voice; Convert turns a recording into one. */
    val hasVoice: Boolean get() = this == NARRATE || this == VOICEOVER || this == CONVERT

    companion object {
        fun parse(wire: String?): VoiceTask = entries.firstOrNull { it.wire == wire } ?: NARRATE
    }
}

/** `VoiceChatParams` (shared/chat.ts): kept per chat as `voiceParams`, shown in the settings sheet. */
data class VoiceChatParams(
    val task: VoiceTask = VoiceTask.NARRATE,
    val voiceId: String? = null,
    val speed: Double = 1.0,
    val style: String = "neutral",
    val format: String = "mp3",
    val skipCode: Boolean = true,
    val pauseAtHeadings: Boolean = true,
    val script: String = "write",
    val originalSound: String = "lower",
    val subtitles: Boolean = true,
    val denoise: Boolean = true,
    val removeFillers: Boolean = true,
    val shortenPauses: Boolean = true,
    val loudness: String = "podcast",
    val noiseStrength: String = "medium",
    val maxPause: Double = 1.0,
    val highPass: Boolean = false,
    val keepPitch: Boolean = true,
    val speakers: Boolean = true,
    val timestamps: Boolean = true,
    val transcribeLanguage: String = "auto",
    val speakerCount: Int = 0,
    val transcriptFiles: String = "both",
) {
    val valid: Boolean
        get() = speed in 0.5..2.0 && maxPause in 0.25..5.0 && style in STYLES && format in FORMATS && script in SCRIPTS &&
            originalSound in ORIGINAL_SOUNDS && loudness in LOUDNESS && noiseStrength in NOISE && transcriptFiles in FILES &&
            (speakerCount == 0 || speakerCount in 2..6) && (voiceId == null || voiceIdOk(voiceId))

    /** Every setting, as `session:setOptions` saves it (agent class: no proof, so fractions such as 1.25 are fine). */
    fun json(): JsonObject {
        require(valid) { "These voice settings are outside what the computer accepts." }
        return buildJsonObject {
            put("task", task.wire)
            voiceId?.let { put("voiceId", it) }
            put("speed", speed); put("style", style); put("format", format)
            put("skipCode", skipCode); put("pauseAtHeadings", pauseAtHeadings)
            put("script", script); put("originalSound", originalSound); put("subtitles", subtitles)
            put("denoise", denoise); put("removeFillers", removeFillers); put("shortenPauses", shortenPauses)
            put("loudness", loudness); put("noiseStrength", noiseStrength); put("maxPause", maxPause); put("highPass", highPass)
            put("keepPitch", keepPitch)
            put("speakers", speakers); put("timestamps", timestamps)
            put("transcribeLanguage", transcribeLanguage); put("speakerCount", speakerCount); put("transcriptFiles", transcriptFiles)
        }
    }

    /** What a new Voice chat, or a settings change, saves. */
    fun sessionOptions(): JsonObject = buildJsonObject { put("chatType", "voice"); put("voiceParams", json()) }

    /**
     * The `chat:voiceTurn` argument, signed as a whole. It carries no settings: a signed request cannot
     * hold a fraction (speed 1.25), so the computer uses the settings saved on the chat. No path either:
     * a recording is the one this phone uploaded.
     */
    fun turn(sessionId: String, prompt: String): JsonObject = buildJsonObject {
        put("sessionId", sessionId); put("task", task.wire)
        if (prompt.isNotBlank()) put("prompt", prompt)
    }

    companion object {
        val STYLES = listOf("neutral", "warm", "bright", "calm")
        val FORMATS = listOf("mp3", "wav", "m4a")
        val SCRIPTS = listOf("write", "mine", "translate")
        val ORIGINAL_SOUNDS = listOf("lower", "mute", "keep")
        val LOUDNESS = listOf("podcast", "video", "none")
        val NOISE = listOf("light", "medium", "strong")
        val FILES = listOf("both", "txt", "srt")
        val PAUSES = listOf(0.5, 1.0, 2.0)
        val LANGUAGES = listOf("auto", "en", "de", "es", "fr", "it", "pt", "nl", "ja", "zh", "ko", "ru", "ar", "hi", "tr", "pl")

        /** The same rule as the computer's gate (`phoneVoiceId`): a name or id, never a path or a flag. */
        fun voiceIdOk(v: String) = v.isNotEmpty() && v.length <= 100 && v.trim() == v && v.none { it == '/' || it == '\\' || it < ' ' || it == '\u007f' } &&
            !v.startsWith("-") && v != "." && v != ".."

        /** The chat's saved settings; anything missing keeps the computer's default. */
        fun from(e: JsonElement?): VoiceChatParams? {
            val o = e.obj() ?: return null
            val d = VoiceChatParams()
            fun s(k: String, def: String, allowed: List<String>) = o.str(k)?.takeIf { it in allowed } ?: def
            fun b(k: String, def: Boolean) = (o[k] as? JsonPrimitive)?.booleanOrNull ?: def
            fun n(k: String, def: Double, r: ClosedFloatingPointRange<Double>) = o.dbl(k)?.takeIf { it in r } ?: def
            return VoiceChatParams(
                task = VoiceTask.parse(o.str("task")),
                voiceId = o.str("voiceId")?.takeIf(::voiceIdOk),
                speed = n("speed", d.speed, 0.5..2.0), style = s("style", d.style, STYLES), format = s("format", d.format, FORMATS),
                skipCode = b("skipCode", d.skipCode), pauseAtHeadings = b("pauseAtHeadings", d.pauseAtHeadings),
                script = s("script", d.script, SCRIPTS), originalSound = s("originalSound", d.originalSound, ORIGINAL_SOUNDS),
                subtitles = b("subtitles", d.subtitles), denoise = b("denoise", d.denoise), removeFillers = b("removeFillers", d.removeFillers),
                shortenPauses = b("shortenPauses", d.shortenPauses), loudness = s("loudness", d.loudness, LOUDNESS),
                noiseStrength = s("noiseStrength", d.noiseStrength, NOISE), maxPause = n("maxPause", d.maxPause, 0.25..5.0),
                highPass = b("highPass", d.highPass), keepPitch = b("keepPitch", d.keepPitch), speakers = b("speakers", d.speakers),
                timestamps = b("timestamps", d.timestamps),
                transcribeLanguage = o.str("transcribeLanguage")?.takeIf { it == "auto" || Regex("[a-z]{2,3}(-[A-Za-z]{2,4})?").matches(it) } ?: d.transcribeLanguage,
                speakerCount = o.dbl("speakerCount")?.toInt()?.takeIf { it == 0 || it in 2..6 } ?: d.speakerCount,
                transcriptFiles = s("transcriptFiles", d.transcriptFiles, FILES),
            )
        }
    }
}

/** A voice a chat may pick: id and name only. `engine` is `kokoro`, `system` or `mine` (made on the computer). */
data class VoiceChoice(val id: String, val name: String, val engine: String, val locale: String = "", val sample: String? = null)

/** `voice:phoneOptions`: the voices and which tasks the computer can run now. */
data class VoiceOptions(
    val voices: List<VoiceChoice> = emptyList(),
    val enabled: Boolean = false,
    val kokoro: Boolean = false,
    val transcribe: Boolean = false,
    val convert: Boolean = false,
    val ffmpeg: Boolean = false,
) {
    /** Voices Narrate and Voice over speak with. */
    val speaking: List<VoiceChoice> get() = voices.filter { it.engine != "mine" }

    /** Voices Convert may turn a recording into: Kokoro and the ones made on the computer. */
    val converting: List<VoiceChoice> get() = voices.filter { it.engine != "system" }

    companion object {
        fun from(e: JsonElement?): VoiceOptions? {
            val o = e.obj() ?: return null
            val ready = o["ready"].obj()
            val voices = o["voices"].arr()?.mapNotNull { v ->
                val vo = v.obj() ?: return@mapNotNull null
                val id = vo.str("id")?.takeIf(VoiceChatParams::voiceIdOk) ?: return@mapNotNull null
                VoiceChoice(id, vo.str("name") ?: id, vo.str("engine") ?: "system", vo.str("locale").orEmpty(), vo.str("sample"))
            }.orEmpty()
            val made = o["madeVoices"].arr()?.mapNotNull { v ->
                val vo = v.obj() ?: return@mapNotNull null
                val id = vo.str("id")?.takeIf(VoiceChatParams::voiceIdOk) ?: return@mapNotNull null
                VoiceChoice(id, vo.str("name") ?: id, "mine")
            }.orEmpty()
            fun r(k: String) = ready?.bool(k) == true
            return VoiceOptions(voices + made, r("enabled"), r("kokoro"), r("transcribe"), r("convert"), r("ffmpeg"))
        }
    }
}

/** One file of a reply the phone can play, show or save: fetched in pieces by [VoiceResults]. */
data class VoiceFile(val kind: String, val index: Int, val name: String, val mime: String, val bytes: Long?) {
    val isVideo: Boolean get() = mime.startsWith("video/") || name.substringAfterLast('.', "").lowercase() in setOf("mp4", "m4v", "mov", "mkv")
    val isAudio: Boolean get() = mime.startsWith("audio/")
    val isText: Boolean get() = mime.startsWith("text/") || name.endsWith(".srt")
}

/** A voice reply as the phone shows it: the files, the narration's parts and starts, and the transcript. */
data class VoiceReply(
    val task: VoiceTask,
    val files: List<VoiceFile>,
    /** One line about what it was made with, e.g. "1.25x · mp3". */
    val detail: String,
    /** The voice it was read in (an id: the sheet names it from the computer's list). */
    val voiceId: String? = null,
    val parts: List<Part> = emptyList(),
    val paragraphs: List<Paragraph> = emptyList(),
) {
    data class Part(val index: Int, val title: String?, val text: String, val start: Double?)
    data class Paragraph(val start: Double, val speaker: String?, val text: String)

    val player: VoiceFile? get() = files.firstOrNull { it.kind == "audio" || it.kind == "saved" }

    companion object {
        /** From an assistant message of a voice chat, or null when it carries nothing of voice. */
        fun from(o: JsonObject): VoiceReply? {
            val spoken = o["spoken"].obj()
            val transcript = o["transcript"].obj()
            val voiceOver = o["voiceOver"].obj()
            val edited = o["edited"].obj()
            if (o["audio"].arr().isNullOrEmpty() && spoken == null && transcript == null && voiceOver == null && edited == null) return null
            val files = mutableListOf<VoiceFile>()
            fun add(kind: String, list: JsonElement?) = list.arr()?.forEachIndexed { i, f ->
                val fo = f.obj() ?: return@forEachIndexed
                files += VoiceFile(kind, i, fo.str("name") ?: "result", fo.str("mime") ?: "", fo.long("bytes"))
            }
            add("audio", o["audio"])
            add("transcript", transcript?.get("files"))
            add("voiceOver", voiceOver?.get("files"))
            val saved = voiceOver?.bool("saved") == true || spoken?.get("convert").obj()?.bool("saved") == true
            if (saved) files += VoiceFile("saved", 0, voiceOver?.str("name") ?: "result.mp4", "video/mp4", null)
            val task = VoiceTask.parse(spoken?.str("task") ?: if (transcript != null) "transcribe" else if (voiceOver != null) "voiceover" else if (edited != null) "edit" else null)
            val parts = spoken?.get("parts").arr()?.mapIndexedNotNull { i, p ->
                val po = p.obj() ?: return@mapIndexedNotNull null
                Part(i, po.str("title"), po.str("text").orEmpty(), po.dbl("start"))
            }.orEmpty()
            val paragraphs = transcript?.get("paragraphs").arr()?.mapNotNull { p ->
                val po = p.obj() ?: return@mapNotNull null
                Paragraph(po.dbl("start") ?: 0.0, po.str("speaker"), po.str("text").orEmpty())
            }.orEmpty()
            val detail = when {
                spoken != null -> listOfNotNull(spoken.dbl("speed")?.let { "${trim(it)}x" }, spoken.str("format")).joinToString(" · ")
                transcript != null -> listOfNotNull(transcript.str("source"), transcript.dbl("duration")?.let { "${it.toInt()} s" }).joinToString(" · ")
                else -> ""
            }
            return VoiceReply(task, files, detail, spoken?.str("voiceId"), parts, paragraphs)
        }

        private fun trim(d: Double) = if (d % 1 == 0.0) d.toLong().toString() else d.toString()
    }
}

/** `voice:resultFetch`: one file of a reply, read in pieces of at most [CHUNK_BYTES] and put back together. */
object VoiceResults {
    const val CHUNK_BYTES = 3 * 1024 * 1024

    fun request(chat: String, message: String, file: VoiceFile, offset: Long): List<JsonElement> =
        listOf(JsonPrimitive(chat), JsonPrimitive(message), JsonPrimitive(file.kind), JsonPrimitive(file.index), JsonPrimitive(offset))

    data class Piece(val name: String, val mime: String, val total: Long, val offset: Long, val bytes: ByteArray, val done: Boolean)

    fun piece(e: JsonElement?): Piece? {
        val o = e.obj() ?: return null
        val bytes = runCatching { java.util.Base64.getDecoder().decode(o.str("chunk") ?: return null) }.getOrNull() ?: return null
        return Piece(o.str("name") ?: "result", o.str("mime") ?: "application/octet-stream", o.long("total") ?: return null, o.long("offset") ?: return null, bytes, o.bool("done"))
    }

    /** Ask for pieces until the file is whole. [fetch] sends one request and returns the computer's answer. */
    suspend fun download(chat: String, message: String, file: VoiceFile, fetch: suspend (List<JsonElement>) -> JsonElement, sink: (ByteArray) -> Unit): Piece {
        var offset = 0L
        var last: Piece
        do {
            last = piece(fetch(request(chat, message, file, offset))) ?: throw RelayException("The computer sent a damaged file piece.")
            if (last.offset != offset) throw RelayException("The file arrived out of order. Try again.")
            if (last.bytes.isEmpty() && !last.done) throw RelayException("The file ended early. Try again.")
            sink(last.bytes)
            offset += last.bytes.size
        } while (!last.done)
        return last
    }
}
