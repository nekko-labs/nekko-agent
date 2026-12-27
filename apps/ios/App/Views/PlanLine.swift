import NekkoKit
import NekkoProtocol
import SwiftUI

/// The agent's plan, the last item of the transcript (`phone-plan-in-chat-design-v2.html`).
/// Folded it is one row: the word "Plan", one short line per step (green when
/// done, the track colour otherwise) and a faint chevron. What is happening now is the
/// activity row's to say, so the row has no current step, no count and no accent.
/// A tap unfolds the whole list beneath it: a check for done, a ring for the rest.
struct PlanLine: View {
    let chat: ChatModel
    /// Called as the list opens or folds, so the chat can keep its end in view.
    var didChange: () -> Void = {}
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    /// The reader's choice; until they tap, the `planDisplay` pref decides.
    @State private var openOverride: Bool?
    private var open: Bool { openOverride ?? (prefs.planDisplay == .full) }

    /// The plan this chat shows (`sheetPlan`): empty when there is none, and then no row.
    @MainActor static func plan(_ chat: ChatModel, _ store: ComputersStore) -> [PlanStep] {
        let claudeCode = store.providers.first { $0.id == chat.session?.providerId }?.kind == AgentPlan.claudeCodeKind
        return AgentPlan.sheet(chat.session, claudeCode: claudeCode) ?? []
    }

    var body: some View {
        let plan = Self.plan(chat, store)
        if prefs.planDisplay != .hidden, !plan.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                row(plan)
                if open {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(plan) { step in line(step) }
                    }
                    .padding(.top, -4)
                    .transition(.opacity)
                }
            }
            .clipped()
            .onChange(of: prefs.planDisplay) { _, _ in openOverride = nil }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat.plan")
        }
    }

    private func row(_ plan: [PlanStep]) -> some View {
        let done = AgentPlan.finished(plan)
        return Button { toggle() } label: {
            HStack(spacing: 12) {
                Text("Plan").font(.subheadline).foregroundStyle(palette.inkSoft)
                HStack(spacing: 4) {
                    ForEach(plan) { step in
                        Capsule().fill(step.squeezed ? palette.success : palette.line)
                            .frame(minWidth: 6, maxWidth: .infinity, minHeight: 3, maxHeight: 3)
                    }
                }
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(plan.count == 1 ? Text("Plan, \(done) of 1 step done") : Text("Plan, \(done) of \(plan.count) steps done"))
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityHint(open ? "Folds the plan" : "Shows every step")
        .accessibilityIdentifier("chat.planRow")
    }

    private func line(_ step: PlanStep) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: step.status == .done ? "checkmark" : "circle")
                .font(.system(size: step.status == .done ? 12 : 10, weight: .semibold))
                .foregroundStyle(step.status == .done ? palette.success : palette.inkFaint)
                .frame(width: 16)
                .accessibilityHidden(true)
            Text(step.title).font(.subheadline)
                .strikethrough(step.status == .skipped)
                .foregroundStyle(step.squeezed ? palette.inkSoft : palette.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(step.title), \(Self.status(step))"))
        .accessibilityIdentifier("chat.planStep.\(step.id)")
    }

    private static func status(_ step: PlanStep) -> String {
        switch step.status {
        case .done: String(localized: "done")
        case .skipped: String(localized: "skipped")
        case .active, .pending: String(localized: "not done")
        }
    }

    private func toggle() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { openOverride = !open }
        didChange()
        // Once more when the animation has run, so a reader at the end stays there.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(220))
            didChange()
        }
    }
}
