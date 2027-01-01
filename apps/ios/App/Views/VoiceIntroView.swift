import AVKit
import SwiftUI

/// The first use of voice: the first tap or double tap of a microphone opens `VoiceFirstUseSheet`, and
/// Start talking goes on in the mode that was asked for. Settings uses one to replay the video.
@MainActor
@Observable
final class VoiceIntroGate {
    enum Mode { case dictate, talk }

    var showing = false
    private(set) var mode = Mode.dictate
    /// "Start talking" was tapped: the sheet is going away and voice starts once it has.
    private var turnedOn = false

    /// A microphone was tapped: true when the sheet took the tap, so nothing listens yet.
    func intercept(_ prefs: Prefs, for mode: Mode = .dictate) -> Bool {
        guard !prefs.voiceIntroSeen else { return false }
        self.mode = mode
        showing = true
        return true
    }

    func replay() { showing = true }

    func turnOn() { turnedOn = true }

    /// The sheet closed, by a button or by swiping it away: it was seen either way.
    /// Only Start talking starts anything.
    func closed(_ prefs: Prefs, start: (Mode) -> Void) {
        prefs.voiceIntroSeen = true
        showing = false
        guard turnedOn else { return }
        turnedOn = false
        start(mode)
    }
}

/// The first-open video, rendered from the desktop's `VoiceIntroVideo` in a light and a dark
/// cut (apps/desktop/scripts/render-voice-intro.mjs), from Settings. It plays once, no loop.
struct VoiceIntroView: View {
    /// What the video says, for VoiceOver: its captions are its text alternative.
    static let summary = "How voice works. Tap the mic once and it stays on. Talk and your words appear in the chat you are looking at; nothing is sent until you say so. Say Nekko to give a command, like erase that, send it or new chat. On iPhone, listening stops when you lock the phone; on the Lock Screen, the card's mic asks for Face ID, then sends what you say to its chat. Speech is turned into text on your own computer or phone. We never store, hear, or train on your voice, and your chats stay yours."

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @Environment(\.palette) private var palette
    @State private var player: AVPlayer?

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                if let player {
                    VideoPlayer(player: player)
                        .aspectRatio(16.0 / 9.0, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                        // The player's own controls stay reachable (VoiceOver, Switch Control, Voice Control):
                        // with Reduce Motion it waits for Play.
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("How voice works, video")
                        .accessibilityHint(Self.summary)
                        .accessibilityIdentifier("voiceIntro.video")
                } else {
                    Text(Self.summary).foregroundStyle(palette.inkSoft)
                }
                Spacer(minLength: 0)
                Button { dismiss() } label: { Text("Done").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .accessibilityIdentifier("voiceIntro.done")
            }
            .padding()
            .appBackground()
            .navigationTitle("How voice works")
            .navigationBarTitleDisplayMode(.inline)
        }
        .onAppear(perform: load)
        .onDisappear { player?.pause() }
    }

    private func load() {
        guard player == nil, let url = Bundle.main.url(forResource: "voice-intro-\(scheme == .dark ? "dark" : "light")", withExtension: "mp4") else { return }
        let p = AVPlayer(url: url)
        player = p
        // With Reduce Motion the video waits for the play button.
        if !UIAccessibility.isReduceMotionEnabled { p.play() }
    }
}
