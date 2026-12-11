import NekkoKit
import SwiftUI

/// The card over Library while a share link opens (#4729), as on the desktop (#4720, `SharedFileLoader.tsx`):
/// "Opening “<name>”", *Shared with you · from Nekko Cloud*, a bar that fills and three steps, each ticked as it
/// finishes. A problem stays on the card with one way forward.
struct SharedFileCard: View {
    let opening: SharedWithYou.Opening
    /// Close the card.
    var close: () -> Void
    /// Open the app's Nekko Cloud sign-in.
    var signIn: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.reduceMotion) private var reduceMotion
    @AccessibilityFocusState private var focused: Bool

    var body: some View {
        ZStack {
            palette.paper.opacity(0.72).ignoresSafeArea().accessibilityHidden(true)
            Group {
                if let problem = opening.problem { problemCard(problem) } else { loading }
            }
            .padding(20)
            .frame(maxWidth: 360, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .shadow(color: .black.opacity(0.12), radius: 24, y: 8)
            .padding(20)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("library.shared.card")
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: opening)
        .onChange(of: opening.problem, initial: true) { _, p in if p != nil { focused = true } }
    }

    // MARK: Opening

    private static let steps: [(SharedStage, LocalizedStringKey, LocalizedStringKey)] = [
        (.download, "Downloading from Nekko Cloud", "Downloaded"),
        (.unlock, "Unlocking on this iPhone", "Unlocked"),
        (.open, "Opening in Library", "Opening in Library"),
    ]

    private var fill: Double {
        switch opening.stage {
        case .download: return 0.3
        case .unlock: return 0.7
        case .open: return 1
        }
    }

    private var title: String {
        if let name = opening.name { return String(localized: "Opening “\(name)”") }
        return String(localized: "Opening a shared file")
    }

    private var loading: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(palette.ink).lineLimit(2)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("library.shared.title")
                Text("Shared with you · from Nekko Cloud").font(.subheadline).foregroundStyle(palette.inkSoft)
            }
            ProgressView(value: fill).tint(palette.accent)
                .accessibilityLabel("Opening the shared file")
                .accessibilityValue("\(Int(fill * 100)) percent")
            VStack(alignment: .leading, spacing: 12) {
                let at = SharedStage.allCases.firstIndex(of: opening.stage) ?? 0
                ForEach(Array(Self.steps.enumerated()), id: \.offset) { i, step in
                    let state: StepState = i < at ? .done : i == at ? .on : .next
                    HStack(spacing: 12) {
                        mark(state).frame(width: 20, height: 20)
                        Text(state == .done ? step.2 : step.1).font(.body)
                            .foregroundStyle(state == .next ? palette.inkFaint : palette.ink)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("library.shared.step.\(step.0.rawValue)")
                    .accessibilityValue(state == .done ? Text("Done") : state == .on ? Text("In progress") : Text(""))
                }
            }
        }
    }

    private enum StepState { case done, on, next }

    @ViewBuilder private func mark(_ state: StepState) -> some View {
        switch state {
        case .done:
            Image(systemName: "checkmark.circle.fill").font(.body).foregroundStyle(palette.accent)
                .transition(.scale.combined(with: .opacity))
        case .on: ProgressView().controlSize(.small).tint(palette.accent)
        case .next: Image(systemName: "circle").font(.body).foregroundStyle(palette.inkFaint)
        }
    }

    // MARK: A problem

    private func words(_ problem: SharedProblem) -> (LocalizedStringKey, String) {
        switch problem {
        case .signIn:
            return ("Sign in to open this file",
                    String(localized: "Only certain people can open this one. Sign in as someone it was shared with, or view it on the web."))
        case .denied:
            return ("This account can’t open the file",
                    String(localized: "Ask the person who sent it to add you, or sign in as the address it was shared with."))
        case .gone:
            return ("This file is no longer shared", String(localized: "Ask the person who sent it to share it again."))
        case .damaged:
            return ("This file can’t be opened",
                    String(localized: "The link doesn’t match the file. Ask the person who sent it for a new link."))
        case .unavailable:
            return ("Couldn’t open the shared file", opening.detail ?? String(localized: "Check the connection and try again."))
        }
    }

    private func problemCard(_ problem: SharedProblem) -> some View {
        let (heading, text) = words(problem)
        return VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 8) {
                Text(heading).font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused)
                    .accessibilityIdentifier("library.shared.problem")
                Text(text).font(.body).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 8) {
                if problem == .signIn {
                    Button { signIn() } label: { Text("Sign in").frame(maxWidth: .infinity, minHeight: 44) }
                        .buttonStyle(.borderedProminent).tint(palette.accent)
                        .accessibilityIdentifier("library.shared.signin")
                }
                if problem.offersWeb {
                    Button {
                        openURL(opening.link.web)
                        close()
                    } label: { Text("View on the web").frame(maxWidth: .infinity, minHeight: 44) }
                        .buttonStyle(.bordered).tint(palette.accent)
                        .accessibilityIdentifier("library.shared.web")
                }
                Button { close() } label: { Text("Close").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(.borderless).tint(palette.inkSoft)
                    .accessibilityIdentifier("library.shared.close")
            }
        }
    }
}
