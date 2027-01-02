import AVFoundation
import NekkoKit
import NekkoProtocol
import SwiftUI

extension Dictation {
    func startComposerListening(store: ComputersStore) async {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestLiveDictation") {
            listenWithoutMicrophone()
            let said = UserDefaults.standard.string(forKey: "uiTestVoiceSay")
            previewForTesting(said ?? "Plan a")
            if said != nil { return }
            guard (try? await Task.sleep(for: .seconds(4))) != nil, recording else { return }
            previewForTesting("Plan a weekend trip")
            return
        }
        #endif
        await startListening(store: store)
    }

    func stopComposerListening() {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestLiveDictation"), recording {
            let words = preview
            transcribe = { _ in words }
            enqueue([0])
        }
        #endif
        stopListening()
    }

    var blocksComposerSend: Bool { starting || recording || transcribing }
    /// Words are being said or written down: Send ends the dictation, waits for them and sends.
    var endsWithSend: Bool { !starting && (recording || transcribing) }

    /// A departed composer normally discards its capture. A waiting Send can instead park its tail.
    func endComposerHandover(parkTail: ((String) -> Void)?) {
        park = parkTail
        if parkTail == nil { discard() }
        releaseSink()
    }
}

/// The same mic in both New Chat layouts and the phone-only chat. Finals go
/// straight into the draft, not through the voice command runner or the preview.
struct ComposerDictationMic: View {
    let dictation: Dictation
    @Binding var draft: String
    let allowComputer: Bool
    /// Whose listening this is (`VoiceSessions`), so a rebuilt mic finds it going on.
    let owner: String
    var enabled = true
    var parkOnLeave: () -> ((String) -> Void)? = { nil }
    let showTalk: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var intro = VoiceIntroGate()
    @State private var lastTap: Date?
    @State private var capture: Task<Void, Never>?
    @State private var visible = false
    /// The tap was taken and listening is about to start (it waits out the double tap first): shown at once, so
    /// the button never looks dead (#6077).
    @State private var armed = false

    private var canStop: Bool { dictation.recording || dictation.starting || armed }

    var body: some View {
        @Bindable var intro = intro
        Button(action: tapped) {
            Group {
                if canStop {
                    Image(systemName: "stop.circle.fill").font(.title2).foregroundStyle(palette.danger)
                } else if dictation.transcribing {
                    ProgressView().controlSize(.small)
                } else {
                    ComposerGlyph(name: "mic").foregroundStyle(palette.inkSoft)
                }
            }
            .frame(width: 44, height: 44).contentShape(Rectangle())
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: canStop)
        }
        .buttonStyle(.plain)
        .disabled(!enabled || (!canStop && dictation.transcribing))
        .accessibilityLabel(canStop ? "Stop dictation" : dictation.transcribing ? "Transcribing" : "Dictate")
        .accessibilityHint(canStop || dictation.transcribing ? "" : "Double-tap the mic quickly to talk instead.")
        .accessibilityIdentifier(canStop ? "composer.stopDictation" : "composer.voiceConversation")
        // VoiceOver's activation double tap is a single press, so give Talk its own action.
        .accessibilityAction(named: "Talk") { if enabled { openTalk() } }
        .sheet(isPresented: $intro.showing, onDismiss: {
            intro.closed(prefs) { if $0 == .talk { talk() } else { start() } }
        }) { VoiceFirstUseSheet(allowComputer: allowComputer, onStart: intro.turnOn) }
        .onAppear { appeared() }
        .onDisappear { disappeared() }
        .onChange(of: enabled) { _, on in
            if on {
                if dictation.transcribing, dictation.park != nil { installSink() }
            } else if !app.voices.isHandingOver(owner) {
                if let parkTail = parkOnLeave() {
                    // The compact New Chat can close before its dismissal animation unmounts the mic.
                    cancelTask()
                    dictation.endComposerHandover(parkTail: parkTail)
                } else { cancelCapture() }
            }
        }
        .onChange(of: allowComputer) { _, _ in cancelCapture() }
        .onChange(of: store.activeId) { _, _ in cancelCapture() }
        .onChange(of: phase) { _, next in
            guard Dictation.leavesScreen(next, starting: dictation.starting) else { return }
            cancelTask()
            dictation.abort()
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            // Once recording, Dictation itself handles interruptions and finishes captured words.
            if !dictation.recording,
               note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                cancelTask()
                dictation.stopListening()
            }
        }
    }

    /// On screen again after the layout changed (a rotation rebuilds the composer): listening that was going on
    /// goes on, and its words land in this box (#6077).
    private func appeared() {
        visible = true
        app.voices.attach(owner, "mic")
        guard dictation.recording || dictation.starting || dictation.transcribing else { return }
        // After the screen's own onAppear: it restores the saved draft, which these words go after.
        Task { @MainActor in if visible && enabled { installSink() } }
    }

    /// The screen is going away: it may be a rebuild, so listening ends after a short grace, not now.
    private func disappeared() {
        visible = false
        let dictation = dictation
        let parkTail = parkOnLeave()
        app.voices.leave(owner, "mic", now: { dictation.detachSink() }) {
            dictation.endComposerHandover(parkTail: parkTail)
        }
    }

    private func installSink() {
        let draft = $draft
        dictation.park = nil
        dictation.attach { words in
            draft.wrappedValue = addSpoken(words.text, to: draft.wrappedValue).draft
        }
    }

    private func tapped() {
        guard enabled, phase == .active else { return }
        // The tap itself proves the button is on screen: do not depend on an appear that may have been missed.
        visible = true
        if !voiceOver, MicTaps.isSecond(lastTap) { openTalk(); return }
        if canStop { stop(); return }
        guard !dictation.transcribing, !intro.showing else { return }
        lastTap = .now
        Haptics.tap()
        if voiceOver {
            beginOrShowIntro()
        } else {
            armed = true
            // Do not let either the intro or an iOS permission prompt steal the second tap.
            capture = Task {
                guard (try? await Task.sleep(for: .seconds(MicTaps.window))) != nil, !Task.isCancelled else { return }
                beginOrShowIntro()
            }
        }
    }

    private func beginOrShowIntro() {
        guard visible, enabled, phase == .active else { armed = false; return }
        if intro.intercept(prefs) { lastTap = nil; armed = false } else { start() }
    }

    private func start() {
        guard visible, enabled, phase == .active, !dictation.blocksComposerSend else { armed = false; return }
        dictation.previewEnabled = true
        dictation.allowComputer = allowComputer
        installSink()
        capture = Task {
            defer { armed = false }
            guard !Task.isCancelled else { return }
            await dictation.startComposerListening(store: store)
        }
    }

    private func stop() {
        cancelTask()
        dictation.stopComposerListening()
    }

    private func openTalk() {
        cancelCapture()
        if !intro.intercept(prefs, for: .talk) { talk() }
    }

    private func talk() {
        guard visible, enabled else { return }
        cancelCapture()
        showTalk()
    }

    private func cancelTask() {
        capture?.cancel()
        capture = nil
        lastTap = nil
        armed = false
    }

    private func cancelCapture() {
        cancelTask()
        dictation.discard()
        dictation.sink = nil
    }
}

struct ComposerDictationStatus: View {
    let dictation: Dictation
    @Environment(\.palette) private var palette

    var body: some View {
        if dictation.recording {
            VoiceTurnLine(turn: .you, detail: dictation.status, phrases: VoicePhrases.draftOnly)
                .accessibilityIdentifier("composer.dictationStatus")
        } else if dictation.starting {
            status("Starting dictation…", color: palette.inkSoft)
        } else if dictation.transcribing {
            status(dictation.status, color: palette.inkSoft)
        } else if let error = dictation.error {
            status(error, color: palette.danger)
        } else if let notice = dictation.notice {
            status(notice, color: palette.inkSoft)
        }
    }

    private func status(_ text: String, color: Color) -> some View {
        Text(text).font(.caption).foregroundStyle(color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("composer.dictationStatus")
    }
}
