import NekkoProtocol
import SwiftUI

/// Settings → Live Activities: how much the card shows, under the real card
/// (`LiveCardView`, the widget's own view) built the way a push builds it at the
/// chosen level (`buildCard`), so the preview cannot drift from what is sent.
/// Minimal says how many; Standard adds the chat's name and step; Detailed its latest line.
struct LiveActivitySettingsView: View {
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette

    var body: some View {
        @Bindable var prefs = prefs
        Form {
            Section {
                LockScreenPreview(level: prefs.liveActivityLevel)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            .animation(.easeInOut(duration: 0.2), value: prefs.liveActivityLevel)
            Section {
                Picker("Live Activities", selection: $prefs.liveActivityLevel) {
                    ForEach(LiveLevel.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                .accessibilityIdentifier("liveActivities.level")
            } footer: {
                if let footer {
                    Text(footer).foregroundStyle(palette.inkSoft)
                }
            }
        }
        .appBackground()
        .navigationTitle("Live Activities")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var footer: LocalizedStringKey? {
        switch prefs.liveActivityLevel {
        case .none:
            return "No card on the Lock Screen or in the Dynamic Island."
        case .minimal:
            return "How many chats need you, work or finished. No chat text is sent, and you answer in the app."
        case .standard:
            return "Also the chat’s name and what it is doing, which pass through the relay and Apple’s push service. Commands never do: Review reads one from your computer, encrypted, after you unlock."
        case .detailed:
            return "Also the chat’s latest reply. Names, steps and replies pass through the relay and Apple’s push service. Commands never do: Review reads one from your computer, encrypted, after you unlock."
        }
    }
}

extension LiveLevel {
    var label: String {
        switch self {
        case .none: return String(localized: "None")
        case .minimal: return String(localized: "Minimal")
        case .standard: return String(localized: "Standard")
        case .detailed: return String(localized: "Detailed")
        }
    }
}

/// A dark Lock Screen with the card on it (none at None).
private struct LockScreenPreview: View {
    let level: LiveLevel

    var body: some View {
        VStack(spacing: 14) {
            Text("9:41")
                .font(.system(size: 54, weight: .semibold, design: .rounded))
                .foregroundStyle(.white.opacity(0.9))
                .accessibilityHidden(true)
            if let card = LiveCardState.sampleCard(level: level) {
                LiveCardView(state: card, level: level, interactive: false, computerName: "Mac")
                    .padding(14)
                    .background(LiveCardView.wash, in: RoundedRectangle(cornerRadius: 22))
                    .background(LiveCardView.background.opacity(0.92), in: RoundedRectangle(cornerRadius: 22))
                    .transition(.opacity)
            } else {
                Text("Nothing on the Lock Screen")
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.6))
                    .transition(.opacity)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 300, alignment: .top)
        .background(LinearGradient(colors: [Color(red: 0.10, green: 0.12, blue: 0.22), Color(red: 0.03, green: 0.03, blue: 0.06)],
                                   startPoint: .top, endPoint: .bottom),
                    in: RoundedRectangle(cornerRadius: 28))
        .animation(.easeInOut(duration: 0.2), value: level)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Preview of the Lock Screen")
    }
}

extension LiveCardState {
    /// The Settings preview and the debug sample: one chat waiting on an approval, one working,
    /// one watching and one done.
    static let sample = sampleCard(level: .detailed)!

    /// The sample as a push builds it at `level` (nil at None), so Minimal has no
    /// chat text and Standard has no reply lines.
    static func sampleCard(level: LiveLevel) -> LiveCardState? {
        buildCard(chats: sampleChats, previous: nil, pinnedFocus: nil, level: level, now: Date())
    }

    private static var sampleChats: [LiveChat] { [
        LiveChat(id: "billing", short: "Billing", state: .needsYou, step: "Run", reply: "Want me to run the tests first?",
                 closeWord: "Nice", finishedAt: nil, callId: "sample", severity: "low", startedAt: Date().addingTimeInterval(-754),
                 title: "Billing page redesign"),
        LiveChat(id: "login", short: "Login", state: .working, step: "Fixing merge conflicts", reply: "Got it. Working on it now.",
                 closeWord: "Cool", finishedAt: nil, callId: nil, severity: nil, startedAt: Date().addingTimeInterval(-312),
                 title: "Fix the login redirect"),
        LiveChat(id: "ios", short: "iOS LA", state: .watching, step: "Watching PR #1211…", reply: "PR is up.",
                 closeWord: "Perfect", finishedAt: nil, callId: nil, severity: nil),
        LiveChat(id: "docs", short: "Docs", state: .done, step: "Finished", reply: "Docs page added.",
                 closeWord: "Looks good", finishedAt: Date(), callId: nil, severity: nil),
    ] }
}
