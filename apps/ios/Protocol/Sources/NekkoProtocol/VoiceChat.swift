import Foundation

/// Voice chats on the phone (spec/phone/voice-chats.md). The work runs on the computer; the phone
/// names a task and the chat's settings, attaches a recording through `attachment:upload` and plays
/// or saves what comes back. It never names a path, makes or deletes a voice, or installs a download.
public enum VoiceTask: String, CaseIterable, Sendable {
    case narrate, voiceover, edit, convert, transcribe

    /// Everything but Narrate works on a recording or video the phone has uploaded.
    public var needsRecording: Bool { self != .narrate }
    /// Only Narrate, Voice over and Convert use a chosen voice.
    public var hasVoice: Bool { self == .narrate || self == .voiceover || self == .convert }

    public static func parse(_ wire: String?) -> VoiceTask { wire.flatMap(VoiceTask.init(rawValue:)) ?? .narrate }
}

/// `VoiceChatParams` (shared/chat.ts): kept per chat as `voiceParams`, shown in the settings sheet.
public struct VoiceChatParams: Equatable, Sendable {
    public var task: VoiceTask = .narrate
    public var voiceId: String?
    public var speed = 1.0
    public var style = "neutral"
    public var format = "mp3"
    public var skipCode = true
    public var pauseAtHeadings = true
    public var script = "write"
    public var originalSound = "lower"
    public var subtitles = true
    public var denoise = true
    public var removeFillers = true
    public var shortenPauses = true
    public var loudness = "podcast"
    public var noiseStrength = "medium"
    public var maxPause = 1.0
    public var highPass = false
    public var keepPitch = true
    public var speakers = true
    public var timestamps = true
    public var transcribeLanguage = "auto"
    public var speakerCount = 0
    public var transcriptFiles = "both"

    public init() {}

    public static let styles = ["neutral", "warm", "bright", "calm"]
    public static let formats = ["mp3", "wav", "m4a"]
    public static let scripts = ["write", "mine", "translate"]
    public static let originalSounds = ["lower", "mute", "keep"]
    public static let loudnessLevels = ["podcast", "video", "none"]
    public static let noiseStrengths = ["light", "medium", "strong"]
    public static let files = ["both", "txt", "srt"]
    public static let pauses = [0.5, 1.0, 2.0]
    public static let speakerCounts = [0, 2, 3, 4, 5, 6]
    public static let languages = ["auto", "en", "de", "es", "fr", "it", "pt", "nl", "ja", "zh", "ko", "ru", "ar", "hi", "tr", "pl"]

    public var valid: Bool {
        (0.5...2.0).contains(speed) && (0.25...5.0).contains(maxPause) && Self.styles.contains(style) && Self.formats.contains(format)
            && Self.scripts.contains(script) && Self.originalSounds.contains(originalSound) && Self.loudnessLevels.contains(loudness)
            && Self.noiseStrengths.contains(noiseStrength) && Self.files.contains(transcriptFiles)
            && (speakerCount == 0 || (2...6).contains(speakerCount)) && (voiceId.map(Self.voiceIdOk) ?? true)
    }

    /// The same rule as the computer's gate (`phoneVoiceId`): a name or id, never a path or a flag.
    public static func voiceIdOk(_ v: String) -> Bool {
        !v.isEmpty && v.count <= 100 && v.trimmingCharacters(in: .whitespacesAndNewlines) == v
            && !v.unicodeScalars.contains { $0 == "/" || $0 == "\\" || $0.value < 0x20 || $0.value == 0x7f }
            && !v.hasPrefix("-") && v != "." && v != ".."
    }

    /// Every setting, as `session:setOptions` saves it (agent class: no proof, so fractions such as 1.25 are fine).
    public var json: JSONValue {
        var o: [String: JSONValue] = [
            "task": .string(task.rawValue), "speed": .double(speed), "style": .string(style), "format": .string(format),
            "skipCode": .bool(skipCode), "pauseAtHeadings": .bool(pauseAtHeadings), "script": .string(script),
            "originalSound": .string(originalSound), "subtitles": .bool(subtitles), "denoise": .bool(denoise),
            "removeFillers": .bool(removeFillers), "shortenPauses": .bool(shortenPauses), "loudness": .string(loudness),
            "noiseStrength": .string(noiseStrength), "maxPause": .double(maxPause), "highPass": .bool(highPass),
            "keepPitch": .bool(keepPitch), "speakers": .bool(speakers), "timestamps": .bool(timestamps),
            "transcribeLanguage": .string(transcribeLanguage), "speakerCount": .int(Int64(speakerCount)),
            "transcriptFiles": .string(transcriptFiles),
        ]
        if let voiceId { o["voiceId"] = .string(voiceId) }
        return .object(o)
    }

    /// What a new Voice chat, or a settings change, saves.
    public var sessionOptions: JSONValue { .object(["chatType": .string("voice"), "voiceParams": json]) }

    /// The `chat:voiceTurn` argument, signed as a whole. It carries no settings: a signed request cannot
    /// hold a fraction (speed 1.25), so the computer uses the settings saved on the chat. No path either:
    /// a recording is the one this phone uploaded.
    public func turn(sessionId: String, prompt: String) -> JSONValue {
        var o: [String: JSONValue] = ["sessionId": .string(sessionId), "task": .string(task.rawValue)]
        if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { o["prompt"] = .string(prompt) }
        return .object(o)
    }

    /// The chat's saved settings; anything missing or out of range keeps the computer's default.
    public static func from(_ v: JSONValue?) -> VoiceChatParams? {
        guard let v, v.object != nil else { return nil }
        var p = VoiceChatParams()
        func s(_ k: String, _ allowed: [String], _ def: String) -> String { v.str(k).flatMap { allowed.contains($0) ? $0 : nil } ?? def }
        func b(_ k: String, _ def: Bool) -> Bool { v[k]?.bool ?? def }
        func n(_ k: String, _ r: ClosedRange<Double>, _ def: Double) -> Double { v.dbl(k).flatMap { r.contains($0) ? $0 : nil } ?? def }
        p.task = VoiceTask.parse(v.str("task"))
        p.voiceId = v.str("voiceId").flatMap { voiceIdOk($0) ? $0 : nil }
        p.speed = n("speed", 0.5...2.0, p.speed)
        p.style = s("style", styles, p.style)
        p.format = s("format", formats, p.format)
        p.skipCode = b("skipCode", p.skipCode)
        p.pauseAtHeadings = b("pauseAtHeadings", p.pauseAtHeadings)
        p.script = s("script", scripts, p.script)
        p.originalSound = s("originalSound", originalSounds, p.originalSound)
        p.subtitles = b("subtitles", p.subtitles)
        p.denoise = b("denoise", p.denoise)
        p.removeFillers = b("removeFillers", p.removeFillers)
        p.shortenPauses = b("shortenPauses", p.shortenPauses)
        p.loudness = s("loudness", loudnessLevels, p.loudness)
        p.noiseStrength = s("noiseStrength", noiseStrengths, p.noiseStrength)
        p.maxPause = n("maxPause", 0.25...5.0, p.maxPause)
        p.highPass = b("highPass", p.highPass)
        p.keepPitch = b("keepPitch", p.keepPitch)
        p.speakers = b("speakers", p.speakers)
        p.timestamps = b("timestamps", p.timestamps)
        if let l = v.str("transcribeLanguage"), l == "auto" || l.range(of: "^[a-z]{2,3}(-[A-Za-z]{2,4})?$", options: .regularExpression) != nil {
            p.transcribeLanguage = l
        }
        if let c = v.dbl("speakerCount").map({ Int($0) }), c == 0 || (2...6).contains(c) { p.speakerCount = c }
        p.transcriptFiles = s("transcriptFiles", files, p.transcriptFiles)
        return p
    }
}

/// A voice a chat may pick: id and name only. `engine` is `kokoro`, `system` or `mine` (made on the computer).
public struct VoiceChoice: Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let engine: String
    public let locale: String
    public let sample: String?

    public init(id: String, name: String, engine: String, locale: String = "", sample: String? = nil) {
        self.id = id; self.name = name; self.engine = engine; self.locale = locale; self.sample = sample
    }
}

/// `voice:phoneOptions`: the voices and which tasks the computer can run now.
public struct VoiceOptions: Equatable, Sendable {
    public var voices: [VoiceChoice] = []
    public var enabled = false
    public var kokoro = false
    public var transcribe = false
    public var convert = false
    public var ffmpeg = false

    public init(voices: [VoiceChoice] = [], enabled: Bool = false, kokoro: Bool = false, transcribe: Bool = false, convert: Bool = false, ffmpeg: Bool = false) {
        self.voices = voices; self.enabled = enabled; self.kokoro = kokoro
        self.transcribe = transcribe; self.convert = convert; self.ffmpeg = ffmpeg
    }

    /// Voices Narrate and Voice over speak with.
    public var speaking: [VoiceChoice] { voices.filter { $0.engine != "mine" } }
    /// Voices Convert may turn a recording into: Kokoro and the ones made on the computer.
    public var converting: [VoiceChoice] { voices.filter { $0.engine != "system" } }

    public static func from(_ v: JSONValue?) -> VoiceOptions? {
        guard let v, v.object != nil else { return nil }
        let listed: [VoiceChoice] = (v["voices"]?.array ?? []).compactMap { x in
            guard let id = x.str("id"), VoiceChatParams.voiceIdOk(id) else { return nil }
            return VoiceChoice(id: id, name: x.str("name") ?? id, engine: x.str("engine") ?? "system", locale: x.str("locale") ?? "", sample: x.str("sample"))
        }
        let made: [VoiceChoice] = (v["madeVoices"]?.array ?? []).compactMap { x in
            guard let id = x.str("id"), VoiceChatParams.voiceIdOk(id) else { return nil }
            return VoiceChoice(id: id, name: x.str("name") ?? id, engine: "mine")
        }
        let ready = v["ready"]
        return VoiceOptions(voices: listed + made, enabled: ready?.flag("enabled") == true, kokoro: ready?.flag("kokoro") == true,
                            transcribe: ready?.flag("transcribe") == true, convert: ready?.flag("convert") == true, ffmpeg: ready?.flag("ffmpeg") == true)
    }
}

/// One file of a reply the phone can play, show or save: fetched in pieces by `VoiceResults`.
public struct VoiceFile: Equatable, Sendable {
    public let kind: String
    public let index: Int
    public let name: String
    public let mime: String
    public let bytes: Int64?

    public init(kind: String, index: Int, name: String, mime: String, bytes: Int64? = nil) {
        self.kind = kind; self.index = index; self.name = name; self.mime = mime; self.bytes = bytes
    }

    public var isVideo: Bool {
        mime.hasPrefix("video/") || ["mp4", "m4v", "mov", "mkv"].contains((name as NSString).pathExtension.lowercased())
    }
    public var isAudio: Bool { mime.hasPrefix("audio/") }
    public var isText: Bool { mime.hasPrefix("text/") || name.hasSuffix(".srt") }
}

/// A voice reply as the phone shows it: the files, the narration's parts and starts, and the transcript.
public struct VoiceReply: Equatable, Sendable {
    public struct Part: Equatable, Sendable, Identifiable {
        public let index: Int
        public let title: String?
        public let text: String
        public let start: Double?
        public var id: Int { index }
    }
    public struct Paragraph: Equatable, Sendable, Identifiable {
        public let index: Int
        public let start: Double
        public let speaker: String?
        public let text: String
        public var id: Int { index }
    }

    public let task: VoiceTask
    public let files: [VoiceFile]
    /// One line about what it was made with, e.g. "1.25x · mp3".
    public let detail: String
    /// The voice it was read in (an id: the sheet names it from the computer's list).
    public let voiceId: String?
    public let parts: [Part]
    public let paragraphs: [Paragraph]

    /// The recording the player shows: the audio, or the saved video.
    public var player: VoiceFile? { files.first { $0.kind == "audio" || $0.kind == "saved" } }

    /// From an assistant message of a voice chat, or nil when it carries nothing of voice.
    public static func from(_ v: JSONValue) -> VoiceReply? {
        let spoken = v["spoken"], transcript = v["transcript"], voiceOver = v["voiceOver"], edited = v["edited"]
        let audio = v["audio"]?.array ?? []
        guard !audio.isEmpty || spoken?.object != nil || transcript?.object != nil || voiceOver?.object != nil || edited?.object != nil else { return nil }
        var files: [VoiceFile] = []
        func add(_ kind: String, _ list: JSONValue?) {
            for (i, f) in (list?.array ?? []).enumerated() where f.object != nil {
                files.append(VoiceFile(kind: kind, index: i, name: f.str("name") ?? "result", mime: f.str("mime") ?? "", bytes: f.long("bytes")))
            }
        }
        add("audio", v["audio"])
        add("transcript", transcript?["files"])
        add("voiceOver", voiceOver?["files"])
        if voiceOver?.flag("saved") == true || spoken?["convert"]?.flag("saved") == true {
            files.append(VoiceFile(kind: "saved", index: 0, name: voiceOver?.str("name") ?? "result.mp4", mime: "video/mp4"))
        }
        let wire = spoken?.str("task") ?? (transcript?.object != nil ? "transcribe" : voiceOver?.object != nil ? "voiceover" : edited?.object != nil ? "edit" : nil)
        let parts: [Part] = (spoken?["parts"]?.array ?? []).enumerated().compactMap { i, p in
            p.object == nil ? nil : Part(index: i, title: p.str("title"), text: p.str("text") ?? "", start: p.dbl("start"))
        }
        let paragraphs: [Paragraph] = (transcript?["paragraphs"]?.array ?? []).enumerated().compactMap { i, p in
            p.object == nil ? nil : Paragraph(index: i, start: p.dbl("start") ?? 0, speaker: p.str("speaker"), text: p.str("text") ?? "")
        }
        var detail = ""
        if let spoken, spoken.object != nil {
            detail = [spoken.dbl("speed").map { "\(trim($0))x" }, spoken.str("format")].compactMap { $0 }.joined(separator: " · ")
        } else if let transcript, transcript.object != nil {
            detail = [transcript.str("source"), transcript.dbl("duration").map { "\(Int($0)) s" }].compactMap { $0 }.joined(separator: " · ")
        }
        return VoiceReply(task: VoiceTask.parse(wire), files: files, detail: detail, voiceId: spoken?.str("voiceId"), parts: parts, paragraphs: paragraphs)
    }

    private static func trim(_ d: Double) -> String { d == d.rounded() ? String(Int64(d)) : String(d) }

    /// `m:ss`, for a start time.
    public static func clock(_ seconds: Double) -> String {
        let s = Int(max(0, seconds))
        return String(format: "%d:%02d", s / 60, s % 60)
    }
}

/// `voice:resultFetch`: one file of a reply, read in pieces of at most `chunkBytes` and put back together.
public enum VoiceResults {
    public static let chunkBytes = 3 * 1024 * 1024

    public static func request(chat: String, message: String, file: VoiceFile, offset: Int64) -> [JSONValue] {
        [.string(chat), .string(message), .string(file.kind), .int(Int64(file.index)), .int(offset)]
    }

    public struct Piece: Equatable, Sendable {
        public let name: String
        public let mime: String
        public let total: Int64
        public let offset: Int64
        public let bytes: Data
        public let done: Bool
    }

    public static func piece(_ v: JSONValue?) -> Piece? {
        guard let v, v.object != nil, let chunk = v.str("chunk"), let data = Data(base64Encoded: chunk),
              let total = v.long("total"), let offset = v.long("offset") else { return nil }
        return Piece(name: v.str("name") ?? "result", mime: v.str("mime") ?? "application/octet-stream", total: total, offset: offset, bytes: data, done: v.flag("done"))
    }

    /// Ask for pieces until the file is whole. `fetch` sends one request and returns the computer's answer.
    @discardableResult
    nonisolated(nonsending) public static func download(chat: String, message: String, file: VoiceFile, fetch: ([JSONValue]) async throws -> JSONValue,
                                sink: (Data) throws -> Void) async throws -> Piece {
        var offset: Int64 = 0
        while true {
            try Task.checkCancellation()
            guard let last = piece(try await fetch(request(chat: chat, message: message, file: file, offset: offset))) else {
                throw RelayError("The computer sent a damaged file piece.")
            }
            guard last.offset == offset else { throw RelayError("The file arrived out of order. Try again.") }
            if last.bytes.isEmpty && !last.done { throw RelayError("The file ended early. Try again.") }
            try sink(last.bytes)
            offset += Int64(last.bytes.count)
            if last.done { return last }
        }
    }
}
