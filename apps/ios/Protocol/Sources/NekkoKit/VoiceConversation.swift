import Foundation
import NekkoProtocol
import Observation

/// A spoken conversation with the microphone open the whole time: what is said goes in with `heard`
/// whoever's turn it is, so talking over a reply stops it. It goes on turn after turn until `stop` or a failure.
/// Audio operations are injected so lifecycle tests never open a mic.
@MainActor @Observable
public final class VoiceConversation {
    public enum Phase: String { case ready = "Ready", listening = "Listening", waiting = "Thinking", speaking = "Speaking", stopped = "Stopped" }
    public private(set) var phase: Phase = .ready
    public private(set) var heard = ""
    public private(set) var reply = ""
    /// How far into `reply` the voice is, in UTF-16 units: the end of the word being said.
    public private(set) var said = 0
    public private(set) var error: String?
    /// The microphone is off and nothing is read aloud, until `resume`. Work already sent goes on.
    public private(set) var paused = false
    public var active: Bool { task != nil }

    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var audio: Audio?
    private var inbox: [String] = []
    /// Said and not sent yet.
    public var waiting: String { inbox.joined(separator: " ") }
    /// Someone is speaking, or their words are still being written down.
    @ObservationIgnored private var talking = false
    /// The words now being heard began while Nekko was speaking: the speaker may be all they are.
    @ObservationIgnored private var begunOver = false
    @ObservationIgnored private var hushed = false
    /// Where in `reply` the words given to `speak` begin.
    @ObservationIgnored private var spokenFrom = 0
    @ObservationIgnored private var more: (String) async throws -> Bool = { _ in false }
    @ObservationIgnored private var wake: CheckedContinuation<Void, Never>?

    public struct Audio {
        let open: () async throws -> Void
        let close: () -> Void
        let speak: (String) async throws -> Void
        let hush: () -> Void
        /// `open` opens the microphone and `close` shuts it; `speak` returns when the words are said or `hush` cut them off.
        public init(open: @escaping () async throws -> Void, close: @escaping () -> Void,
                    speak: @escaping (String) async throws -> Void, hush: @escaping () -> Void) {
            self.open = open
            self.close = close
            self.speak = speak
            self.hush = hush
        }
    }

    public init() {}

    /// `respond` answers nil when there is nothing to say aloud, like after a spoken command.
    /// `more` takes words said while it works, and answers false when they have to wait for the reply.
    public func start(_ audio: Audio, respond: @escaping (String) async throws -> String?,
                      more: @escaping (String) async throws -> Bool = { _ in false }) {
        guard task == nil else { return }
        generation += 1
        let run = generation
        self.audio = audio
        self.more = more
        error = nil
        heard = ""
        reply = ""
        said = 0
        paused = false
        inbox = []
        talking = false
        begunOver = false
        phase = .listening
        task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { if generation == run { finish() } }
            do {
                try await audio.open()
                while true {
                    try check(run)
                    guard !inbox.isEmpty else {
                        phase = .listening
                        await change()
                        continue
                    }
                    let words = inbox.joined(separator: " ")
                    inbox = []
                    heard = words
                    phase = .waiting
                    let answer = try await respond(words)
                    try check(run)
                    reply = MarkdownParser.plainText(answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    said = 0
                    if reply.isEmpty { heard = "" } else { try await read(run) }
                }
            } catch is CancellationError { /* Stop is intentional, not an error. */ }
            catch { if generation == run, !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }

    /// Reads `reply` from `said` on. It waits for a pause to end and for whoever is talking to finish; new words
    /// end it, and the reply stays in the chat to be read.
    private func read(_ run: Int) async throws {
        while inbox.isEmpty, said < reply.utf16.count {
            if paused || talking {
                await change()
                try check(run)
                continue
            }
            phase = .speaking
            hushed = false
            spokenFrom = said
            try await audio?.speak(String(reply[String.Index(utf16Offset: said, in: reply)...]))
            try check(run)
            if paused { continue }
            // Cut off by someone talking: it is their turn now, whatever their words turn out to be.
            if !hushed { said = reply.utf16.count }
            return
        }
    }

    /// Speech began or is over. True before the words are known: a reply never starts over someone.
    public func talking(_ now: Bool) {
        guard active, now != talking else { return }
        talking = now
        begunOver = now && phase == .speaking
        changed()
    }

    /// The words so far of what is being said. Real ones stop the reply; a noise has none.
    public func hearing(_ words: String) {
        guard active, !paused, phase == .speaking, !words.isEmpty, !isEcho(words, among: 12) else { return }
        interrupt()
    }

    /// The voice reached the end of a word of what `speak` was given.
    public func speaking(upTo end: Int) {
        guard phase == .speaking else { return }
        said = min(reply.utf16.count, spokenFrom + end)
    }

    /// Something was said, whoever's turn it is.
    public func heard(_ words: String) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard active, !words.isEmpty, !(begunOver && isEcho(words, among: .max)) else { return }
        if phase == .waiting {
            let run = generation
            Task { @MainActor [weak self] in
                guard let self else { return }
                let taken = (try? await more(words)) ?? false
                if !taken, generation == run { deliver(words) }
            }
        } else {
            interrupt()
            deliver(words)
        }
    }

    private func deliver(_ words: String) {
        inbox.append(words)
        changed()
    }

    private func interrupt() {
        guard phase == .speaking else { return }
        hushed = true
        begunOver = false
        phase = .listening
        audio?.hush()
    }

    public func pause() {
        guard active, !paused else { return }
        paused = true
        talking = false
        audio?.close()
        // Read again from the word it stopped in.
        if phase == .speaking {
            let done = String(reply[..<String.Index(utf16Offset: said, in: reply)])
            said = done.lastIndex(where: \.isWhitespace).map { done.index(after: $0).utf16Offset(in: done) } ?? 0
            audio?.hush()
        }
    }

    public func resume() async {
        guard active, paused, let audio else { return }
        let run = generation
        do {
            try await audio.open()
            guard generation == run else { return }
            paused = false
            changed()
        } catch is CancellationError {}
        catch { if generation == run { fail(error.localizedDescription) } }
    }

    /// The microphone could not go on.
    public func fail(_ why: String) {
        guard active else { return }
        stop()
        error = why
    }

    public func stop() {
        generation += 1
        task?.cancel()
        finish()
        changed()
    }

    private func finish() {
        task = nil
        audio?.close()
        audio?.hush()
        audio = nil
        paused = false
        phase = .stopped
    }

    private func check(_ run: Int) throws {
        guard generation == run, !Task.isCancelled else { throw CancellationError() }
    }

    private func change() async { await withCheckedContinuation { wake = $0 } }
    private func changed() {
        let waiting = wake
        wake = nil
        waiting?.resume()
    }

    /// The speaker's own words, back through the microphone: the same ones, in a row, among the last said.
    /// Echo cancellation removes nearly all of it; this is for what slips through.
    private func isEcho(_ words: String, among last: Int) -> Bool {
        let said = Self.words(String(reply[..<String.Index(utf16Offset: said, in: reply)])).suffix(last)
        let heard = Self.words(words)
        guard !heard.isEmpty, heard.count <= said.count else { return heard.isEmpty }
        return said.indices.dropLast(heard.count - 1).contains { Array(said[$0..<($0 + heard.count)]) == heard }
    }

    private static func words(_ text: String) -> [String] {
        text.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" }.map(String.init)
    }
}
