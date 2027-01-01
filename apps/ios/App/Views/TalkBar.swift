import AVFoundation
import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit

/// Talk in place of the message box: Nekko, whose turn it is, a wave that moves with the voice, translation, Pause
/// and End. The box glows in the tone of the turn while the microphone is on. What is being said shows above it as
/// the next message, and the chat stays readable over both (voice-conversation-design-v3.html).
struct TalkBar: View {
    let talk: Talk
    /// Whose conversation this is (`VoiceSessions`): a rebuilt bar finds it going on.
    let owner: String
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @Environment(\.scenePhase) private var scene
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var problem: String?

    private var pair: Interpret? { talk.target?.interpret(phone: phone) }
    private var speaking: Bool { talk.active && !talk.paused && talk.voice.phase == .speaking }

    var body: some View {
        VStack(alignment: .trailing, spacing: 10) {
            if !talk.live.isEmpty { live }
            panel
        }
        .frame(maxWidth: .infinity)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: state)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: talk.live.isEmpty)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("talk.bar")
        // It never outlives the chat on screen: a lock, another app, a call or another computer stops it.
        .onChange(of: scene) { _, phase in if Dictation.leavesScreen(phase, starting: talk.opening) { talk.stop() } }
        .onChange(of: store.activeId) { _, _ in talk.stop() }
        .onChange(of: store.conn) { _, state in
            if case .computer = talk.target, state != .online { talk.stop(String(localized: "The computer disconnected.")) }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            if note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue { talk.stop() }
        }
        .onAppear { app.voices.attach(owner, "talk") }
        // A rotation rebuilds the bar and brings it back at once (#6077): the conversation ends only if none is on screen a moment later.
        .onDisappear { let talk = talk; app.voices.leave(owner, "talk") { talk.end() } }
    }

    /// The person's next message, as they say it.
    private var live: some View {
        Text(talk.live).font(.body).foregroundStyle(palette.ink)
            .padding(.horizontal, 14).padding(.vertical, 9)
            .background(palette.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .background(palette.paper, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .lineLimit(6).truncationMode(.head)
            .padding(.leading, 48)
            .transition(.opacity)
            .accessibilityLabel("You’re saying: \(talk.live)")
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityIdentifier("talk.live")
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                TalkFace(mood: mood).frame(width: 40, height: 34)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(state).font(.headline).foregroundStyle(talk.turn?.tone(palette) ?? palette.ink)
                            .accessibilityAddTraits(.updatesFrequently)
                            .accessibilityIdentifier("talk.state")
                        Spacer(minLength: 0)
                        // The microphone is still on in Nekko's turn: say so, and what it is for.
                        if talk.turn == .nekko, talk.error == nil {
                            Label(speaking ? "Talk to interrupt" : "Mic on", systemImage: "mic")
                                .font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
                                .accessibilityIdentifier("talk.hint")
                        }
                    }
                    if !speaking {
                        Text(line).font(.subheadline).foregroundStyle(talk.error == nil ? palette.inkSoft : palette.danger)
                            .lineLimit(talk.error == nil ? 2 : 4).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("talk.line")
                    }
                }
            }
            if speaking { caption }
            if let problem { Text(problem).font(.footnote).foregroundStyle(palette.danger) }
            if talk.active { TalkWave(turn: talk.turn, level: level).frame(height: 30) }
            HStack(spacing: 8) {
                TranslateMenu(pair: pair) { choose($0) }
                Spacer(minLength: 0)
                if !talk.active { again } else if talk.opened { pause }
                Button { talk.end() } label: {
                    Text("End").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                        .padding(.horizontal, 16).frame(minHeight: 36).background(palette.danger, in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityHint("Stops listening and speaking")
                .accessibilityIdentifier("talk.end")
            }
        }
        .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
        .frame(maxWidth: .infinity)
        .composerPanel(.solid)
        .turnGlow(talk.turn, halo: true)
    }

    /// The reply as it is read: the words said, then the ones to come. The chat above holds all of it.
    private var caption: some View {
        let now = SpokenCaption.at(talk.voice.said, of: talk.voice.reply)
        return (Text(now.said).foregroundStyle(palette.ink) + Text(now.next).foregroundStyle(palette.inkFaint))
            .font(.body).lineLimit(2, reservesSpace: true).minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(talk.voice.reply)
            .accessibilityIdentifier("talk.line")
    }

    private var mood: TalkFace.Mood {
        if !talk.active || talk.paused { return .asleep }
        if talk.turn != .nekko { return .listening }
        return speaking ? .speaking : .thinking
    }

    /// Bars follow the person's voice in their turn, and Nekko's in its own.
    private var level: Double? {
        if talk.listening { return talk.level }
        return speaking ? nil : 0
    }

    private var pause: some View {
        Button { talk.paused ? talk.resume() : talk.pause() } label: {
            Group {
                if talk.paused {
                    Text("Keep talking").font(.subheadline.weight(.semibold)).foregroundStyle(palette.onAccent)
                        .padding(.horizontal, 16).frame(minHeight: 36).background(palette.accent, in: Capsule())
                } else {
                    Image(systemName: "pause").font(.body.weight(.semibold)).foregroundStyle(palette.inkSoft).frame(width: 44)
                }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(talk.paused ? "Keep talking" : "Pause")
        .accessibilityHint(talk.paused ? "" : "Turns the microphone off")
        .accessibilityIdentifier("talk.pause")
    }

    @ViewBuilder private var again: some View {
        if AVAudioApplication.shared.recordPermission == .denied {
            pill("Open Settings") {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
        } else {
            pill("Talk again") { if let target = talk.target { talk.start(target, store: store, phone: phone) } }
                .accessibilityIdentifier("talk.again")
        }
    }

    private func pill(_ title: LocalizedStringKey, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).font(.subheadline).foregroundStyle(palette.ink).liftedChip() }.buttonStyle(.plain)
    }

    private var state: String {
        if !talk.active { return String(localized: "Stopped") }
        if talk.preparing || !talk.opened { return String(localized: "Getting ready") }
        if talk.paused { return String(localized: "Paused") }
        if talk.asking { return String(localized: "Waiting for you") }
        switch talk.voice.phase {
        case .listening where talk.transcribing: return String(localized: "Nekko is thinking")
        case .listening: return String(localized: "Your turn")
        case .waiting: return String(localized: "Nekko is thinking")
        case .speaking:
            guard let name = talk.speaking.flatMap(Interpret.localName) else { return String(localized: "Nekko is speaking") }
            return String(localized: "Speaking \(name)")
        case .ready, .stopped: return String(localized: "Stopped")
        }
    }

    private var line: String {
        if let error = talk.error { return error }
        if let fetching = PhoneSpeech.shared.downloading {
            return String(localized: "Downloading \(fetching.name) for Apple speech, \(fetching.fraction.formatted(.percent.precision(.fractionLength(0))))")
        }
        if !talk.active { return String(localized: "What was already sent goes on in the chat.") }
        if talk.paused { return String(localized: "The microphone is off.") }
        if talk.asking { return String(localized: "Tap an answer above.") }
        switch talk.voice.phase {
        case .listening where talk.transcribing: return String(localized: "Transcribing…")
        case .waiting: return String(localized: "You can add to what you asked.")
        default:
            guard let pair, let a = Interpret.localName(pair.a), let b = Interpret.localName(pair.b) else { return String(localized: "Just talk. It sends when you stop.") }
            return String(localized: "Speak \(a) or \(b)")
        }
    }

    private func choose(_ pair: Interpret?) {
        problem = nil
        Task {
            do {
                try await talk.target?.setInterpret(pair, phone: phone)
                talk.interpret(pair)
            } catch { problem = error.localizedDescription }
        }
    }
}

/// Nekko, following along: looking at you, looking about while it thinks, its mouth moving as it speaks, asleep when paused.
struct TalkFace: View {
    enum Mood { case listening, thinking, speaking, asleep }
    let mood: Mood
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.18, paused: reduceMotion || mood == .listening || mood == .asleep)) { tick in
            let beat = Int(tick.date.timeIntervalSinceReferenceDate / 0.18)
            NekkoHead(eyeShift: mood != .thinking ? 0 : reduceMotion ? 1 : beat % 14 < 7 ? -1.5 : 1.5,
                      asleep: mood == .asleep, speaking: mood == .speaking && (reduceMotion || beat % 2 == 0))
        }
    }
}

/// "Translate" picks the other language; while translating it names the two, changes either, and stops.
struct TranslateMenu: View {
    let pair: Interpret?
    let choose: (Interpret?) -> Void
    @Environment(\.palette) private var palette

    private static var own: String {
        let code = Locale.current.language.languageCode?.identifier ?? "en"
        return Interpret.name(code) == nil ? "en" : code
    }

    var body: some View {
        Menu {
            if let pair {
                Menu("First language") { languages(except: pair.b, chosen: pair.a) { choose(Interpret($0, pair.b)) } }
                Menu("Second language") { languages(except: pair.a, chosen: pair.b) { choose(Interpret(pair.a, $0)) } }
                Button("Stop translating", systemImage: "xmark") { choose(nil) }
            } else {
                Section("Between \(Interpret.localName(Self.own) ?? Self.own) and") {
                    languages(except: Self.own, chosen: nil) { choose(Interpret(Self.own, $0)) }
                }
            }
        } label: {
            Text(pair?.label ?? String(localized: "Translate")).font(.subheadline).lineLimit(1)
                .foregroundStyle(pair == nil ? palette.ink : palette.accent)
                .liftedChip(open: pair != nil)
        }
        .accessibilityLabel(pair.map { Text("Translating \($0.label)") } ?? Text("Translate"))
        .accessibilityIdentifier("talk.translate")
    }

    private func languages(except: String, chosen: String?, pick: @escaping (String) -> Void) -> some View {
        ForEach(Interpret.languages.map(\.code).filter { $0 != except }, id: \.self) { code in
            Button { pick(code) } label: {
                if code == chosen { Label(Interpret.localName(code) ?? code, systemImage: "checkmark") } else { Text(Interpret.localName(code) ?? code) }
            }
        }
    }
}

/// Over the message box while the chat translates, talking or not: typed messages are translated too.
struct TranslatingChip: View {
    let pair: Interpret
    let stop: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: stop) {
            Text("\(pair.label) · Stop").font(.subheadline).lineLimit(1).foregroundStyle(palette.accent).liftedChip(open: true)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Translating \(pair.label)").accessibilityHint("Stops translating")
        .accessibilityIdentifier("composer.translating")
    }
}

extension Interpret {
    static func localName(_ code: String) -> String? { Locale.current.localizedString(forLanguageCode: code) }
}

/// The voice across the bar. `level` is how loud the person is; nil is Nekko speaking, whose bars only sway.
/// Dots when nobody speaks.
private struct TalkWave: View {
    let turn: VoiceTurn?
    let level: Double?
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        let tone = turn?.tone(palette) ?? palette.inkFaint
        let height = level ?? 0.7
        let still = reduceMotion || height == 0 || ProcessInfo.processInfo.isLowPowerModeEnabled
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: still)) { tick in
            let t = tick.date.timeIntervalSinceReferenceDate
            Canvas { context, size in
                let count = max(1, Int(size.width / 9))
                let step = size.width / Double(count)
                for i in 0..<count {
                    let x = Double(i)
                    let arch = sin(.pi * (x + 0.5) / Double(count))
                    let sway = reduceMotion ? 0.7 : 0.35 + 0.65 * abs(sin(x * 1.7 + t * 5) * cos(x * 0.6 - t * 3))
                    let h = 4 + (size.height - 4) * arch * sway * height
                    let bar = CGRect(x: (x + 0.5) * step - 2, y: (size.height - h) / 2, width: 4, height: h)
                    context.fill(Path(roundedRect: bar, cornerRadius: 2), with: .color(height == 0 ? tone.opacity(0.5) : tone))
                }
            }
        }
        .accessibilityHidden(true)
    }
}
