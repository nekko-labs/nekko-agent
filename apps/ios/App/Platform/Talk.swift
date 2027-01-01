import AVFoundation
import NekkoKit
import NekkoProtocol
import Observation
import SwiftUI

/// Talk: one chat's spoken conversation, in its message box (`TalkBar`). The microphone is open from the start to
/// End or Pause, also while the agent works or speaks, so talking over a reply stops it (`VoiceConversation`).
/// Whether it is open and whose turn it is are read from here by the rest of the screen.
@MainActor
@Observable
final class Talk {
    private(set) var open = false
    /// Getting the chat and the microphone ready.
    private(set) var preparing = false
    /// Why it stopped by itself, or never started.
    private(set) var failure: String?
    private(set) var voice: VoiceConversation
    /// The language of the reply being spoken, while translating.
    private(set) var speaking: String?
    private(set) var target: ConversationTarget?
    /// The agent waits for an approval or an answer, given by touch only: what is said meanwhile goes nowhere.
    private(set) var asking = false

    var active: Bool { voice.active || preparing }
    /// What was said is still being written down.
    var transcribing: Bool { dictation.transcribing }
    /// The microphone opened once: until then a permission prompt may be up, and nothing is listening.
    private(set) var opened = false
    var paused: Bool { voice.paused }
    var listening: Bool { voice.active && voice.phase == .listening && opened && !paused && !transcribing }
    /// Whose turn it is, from the microphone opening to End or Pause; nil while nobody is heard.
    var turn: VoiceTurn? {
        guard voice.active, opened, !paused else { return nil }
        return asking || listening ? .you : .nekko
    }
    /// A permission prompt may be up: the screen going inactive is not the person leaving.
    var opening: Bool { preparing || dictation.starting }
    var error: String? { failure ?? voice.error }
    /// The words being said now, and those waiting for the reply to end, before they are in the chat.
    var live: String {
        guard active, !paused, !asking else { return "" }
        #if DEBUG
        if let scripted { return scripted }
        #endif
        // Live words come from one language's recognizer: while translating they would be the wrong ones half the time.
        return [voice.waiting, voice.phase == .speaking || dictation.pair != nil ? "" : dictation.preview].filter { !$0.isEmpty }.joined(separator: " ")
    }
    /// How loud the person is, 0 to 1.
    var level: Double {
        #if DEBUG
        if let scripted { return scripted.isEmpty ? 0.1 : 0.8 }
        #endif
        return dictation.level
    }

    private var dictation = Dictation()
    @ObservationIgnored private var speaker = ConversationSpeaker()
    @ObservationIgnored private var preparation: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    /// The microphone should be open: a headset that came or went closes it, and it opens again.
    @ObservationIgnored private var wantsMicrophone = false
    /// Words on their way to the chat's queue.
    @ObservationIgnored private var adding = 0
    /// Auto-Lock as it was: a phone that locks mid-conversation would end it.
    @ObservationIgnored private var idleTimerBefore: Bool?
    #if DEBUG
    private var scripted: String?
    #endif

    init(voice: VoiceConversation = VoiceConversation()) { self.voice = voice }

    func start(_ target: ConversationTarget, store: ComputersStore, phone: PhoneChats) {
        guard !active else { return }
        self.target = target
        open = true
        failure = nil
        speaking = nil
        opened = false
        asking = false
        guard dictation.available else {
            failure = String(localized: "Microphone access is off. Allow it in Settings → Nekko Agent.")
            return
        }
        if let why = target.refusal(store: store, phone: phone) {
            failure = why
            return
        }
        preparing = true
        generation += 1
        let run = generation
        preparation = Task { @MainActor [weak self] in
            // A chat just made in New chat has not been read yet.
            if case .computer(let chat, _) = target, chat.session == nil { await chat.reload() }
            guard let self, !Task.isCancelled, generation == run else { return }
            preparing = false
            converse(target, store: store, phone: phone)
        }
    }

    private func converse(_ target: ConversationTarget, store: ComputersStore, phone: PhoneChats) {
        // The chat's model can be replaced under a running conversation (a rotation rebuilds the screen):
        // every turn asks for the current target.
        let current: @MainActor () -> ConversationTarget = { [weak self] in self?.target ?? target }
        let capture = Dictation(), playback = ConversationSpeaker(sharesSession: true)
        dictation = capture
        speaker = playback
        adding = 0
        capture.conversing = true
        capture.previewEnabled = true
        if case .phone = target { capture.allowComputer = false }
        capture.sink = { [weak self] words in
            guard let self, !asking else { return }
            voice.heard(formatSpokenPunctuation(words.text))
        }
        capture.onIncompleteTurn = { [weak self, weak capture] partial in
            guard let self, capture === dictation else { return }
            let message = String(localized: "Part of your speech couldn’t be transcribed. Nothing sent.")
            voice.fail(partial.isEmpty ? message : message + "\n" + partial)
        }
        capture.onTalking = { [weak self] in self?.voice.talking($0) }
        capture.onPreview = { [weak self] in self?.voice.hearing($0) }
        capture.onCaptureState = { [weak self] on in if !on { self?.reopen(capture, store: store) } }
        playback.onWord = { [weak self] in self?.voice.speaking(upTo: $0) }
        voice.start(.init(open: { [weak self] in
            self?.wantsMicrophone = true
            self?.keepAwake()
            capture.pair = current().interpret(phone: phone)
            try await Self.listen(capture, store)
            self?.opened = true
        }, close: { [weak self] in
            self?.wantsMicrophone = false
            capture.discard()
            self?.restoreAutoLock()
        }, speak: { [weak self] reply in
            let language = current().interpret(phone: phone)?.language(of: reply)
            self?.speaking = language
            try await playback.speak(reply, language: language)
            self?.speaking = nil
        }, hush: { playback.stop() }), respond: { [weak self] words in
            switch Self.translation(words) {
            case .on(let pair): try await current().setInterpret(pair, phone: phone); capture.pair = pair; return nil
            case .off: try await current().setInterpret(nil, phone: phone); capture.pair = nil; return nil
            case nil: break
            }
            return try await current().respond(words, store: store, phone: phone, adding: { (self?.adding ?? 0) > 0 },
                                            asks: { if self?.asking != $0 { self?.asking = $0 } })
        }, more: { [weak self] words in
            guard Self.translation(words) == nil else { return false }
            self?.adding += 1
            defer { self?.adding -= 1 }
            return try await current().add(words)
        })
    }

    private static func listen(_ capture: Dictation, _ store: ComputersStore) async throws {
        await capture.start(store: store, holding: false)
        guard capture.recording else {
            if let error = capture.error { throw RelayError(error) }
            throw CancellationError()
        }
    }

    /// The microphone closed without being asked: a headset came or went, or speech was refused.
    private func reopen(_ capture: Dictation, store: ComputersStore) {
        guard wantsMicrophone, voice.active, capture === dictation else { return }
        Task { @MainActor [weak self] in
            // What was said before it closed still counts.
            await capture.drain()
            // The new route needs a moment, and one that closes at once must not spin.
            try? await Task.sleep(for: .milliseconds(300))
            guard let self, wantsMicrophone, voice.active, capture === dictation, !capture.recording, !capture.starting else { return }
            if capture.refused { return voice.fail(capture.error ?? "") }
            do { try await Self.listen(capture, store) } catch is CancellationError {} catch { voice.fail(error.localizedDescription) }
        }
    }

    /// The chat's screen was rebuilt (a rotation) and loaded its own model of the same chat: turns go to that one.
    func retarget(_ next: ConversationTarget) {
        guard open, let target else { return }
        switch (target, next) {
        case (.computer(let old, let a), .computer(let new, let b)) where old.sessionId == new.sessionId && a == b:
            self.target = next
        case (.phone(let a), .phone(let b)) where a == b:
            self.target = next
        default: break
        }
    }

    func pause() { voice.pause() }
    func resume() { Task { await voice.resume() } }

    /// The chat's languages changed in the bar: the microphone hears the new ones from the next words on.
    func interpret(_ pair: Interpret?) { dictation.pair = pair }

    /// Stopped by the phone, not the person: the bar stays, so they see it and can go on.
    func stop(_ why: String? = nil) {
        guard active else { return }
        halt()
        if let why { failure = why }
    }

    func end() {
        halt()
        open = false
        failure = nil
    }

    private func halt() {
        generation += 1
        preparation?.cancel()
        preparation = nil
        preparing = false
        asking = false
        voice.stop()
        restoreAutoLock()
    }

    private func keepAwake() {
        if idleTimerBefore == nil { idleTimerBefore = UIApplication.shared.isIdleTimerDisabled }
        UIApplication.shared.isIdleTimerDisabled = true
    }

    private func restoreAutoLock() {
        if let idleTimerBefore { UIApplication.shared.isIdleTimerDisabled = idleTimerBefore }
        idleTimerBefore = nil
    }

    enum Translation: Equatable { case on(Interpret), off }

    /// "Translate Japanese to English" or "stop translating", said on its own in a conversation, with or without "Nekko".
    static func translation(_ words: String, language: String? = Locale.current.language.languageCode?.identifier) -> Translation? {
        for said in [words, "Nekko, \(words)"] {
            switch parseVoiceIntent(said) {
            case .translate(let from, let to):
                if let pair = Interpret(from ?? language ?? "en", to) { return .on(pair) }
            case .stopTranslating: return .off
            default: break
            }
        }
        return nil
    }

    #if DEBUG
    /// Fixtures: the real bar over a scripted, silent conversation. `interrupt` is said over the first reply.
    func script(_ target: ConversationTarget, turns: [(heard: String, reply: String)], phone: PhoneChats,
                interrupt: String? = nil, pace: Double = 4) {
        self.target = target
        open = true
        opened = true
        var turn = 0
        var speech: CheckedContinuation<Void, Never>?
        func say(_ words: String, over seconds: Double) async {
            let all = words.split(separator: " ")
            for n in all.indices.map({ $0 + 1 }) {
                scripted = all.prefix(n).joined(separator: " ")
                voice.hearing(scripted ?? "")
                try? await Task.sleep(for: .seconds(seconds / Double(all.count)))
            }
            scripted = ""
            voice.heard(words)
        }
        func next() {
            guard turn < turns.count else { return }
            Task { try? await Task.sleep(for: .seconds(pace / 2)); await say(turns[turn].heard, over: pace / 2) }
        }
        scripted = ""
        voice.start(.init(open: { next() }, close: {}, speak: { [weak self] reply in
            self?.speaking = target.interpret(phone: phone)?.language(of: reply)
            let reading = Task { @MainActor in
                let words = reply.split(separator: " ", omittingEmptySubsequences: false)
                var end = 0
                for word in words {
                    end += word.utf16.count
                    self?.voice.speaking(upTo: end)
                    end += 1
                    try? await Task.sleep(for: .seconds(pace / Double(words.count)))
                    if Task.isCancelled { return }
                    if let interrupt, turn == 1, end > reply.utf16.count / 2 {
                        Task { await say(interrupt, over: pace) }
                        return
                    }
                }
                speech?.resume()
                speech = nil
                next()
            }
            await withCheckedContinuation { speech = $0 }
            reading.cancel()
        }, hush: { speech?.resume(); speech = nil }), respond: { _ in
            try await Task.sleep(for: .seconds(pace))
            defer { turn += 1 }
            return turn < turns.count ? turns[turn].reply : ""
        })
    }
    #endif
}
