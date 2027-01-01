package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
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
    /** The language Narrate and Voice over speak (`auto` follows the text, or the video for Voice over); for Translate the target. */
    val voiceLanguage: String = "auto",
    /** What Voice over does with a line that does not fit: `ask`, `speed`, `trim` or `over`. */
    val runsLong: String = "ask",
) {
    val valid: Boolean
        get() = speed in 0.5..2.0 && maxPause in 0.25..5.0 && style in STYLES && format in FORMATS && script in SCRIPTS &&
            originalSound in ORIGINAL_SOUNDS && loudness in LOUDNESS && noiseStrength in NOISE && transcriptFiles in FILES &&
            (speakerCount == 0 || speakerCount in 2..6) && (voiceId == null || voiceIdOk(voiceId)) &&
            languageOk(voiceLanguage) && languageOk(transcribeLanguage) && runsLong in RUNS_LONG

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
            put("voiceLanguage", voiceLanguage); put("runsLong", runsLong)
        }
    }

    /** What a new Voice chat, or a settings change, saves. */
    fun sessionOptions(): JsonObject = buildJsonObject { put("chatType", "voice"); put("voiceParams", json()) }

    /**
     * The `chat:voiceTurn` argument, signed as a whole. It carries no settings: a signed request cannot
     * hold a fraction (speed 1.25), so the computer uses the settings saved on the chat. No path either:
     * a recording is the one this phone uploaded.
     */
    fun turn(sessionId: String, prompt: String, attachment: String? = null): JsonObject = buildJsonObject {
        put("sessionId", sessionId); put("task", task.wire)
        if (prompt.isNotBlank()) put("prompt", prompt)
        // A file already attached to this chat, by its bare name (never a path); absent means the newest.
        if (attachment != null) { require(Uploads.nameOk(attachment)) { "That file name cannot be sent." }; put("attachment", attachment) }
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
        val RUNS_LONG = listOf("ask", "speed", "trim", "over")

        /** `auto` or a Whisper-style code (`ja`, `pt-BR`), the computer's own rule. */
        fun languageOk(v: String) = v == "auto" || Regex("[a-z]{2,3}(-[A-Za-z]{2,4})?").matches(v)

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
                transcribeLanguage = o.str("transcribeLanguage")?.takeIf(::languageOk) ?: d.transcribeLanguage,
                voiceLanguage = o.str("voiceLanguage")?.takeIf(::languageOk) ?: d.voiceLanguage,
                runsLong = s("runsLong", d.runsLong, RUNS_LONG),
                speakerCount = o.dbl("speakerCount")?.toInt()?.takeIf { it == 0 || it in 2..6 } ?: d.speakerCount,
                transcriptFiles = s("transcriptFiles", d.transcriptFiles, FILES),
            )
        }
    }
}

/** A voice a chat may pick: id and name only. `engine` is `kokoro`, `system` or `mine` (made on the computer). */
data class VoiceChoice(val id: String, val name: String, val engine: String, val locale: String = "", val sample: String? = null)

/**
 * The languages a voice can speak, and which voices speak one (the desktop's `voicesForLanguage`). Kokoro is
 * English only, so for any other language the list is the computer's own voices and the panel says so.
 */
object VoiceLanguages {
    /** Whisper's languages as the desktop offers them, without Detect. */
    val CODES = listOf("en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "tr", "ar", "hi", "zh", "ja", "ko")

    /** The language a locale (`ja-JP`, `ja_JP`, espeak's `cmn`) speaks, as a code. */
    fun ofLocale(locale: String): String {
        val p = locale.split('-', '_').first().lowercase()
        return if (p == "cmn" || p == "yue") "zh" else p
    }

    fun isKokoro(v: VoiceChoice) = v.engine == "kokoro" || v.id.startsWith("kokoro:")

    /**
     * The language a task speaks in: the pick (Narrate, Voice over), or for Translate the target (English until
     * one is picked). Null follows the text. Only these two tasks read in a voice.
     */
    fun of(p: VoiceChatParams): String? {
        if (p.task != VoiceTask.NARRATE && p.task != VoiceTask.VOICEOVER) return null
        if (p.task == VoiceTask.VOICEOVER && p.script == "translate") return if (p.voiceLanguage == "auto") "en" else p.voiceLanguage
        return if (p.voiceLanguage == "auto") null else p.voiceLanguage
    }

    enum class Note { NONE, OWN_ONLY, NO_VOICE, NO_ENGLISH }

    data class Fit(val voices: List<VoiceChoice>, val note: Note = Note.NONE)

    fun voicesFor(voices: List<VoiceChoice>, language: String?, kokoro: Boolean): Fit {
        if (language == null) return Fit(voices)
        val fit = voices.filter { ofLocale(it.locale) == language && (language == "en" || !isKokoro(it)) }
        if (language != "en") return Fit(fit, if (fit.isEmpty()) Note.NO_VOICE else Note.OWN_ONLY)
        return Fit(fit, if (!kokoro && fit.isEmpty()) Note.NO_ENGLISH else Note.NONE)
    }

    /** A language the chosen voice does not speak clears the voice, as the desktop does, so the computer picks its own. */
    fun pick(p: VoiceChatParams, language: String, voices: List<VoiceChoice>?): VoiceChatParams {
        val mismatch = p.voiceId != null && language != "auto" && voices?.any { it.id == p.voiceId && ofLocale(it.locale) == language } != true
        return p.copy(voiceLanguage = language, voiceId = if (mismatch) null else p.voiceId)
    }
}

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
    val lines: List<Line> = emptyList(),
    /** What Runs long was set to when the voice over was made; null on a reply from before it (no fixes offered). */
    val runsLong: String? = null,
    val runsLongNote: String? = null,
    /** Lines that did not fit their room, as the computer lists them. */
    val didNotFit: List<Misfit> = emptyList(),
    /** Lines (0-based) the person let run over. */
    val accepted: List<Int> = emptyList(),
    val fastLines: List<Int> = emptyList(),
) {
    /** A line that runs [over] seconds past its room, or past the end of the video ([cut]). [line] counts from 1, as the desktop shows it. */
    data class Misfit(val line: Int, val start: Double, val over: Double, val cut: Boolean)

    /** The lines still listed as running long: the ones not let run over. */
    val stillLong: List<Misfit> get() = didNotFit.filter { (it.line - 1) !in accepted }

    /** Shorten, Speed up and Let it run over are offered only when the voice over was made on Ask me. */
    val canFit: Boolean get() = runsLong == "ask" && stillLong.isNotEmpty()

    data class Part(
        val index: Int, val title: String?, val text: String, val start: Double?,
        /** Every take of this part (`spoken.parts[i].versions`); empty on a reply from before parts kept takes (no Redo). */
        val versions: List<Version> = emptyList(),
        /** The take in the joined recording (`n`). */
        val version: Int? = null,
    ) {
        val canRedo: Boolean get() = versions.isNotEmpty()
        val active: Version? get() = versions.firstOrNull { it.n == version } ?: versions.lastOrNull()
    }
    /** One take of a part or a voice over's line: its words, voice and speed (the audio stays on the computer). */
    data class Version(val n: Int, val text: String, val voiceId: String?, val speed: Double?)
    /** One spoken line of a voice over, with the same takes as a narration part. */
    data class Line(val index: Int, val start: Double?, val text: String, val versions: List<Version> = emptyList(), val version: Int? = null) {
        val canRedo: Boolean get() = versions.isNotEmpty()
        val active: Version? get() = versions.firstOrNull { it.n == version } ?: versions.lastOrNull()
    }
    data class Paragraph(val start: Double, val speaker: String?, val text: String)

    val player: VoiceFile? get() = files.firstOrNull { it.kind == "audio" || it.kind == "saved" }

    /** Changes whenever a redo or a version switch changed the recording, so a file fetched earlier is not played again. */
    val revision: String get() = (parts.map { "${it.version}/${it.versions.size}" } + lines.map { "${it.version}/${it.versions.size}" } + fastLines.joinToString("+")).joinToString(",")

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
            fun versions(e: JsonElement?) = e.arr()?.mapNotNull { v ->
                val vo = v.obj() ?: return@mapNotNull null
                Version(vo.dbl("n")?.toInt() ?: return@mapNotNull null, vo.str("text").orEmpty(), vo.str("voiceId"), vo.dbl("speed"))
            }.orEmpty()
            val parts = spoken?.get("parts").arr()?.mapIndexedNotNull { i, p ->
                val po = p.obj() ?: return@mapIndexedNotNull null
                Part(i, po.str("title"), po.str("text").orEmpty(), po.dbl("start"), versions(po["versions"]), po.dbl("version")?.toInt())
            }.orEmpty()
            val lines = voiceOver?.get("lines").arr()?.mapIndexedNotNull { i, l ->
                val lo = l.obj() ?: return@mapIndexedNotNull null
                Line(i, lo.dbl("start"), lo.str("text").orEmpty(), versions(lo["versions"]), lo.dbl("version")?.toInt())
            }.orEmpty()
            fun ints(e: JsonElement?) = e.arr()?.mapNotNull { it.let { x -> (x as? JsonPrimitive)?.doubleOrNull?.toInt() } }.orEmpty()
            val misfits = voiceOver?.get("didNotFit").arr()?.mapNotNull { m ->
                val mo = m.obj() ?: return@mapNotNull null
                Misfit(mo.dbl("line")?.toInt() ?: return@mapNotNull null, mo.dbl("start") ?: 0.0, mo.dbl("over") ?: 0.0, mo.bool("cut"))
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
            return VoiceReply(
                task, files, detail, spoken?.str("voiceId"), parts, paragraphs, lines,
                voiceOver?.str("runsLong")?.takeIf { it in VoiceChatParams.RUNS_LONG }, voiceOver?.str("runsLongNote")?.takeIf { it.isNotBlank() },
                misfits, ints(voiceOver?.get("accepted")), ints(voiceOver?.get("fastLines")),
            )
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

/**
 * Reading a part or a line again, and switching to an earlier take. Signed Change calls: a signed request
 * carries an optional whole-percent speed (absent keeps the part’s own). The words are the only text, the
 * voice is an id from the computer's list, and a path never appears: the computer finds the video itself.
 */
object VoiceRedo {
    /** The voice of a redo: keep the part's own (absent), the default voice (null) or one from the computer's list. */
    sealed interface Voice {
        data object Keep : Voice
        data object Default : Voice
        data class Id(val id: String) : Voice
    }

    const val TEXT_CHARS = 8000
    val SPEED_PERCENTS = listOf(80, 90, 100, 110, 125)

    private fun JsonObjectBuilder.speed(percent: Int?) {
        if (percent != null) {
            require(percent in SPEED_PERCENTS) { "That speed cannot be sent." }
            put("speedPercent", percent)
        }
    }

    private fun JsonObjectBuilder.voice(v: Voice) = when (v) {
        Voice.Keep -> Unit
        Voice.Default -> put("voiceId", JsonNull)
        is Voice.Id -> { require(VoiceChatParams.voiceIdOk(v.id)) { "That voice cannot be sent." }; put("voiceId", v.id) }
    }

    private fun base(session: String, message: String) = buildJsonObject { put("sessionId", session); put("messageId", message) }

    /** `chat:narrateRedo` (a part) or `chat:voiceOverRedo` (a line): [text] only when the words were edited. */
    fun redo(voiceOver: Boolean, session: String, message: String, index: Int, voice: Voice, text: String? = null, speedPercent: Int? = null): Pair<String, JsonObject> {
        require(index in 0..9999) { "That part is not in this reply." }
        require(text == null || (text.isNotBlank() && text.length <= TEXT_CHARS)) { "Write the words to read again." }
        val o = buildJsonObject {
            put("sessionId", session); put("messageId", message); put(if (voiceOver) "line" else "part", index)
            voice(voice)
            speed(speedPercent)
            text?.let { put("text", it) }
        }
        return (if (voiceOver) Channels.CHAT_VOICE_OVER_REDO else Channels.CHAT_NARRATE_REDO) to o
    }

    /** `chat:narrateRedoAll` / `chat:voiceOverRedoAll`: every part or line with one voice. */
    fun redoAll(voiceOver: Boolean, session: String, message: String, voice: Voice, speedPercent: Int? = null): Pair<String, JsonObject> {
        val o = buildJsonObject { put("sessionId", session); put("messageId", message); voice(voice); speed(speedPercent) }
        return (if (voiceOver) Channels.CHAT_VOICE_OVER_REDO_ALL else Channels.CHAT_NARRATE_REDO_ALL) to o
    }

    /** `chat:narrateVersion` / `chat:voiceOverVersion`: make an earlier take the one in the recording. */
    fun version(voiceOver: Boolean, session: String, message: String, index: Int, version: Int): Pair<String, JsonObject> {
        require(index in 0..9999 && version in 1..9999) { "That version is not in this reply." }
        val o = buildJsonObject { put("sessionId", session); put("messageId", message); put(if (voiceOver) "line" else "part", index); put("version", version) }
        return (if (voiceOver) Channels.CHAT_VOICE_OVER_VERSION else Channels.CHAT_NARRATE_VERSION) to o
    }
}

/**
 * `chat:voiceOverFit`: fix lines of a voice over that run long. A signed Change call with one of three fixes
 * and, optionally, which lines (0-based, distinct); absent means every line the reply lists.
 */
object VoiceFit {
    val FIXES = listOf("trim", "speed", "over")

    fun fit(session: String, message: String, fix: String, lines: List<Int>? = null): Pair<String, JsonObject> {
        require(fix in FIXES) { "That fix cannot be sent." }
        require(lines == null || (lines.isNotEmpty() && lines.size <= 2000 && lines.distinct().size == lines.size && lines.all { it in 0..1999 })) { "Those lines are not in this reply." }
        val o = buildJsonObject {
            put("sessionId", session); put("messageId", message); put("fix", fix)
            lines?.let { put("lines", JsonArray(it.map(::JsonPrimitive))) }
        }
        return Channels.CHAT_VOICE_OVER_FIT to o
    }
}

/**
 * Files already attached to a Voice chat, offered again instead of uploading twice. The phone sees the names
 * only (the last part of each attached path); the computer takes a name only when that file sits in this
 * chat's own attachments, so a name never reaches anything else.
 */
object Uploads {
    val AUDIO = setOf("mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "flac", "aif", "aiff", "wma", "amr", "3gp")
    val VIDEO = setOf("mp4", "m4v", "mov", "mkv", "webm", "avi")
    /** What Narrate reads aloud (the computer's own list of script files). */
    val SCRIPT = setOf("md", "markdown", "mdx", "txt", "text", "rst")

    fun extension(name: String) = name.substringAfterLast('.', "").lowercase()

    fun nameOk(name: String) = name.isNotEmpty() && name.length <= 255 && name.none { it == '/' || it == '\\' || it < ' ' || it == '\u007f' } && name != "." && name != ".."

    fun isScript(name: String) = extension(name) in SCRIPT

    /** The files a task can use, newest first: scripts for Narrate, recordings and videos for the rest. */
    fun candidates(attachedPaths: List<String>, task: VoiceTask): List<String> {
        val allowed = if (task == VoiceTask.NARRATE) SCRIPT else AUDIO + VIDEO
        return attachedPaths.asReversed().map { it.substringAfterLast('/').substringAfterLast('\\') }
            .filter { nameOk(it) && extension(it) in allowed }.distinct()
    }
}
