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
    public func turn(sessionId: String, prompt: String, attachment: String? = nil) -> JSONValue {
        var o: [String: JSONValue] = ["sessionId": .string(sessionId), "task": .string(task.rawValue)]
        if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { o["prompt"] = .string(prompt) }
        // A file already attached to the chat, by its name only (never a path); without one the computer takes the newest.
        if let attachment, VoiceAttachments.nameOk(attachment) { o["attachment"] = .string(attachment) }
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
    /// One take of a part or a line: its words, voice and pace. Redo makes another; the switch picks one.
    public struct Version: Equatable, Sendable, Identifiable {
        public let n: Int
        public let text: String
        public let voiceId: String?
        public let speed: Double?
        public var id: Int { n }

        public init(n: Int, text: String, voiceId: String? = nil, speed: Double? = nil) {
            self.n = n; self.text = text; self.voiceId = voiceId; self.speed = speed
        }

        static func list(_ v: JSONValue?) -> [Version] {
            (v?.array ?? []).compactMap { x in
                guard x.object != nil, let n = x.long("n") else { return nil }
                return Version(n: Int(n), text: x.str("text") ?? "", voiceId: x.str("voiceId"), speed: x.dbl("speed"))
            }
        }

        var json: JSONValue {
            var o: [String: JSONValue] = ["n": .int(Int64(n)), "text": .string(text)]
            if let voiceId { o["voiceId"] = .string(voiceId) }
            if let speed { o["speed"] = .double(speed) }
            return .object(o)
        }
    }

    public struct Part: Equatable, Sendable, Identifiable {
        public let index: Int
        public let title: String?
        public let text: String
        public let start: Double?
        /// The take in the recording, and every take made (empty on a reply from before parts kept their own recordings: no Redo).
        public let version: Int?
        public let versions: [Version]
        public var id: Int { index }

        public init(index: Int, title: String? = nil, text: String, start: Double? = nil, version: Int? = nil, versions: [Version] = []) {
            self.index = index; self.title = title; self.text = text; self.start = start; self.version = version; self.versions = versions
        }

        public var redoable: Bool { !versions.isEmpty }
    }

    /// One spoken line of a voice over, where it sits and its takes.
    public struct Line: Equatable, Sendable, Identifiable {
        public let index: Int
        public let start: Double
        public let text: String
        public let version: Int?
        public let versions: [Version]
        public var id: Int { index }

        public init(index: Int, start: Double, text: String, version: Int? = nil, versions: [Version] = []) {
            self.index = index; self.start = start; self.text = text; self.version = version; self.versions = versions
        }

        public var redoable: Bool { !versions.isEmpty }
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
    public var lines: [Line] = []

    /// The recording the player shows: the audio, or the saved video.
    public var player: VoiceFile? { files.first { $0.kind == "audio" || $0.kind == "saved" } }

    /// Changes whenever a redo or a version switch changes what the recording holds, so a file fetched before is not played again.
    public var revision: String {
        let takes = parts.map { "\($0.version ?? 0)/\($0.versions.count)" } + lines.map { "\($0.version ?? 0)/\($0.versions.count)" }
        let sizes = files.map { "\($0.kind)\($0.index):\($0.bytes ?? 0)" }
        return (takes + sizes).joined(separator: ",")
    }

    /// Whether any part or line can be read again (replies from before takes were kept cannot).
    public var canRedo: Bool { parts.contains(where: \.redoable) || lines.contains(where: \.redoable) }

    /// What a chat's offline copy keeps of a reply: its words, parts, takes and file names, never a recording
    /// (the phone fetches those from the computer, which an offline copy cannot).
    public var savedJSON: JSONValue {
        var o: [String: JSONValue] = ["task": .string(task.rawValue), "detail": .string(detail)]
        o["files"] = .array(files.map { f in
            var x: [String: JSONValue] = ["kind": .string(f.kind), "index": .int(Int64(f.index)), "name": .string(f.name), "mime": .string(f.mime)]
            if let b = f.bytes { x["bytes"] = .int(b) }
            return .object(x)
        })
        if let voiceId { o["voiceId"] = .string(voiceId) }
        o["parts"] = .array(parts.map { p in
            var x: [String: JSONValue] = ["text": .string(p.text)]
            if let t = p.title { x["title"] = .string(t) }
            if let st = p.start { x["start"] = .double(st) }
            if let v = p.version { x["version"] = .int(Int64(v)) }
            if !p.versions.isEmpty { x["versions"] = .array(p.versions.map(\.json)) }
            return .object(x)
        })
        o["lines"] = .array(lines.map { l in
            var x: [String: JSONValue] = ["text": .string(l.text), "start": .double(l.start)]
            if let v = l.version { x["version"] = .int(Int64(v)) }
            if !l.versions.isEmpty { x["versions"] = .array(l.versions.map(\.json)) }
            return .object(x)
        })
        o["paragraphs"] = .array(paragraphs.map { p in
            var x: [String: JSONValue] = ["start": .double(p.start), "text": .string(p.text)]
            if let sp = p.speaker { x["speaker"] = .string(sp) }
            return .object(x)
        })
        return .object(o)
    }

    static func fromSaved(_ v: JSONValue) -> VoiceReply? {
        guard v.object != nil else { return nil }
        let files: [VoiceFile] = (v["files"]?.array ?? []).compactMap { f in
            guard let kind = f.str("kind"), let index = f.long("index") else { return nil }
            return VoiceFile(kind: kind, index: Int(index), name: f.str("name") ?? "result", mime: f.str("mime") ?? "", bytes: f.long("bytes"))
        }
        let parts: [Part] = (v["parts"]?.array ?? []).enumerated().map { i, p in
            Part(index: i, title: p.str("title"), text: p.str("text") ?? "", start: p.dbl("start"), version: p.long("version").map { Int($0) }, versions: Version.list(p["versions"]))
        }
        let lines: [Line] = (v["lines"]?.array ?? []).enumerated().map { i, l in
            Line(index: i, start: l.dbl("start") ?? 0, text: l.str("text") ?? "", version: l.long("version").map { Int($0) }, versions: Version.list(l["versions"]))
        }
        let paragraphs: [Paragraph] = (v["paragraphs"]?.array ?? []).enumerated().map { i, p in
            Paragraph(index: i, start: p.dbl("start") ?? 0, speaker: p.str("speaker"), text: p.str("text") ?? "")
        }
        return VoiceReply(task: VoiceTask.parse(v.str("task")), files: files, detail: v.str("detail") ?? "", voiceId: v.str("voiceId"),
                          parts: parts, paragraphs: paragraphs, lines: lines)
    }

    /// From an assistant message of a voice chat, or nil when it carries nothing of voice.
    public static func from(_ v: JSONValue) -> VoiceReply? {
        if let saved = v["voiceSaved"] { return fromSaved(saved) }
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
            p.object == nil ? nil : Part(index: i, title: p.str("title"), text: p.str("text") ?? "", start: p.dbl("start"),
                                         version: p.long("version").map { Int($0) }, versions: Version.list(p["versions"]))
        }
        let lines: [Line] = (voiceOver?["lines"]?.array ?? []).enumerated().compactMap { i, l in
            l.object == nil ? nil : Line(index: i, start: l.dbl("start") ?? 0, text: l.str("text") ?? "",
                                         version: l.long("version").map { Int($0) }, versions: Version.list(l["versions"]))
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
        return VoiceReply(task: VoiceTask.parse(wire), files: files, detail: detail, voiceId: spoken?.str("voiceId"), parts: parts, paragraphs: paragraphs, lines: lines)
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


/// Files already attached to a chat, offered again so a phone need not upload one twice. The phone names a file
/// by its name only; the computer finds it in this chat's own attachments folder and refuses anything else.
public enum VoiceAttachments {
    public static let scriptExtensions: Set<String> = ["txt", "md", "markdown", "mdx", "text", "rst"]
    public static let recordingExtensions: Set<String> = [
        "mp3", "m4a", "wav", "aac", "flac", "ogg", "opus", "aiff", "caf", "mp4", "m4v", "mov", "mkv", "webm",
    ]

    /// The same rule as the computer's gate: a bare file name, no separator, no control character.
    public static func nameOk(_ n: String) -> Bool {
        !n.isEmpty && n.utf16.count <= 255 && n != "." && n != ".." && n.trimmingCharacters(in: .whitespacesAndNewlines) == n
            && !n.unicodeScalars.contains { $0 == "/" || $0 == "\\" || $0.value < 0x20 || $0.value == 0x7f }
    }

    public static func isScript(_ name: String) -> Bool { scriptExtensions.contains((name as NSString).pathExtension.lowercased()) }
    public static func isRecording(_ name: String) -> Bool { recordingExtensions.contains((name as NSString).pathExtension.lowercased()) }

    /// The chat's attached files a task can use, newest first, by name (`attachedPaths` reduced to its last component).
    public static func names(of attachedPaths: [String], for task: VoiceTask) -> [String] {
        var seen = Set<String>()
        return attachedPaths.reversed().compactMap { path -> String? in
            let name = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
            guard nameOk(name), task == .narrate ? isScript(name) : isRecording(name), seen.insert(name).inserted else { return nil }
            return name
        }
    }
}

/// Which voice a redo reads with: the part's own (absent), the computer's default (null) or a chosen one.
public enum VoiceRedoVoice: Equatable, Sendable {
    case keep, standard, voice(String)
}

/// Reading a narration's part or a voice over's line again, switching to an earlier take, or reading all again.
/// Each is a signed Change call. A redo that reads again may carry a speed as `speedPercent`, a whole percent from
/// `speedPercents` (a signed request holds no fraction; the computer turns it back into 0.8 to 1.25), and absent
/// keeps the part's own. Never a path, a voice to make or a download: only words, a speed and a voice the computer already has.
public enum VoiceRedo {
    public static let textChars = 8000
    /// The speeds a redo may ask for, as whole percents (the desktop's 0.8, 0.9, 1, 1.1 and 1.25 times 100).
    public static let speedPercents = [80, 90, 100, 110, 125]

    private static func base(_ session: String, _ message: String) -> [String: JSONValue] {
        ["sessionId": .string(session), "messageId": .string(message)]
    }

    private static func voice(_ o: inout [String: JSONValue], _ v: VoiceRedoVoice) -> Bool {
        switch v {
        case .keep: return true
        case .standard: o["voiceId"] = .null; return true
        case .voice(let id):
            guard VoiceChatParams.voiceIdOk(id) else { return false }
            o["voiceId"] = .string(id); return true
        }
    }

    private static func speed(_ o: inout [String: JSONValue], _ percent: Int?) -> Bool {
        guard let percent else { return true }
        guard speedPercents.contains(percent) else { return false }
        o["speedPercent"] = .int(Int64(percent))
        return true
    }

    /// `chat:narrateRedo` (a part) or `chat:voiceOverRedo` (a line). Nil when the words or voice are not ones the computer takes.
    public static func redo(task: VoiceTask, session: String, message: String, index: Int, voice v: VoiceRedoVoice, text: String?, speedPercent: Int? = nil) -> (channel: String, args: [JSONValue])? {
        var o = base(session, message)
        guard speed(&o, speedPercent) else { return nil }
        o[task == .voiceover ? "line" : "part"] = .int(Int64(index))
        guard index >= 0, voice(&o, v) else { return nil }
        if let text {
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf16.count <= textChars else { return nil }
            o["text"] = .string(text)
        }
        return (task == .voiceover ? Channels.chatVoiceOverRedo : Channels.chatNarrateRedo, [.object(o)])
    }

    /// `chat:narrateRedoAll` or `chat:voiceOverRedoAll`: every part or line again in one voice.
    public static func redoAll(task: VoiceTask, session: String, message: String, voice v: VoiceRedoVoice, speedPercent: Int? = nil) -> (channel: String, args: [JSONValue])? {
        var o = base(session, message)
        guard voice(&o, v), speed(&o, speedPercent) else { return nil }
        return (task == .voiceover ? Channels.chatVoiceOverRedoAll : Channels.chatNarrateRedoAll, [.object(o)])
    }

    /// `chat:narrateVersion` or `chat:voiceOverVersion`: make an earlier take the one in the recording.
    public static func version(task: VoiceTask, session: String, message: String, index: Int, version: Int) -> (channel: String, args: [JSONValue])? {
        guard index >= 0, version >= 0 else { return nil }
        var o = base(session, message)
        o[task == .voiceover ? "line" : "part"] = .int(Int64(index))
        o["version"] = .int(Int64(version))
        return (task == .voiceover ? Channels.chatVoiceOverVersion : Channels.chatNarrateVersion, [.object(o)])
    }
}
