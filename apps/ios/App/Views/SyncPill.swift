import NekkoKit
import NekkoProtocol
import SwiftUI

/// Nekko catching up (#5606; design: phone-sync-and-run-states-design.html): the mascot eats the
/// updates as they arrive, smiles when it has them all and sleeps when a computer can't be reached.
/// Still with Reduce Motion and while the app is not in front.
struct SyncCat: View {
    enum Mood { case eating, happy, asleep }
    var mood: Mood = .eating
    var size: CGFloat = 24
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    /// One bite: a crumb travels one gap, and Nekko dips as it lands.
    private static let steps = 4
    private static let gap: CGFloat = 8

    var body: some View {
        let still = reduceMotion || scenePhase != .active || mood == .happy
        TimelineView(.animation(minimumInterval: 0.16, paused: still)) { timeline in
            let frame = still ? 0 : Int(timeline.date.timeIntervalSinceReferenceDate / 0.16)
            HStack(spacing: 4) {
                PixelCat(happy: mood == .happy, blink: mood == .asleep || frame % 25 == 24)
                    .frame(width: size, height: size)
                    .offset(y: mood == .eating && !still && frame % Self.steps == 0 ? 1 : 0)
                if mood == .eating {
                    Canvas { context, area in
                        let shift = CGFloat(frame % Self.steps) / CGFloat(Self.steps) * Self.gap
                        for i in 0..<4 {
                            let x = CGFloat(i) * Self.gap - shift
                            guard x >= 0, x < area.width else { continue }
                            context.fill(Path(CGRect(x: x, y: area.height / 2 - 1.5, width: 3, height: 3)),
                                         with: .color(palette.success.opacity(1 - 0.7 * x / area.width)))
                        }
                    }
                    .frame(width: 26, height: 8)
                } else if mood == .asleep {
                    Text(verbatim: "z").font(.system(size: 9, weight: .semibold, design: .monospaced)).foregroundStyle(palette.inkFaint)
                        .opacity(still || frame / 6 % 2 == 0 ? 1 : 0.3)
                        .offset(x: -3, y: -7)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// What the pill over Agents says, and when it comes and goes. It waits a moment before showing, so
/// a quick check says nothing, and gives up quietly: a computer out of reach is the connection row's to say.
@MainActor
@Observable
final class SyncPillState {
    enum Look: Equatable { case syncing, late, done, away }
    private(set) var look: Look?
    /// It stopped waiting; only a finished sync or a return to the app brings it back.
    private(set) var gaveUp = false

    nonisolated static let showAfter: Duration = .milliseconds(400)
    nonisolated static let lateAfter: Duration = .seconds(10)
    nonisolated static let giveUpAfter: Duration = .seconds(20)
    nonisolated static let doneFor: Duration = .milliseconds(1200)
    nonisolated static let awayFor: Duration = .seconds(4)

    func returned() { gaveUp = false }

    /// Follow one phase until it changes (the caller's task is cancelled then).
    func follow(_ phase: ListSync.Phase, sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) async {
        do {
            switch phase {
            case .syncing:
                guard !gaveUp else { return }
                if look != .syncing && look != .late {
                    try await sleep(Self.showAfter)
                    look = .syncing
                }
                try await sleep(Self.lateAfter)
                look = .late
                try await sleep(Self.giveUpAfter)
                try await leave()
            case .unreachable:
                guard look != nil else { gaveUp = true; return }
                try await leave()
            case .synced:
                gaveUp = false
                guard look != nil else { return }
                look = .done
                try await sleep(Self.doneFor)
                look = nil
            }
        } catch { /* The phase moved on; the next follow takes it from here. */ }

        func leave() async throws {
            look = .away
            gaveUp = true
            try await sleep(Self.awayFor)
            look = nil
        }
    }
}

/// The floating pill itself.
struct SyncPill: View {
    let sync: ListSync
    let look: SyncPillState.Look
    @Environment(\.palette) private var palette

    static let room: CGFloat = 44

    var body: some View {
        let text = Self.text(sync, look: look), detail = Self.detail(sync, look: look)
        HStack(spacing: 8) {
            SyncCat(mood: look == .done ? .happy : look == .away ? .asleep : .eating)
            HStack(spacing: 6) {
                Text(text).fontWeight(.medium).foregroundStyle(palette.ink)
                if let detail { Text(detail).foregroundStyle(palette.inkSoft).monospacedDigit() }
            }
            .font(.footnote).lineLimit(1)
        }
        .padding(.leading, 8).padding(.trailing, 14)
        .frame(minHeight: 36)
        .background {
            Capsule().fill(.ultraThinMaterial)
                .overlay(Capsule().fill(palette.surface.opacity(0.55)))
                .overlay(Capsule().strokeBorder(palette.line, lineWidth: 0.5))
                .shadow(color: .black.opacity(0.16), radius: 10, y: 4)
        }
        .padding(.horizontal, 16)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([text, detail].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(.updatesFrequently)
        .accessibilityIdentifier("chats.sync")
    }

    static func text(_ sync: ListSync, look: SyncPillState.Look) -> String {
        let one = sync.waiting.count == 1 ? sync.waiting.first?.name : nil
        switch look {
        case .done: return String(localized: "All caught up")
        case .syncing:
            if sync.places.count == 1, let one { return String(localized: "Catching up with \(one)") }
            return String(localized: "Catching up")
        case .late: return one.map { String(localized: "Still trying \($0)") } ?? String(localized: "Still catching up")
        case .away: return one.map { String(localized: "Can’t reach \($0)") } ?? String(localized: "Can’t reach your computers")
        }
    }

    /// How many answered, or how old the list is once that starts to matter.
    static func detail(_ sync: ListSync, look: SyncPillState.Look) -> String? {
        switch look {
        case .done: return nil
        case .syncing: return sync.places.count > 1 ? String(localized: "\(sync.syncedCount) of \(sync.places.count)") : nil
        case .late, .away: return sync.oldestReadAt.map { String(localized: "as of \(SavedListNote.brief($0))") }
        }
    }
}

/// Floats the pill at the top of the list and keeps it in step with the computers.
struct SyncPillLayer: ViewModifier {
    let sync: ListSync
    var state: SyncPillState
    /// Another page or the search row has the top.
    var hidden = false
    /// Room for the hardware pill when it sits there too.
    var top: CGFloat = 0
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .top) {
                ZStack {
                    if let look = state.look, !hidden {
                        SyncPill(sync: sync, look: look)
                            .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -14)))
                    }
                }
                .padding(.top, 4 + top)
                .animation(reduceMotion ? nil : .smooth(duration: 0.3), value: state.look)
            }
            .task(id: sync.phase) { await state.follow(sync.phase) }
            .onChange(of: scenePhase) { _, phase in if phase == .active { state.returned() } }
    }
}

/// Above the composer while an open chat shows what it last said rather than what it says now.
struct ChatSyncLine: View {
    let phase: ListSync.Phase
    let readAt: Int64?
    let computer: String
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            SyncCat(mood: phase == .unreachable ? .asleep : .eating, size: 20)
            Text(Self.text(phase, readAt: readAt, computer: computer))
                .font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat.savedCopy")
    }

    static func text(_ phase: ListSync.Phase, readAt: Int64?, computer: String) -> String {
        let lead = phase == .unreachable ? String(localized: "Can’t reach \(computer)") : String(localized: "Syncing")
        guard let readAt else { return lead }
        return lead + " · " + String(localized: "last update \(SavedListNote.when(readAt))")
    }
}

/// A larger turn's milestones, under its status line.
struct MilestoneList: View {
    let items: [TurnMilestone]
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(items) { m in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    mark(m.state)
                    (Text(m.text).foregroundStyle(palette.inkSoft)
                        + Text(m.detail.isEmpty ? "" : "  \(m.detail)").foregroundStyle(m.state == .failed ? palette.danger : palette.inkFaint))
                        .font(.footnote).lineLimit(2)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel([m.text, m.detail, m.state == .running ? String(localized: "running") : ""].filter { !$0.isEmpty }.joined(separator: ", "))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.milestones")
    }

    @ViewBuilder private func mark(_ state: TurnMilestone.State) -> some View {
        if state == .running {
            RunningDots().frame(height: 10)
        } else {
            Image(systemName: state == .failed ? "xmark" : "checkmark").font(.caption2.weight(.semibold))
                .foregroundStyle(state == .failed ? palette.danger : palette.inkFaint).frame(width: 16)
        }
    }
}

#if DEBUG
/// `-uiTestSyncStates`: every pill, status line and milestone, drawn by the production views.
struct SyncStatesFixture: View {
    private static let at: Int64 = 1_793_800_000_000
    private static func sync(_ phases: [ListSync.Phase]) -> ListSync {
        ListSync(places: zip(["Studio", "Laptop"], phases).map { .init(id: $0, name: $0, phase: $1, readAt: at) })
    }
    private static let milestones = TurnMilestones.of([
        .init(id: "1", purpose: .edit, calls: ["Settings.swift", "Theme.swift", "Chat.swift", "List.swift"].map { .init(name: "edit_file", input: ["path": .string($0)]) }, running: false),
        .init(id: "2", purpose: .check, calls: [.init(name: "bash", input: ["command": "npm test"], failed: true)], running: false),
        .init(id: "3", purpose: .git, calls: [.init(name: "bash", input: ["command": "git commit -m x && git push && gh pr create"])], running: false),
        .init(id: "4", purpose: .check, calls: [.init(name: "bash", input: ["command": "npm test"])], running: true),
    ])

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                VStack(spacing: 12) {
                    SyncPill(sync: Self.sync([.syncing]), look: .syncing)
                    SyncPill(sync: Self.sync([.synced, .syncing]), look: .syncing)
                    SyncPill(sync: Self.sync([.synced, .syncing]), look: .late)
                    SyncPill(sync: Self.sync([.synced, .unreachable]), look: .away)
                    SyncPill(sync: Self.sync([.synced]), look: .done)
                }.frame(maxWidth: .infinity)
                HStack(spacing: 20) {
                    ChatStatusIcon(activity: .running); ChatStatusIcon(activity: .running, confirmed: false)
                    ChatStatusIcon(activity: .needsYou); ChatStatusIcon(activity: .needsYou, confirmed: false)
                }
                line(StepFold(steps: 1, thought: false, state: .wasWorking))
                line(StepFold(steps: 3, thought: false, state: .working, note: "Translating the settings screen"))
                MilestoneList(items: Self.milestones)
                line(StepFold(steps: 14, thought: false, state: .completed, wallMs: 370_000))
                MilestoneList(items: Array(Self.milestones.prefix(3)))
                line(StepFold(steps: 1, thought: false, state: .completed, wallMs: 4_000))
                line(StepFold(steps: 3, thought: false, state: .stopped))
                line(StepFold(steps: 4, thought: false, state: .settled))
                ChatSyncLine(phase: .syncing, readAt: Self.at, computer: "Studio")
                ChatSyncLine(phase: .unreachable, readAt: Self.at, computer: "Studio")
            }.padding(16)
        }.appBackground()
    }

    private func line(_ status: StepFold) -> some View { StepsSummaryRow(status: status, open: false) {} }
}
#endif
