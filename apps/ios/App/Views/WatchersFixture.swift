#if DEBUG
import Foundation
import NekkoKit
import NekkoProtocol
import SwiftUI

/// The real chat and chat list against one memory-only computer whose chat watches a PR, a timer and
/// a Claude Code task. It cancels them as the computer does: Nekko's own at once, Claude Code's a
/// moment later. `-watchersList` shows the list, `-watchersOne` leaves only the PR watch,
/// `-watchersFail` refuses to cancel. No credentials, sockets or saved files.
struct WatchersFixture: View {
    private static var flags: [String] { ProcessInfo.processInfo.arguments }
    @State private var store = ComputersStore(
        store: WatchersSecrets(), makeConnection: { _ in WatchersConnection(one: flags.contains("-watchersOne"), fails: flags.contains("-watchersFail")) },
        deviceName: { "Test iPhone" }, deriveKey: { _, _ in Data(repeating: 0, count: 32) }, offlineFiles: nil)
    @Environment(Prefs.self) private var prefs
    @State private var path: [Route] = []
    @State private var ready = false

    var body: some View {
        NavigationStack(path: $path) {
            if ready { if Self.flags.contains("-watchersList") { ChatsView(path: $path) } else { ChatView(sessionId: "ship") } }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            // Watching is a status group: an earlier fixture may have saved another grouping.
            if Self.flags.contains("-watchersList") { prefs.chatListView = .standard }
            store.load()
            _ = try? await store.pair(PairingLink(
                relayUrl: "ws://localhost:1440", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff",
                hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=", pair: "ABCD2345"))
            if let id = store.activeId { store.rename(id, to: "Studio Mac") }
            ready = true
        }
    }
}

private final class WatchersSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class WatchersConnection: RemoteConnection, @unchecked Sendable {
    private let lock = NSLock()
    private var onStatus: (@Sendable (RelayStatus) -> Void)?
    private var watches: [(id: String, view: JSONValue)]
    private let fails: Bool
    private let now = Int64(Date().timeIntervalSince1970 * 1000)

    init(one: Bool, fails: Bool) {
        self.fails = fails
        let pr: JSONValue = ["id": "w-pr", "kind": "pr", "url": "https://github.com/example/project/pull/555", "status": "active",
                             "deadlineAt": .int(now + 42 * 60_000 + 30_000), "auto": true, "checks": "pending"]
        let timer: JSONValue = ["id": "w-timer", "kind": "timer", "status": "active", "deadlineAt": .int(now + 18 * 60_000 + 30_000)]
        let task: JSONValue = ["id": "toolu_1", "kind": "background", "name": "Wait for the deploy to finish", "status": "active",
                               "startedAt": .int(now - 12 * 60_000), "deadlineAt": 0]
        watches = one ? [("w-pr", pr)] : [("w-pr", pr), ("w-timer", timer), ("toolu_1", task)]
    }

    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?,
                     onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { self.onStatus = onStatus }
    }
    func connect() { lock.withLock { onStatus }?(RelayStatus(.online)) }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.sessionGet:
            return ["id": "ship", "title": "Ship the release", "providerId": "claude", "modelId": "claude-opus-5-5", "updatedAt": .int(now), "messages": [
                ["id": "q", "role": "user", "content": "Merge it when it's green and check the deploy"],
                ["id": "a", "role": "assistant", "content": "The PR is up and its checks are running. I'll merge it once they pass, then make sure the deploy goes through."]
            ]]
        case Channels.sessionWatches:
            return .array(lock.withLock { watches.map(\.view) })
        case Channels.sessionsSummaries:
            let left = lock.withLock { watches.map(\.id) }
            return [
                ["id": "ship", "title": "Ship the release", "modelId": "claude-opus-5-5", "updatedAt": .int(now - 120_000), "exchangeCount": 2,
                 "activeWatchCount": .int(Int64(left.filter { $0.hasPrefix("w-") }.count)), "backgroundWatchCount": left.contains("toolu_1") ? 1 : 0],
                ["id": "week", "title": "Plan the week", "updatedAt": .int(now - 86_400_000), "exchangeCount": 1]
            ]
        case Channels.sessionCancelWatch:
            if fails { throw RelayError("The computer did not answer.") }
            let id = args.last?.string ?? ""
            try await Task.sleep(nanoseconds: 400_000_000)
            if id == "toolu_1" {
                Task { try? await Task.sleep(nanoseconds: 4_000_000_000); self.drop(id) }
            } else { drop(id) }
            return true
        case Channels.workspaceList, Channels.providersList: return []
        default: return .null
        }
    }

    private func drop(_ id: String) { lock.withLock { watches.removeAll { $0.id == id } } }
}
#endif
