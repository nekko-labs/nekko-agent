#if DEBUG
import NekkoProtocol
import SwiftUI

/// Deterministic native visual/interaction fixture. No pairing or network calls.
struct ChatStatusFixture: View {
    @Environment(\.palette) private var palette
    @State private var path: [Route] = []
    @State private var feedback = false
    @State private var pull = PawPull()
    @State private var refreshHistory: [String] = []
    @State private var folds = SubagentFolds()
    private var recordRefresh: Bool { ProcessInfo.processInfo.arguments.contains("-uiTestRefreshHistory") }
    var body: some View {
        // The menu button opens the glass side panel (#4273).
        SidePanelHost(go: { r in if let r { path.append(r) } }, edgeSwipe: false) { NavigationStack {
            List {
                Section("General") {
                    fixtureRow(ProcessInfo.processInfo.arguments.contains("-uiTestLongTitles") ? "Fix automatic chat titles and make composer options compact" : "Working", activity: .running, model: "claude-opus-5-5", provider: "claude-code", tokens: 45_000,
                               prs: [Self.pr(41, .open, draft: true)],
                               subagents: [("Survey the call sites", .running, "claude-haiku-5-5", "claude-code"),
                                           ("Write the migration", nil, "gpt-5-mini", "chatgpt")])
                    fixtureRow("Needs attention", activity: .needsYou, model: "gpt-5", provider: "chatgpt", tokens: 268_000)
                    fixtureRow("Watching", activity: nil, activeWatchCount: 1, model: "claude-sonnet-5-5", tokens: 910_000,
                               prs: [Self.pr(42, .open), Self.pr(43, .merged), Self.pr(44, .closed)])
                    fixtureRow("Background watcher only", activity: nil, backgroundWatchCount: 1, model: "claude-opus-5-5", provider: "claude-code", tokens: 120_000)
                    fixtureRow("Done without watches", activity: nil, model: "qwen3-coder:latest", provider: "ollama", tokens: 12_000,
                               prs: [Self.pr(40, .merged), Self.pr(39, .closed)],
                               subagents: [("Monitor motion evidence", nil, "claude-haiku-5-5", "claude-code")])
                    fixtureRow("Archived", activity: nil, archived: true)
                }
            }
            .listStyle(.plain)
            .listRowSeparator(.hidden)
            .environment(\.defaultMinListRowHeight, 36)
            .appBackground()
            .pawRefreshable(pull) { try? await Task.sleep(for: .seconds(1.2)) }
            // XCTest may wait for the entire refresh before returning from a drag.
            // Keep the real state transitions observable without stretching their timing.
            .onChange(of: pull.shocked) { old, new in
                guard recordRefresh else { return }
                if new { refreshHistory.append("Refreshing") }
                else if old { refreshHistory.append("Working") }
            }
            .overlay(alignment: .bottom) {
                if recordRefresh {
                    Text(refreshHistory.isEmpty ? "No refresh yet" : refreshHistory.joined(separator: " → "))
                        .font(.caption2).foregroundStyle(palette.inkSoft)
                        .accessibilityIdentifier("seasonal.refreshHistory")
                        .allowsHitTesting(false)
                }
            }
            .navigationTitle("Agents")
            .toolbar {
                RootMascot(working: true, pull: pull)
                ToolbarItem(placement: .topBarLeading) { ComputerMenu(path: $path, feedback: $feedback) }
                ToolbarItem(placement: .topBarTrailing) { Image(systemName: "line.3.horizontal.decrease") }
                ToolbarItem(placement: .topBarTrailing) { Image(systemName: "square.and.pencil") }
            }
        } }
    }

    private func fixtureRow(_ title: String, activity: Activity?, archived: Bool = false, activeWatchCount: Int = 0, backgroundWatchCount: Int = 0,
                            model: String? = nil, provider: String? = nil, tokens: Int = 0, prs: [PullRequest] = [],
                            subagents: [(title: String, activity: Activity?, model: String, provider: String?)] = []) -> some View {
        // Decode the same narrow wire projection used by the production list.
        let modelField = model.map { "\"modelId\":\"\($0)\"," } ?? ""
        let data = Data("""
        {"id":"\(title)","title":"\(title)",\(modelField)"transcriptTokens":\(tokens),"activeWatchCount":\(activeWatchCount),"backgroundWatchCount":\(backgroundWatchCount),"createdAt":0,"updatedAt":1792800000000,"archivedAt":\(archived ? "1792800000000" : "null"),"firstUserText":"A deterministic chat preview"}
        """.utf8)
        return Group {
            if let wire = try? JSONDecoder().decode(JSONValue.self, from: data), let summary = SessionSummary.from(wire) {
                // The list's own rule: a Done chat's sub-agents start folded behind "N sub-agents".
                let done = ChatSections.statusKey(activity, chat: summary) == "status:done"
                let hidden = folds.hidden(title, done: done)
                ChatRow(summary: summary, activity: activity, prs: prs, providerKind: provider, hasSubagents: !subagents.isEmpty && !hidden)
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: subagents.isEmpty || hidden ? 6 : 0, trailing: 16))
                if !subagents.isEmpty {
                    SubagentFoldRow(count: subagents.count, open: !hidden) { withAnimation { folds.toggle(title, done: done) } }
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: hidden ? 6 : 0, trailing: 16))
                }
                ForEach(Array((hidden ? [] : subagents).enumerated()), id: \.offset) { i, kid in
                    let kidWire: JSONValue = ["id": .string("\(title)-\(i)"), "title": .string(kid.title),
                                              "modelId": .string(kid.model), "parentSessionId": .string(title)]
                    if let kidSummary = SessionSummary.from(kidWire) {
                        ChatSubagentRow(summary: kidSummary, activity: kid.activity, last: i == subagents.count - 1, providerKind: kid.provider)
                            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                            .accessibilityIdentifier("chats.subagent")
                    }
                }
            }
        }
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    /// A PR as `pr:sessionList` sends one.
    static func pr(_ n: Int, _ state: PullRequest.State, draft: Bool = false) -> PullRequest {
        let wire: JSONValue = [["url": .string("https://github.com/o/r/pull/\(n)"), "number": .int(Int64(n)), "title": .string("PR \(n)"),
                                "state": .string(state.rawValue), "isDraft": .bool(draft)]]
        return PullRequest.list(wire)[0]
    }
}
#endif
