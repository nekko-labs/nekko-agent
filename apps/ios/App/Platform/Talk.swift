import AVFoundation
import NekkoKit
import NekkoProtocol
import Observation
import SwiftUI

/// Talk: one chat's spoken conversation, in its message box (`TalkBar`). It listens, sends what it heard,
/// reads the reply aloud and listens again, until End, a failure, or the phone leaving the chat.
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

    var active: Bool { voice.active || preparing }
    /// The microphone closed and its words are still being written down.
    private(set) var transcribing = false
    /// The microphone opened once: until then a permission prompt may be up, and nothing is listening.
    private(set) var opened = false
    var listening: Bool { voice.active && voice.phase == .listening && opened && !transcribing }
    /// A permission prompt may be up: the screen going inactive is not the person leaving.
    var opening: Bool { preparing || dictation.starting }
    var error: String? { failure ?? voice.error }

    @ObservationIgnored private var dictation = Dictation()
    @ObservationIgnored private var speaker = ConversationSpeaker()
    @ObservationIgnored private var preparation: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    /// Auto-Lock as it was: a phone that locks mid-conversation would end it.
    @ObservationIgnored private var idleTimerBefore: Bool?

    init(voice: VoiceConversation = VoiceConversation()) { self.voice = voice }

    func start(_ target: ConversationTarget, store: ComputersStore, phone: PhoneChats) {
        guard !active else { return }
        self.target = target
        open = true
        failure = nil
        speaking = nil
        transcribing = false
        opened = false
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
        if idleTimerBefore == nil { idleTimerBefore = UIApplication.shared.isIdleTimerDisabled }
        UIApplication.shared.isIdleTimerDisabled = true
        preparation = Task { @MainActor [weak self] in
            // A chat just made in New chat has not been read yet.
            if case .computer(let chat, _) = target, chat.session == nil { await chat.reload() }
            guard let self, !Task.isCancelled, generation == run else { return }
            preparing = false
            let capture = Dictation(), playback = ConversationSpeaker()
            dictation = capture
            speaker = playback
            if case .phone = target { capture.allowComputer = false }
            var recorded = false
            capture.onCaptureState = { [weak self] on in
                if on { self?.opened = true }
                self?.transcribing = !on && recorded
                recorded = on || recorded
            }
            voice.start(capture: { [weak self] in
                self?.speaking = nil
                self?.transcribing = false
                recorded = false
                capture.pair = target.interpret(phone: phone)
                return formatSpokenPunctuation(try await capture.captureOnce(store: store))
            }, respond: { [weak self] words in
                self?.transcribing = false
                switch Self.translation(words) {
                case .on(let pair): try await target.setInterpret(pair, phone: phone); return nil
                case .off: try await target.setInterpret(nil, phone: phone); return nil
                case nil: break
                }
                return try await target.respond(words, store: store, phone: phone)
            }, speak: { [weak self] reply in
                let language = target.interpret(phone: phone)?.language(of: reply)
                self?.speaking = language
                try await playback.speak(reply, language: language)
            }, stopAudio: { [weak self] in
                capture.discard()
                playback.stop()
                self?.restoreAutoLock()
            })
        }
    }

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
        voice.stop()
        dictation.discard()
        speaker.stop()
        restoreAutoLock()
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
    /// Fixtures: the real bar over a scripted, silent conversation.
    func script(_ target: ConversationTarget, turns: [(heard: String, reply: String)], phone: PhoneChats, pace: Double = 4) {
        self.target = target
        open = true
        opened = true
        var turn = -1
        voice.start(capture: { [weak self] in
            self?.speaking = nil
            turn += 1
            guard turn < turns.count else { try await Task.sleep(for: .seconds(600)); return "" }
            try await Task.sleep(for: .seconds(pace))
            return turns[turn].heard
        }, respond: { _ in
            try await Task.sleep(for: .seconds(pace))
            return turns[turn].reply
        }, speak: { [weak self] reply in
            self?.speaking = target.interpret(phone: phone)?.language(of: reply)
            try await Task.sleep(for: .seconds(pace))
        }, stopAudio: {})
    }
    #endif
}
