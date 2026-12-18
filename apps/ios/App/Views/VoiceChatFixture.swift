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
            ready = true
        }
    }
}

private final class VoiceFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class VoiceFixtureConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    private let lock = NSLock()
    private var status: (@Sendable (RelayStatus) -> Void)?
    private var params: JSONValue?
    private var messages: [JSONValue] = []
    private var uploaded = 0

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
        if ProcessInfo.processInfo.arguments.contains("-voiceSeedTranscript") {
            var p = VoiceChatParams(); p.task = .transcribe
            params = p.json
            messages = [["id": "seed-user", "role": "user", "content": "transcribe"], Self.transcriptReply("seed")]
        }
    }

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
        guard channel == Channels.chatVoiceTurn else { return try await call(channel, args, timeout: timeout) }
        guard proof != nil else { throw RelayError("Change proof required.") }
        let turn = args.first
        let prompt = turn?.str("prompt") ?? ""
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
                               ["id": "Samantha", "name": "Samantha", "engine": "system", "locale": "en-US"]],
                    "madeVoices": [["id": "v_mum", "name": "Mum"]],
                    "ready": ["enabled": .bool(!off), "kokoro": true, "transcribe": true, "convert": true, "ffmpeg": true]]
        case Channels.sessionCreate, Channels.sessionGet: return session
        case Channels.sessionSetOptions:
            if let p = args.last?["voiceParams"] { lock.withLock { params = p } }
            return session
        case Channels.attachmentUpload:
            lock.withLock { uploaded += 1 }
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
        case Channels.settingsGet: return [:]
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
