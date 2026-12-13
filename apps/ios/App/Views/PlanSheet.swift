import NekkoKit
import NekkoProtocol
import SwiftUI

/// The agent's plan as the desktop draws it (`PlanSheet.tsx`): a sheet tucked
/// behind the composer's top edge, with curved shoulders into it and a touch
/// of accent in its surface, so no line divides them.
///
/// Folded, one stop per step on a horizontal timeline, with an optional current
/// step title. Tapping a stop opens the plan and brings that step into view;
/// tapping the header opens the whole plan without selecting a step.
/// Finished steps squeeze to their title and open or fold when tapped, except
/// the last one with results for the user (a PR, a check's evidence), which
/// starts open. Chips are placed by the app, not the model:
/// sub-agents, PRs and task links. A step's check shows on its bullet, not in a chip.
struct PlanSheet: View {
    let chat: ChatModel
    @Environment(ComputersStore.self) private var store
    @Environment(AppModel.self) private var app
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var openOverride: Bool?
    @State private var completedOpen = false
    @State private var selectedStep: String?
    private var open: Bool { openOverride ?? (prefs.planDisplay == .full) }
    /// Finished steps the user tapped open (true) or folded (false); the rest follow `AgentPlan.openByDefault`.
    @State private var tapped: [String: Bool] = [:]
    @State private var prs: [PullRequest] = []
    @State private var risen = false

    /// How far the sheet runs under the composer, and how far its shoulders reach out.
    static let tuck: CGFloat = 12
    private static let shoulder: CGFloat = 12

    /// The plan the sheet shows for this chat (`sheetPlan`): empty when there is none, and then no sheet.
    @MainActor static func plan(_ chat: ChatModel, _ store: ComputersStore) -> [PlanStep] {
        let claudeCode = store.providers.first { $0.id == chat.session?.providerId }?.kind == AgentPlan.claudeCodeKind
        return AgentPlan.sheet(chat.session, claudeCode: claudeCode) ?? []
    }

    var body: some View {
        let plan = Self.plan(chat, store)
        Group {
            if let current = AgentPlan.current(plan), chat.session != nil {
                let links = AgentPlan.links(chat.session?.messages ?? [], plan: plan, prs: Set(prs.map(\.url)), children: chat.children)
                let paused = AgentPlan.paused(chat.session?.messages ?? [], running: chat.running)
                VStack(alignment: .leading, spacing: 0) {
                    if open { whole(plan, links: links, paused: paused) }
                    else {
                        folded(plan, current: current, links: links, paused: paused)
                    }
                }
                .padding(.horizontal, Self.shoulder + 12).padding(.top, 8).padding(.bottom, Self.tuck + 2)
                .background {
                    let shape = PlanSheetShape(shoulder: Self.shoulder, tuck: Self.tuck)
                    ZStack { shape.fill(palette.surface2); shape.fill(palette.accent.opacity(0.1)) }
                }
                .padding(.horizontal, 4)
                // It rises out from under the composer when it first appears (160 ms, none with Reduce Motion).
                .offset(y: risen || reduceMotion ? 0 : 24)
                .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { risen = true } }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Agent plan")
                .accessibilityIdentifier("chat.planSheet")
            }
        }
        .onChange(of: prefs.planDisplay) { _, _ in openOverride = nil; selectedStep = nil }
        .task(id: chat.session?.updatedAt) {
            if let list = try? await chat.pullRequests() { prs = list }
        }
    }

    // MARK: Folded and open

    private func folded(_ plan: [PlanStep], current: PlanStep, links: [String: PlanStepLinks], paused: Bool) -> some View {
        let own = links[current.id]
        // The current step's PRs, else the newest PR the chat opened, so a finished plan still shows where it landed.
        let shownPrs = !prefs.shows("pr-status", pr: true) ? [] : own?.prs.isEmpty == false ? own!.prs : Array(plan.compactMap { links[$0.id]?.prs }.flatMap { $0 }.suffix(1))
        // The step's own task links, else the chat's (the first step's), which say what this work is for.
        let projects = own?.projects.isEmpty == false ? own!.projects : (plan.first.flatMap { links[$0.id]?.projects } ?? [])
        let position = (plan.firstIndex { $0.id == current.id } ?? 0) + 1
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
            Button { toggle(true) } label: {
                HStack(spacing: 8) {
                    if prefs.planDisplay == .one {
                        Text("Plan").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkSoft)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        Text(current.title).font(.footnote).lineLimit(1)
                            .foregroundStyle(current.squeezed ? palette.inkSoft : palette.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        PassLabel(step: current)
                    }
                }
                .frame(minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(prefs.planDisplay == .one ? Text("Plan") : Text("Plan, step \(position) of \(plan.count): \(current.title)"))
            .accessibilityHint("Shows the whole plan")
            .accessibilityIdentifier("chat.planFolded")
            configure
            progressToggle("\(position) of \(plan.count)", expanded: false)
            }
            timeline(plan, paused: paused)
            let kids = chat.children
            if !kids.isEmpty || !shownPrs.isEmpty || !projects.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if !kids.isEmpty { SubagentSummary(children: kids) }
                        ForEach(shownPrs, id: \.self) { prChip($0) }
                        ForEach(projects, id: \.url) { projectChip($0) }
                    }
                }
                .padding(.leading, 20)
            }
        }
    }

    private func timeline(_ steps: [PlanStep], paused: Bool) -> some View {
        let lastFinished = steps.lastIndex(where: \.squeezed) ?? -1
        return GeometryReader { geometry in
            let slot = max(44, geometry.size.width / CGFloat(steps.count))
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                        let mark = PlanStepMark(step: step, paused: paused, opensEvidence: false)
                        Button {
                            if step.squeezed {
                                completedOpen = true
                                tapped[step.id] = true
                            }
                            toggle(true, at: step.id)
                        } label: {
                            mark.accessibilityHidden(true)
                                .frame(width: slot, height: 44)
                                .background {
                                    HStack(spacing: 0) {
                                        Rectangle().fill(index <= lastFinished ? palette.success : palette.inkFaint.opacity(0.45))
                                            .opacity(index == 0 ? 0 : 1)
                                        Color.clear.frame(width: 20)
                                        Rectangle().fill(index < lastFinished ? palette.success : palette.inkFaint.opacity(0.45))
                                            .opacity(index == steps.count - 1 ? 0 : 1)
                                    }.frame(height: 1)
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Step \(index + 1) of \(steps.count): \(step.title). \(mark.statusLabel)")
                        .accessibilityHint("Opens this step in the plan")
                        .accessibilityIdentifier("chat.planStop.\(step.id)")
                    }
                }
            }.scrollIndicators(.hidden)
        }.frame(height: 44)
    }

    private func whole(_ plan: [PlanStep], links: [String: PlanStepLinks], paused: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
            Button { toggle(!open) } label: {
                HStack(spacing: 8) {
                    Text("Plan").fontWeight(.semibold).foregroundStyle(palette.inkSoft)
                    Spacer(minLength: 0)
                }
                .font(.caption2).foregroundStyle(palette.inkFaint)
                .frame(minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Plan, \(AgentPlan.finished(plan)) of \(plan.count) done")
            .accessibilityHint("Folds the plan")
            .accessibilityIdentifier("chat.planOpen")
            configure
            progressToggle("\(AgentPlan.finished(plan)) of \(plan.count) done", expanded: true)
            }
            ScrollViewReader { proxy in
                ScrollView {
                    let opened = AgentPlan.openByDefault(plan, links: links)
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(plan.filter { !$0.squeezed }) { step in
                            row(step, links: links[step.id], paused: paused, opened: opened).id(step.id)
                        }
                        history(plan, links: links, paused: paused)
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: 280)
                .onChange(of: selectedStep, initial: true) { _, id in
                    if let id { proxy.scrollTo(id) }
                }
            }
        }
    }

    private func progressToggle(_ label: LocalizedStringKey, expanded: Bool) -> some View {
        Button { toggle(!open) } label: {
            HStack(spacing: 6) {
                Text(label).font(.caption2.monospacedDigit())
                Image(systemName: expanded ? "chevron.down" : "chevron.up").font(.caption2.weight(.semibold))
            }.foregroundStyle(palette.inkFaint).frame(minHeight: 28).contentShape(Rectangle())
        }.buttonStyle(.plain)
        .accessibilityHint(expanded ? "Folds the plan" : "Shows the whole plan")
    }

    private var configure: some View {
        Menu {
            Picker("Plan display", selection: Binding(get: { prefs.planDisplay }, set: { openOverride = nil; prefs.planDisplay = $0 })) {
                ForEach(PlanDisplay.allCases) { mode in Text(mode.label).tag(mode) }
            }
        } label: { Image(systemName: "slider.vertical.3").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint).frame(width: 28, height: 28).contentShape(Rectangle()) }
        .accessibilityLabel("Configure plan display")
    }

    @ViewBuilder private func history(_ plan: [PlanStep], links: [String: PlanStepLinks], paused: Bool) -> some View {
        let completed = plan.filter(\.squeezed)
        if !completed.isEmpty {
            Button { completedOpen.toggle() } label: {
                Text("Completed (\(completed.count))").font(.caption).foregroundStyle(palette.inkSoft)
                    .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("chat.planCompleted")
                .accessibilityValue(completedOpen ? "Expanded" : "Collapsed")
            if completedOpen {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(completed) { step in
                        row(step, links: links[step.id], paused: paused, opened: AgentPlan.openByDefault(plan, links: links))
                            .fixedSize(horizontal: false, vertical: true).id(step.id)
                    }
                }
            }
        }
    }

    private func row(_ step: PlanStep, links own: PlanStepLinks?, paused: Bool, opened: String?) -> some View {
        let kids = (own?.subagents ?? []).compactMap { id in chat.children.first { $0.id == id } }
        let prs = prefs.shows("pr-status", pr: true) ? own?.prs ?? [] : []
        let chips = !prs.isEmpty || own?.projects.isEmpty == false || !kids.isEmpty
        let more = step.detail != nil || chips
        let shown = !step.squeezed || (tapped[step.id] ?? (step.id == opened))
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            PlanStepMark(step: step, paused: paused)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    Text(step.title).font(.footnote).lineLimit(1)
                        .strikethrough(step.status == .skipped)
                        .foregroundStyle(step.squeezed ? palette.inkSoft : palette.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    PassLabel(step: step)
                }
                if more && shown {
                    VStack(alignment: .leading, spacing: 2) {
                        if let detail = step.detail {
                            Text(detail).font(.caption).foregroundStyle(palette.inkFaint).lineLimit(1)
                        }
                        if chips {
                            FlowChips {
                                ForEach(own?.projects ?? [], id: \.url) { projectChip($0) }
                                ForEach(kids) { subagentChip($0) }
                                ForEach(prs, id: \.self) { prChip($0) }
                            }
                        }
                    }
                    // Under the title: there is no loop-kind column before it any more (#2843).
                    .transition(.opacity)
                }
            }
        }
        .padding(.horizontal, 4).padding(.vertical, 2)
        .contentShape(Rectangle())
        .onTapGesture {
            guard step.squeezed, more else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.12)) {
                tapped[step.id] = !shown
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.planStep.\(step.id)")
    }

    private func toggle(_ to: Bool, at step: String? = nil) {
        selectedStep = step
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) { openOverride = to }
    }

    // MARK: Chips

    private func chip<Content: View>(_ action: (() -> Void)?, @ViewBuilder _ label: () -> Content) -> some View {
        let body = HStack(spacing: 4) { label() }
            .font(.caption2).lineLimit(1).foregroundStyle(palette.inkSoft)
            .padding(.horizontal, 8).frame(height: 22)
            .background(palette.ink.opacity(0.07), in: Capsule())
            .frame(minHeight: 30).contentShape(Rectangle())
        return Group {
            if let action { Button(action: action) { body }.buttonStyle(.plain) } else { body }
        }
    }

    private func dot(_ tone: Color) -> some View { Circle().fill(tone).frame(width: 6, height: 6) }

    private func prChip(_ url: String) -> some View {
        let pr = prs.first { $0.url == url }
        let (text, tone) = prLabel(url, pr)
        return chip({ if let u = URL(string: url) { openURL(u) } }) { dot(tone); Text(text) }
            .accessibilityLabel("Pull request \(text)")
    }

    /// The desktop's words (`prChipLabel`): number, state, and CI.
    private func prLabel(_ url: String, _ pr: PullRequest?) -> (String, Color) {
        let number = pr.map { String($0.number) } ?? url.split(separator: "/").last.map(String.init) ?? ""
        guard let pr else { return ("#\(number)", palette.inkFaint) }
        switch pr.state {
        case .merged: return ("#\(number) · Merged", palette.accent)
        case .closed: return ("#\(number) · Closed", palette.inkFaint)
        case .open: break
        }
        let (ci, tone): (String, Color) = switch pr.checks {
        case .failing: ("CI failing", palette.danger)
        case .passing: ("CI passing", palette.success)
        case .pending: ("CI running", palette.warning)
        case .none: ("No CI", palette.inkFaint)
        }
        return ("#\(number) · \(pr.isDraft ? "Draft" : "Open") · \(ci)", tone)
    }

    private func projectChip(_ link: ProjectLink) -> some View {
        chip({ if let u = URL(string: link.url) { openURL(u) } }) {
            Image(systemName: "tag").font(.caption2).accessibilityHidden(true)
            Text(link.label)
        }
    }

    private func subagentChip(_ child: SessionSummary) -> some View {
        chip({ app.openChat = child.id }) {
            Image(systemName: "cpu").font(.caption2).accessibilityHidden(true)
            Text(child.title.isEmpty ? "Sub-agent" : child.title)
            Image(systemName: child.running ? "paperplane.fill" : "checkmark")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(child.running ? palette.success : palette.inkFaint)
                .accessibilityLabel(child.running ? "Running" : "Done")
        }
    }
}

/// The step's bullet (desktop `StepMark`). The agent's reported check outranks
/// the step's own status: a sun-burst while a check runs (even on a done step),
/// a check when it passed, a red X when it failed, a warning when it is
/// blocked. Without a settled check the step's status draws: a check when done,
/// a sun-burst while worked (two bars when paused), a ring ahead, a struck ring
/// when skipped. With evidence attached the bullet opens it. Not animated.
private struct PlanStepMark: View {
    let step: PlanStep
    let paused: Bool
    var opensEvidence = true
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL

    /// The reported check, unless it is still pending or unknown.
    private var check: PlanStep.Verification.Status? {
        guard let s = step.verification?.status, s != .pending, s != .unknown else { return nil }
        return s
    }

    private var running: Bool { check == .active || (check == nil && step.status == .active) }

    private var label: String {
        if running && paused { return "Paused" }
        if let v = step.verification { return v.label }
        switch step.status {
        case .active: return "Working"
        case .done: return "Done"
        case .skipped: return "Skipped"
        case .pending: return "Pending"
        }
    }

    var statusLabel: String { step.verification == nil ? label : "\(label), agent-reported" }

    var body: some View {
        let glyph = Group {
            if running {
                Image(systemName: paused ? "pause" : "sun.max").foregroundStyle(palette.accent)
            } else if check == .passed || (check == nil && step.status == .done) {
                Image(systemName: "checkmark").foregroundStyle(palette.success)
            } else if check == .failed {
                Image(systemName: "xmark").foregroundStyle(palette.danger)
            } else if check == .blocked {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(palette.warning)
            } else {
                Image(systemName: step.status == .skipped ? "circle.slash" : "circle").foregroundStyle(palette.inkFaint)
            }
        }
        .font(.system(size: 11, weight: .semibold))
        .frame(width: 12, height: 12)
        if opensEvidence, let url = step.verification?.safeEvidence {
            Button { openURL(url) } label: { glyph.frame(minWidth: 30, minHeight: 30).contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .frame(width: 12, height: 12)
                .accessibilityLabel("\(label), agent-reported, open evidence")
        } else {
            glyph.accessibilityLabel(statusLabel)
        }
    }
}

/// "Pass 2": Verify sent the work back to this step.
private struct PassLabel: View {
    let step: PlanStep
    @Environment(\.palette) private var palette

    var body: some View {
        if let pass = step.pass, pass >= 2 {
            Label("Pass \(pass)", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon)
                .font(.caption2).foregroundStyle(palette.inkFaint).fixedSize()
                .accessibilityLabel("Pass \(pass): a later check sent the work back here")
        }
    }
}

/// Folded, the sub-agents are one chip: how many run and how many are done.
private struct SubagentSummary: View {
    let children: [SessionSummary]
    @Environment(\.palette) private var palette

    var body: some View {
        let running = children.filter(\.running).count
        let done = children.count - running
        HStack(spacing: 4) {
            Text("Sub-agents")
            if running > 0 {
                Text("\(running)").fontWeight(.semibold).foregroundStyle(palette.ink)
                Image(systemName: "paperplane.fill").font(.system(size: 9, weight: .semibold)).foregroundStyle(palette.success)
            }
            if done > 0 {
                Text("\(done)").fontWeight(.semibold).foregroundStyle(palette.ink)
                Image(systemName: "checkmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(palette.inkFaint)
            }
        }
        .font(.caption2).lineLimit(1).foregroundStyle(palette.inkSoft)
        .padding(.horizontal, 8).frame(height: 22)
        .background(palette.ink.opacity(0.07), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Sub-agents: \(running) running, \(done) done")
    }
}

/// Chips that wrap onto further lines in the open plan.
private struct FlowChips<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        WrapLayout(spacing: 8) { content }
    }
}

/// Views in a row that wrap onto further lines (plan chips, a reply's sources).
struct WrapLayout: Layout {
    var spacing: CGFloat
    var lineSpacing: CGFloat = 2

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0, x + s.width > width { y += line + lineSpacing; x = 0; line = 0 }
            x += s.width + spacing
            line = max(line, s.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX, x + s.width > bounds.maxX { y += line + lineSpacing; x = bounds.minX; line = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: min(s.width, bounds.width), height: s.height))
            x += s.width + spacing
            line = max(line, s.height)
        }
    }
}

/// The sheet's outline: rounded on top, and where its sides meet the
/// composer (`tuck` above its bottom) they curve out into it, the desktop's
/// shoulders. The part below that runs under the composer.
struct PlanSheetShape: Shape {
    var shoulder: CGFloat
    var tuck: CGFloat
    var radius: CGFloat = 14

    func path(in rect: CGRect) -> Path {
        var p = Path()
        let edge = rect.maxY - tuck
        let left = rect.minX + shoulder, right = rect.maxX - shoulder
        p.move(to: CGPoint(x: rect.minX, y: edge))
        p.addArc(tangent1End: CGPoint(x: left, y: edge), tangent2End: CGPoint(x: left, y: edge - shoulder), radius: shoulder)
        p.addLine(to: CGPoint(x: left, y: rect.minY + radius))
        p.addQuadCurve(to: CGPoint(x: left + radius, y: rect.minY), control: CGPoint(x: left, y: rect.minY))
        p.addLine(to: CGPoint(x: right - radius, y: rect.minY))
        p.addQuadCurve(to: CGPoint(x: right, y: rect.minY + radius), control: CGPoint(x: right, y: rect.minY))
        p.addLine(to: CGPoint(x: right, y: edge - shoulder))
        p.addArc(tangent1End: CGPoint(x: right, y: edge), tangent2End: CGPoint(x: rect.maxX, y: edge), radius: shoulder)
        p.closeSubpath()
        return p
    }
}
