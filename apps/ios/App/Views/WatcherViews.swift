import NekkoKit
import NekkoProtocol
import SwiftUI

/// A watcher in words: its name, how it is doing, and what its details say.
struct WatcherText {
    let watch: AgentWatch
    let now: Int64

    var name: String {
        switch watch.kind {
        case .pr: AgentRows.prLabel(watch.url)?.short ?? String(localized: "Pull request")
        case .timer: String(localized: "Timer")
        case .clip: String(localized: "Making a clip")
        case .background: watch.name.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Background watcher")
        }
    }

    /// How it is doing, beside its name: what the checks do, and the time left or how long it has run.
    var status: String {
        switch watch.kind {
        case .clip: return watch.pending ? String(localized: "waiting for the chat") : AgentRows.clipStage(watch.clipStage)
        case .background: return ran ?? ""
        case .pr, .timer:
            if watch.pending { return String(localized: "waiting for the chat") }
            return [checks, left].compactMap { $0 }.joined(separator: " · ")
        }
    }

    private var checks: String? {
        switch watch.checks {
        case .pending: String(localized: "checks running")
        case .failing: String(localized: "checks failing")
        case .passing: String(localized: "checks passed")
        case .some(.none): String(localized: "no checks yet")
        case nil: nil
        }
    }

    /// The checks alone, for the details' **Checks** row.
    private var checksNow: String? {
        switch watch.checks {
        case .pending: String(localized: "Running")
        case .failing: String(localized: "Failing")
        case .passing: String(localized: "Passed")
        case .some(.none): String(localized: "None yet")
        case nil: nil
        }
    }

    /// The scheduler looks every 15 s, so a minute's grace before calling it late.
    var late: Bool { watch.isTimedWakeUp && !watch.pending && now - watch.deadlineAt > 60_000 }
    private var span: String { AgentRows.span(ms: Double(max(0, watch.deadlineAt - now))) }
    private var left: String { late ? String(localized: "overdue") : String(localized: "\(span) left") }
    private var ran: String? { watch.startedAt.map { AgentRows.span(ms: Double(max(0, now - $0))) } }

    var subtitle: String {
        switch watch.kind {
        case .pr: AgentRows.prLabel(watch.url)?.full ?? ""
        case .timer: String(localized: "Set by the agent")
        case .clip: String(localized: "Made on your computer")
        case .background: String(localized: "Claude Code’s background watcher")
        }
    }

    var facts: [(label: String, value: String)] {
        let at = Date(timeIntervalSince1970: Double(watch.deadlineAt) / 1000).formatted(date: .omitted, time: .shortened)
        let time = late ? "\(at) · " + String(localized: "overdue") : String(localized: "\(at), in \(span)")
        let wakes = String(localized: "Wakes the chat")
        switch watch.kind {
        case .pr:
            return (checksNow.map { [(String(localized: "Checks"), $0)] } ?? [])
                + [(wakes, String(localized: "On any change")), (String(localized: "Wakes by"), time)]
        case .timer: return [(wakes, time)]
        case .clip: return [(String(localized: "Progress"), AgentRows.clipStage(watch.clipStage)), (wakes, String(localized: "When the clip is ready"))]
        case .background: return (ran.map { [(String(localized: "Running for"), $0)] } ?? []) + [(wakes, String(localized: "When it ends"))]
        }
    }

    var why: String {
        switch watch.kind {
        case .pr where watch.auto: String(localized: "Nekko started this because the agent opened the PR. Cancelling stops it for this PR only.")
        case .pr, .timer: String(localized: "Cancelling leaves the chat asleep until something else wakes it.")
        case .clip: String(localized: "Cancelling stops making this clip.")
        case .background: String(localized: "Cancelling asks Claude Code to stop this one task. The chat and its other work go on.")
        }
    }

    var cancel: String { watch.kind == .clip ? String(localized: "Cancel clip") : String(localized: "Cancel watcher") }

    static func failure(_ error: any Error) -> String {
        String(localized: "Could not cancel it: \(error.localizedDescription) It is still watching.")
    }
}

extension Watchers.StillWatching: @retroactive LocalizedError {
    public var errorDescription: String? { String(localized: "Claude Code has not stopped it yet.") }
}

/// What can still wake this chat, above the message box: one quiet line, folded when there are
/// several. Each opens to its details and Cancel (design: phone-watchers-design.html).
struct WatcherLines: View {
    let watches: [AgentWatch]
    let cancel: (String) async throws -> Void
    @Environment(\.palette) private var palette
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var open = false
    @State private var shown: String?

    var body: some View {
        let active = AgentRows.chips(watches)
        Group {
            if !active.isEmpty {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let now = Int64(context.date.timeIntervalSince1970 * 1000)
                    VStack(spacing: 0) {
                        if active.count == 1 { line(active[0], now: now, alone: true) } else { group(active, now: now) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        // Kept outside the lines, so cancelling the last one still closes its sheet.
        .sheet(isPresented: Binding { shown.map { id in active.contains { $0.id == id } } ?? false } set: { if !$0 { shown = nil } }) {
            if let w = active.first(where: { $0.id == shown }) { WatcherSheet(watch: w, cancel: cancel) }
        }
    }

    @ViewBuilder private func group(_ active: [AgentWatch], now: Int64) -> some View {
        Button { withAnimation(.snappy(duration: 0.18)) { open.toggle() } } label: {
            row(String(localized: "Watching \(active.count) things"),
                status: open ? nil : Watchers.nextWake(active).map { String(localized: "next in \(AgentRows.span(ms: Double(max(0, $0 - now))))") }, turned: open)
        }
        .buttonStyle(.plain)
        .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
        .accessibilityIdentifier("chat.watchers")
        if open { ForEach(active) { w in line(w, now: now, alone: false) } }
    }

    private func line(_ w: AgentWatch, now: Int64, alone: Bool) -> some View {
        let text = WatcherText(watch: w, now: now)
        // A name Claude Code wrote ("Wait for the deploy") already says what it does.
        let name = alone && (w.kind == .pr || w.kind == .timer) ? String(localized: "Watching \(text.name)") : text.name
        return Button { shown = w.id } label: { row(name, status: text.status, late: text.late, icon: alone) }
            .buttonStyle(.plain)
            .accessibilityHint(Text("Shows its details"))
            .accessibilityIdentifier("chat.watcher")
    }

    private func row(_ name: String, status: String?, late: Bool = false, icon: Bool = true, turned: Bool = false) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "eye").font(.footnote).foregroundStyle(palette.inkSoft).frame(width: 18).opacity(icon ? 1 : 0).accessibilityHidden(true)
            // Side by side, or one above the other at the accessibility text sizes, where they would not both fit.
            let big = typeSize.isAccessibilitySize
            let layout = big ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Text(name).font(.footnote.weight(.medium)).foregroundStyle(palette.ink).lineLimit(big ? 2 : 1).truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let status { Text(status).font(.footnote).monospacedDigit().foregroundStyle(late ? palette.warning : palette.inkSoft).lineLimit(big ? 2 : 1).layoutPriority(big ? 0 : 1) }
            }
            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                .rotationEffect(.degrees(turned ? 90 : 0)).accessibilityHidden(true)
        }
        .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// One watcher's facts, why it is there, and Cancel. It stays until the computer says the watcher is gone.
struct WatcherSheet: View {
    let watch: AgentWatch
    let cancel: (String) async throws -> Void
    @Environment(\.palette) private var palette
    @State private var busy = false
    @State private var failed: String?
    @State private var height: CGFloat = 380

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let text = WatcherText(watch: watch, now: Int64(context.date.timeIntervalSince1970 * 1000))
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(text.name).font(.title3.weight(.semibold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                    Text(text.subtitle).font(.subheadline).foregroundStyle(palette.inkSoft).padding(.top, 2).padding(.bottom, 12)
                    ForEach(text.facts, id: \.label) { fact in
                        Divider()
                        HStack(alignment: .firstTextBaseline) {
                            Text(fact.label).foregroundStyle(palette.inkSoft)
                            Spacer(minLength: 16)
                            Text(fact.value).fontWeight(.medium).foregroundStyle(palette.ink).multilineTextAlignment(.trailing).monospacedDigit()
                        }
                        .font(.subheadline).frame(minHeight: 44).accessibilityElement(children: .combine)
                    }
                    if AgentRows.prLabel(watch.url) != nil, let url = watch.url.flatMap(URL.init(string:)) {
                        Divider()
                        Link("Open pull request", destination: url).font(.subheadline.weight(.medium)).tint(palette.accent).frame(minHeight: 44)
                    }
                    Divider()
                    if let error = watch.lastError, !error.isEmpty {
                        Text(error).font(.footnote).foregroundStyle(palette.warning).padding(.top, 12)
                    }
                    Text(text.why).font(.footnote).foregroundStyle(palette.inkSoft).padding(.top, 12)
                    if let failed { Text(failed).font(.footnote).foregroundStyle(palette.danger).padding(.top, 12).accessibilityIdentifier("watcher.failed") }
                    Button(role: .destructive) { run() } label: {
                        Text(busy ? String(localized: "Cancelling…") : failed != nil ? String(localized: "Try again") : text.cancel)
                            .font(.body.weight(.semibold)).foregroundStyle(busy ? palette.inkFaint : palette.danger)
                            .frame(maxWidth: .infinity, minHeight: 50).background(palette.surface2, in: Capsule())
                    }
                    .buttonStyle(.plain).disabled(busy).padding(.top, 16).accessibilityIdentifier("watcher.cancel")
                }
                .padding(.horizontal, 20).padding(.top, 28).padding(.bottom, 12)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .presentationDetents([.height(height), .large]).presentationDragIndicator(.visible)
        .interactiveDismissDisabled(busy)
    }

    private func run() {
        busy = true
        failed = nil
        Task {
            do { try await cancel(watch.id) } catch { failed = WatcherText.failure(error) }
            busy = false
        }
    }
}

/// The chat list's **Cancel watchers…**: what the chat is watching now, each with its own Cancel.
struct WatcherPickerSheet: View {
    let title: String
    let load: () async throws -> [AgentWatch]
    let cancel: (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var watches: [AgentWatch]?
    @State private var busy: String?
    @State private var failed: String?

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let now = Int64(context.date.timeIntervalSince1970 * 1000)
                List {
                    Section {
                        if let watches {
                            ForEach(watches) { w in row(WatcherText(watch: w, now: now)) }
                            if watches.isEmpty {
                                Text("Nothing to cancel here. If the chat still shows as Watching, update Nekko Agent on your computer.")
                                    .font(.subheadline).foregroundStyle(palette.inkSoft)
                            }
                        } else if failed == nil {
                            ProgressView().frame(maxWidth: .infinity, minHeight: 44)
                        }
                    } footer: {
                        if let failed { Text(failed).foregroundStyle(palette.danger) }
                    }
                }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .task { await read() }
    }

    private func row(_ text: WatcherText) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(text.name).foregroundStyle(palette.ink).lineLimit(2)
                Text(text.status).font(.footnote).monospacedDigit().foregroundStyle(text.late ? palette.warning : palette.inkSoft)
            }
            Spacer(minLength: 12)
            Button(role: .destructive) { run(text.watch.id) } label: {
                Text(busy == text.watch.id ? String(localized: "Cancelling…") : String(localized: "Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).tint(palette.danger).disabled(busy != nil)
            .accessibilityLabel(Text("Cancel \(text.name)")).accessibilityIdentifier("watchers.cancel")
        }
    }

    private func read() async {
        do { watches = try await load() } catch { failed = error.localizedDescription }
    }

    private func run(_ id: String) {
        busy = id
        failed = nil
        Task {
            do {
                try await cancel(id)
                await read()
                if watches?.isEmpty == true { dismiss() }
            } catch { failed = WatcherText.failure(error) }
            busy = nil
        }
    }
}
