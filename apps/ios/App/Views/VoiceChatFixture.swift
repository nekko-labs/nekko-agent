#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Native evidence only: the real views over an in-memory, signed-call computer that does Voice work with
/// synthetic output (a short silent WAV and made-up words). Route: `-uiTestVoiceChat`; `-voiceSeedTranscript`
/// starts the chat with a finished Transcribe reply; `-voiceOldHost` is a computer with Voice turned off.
@MainActor
struct VoiceChatFixture: View {
    @State private var store: ComputersStore
    @State private var ready = false
    @State private var opened = false
    @State private var path: [Route] = []

    init() {
        _store = State(initialValue: ComputersStore(store: VoiceFixtureSecrets(),
            makeConnection: { _ in VoiceFixtureConnection() },
            deviceName: { "Voice evidence iPhone" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) }))
    }

    var body: some View {
        NavigationStack {
            if ready {
                if opened { ChatView(sessionId: "voice-fixture") }
                else { NewChatView(path: $path, opened: { _ in opened = true }) }
            }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            store.load()
            store.changeSigner = SoftwareChangeSigner()
            if let id = try? await store.pair(PairingLink(relayUrl: "wss://fixture.invalid", room: "a1b2c3d4e5f60718",
                key: "00112233445566778899aabbccddeeff", hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=")) {
                store.rename(id, to: "Voice Studio")
            }
            await store.refresh()
            // `-voiceOfflineCopy`: the chat as it was last read (a narration with takes and a transcript), the computer gone.
            if ProcessInfo.processInfo.arguments.contains("-voiceOfflineCopy"), let connection = VoiceFixtureConnection.last,
               let session = Session.from(connection.offlineSession) {
                store.transcriptCache = VoiceFixtureTranscriptCache()
                store.transcripts.save(session)
                await store.transcripts.flush()
                connection.goOffline()
                try? await Task.sleep(for: .milliseconds(600))
                opened = true
            }
            ready = true
        }
    }
}

/// The computer's saved configurations, in memory, for the evidence: `mediaConfigurations:save`, `:setDefault` and
/// `:delete` change it and answer with the list and the stars, as the computer does.
final class FixtureConfigurations: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [JSONValue]
    private var stars: [String: JSONValue]

    init(list: [JSONValue], stars: [String: JSONValue]) { self.list = list; self.stars = stars }

    var settings: JSONValue { lock.withLock { ["mediaConfigurations": .array(list), "defaultMediaConfigurations": .object(stars)] } }

    /// `params` is what the chat currently holds, as a configuration of `mode` keeps it.
    func write(_ channel: String, _ args: [JSONValue], params: (String) -> JSONValue) throws -> JSONValue {
        guard MediaConfiguration.nameOk(args.last?.string ?? "x") || channel != Channels.mediaConfigurationsSave else { throw RelayError("That name is not accepted.") }
        lock.withLock {
            switch channel {
            case Channels.mediaConfigurationsSave:
                let mode = args[1].string ?? "voice", name = args[2].string ?? ""
                let base = name.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: "-")
                var id = base.isEmpty ? "configuration" : base, n = 2
                while list.contains(where: { $0.str("id") == id }) { id = "\(base)-\(n)"; n += 1 }
                list.insert(["id": .string(id), "name": .string(name.trimmingCharacters(in: .whitespaces)), "mode": .string(mode), "params": params(mode)], at: 0)
            case Channels.mediaConfigurationsSetDefault:
                let mode = args[0].string ?? "voice"
                stars[mode] = args[1].string.map(JSONValue.string)
                if args[1].string == nil { stars[mode] = nil }
            default:
                let id = args[0].string
                if let gone = list.first(where: { $0.str("id") == id }), let mode = gone.str("mode"), stars[mode]?.string == id { stars[mode] = nil }
                list.removeAll { $0.str("id") == id }
            }
        }
        return settings
    }
}

private final class VoiceFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

/// Saved chats in memory, for the offline-copy evidence.
private final class VoiceFixtureTranscriptCache: TranscriptCache, @unchecked Sendable {
    private let lock = NSLock()
    private var store: [String: Data] = [:]
    func load(_ computerId: String, _ name: String) -> Data? { lock.withLock { store["\(computerId)/\(name)"] } }
    func save(_ computerId: String, _ name: String, _ data: Data) { lock.withLock { store["\(computerId)/\(name)"] = data } }
    func removeFile(_ computerId: String, _ name: String) { lock.withLock { store["\(computerId)/\(name)"] = nil } }
    func removeComputer(_ computerId: String) { lock.withLock { store = store.filter { !$0.key.hasPrefix("\(computerId)/") } } }
    func removeAll() { lock.withLock { store = [:] } }
}

private final class VoiceFixtureConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    nonisolated(unsafe) static weak var last: VoiceFixtureConnection?

    /// The seeded chat as the computer sent it, for the offline copy.
    var offlineSession: JSONValue { session }

    func goOffline() { lock.withLock { status }?(RelayStatus(.offline)) }

    private let lock = NSLock()
    private var status: (@Sendable (RelayStatus) -> Void)?
    private var params: JSONValue?
    private var messages: [JSONValue] = []
    private var uploaded = 0
    private var attached: [String] = ProcessInfo.processInfo.arguments.contains("-voiceSeedUploads")
        ? ["/data/attachments/voice-fixture/interview.m4a", "/data/attachments/voice-fixture/script.md"] : []
    private var appliedTo: String?
    private let configs = FixtureConfigurations(list: [
        ["id": "calm-reader", "name": "Calm reader", "mode": "voice", "params": ["task": "narrate", "voiceId": "kokoro:bm_george", "speed": 0.9, "style": "calm"]],
        ["id": "podcast-cleanup", "name": "Podcast cleanup", "mode": "voice", "params": ["task": "edit", "denoise": true, "loudness": "podcast"]],
    ], stars: ["voice": "calm-reader"])
    /// Takes of a seeded reply's parts or lines: what a redo adds and a switch picks.
    private struct Takes { var texts: [String]; var takes: [[(n: Int, text: String, voice: String)]]; var active: [Int]; var lines: Bool }
    private var takes: [String: Takes] = [:]
    /// `-voiceSeedRunsLong`: a voice over made with Ask me whose lines 2 and 3 run long; a fit fix resolves them.
    private var runsLong: (lines: [Int], accepted: [Int])?
    private var runsLongAsk = true

    /// 0.25 s of silence: a real, playable file.
    private static let wav: Data = {
        let rate = 8000, samples = rate / 4
        var d = Data()
        func u32(_ v: Int) { var x = UInt32(v).littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: Int) { var x = UInt16(v).littleEndian; d.append(Data(bytes: &x, count: 2)) }
        d.append("RIFF".data(using: .ascii)!); u32(36 + samples * 2); d.append("WAVEfmt ".data(using: .ascii)!)
        u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append("data".data(using: .ascii)!); u32(samples * 2); d.append(Data(count: samples * 2))
        return d
    }()

    init() {
        Self.last = self
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-voiceSeedNarration") {
            params = VoiceChatParams().json
            seedTakes("narration-seed", texts: ["Good morning, and welcome to the synthetic evidence reading.", "That is all for today. Thank you for listening."], lines: false)
            takes["narration-seed"]!.takes[0].append((2, "Good morning, and a warm welcome to the evidence reading.", "kokoro:bm_george"))
            takes["narration-seed"]!.active[0] = 2
            messages = [["id": "seed-user", "role": "user", "content": "Good morning and welcome"], narrationWithTakes("narration-seed")]
        }
        if args.contains("-voiceSeedVoiceOver") || args.contains("-voiceSeedRunsLong") || args.contains("-voiceSeedRunsLongOld") {
            var p = VoiceChatParams(); p.task = .voiceover
            if args.contains("-voiceSeedRunsLong") || args.contains("-voiceSeedRunsLongOld") {
                runsLong = ([2, 3], [])
                runsLongAsk = args.contains("-voiceSeedRunsLong")
            }
            params = p.json
            seedTakes("voiceover-seed", texts: ["Welcome to the tour.", "Here is the garden.", "And here is the pond."], lines: true)
            messages = [["id": "seed-user", "role": "user", "content": "Voice over clip.mp4"], voiceOverWithTakes("voiceover-seed")]
        }
        if args.contains("-voiceSeedTranscript") {
            var p = VoiceChatParams(); p.task = .transcribe
            params = p.json
            messages = [["id": "seed-user", "role": "user", "content": "transcribe"], Self.transcriptReply("seed")]
        }
    }

    private func seedTakes(_ id: String, texts: [String], lines: Bool) {
        takes[id] = Takes(texts: texts, takes: texts.map { [(1, $0, "kokoro:af_heart")] }, active: texts.map { _ in 1 }, lines: lines)
    }

    private func takesJSON(_ t: Takes) -> [JSONValue] {
        t.texts.indices.map { i in
            let versions: [JSONValue] = t.takes[i].map { ["n": .int(Int64($0.n)), "text": .string($0.text), "voiceId": .string($0.voice), "speed": 1] }
            var o: [String: JSONValue] = ["text": .string(t.takes[i].first { $0.n == t.active[i] }?.text ?? t.texts[i]), "start": .double(Double(i) * 12.5),
                                          "version": .int(Int64(t.active[i])), "versions": .array(versions)]
            if !t.lines { o["title"] = .string(i == 0 ? "Opening" : "Closing") }
            return .object(o)
        }
    }

    private func narrationWithTakes(_ id: String) -> JSONValue {
        let t = takes[id]!
        return ["id": .string(id), "role": "assistant", "content": "",
                "audio": [["mime": "audio/wav", "name": "narration.wav", "bytes": .int(Int64(Self.wav.count))]],
                "spoken": ["task": "narrate", "voiceId": "kokoro:af_heart", "speed": 1, "format": "wav", "parts": .array(takesJSON(t))]]
    }

    private func voiceOverWithTakes(_ id: String) -> JSONValue {
        let t = takes[id]!
        var voiceOver: [String: JSONValue] = ["files": [["format": "srt", "name": "clip.srt", "mime": "application/x-subrip", "bytes": 80]], "lines": .array(takesJSON(t))]
        if let runsLong {
            // An older reply (`-voiceSeedRunsLongOld`) has the list and no runsLong.
            if runsLongAsk { voiceOver["runsLong"] = "ask" }
            voiceOver["accepted"] = .array(runsLong.accepted.map { .int(Int64($0)) })
            voiceOver["didNotFit"] = .array([2, 3].filter { runsLong.lines.contains($0) || runsLong.accepted.contains($0 - 1) }.map { line in
                ["line": .int(Int64(line)), "start": .double(Double(line - 1) * 12.5), "text": "x", "over": line == 2 ? 1.5 : 2, "cut": .bool(line == 3)]
            })
        }
        return ["id": .string(id), "role": "assistant", "content": "",
                "voiceOver": .object(voiceOver),
                "audio": [["mime": "audio/wav", "name": "clip - voice over.wav", "bytes": .int(Int64(Self.wav.count))]],
                "spoken": ["task": "voiceover", "voiceId": "kokoro:af_heart", "speed": 1, "format": "wav"]]
    }

    private func rebuild(_ id: String) -> JSONValue { takes[id]?.lines == true ? voiceOverWithTakes(id) : narrationWithTakes(id) }

    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?, onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { status = onStatus }
    }
    func connect() { lock.withLock { status }?(RelayStatus(.online)) }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    private var session: JSONValue {
        lock.withLock {
            var o: [String: JSONValue] = ["id": "voice-fixture", "title": "Voice chat", "chatType": "voice", "messages": .array(messages), "queue": []]
            if let params { o["voiceParams"] = params }
            o["attachedPaths"] = .array(attached.map { .string($0) })
            return .object(o)
        }
    }

    private static func narrateReply(_ id: String, speed: Double) -> JSONValue {
        ["id": .string("voice-reply-\(id)"), "role": "assistant", "content": "",
         "audio": [["mime": "audio/wav", "name": "narration.wav", "bytes": .int(Int64(wav.count))]],
         "spoken": ["task": "narrate", "voiceId": "kokoro:af_heart", "speed": .double(speed), "format": "wav",
                    "parts": [["title": "Opening", "text": "Good morning, and welcome to the synthetic evidence reading.", "start": 0],
                              ["title": "Closing", "text": "That is all for today. Thank you for listening.", "start": 12.5]]]]
    }

    private static func transcriptReply(_ id: String) -> JSONValue {
        ["id": .string("voice-reply-\(id)"), "role": "assistant", "content": "",
         "transcript": ["source": "interview.m4a", "duration": 94,
                        "files": [["format": "txt", "name": "interview.txt", "mime": "text/plain", "bytes": 120],
                                  ["format": "srt", "name": "interview.srt", "mime": "application/x-subrip", "bytes": 160]],
                        "paragraphs": [["start": 0, "speaker": "Speaker 1", "text": "Thanks for making the time today."],
                                       ["start": 6.5, "speaker": "Speaker 2", "text": "Happy to. This is a made-up conversation for the evidence."]]]]
    }

    func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        if Channels.mediaConfigurationsWrite.contains(channel) {
            guard proof != nil else { throw RelayError("Change proof required.") }
            return try configs.write(channel, args) { _ in lock.withLock { params } ?? [:] }
        }
        if Channels.voiceRedo.contains(channel) {
            guard proof != nil else { throw RelayError("Change proof required.") }
            let a = args.first
            let id = a?.str("messageId") ?? ""
            if channel == Channels.chatVoiceOverFit {
                let fix = a?.str("fix") ?? ""
                let picked = a?["lines"]?.array?.compactMap { $0.int64.map { Int($0) + 1 } }
                lock.withLock {
                    guard var r = runsLong else { return }
                    let target = picked ?? r.lines
                    if fix == "over" { r.accepted += target.map { $0 - 1 } }
                    // Shorten and Speed up leave the line fitting in this made-up computer.
                    r.lines.removeAll { target.contains($0) }
                    runsLong = r
                    if let at = messages.firstIndex(where: { $0.str("id") == id }) { messages[at] = rebuild(id) }
                }
                return lock.withLock { messages.first { $0.str("id") == id } } ?? .null
            }
            lock.withLock {
                guard var t = takes[id] else { return }
                let index = Int(a?.long("part") ?? a?.long("line") ?? 0)
                let voice = a?["voiceId"]?.string ?? "kokoro:af_heart"
                switch channel {
                case Channels.chatNarrateVersion, Channels.chatVoiceOverVersion: t.active[index] = Int(a?.long("version") ?? 1)
                case Channels.chatNarrateRedo, Channels.chatVoiceOverRedo:
                    let n = (t.takes[index].map(\.n).max() ?? 0) + 1
                    t.takes[index].append((n, a?.str("text") ?? t.texts[index], voice)); t.active[index] = n
                default:
                    for i in t.texts.indices { let n = (t.takes[i].map(\.n).max() ?? 0) + 1; t.takes[i].append((n, t.takes[i].last?.text ?? t.texts[i], voice)); t.active[i] = n }
                }
                takes[id] = t
                if let at = messages.firstIndex(where: { $0.str("id") == id }) { messages[at] = rebuild(id) }
            }
            return lock.withLock { messages.first { $0.str("id") == id } } ?? .null
        }
        guard channel == Channels.chatVoiceTurn else { return try await call(channel, args, timeout: timeout) }
        guard proof != nil else { throw RelayError("Change proof required.") }
        let turn = args.first
        var prompt = turn?.str("prompt") ?? ""
        if prompt.isEmpty, let file = turn?.str("attachment") { prompt = "\(file)" }
        let task = VoiceTask.parse(turn?.str("task"))
        // The turn carries no settings: the chat's saved ones are used, as on the computer.
        let saved = VoiceChatParams.from(lock.withLock { params }) ?? VoiceChatParams()
        lock.withLock {
            let n = messages.count
            messages.append(["id": .string("prompt-\(n)"), "role": "user", "content": .string(prompt.isEmpty ? task.rawValue : prompt)])
            messages.append(task == .transcribe ? Self.transcriptReply("\(n)") : Self.narrateReply("\(n)", speed: saved.speed))
        }
        return session
    }

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.appInfo: return [:]
        case Channels.voicePhoneOptions:
            let off = ProcessInfo.processInfo.arguments.contains("-voiceOldHost")
            return ["voices": [["id": "kokoro:af_heart", "name": "Heart", "engine": "kokoro", "locale": "en-US"],
                               ["id": "kokoro:bm_george", "name": "George", "engine": "kokoro", "locale": "en-GB"],
                               ["id": "Samantha", "name": "Samantha", "engine": "system", "locale": "en-US"],
                               ["id": "Kyoko", "name": "Kyoko", "engine": "system", "locale": "ja_JP"]],
                    "madeVoices": [["id": "v_mum", "name": "Mum"]],
                    "ready": ["enabled": .bool(!off), "kokoro": true, "transcribe": true, "convert": true, "ffmpeg": true]]
        case Channels.sessionCreate, Channels.sessionGet: return session
        case Channels.sessionSetOptions:
            if let p = args.last?["voiceParams"] { lock.withLock { params = p } }
            return session
        case Channels.mediaConfigurationsApply:
            if args.last?.string == "calm-reader" {
                var p = VoiceChatParams(); p.voiceId = "kokoro:bm_george"; p.speed = 0.9; p.style = "calm"
                lock.withLock { params = p.json }
            }
            return session
        case Channels.attachmentUpload:
            if args.count > 5, args[3].int64 == 0 { lock.withLock { uploaded += 1; attached.append("/data/attachments/voice-fixture/\(args[2].string ?? "file")") } }
            return .null
        case Channels.voiceResultFetch:
            let offset = Int(args.last?.int64 ?? 0)
            let kind = args.count > 2 ? args[2].string : nil
            let bytes = kind == "audio" ? Self.wav : Data("synthetic evidence text\n".utf8)
            let piece = bytes.subdata(in: min(offset, bytes.count)..<min(bytes.count, offset + VoiceResults.chunkBytes))
            return ["name": kind == "audio" ? "narration.wav" : "interview.txt", "mime": kind == "audio" ? "audio/wav" : "text/plain",
                    "total": .int(Int64(bytes.count)), "offset": .int(Int64(offset)), "chunk": .string(piece.base64EncodedString()),
                    "done": .bool(offset + piece.count >= bytes.count)]
        case Channels.sessionsSummaries: return [session]
        case Channels.settingsGet:
            return configs.settings
        case Channels.chatPending: return [:]
        case Channels.monitorSummary: return [:]
        case ChangeProof.keyChannel: return ["ok": true]
        case Channels.chatVoiceTurn: throw RelayError("Use the existing Change proof.")
        case Channels.chatSend, Channels.chatQueue: throw RelayError("Voice requests must never use text routing.")
        default: return .null
        }
    }
}
#endif
