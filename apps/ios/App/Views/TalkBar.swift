import AVFoundation
import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit

/// Talk in place of the message box: whose turn it is, one line of what is said, translation, and End.
/// The chat stays readable above it.
struct TalkBar: View {
    let talk: Talk
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @Environment(\.scenePhase) private var scene
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var problem: String?

    private var pair: Interpret? { talk.target?.interpret(phone: phone) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                if talk.active { SoundBars(tint: turn, height: talk.listening ? 1 : talk.voice.phase == .speaking ? 0.8 : 0) }
                Text(state).font(.headline).foregroundStyle(talk.active ? turn : palette.ink)
                    .accessibilityAddTraits(.updatesFrequently)
                    .accessibilityIdentifier("talk.state")
            }
            .frame(minHeight: 24)
            Text(line).font(.body).foregroundStyle(talk.error == nil ? palette.inkSoft : palette.danger)
                .lineLimit(talk.error == nil ? 2 : 4).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("talk.line")
            if let problem { Text(problem).font(.footnote).foregroundStyle(palette.danger) }
            HStack(spacing: 8) {
                TranslateMenu(pair: pair) { choose($0) }
                Spacer(minLength: 0)
                if !talk.active { again }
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
        .listeningGlow(talk.listening)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: state)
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
        .onDisappear { talk.end() }
    }

    /// The person's turn, or Nekko's.
    private var turn: Color { talk.listening || !talk.opened ? palette.accent : palette.info }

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
        if talk.preparing { return String(localized: "Getting ready") }
        switch talk.voice.phase {
        case .listening where talk.transcribing: return String(localized: "Thinking")
        case .listening where !talk.opened: return String(localized: "Getting ready")
        case .listening: return pair == nil ? String(localized: "Listening") : String(localized: "Listening for either language")
        case .waiting: return String(localized: "Thinking")
        case .speaking:
            guard let name = talk.speaking.flatMap(Interpret.localName) else { return String(localized: "Speaking") }
            return String(localized: "Speaking \(name)")
        case .ready, .stopped: return String(localized: "Stopped")
        }
    }

    private var line: String {
        if let error = talk.error { return error }
        if let fetching = PhoneSpeech.shared.downloading {
            return String(localized: "Downloading \(fetching.name) for Apple speech, \(fetching.fraction.formatted(.percent.precision(.fractionLength(0))))")
        }
        switch talk.voice.phase {
        case .listening where talk.transcribing: return String(localized: "Transcribing…")
        case .waiting: return "“\(talk.voice.heard)”"
        case .speaking: return talk.voice.reply
        case .stopped where !talk.preparing: return String(localized: "What was already sent goes on in the chat.")
        default:
            guard let pair, let a = Interpret.localName(pair.a), let b = Interpret.localName(pair.b) else { return String(localized: "Ask or tell the agent anything") }
            return String(localized: "Speak \(a) or \(b)")
        }
    }

    private func choose(_ pair: Interpret?) {
        problem = nil
        Task {
            do { try await talk.target?.setInterpret(pair, phone: phone) } catch { problem = error.localizedDescription }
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

/// A small voice: bars that move while someone speaks or may.
private struct SoundBars: View {
    let tint: Color
    /// 0 while nobody speaks: a row of dots.
    let height: Double
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 20, paused: reduceMotion || height == 0 || ProcessInfo.processInfo.isLowPowerModeEnabled)) { tick in
            let t = tick.date.timeIntervalSinceReferenceDate
            Canvas { context, size in
                for i in 0..<9 {
                    let sway = reduceMotion ? 1 : 0.6 + 0.4 * sin(t * 6 + Double(i) * 1.7)
                    let h = 4 + abs(sin(Double(i) + 0.6)) * (size.height - 4) * sway * height
                    let bar = CGRect(x: Double(i) * 5, y: (size.height - h) / 2, width: 3, height: h)
                    context.fill(Path(roundedRect: bar, cornerRadius: 1.5), with: .color(tint))
                }
            }
        }
        .frame(width: 43, height: 20)
        .accessibilityHidden(true)
    }
}
