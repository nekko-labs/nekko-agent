import NekkoProtocol
import SwiftUI

/// Customize > Working steps: the three choices over two sample chats, one about code and one not.
/// The chats stay mid-reply, so both what is done and what is happening now show. Real chats fold
/// by the same rule (`WorkingSteps.folded`).
struct WorkingStepsExample: View {
    @Binding var choice: WorkingSteps
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var done = Self.last
    @State private var played = false
    @State private var playing: Task<Void, Never>?

    private static let last = 4

    private struct Step { let symbol: String; let text: String; var code: String?; let now: String }
    private struct Chat { let title: String; let ask: String; let coding: Bool; let steps: [Step] }

    private static var chats: [Chat] {
        [
            Chat(title: String(localized: "A coding request"), ask: String(localized: "Sign-in drops people on the home page. Fix it."), coding: true, steps: [
                Step(symbol: "magnifyingglass", text: String(localized: "Searched \("redirect")"), code: "redirect", now: String(localized: "Searching the code")),
                Step(symbol: "doc.text", text: String(localized: "Read \("auth/callback.ts")"), code: "auth/callback.ts", now: String(localized: "Reading the sign-in code")),
                Step(symbol: "pencil", text: String(localized: "Edited \("auth/session.ts")"), code: "auth/session.ts", now: String(localized: "Editing the sign-in code")),
                Step(symbol: "terminal", text: String(localized: "Running \("npm test")"), code: "npm test", now: String(localized: "Running the tests")),
            ]),
            Chat(title: String(localized: "Any other chat"), ask: String(localized: "Where should we go for a quiet weekend by the sea?"), coding: false, steps: [
                Step(symbol: "magnifyingglass", text: String(localized: "Searched for quiet seaside towns"), now: String(localized: "Searching the web")),
                Step(symbol: "globe", text: String(localized: "Read 3 travel guides"), now: String(localized: "Reading travel guides")),
                Step(symbol: "magnifyingglass", text: String(localized: "Searched for small hotels"), now: String(localized: "Looking for small hotels")),
                Step(symbol: "globe", text: String(localized: "Checking weekend trains"), now: String(localized: "Checking weekend trains")),
            ]),
        ]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Picker("Working steps", selection: $choice) {
                ForEach(WorkingSteps.allCases, id: \.self) { Text(SimpleModeSettingsView.label($0)).tag($0) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("customize.workingSteps")
            // The longest of the three keeps the chats from moving as the choice changes.
            ZStack(alignment: .topLeading) {
                ForEach(WorkingSteps.allCases, id: \.self) { s in
                    Text(SimpleModeSettingsView.detail(s)).opacity(s == choice ? 1 : 0).accessibilityHidden(s != choice)
                }
            }
            .font(.footnote).foregroundStyle(palette.inkFaint)
            .animation(.easeOut(duration: 0.2), value: choice)
            .padding(.top, 10).padding(.bottom, 12)
            VStack(alignment: .leading, spacing: 20) {
                ForEach(Self.chats, id: \.title) { chat($0) }
            }
            .accessibilityHidden(true)
            .background { GeometryReader { g in
                // Once, when it is scrolled to: it sits at the foot of the page.
                let seen = g.frame(in: .global).minY < UIScreen.main.bounds.height * 0.6
                Color.clear.onChange(of: seen, initial: true) { _, now in
                    if now, !played { played = true; play() }
                }
            } }
            HStack {
                Text("A sample, not your chats.").foregroundStyle(palette.inkFaint)
                Spacer()
                Button("Play again", action: play).foregroundStyle(palette.accent).frame(minHeight: 44)
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("customize.workingSteps.play")
            }
            .font(.footnote).padding(.top, 8)
        }
        .onDisappear { playing?.cancel(); done = Self.last }
    }

    private func play() {
        playing?.cancel()
        guard !reduceMotion else { done = Self.last; return }
        done = 1
        playing = Task {
            for n in 2...Self.last {
                try? await Task.sleep(for: .milliseconds(1300))
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.26)) { done = n }
            }
        }
    }

    private func chat(_ chat: Chat) -> some View {
        let open = !choice.folded(coding: chat.coding)
        return VStack(alignment: .leading, spacing: 8) {
            Text(chat.title).font(.footnote.weight(.semibold)).foregroundStyle(palette.inkSoft)
            VStack(alignment: .leading, spacing: 10) {
                SampleAsk(text: chat.ask, small: true)
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 0 : -90))
                        ZStack(alignment: .leading) {
                            ForEach(chat.steps.indices, id: \.self) { i in Text(chat.steps[i].now).opacity(i == done - 1 ? 1 : 0) }
                        }
                        .fontWeight(.medium)
                    }
                    .foregroundStyle(palette.inkSoft)
                    if open {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(chat.steps.indices, id: \.self) { i in
                                if i < done { row(chat.steps[i], live: i == done - 1).transition(.opacity) }
                            }
                        }
                        .padding(.leading, 14)
                        .overlay(alignment: .leading) { Rectangle().fill(palette.line).frame(width: 1) }
                        .padding(.leading, 6).padding(.top, 6)
                        .transition(.opacity)
                    }
                }
                HStack(spacing: 8) {
                    WorkingDots(still: reduceMotion)
                    Text("Working")
                }
                .font(.footnote.weight(.medium)).foregroundStyle(palette.accent)
            }
            .font(.subheadline)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 20))
            .clipped()
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.26), value: open)
    }

    private func row(_ step: Step, live: Bool) -> some View {
        var text = AttributedString(step.text)
        if let code = step.code, let at = text.range(of: code) { text[at].font = .footnote.monospaced() }
        return HStack(spacing: 8) {
            Image(systemName: step.symbol).font(.caption).frame(width: 16)
            Text(text).lineLimit(1)
        }
        .foregroundStyle(live ? palette.accent : palette.inkSoft)
        .frame(minHeight: 28)
    }
}

/// Three dots, lighting in turn.
private struct WorkingDots: View {
    let still: Bool
    var body: some View {
        TimelineView(.animation(minimumInterval: 0.2, paused: still)) { t in
            let at = still ? -1 : Int(t.date.timeIntervalSinceReferenceDate / 0.2) % 6
            HStack(spacing: 3) {
                ForEach(0..<3, id: \.self) { Circle().frame(width: 4, height: 4).opacity(still || at == $0 ? 1 : 0.3) }
            }
        }
    }
}
