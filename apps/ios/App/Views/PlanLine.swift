import NekkoKit
import NekkoProtocol
import SwiftUI

/// The agent's plan, the last item of the transcript (`phone-plan-in-chat-design-v3.html`).
/// Folded it is one row: the word "Plan", one short line per step (green when done, the
/// track colour when still to do) and a faint chevron. While a turn runs, the step being
/// worked pulses in the accent and is named under the row; when the reply finishes well,
/// Done sits beside the lines. A tap unfolds the whole list beneath it.
struct PlanLine: View {
    let chat: ChatModel
    /// What the chat is doing, from `moment(_:)`.
    var moment: AgentPlan.Moment = .idle
    /// Called as the list opens or folds, so the chat can keep its end in view.
    var didChange: () -> Void = {}
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// The reader's choice; until they tap, the `planDisplay` pref decides.
    @State private var openOverride: Bool?
    private var open: Bool { openOverride ?? (prefs.planDisplay == .full) }

    /// The plan this chat shows (`sheetPlan`): empty when there is none, and then no row.
    @MainActor static func plan(_ chat: ChatModel, _ store: ComputersStore) -> [PlanStep] {
        let claudeCode = store.providers.first { $0.id == chat.session?.providerId }?.kind == AgentPlan.claudeCodeKind
        return AgentPlan.sheet(chat.session, claudeCode: claudeCode) ?? []
    }

    /// Whether the chat draws a plan at all.
    @MainActor static func shows(_ chat: ChatModel, _ store: ComputersStore, _ prefs: Prefs) -> Bool {
        prefs.planDisplay != .hidden && !plan(chat, store).isEmpty
    }

    /// The chat's state in the plan's terms. Out of touch with the computer, nothing claims to be moving.
    @MainActor static func moment(_ chat: ChatModel) -> AgentPlan.Moment {
        let turn = chat.turn
        return AgentPlan.moment(running: chat.wasRunning,
                                held: chat.sync != .synced || turn.approval != nil || turn.question != nil || turn.compacting,
                                ended: chat.error == nil ? AgentPlan.ending(chat.blocks, chat.turnDetails) : nil)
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
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: moment)
            // The named step comes and goes with the turn: a reader at the end stays there.
            .onChange(of: AgentPlan.named(plan, moment)?.id) { _, _ in didChange() }
            .onChange(of: prefs.planDisplay) { _, _ in openOverride = nil }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat.plan")
        }
    }

    private func row(_ plan: [PlanStep]) -> some View {
        let done = AgentPlan.finished(plan)
        // Unfolded, the list itself marks the step being worked.
        let named = open ? nil : AgentPlan.named(plan, moment)
        // At the accessibility sizes Done takes its own line, so the steps keep their width.
        let doneBelow = moment == .done && dynamicTypeSize.isAccessibilitySize
        let count = plan.count == 1 ? Text("Plan, \(done) of 1 step done") : Text("Plan, \(done) of \(plan.count) steps done")
        return Button { toggle() } label: {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 12) {
                    Text("Plan").font(.subheadline).foregroundStyle(palette.inkSoft)
                    HStack(spacing: 4) {
                        ForEach(plan) { step in
                            PlanBar(step: step, moment: moment)
                                .frame(minWidth: 6, maxWidth: .infinity, minHeight: 3, maxHeight: 3)
                        }
                    }
                    if moment == .done && !doneBelow { finished.transition(.opacity) }
                    Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
                .frame(minHeight: 44)
                if doneBelow { finished.padding(.bottom, 8) }
                if let named {
                    Text(named.title).font(.footnote).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        .modifier(ActivityInk(active: moment == .working))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, -8).padding(.bottom, 8)
                        .transition(.opacity)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Self.label(count, named: AgentPlan.named(plan, moment), done: moment == .done))
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityHint(open ? "Folds the plan" : "Shows every step")
        .accessibilityIdentifier("chat.planRow")
    }

    /// The reply's own Done (`TurnDetailsView`), which leaves its closing line while the plan says it.
    private var finished: some View {
        Label("Done", systemImage: "checkmark").font(.footnote).foregroundStyle(palette.success).fixedSize()
    }

    /// "Plan, 1 of 5 steps done", then the step being worked or Done.
    private static func label(_ count: Text, named: PlanStep?, done: Bool) -> Text {
        if let named { return Text("\(count). \(Text("In progress")): \(Text(verbatim: named.title))") }
        return done ? Text("\(count). \(Text("Done"))") : count
    }

    private func line(_ step: PlanStep) -> some View {
        let current = step.status == .active && (moment == .working || moment == .held)
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: step.status == .done ? "checkmark" : current ? "circle.inset.filled" : "circle")
                .font(.system(size: step.status == .done ? 12 : 10, weight: .semibold))
                .foregroundStyle(step.status == .done ? palette.success : current ? palette.accent : palette.inkFaint)
                .modifier(PlanPulse(active: current && moment == .working))
                .frame(width: 16)
                .accessibilityHidden(true)
            Text(step.title).font(.subheadline)
                .strikethrough(step.status == .skipped)
                .foregroundStyle(step.squeezed ? palette.inkSoft : palette.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(step.title), \(Self.status(step, current: current))"))
        .accessibilityIdentifier("chat.planStep.\(step.id)")
    }

    private static func status(_ step: PlanStep, current: Bool) -> String {
        if current { return String(localized: "In progress") }
        return switch step.status {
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

/// One step's line: green when done, the accent while it is being worked, else the track.
private struct PlanBar: View {
    let step: PlanStep
    let moment: AgentPlan.Moment
    @Environment(\.palette) private var palette

    var body: some View {
        let current = step.status == .active && (moment == .working || moment == .held)
        ZStack {
            // The track stays under the pulse, so the line never disappears.
            Capsule().fill(palette.line)
            if step.squeezed || current {
                Capsule().fill(step.squeezed ? palette.success : palette.accent)
                    .modifier(PlanPulse(active: current && moment == .working))
            }
        }
    }
}

/// A slow breath in opacity, in step with the status words' sweep (`ActivityInk`, 1.6s). Fifteen
/// frames a second is enough for it; reduced motion and a chat in the background hold it still.
private struct PlanPulse: ViewModifier {
    var active: Bool
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        if active && !reduceMotion {
            TimelineView(.animation(minimumInterval: 1.0 / 15, paused: scenePhase != .active)) { frame in
                let phase = frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                content.opacity(0.65 + 0.35 * cos(phase * 2 * .pi))
            }
        } else { content }
    }
}
