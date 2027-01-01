#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// The real chat with an in-memory computer; no sockets, credentials or disk writes.
struct ChatRefreshFixture: View {
    @State private var store = ComputersStore(
        store: RefreshFixtureSecrets(), makeConnection: { _ in RefreshFixtureConnection() },
        deviceName: { "Test iPhone" }, deriveKey: { _, _ in Data(repeating: 0, count: 32) })
    @State private var reloads = RefreshFixtureReloads.shared
    @State private var ready = false
    @State private var path: [Route] = []

    var body: some View {
        NavigationStack {
            if ready {
                if ProcessInfo.processInfo.arguments.contains("-refreshReconnect") { NewChatView(path: $path) }
                else { ChatView(sessionId: "refresh-fixture") }
            }
        }
        .overlay(alignment: .topLeading) {
            if ProcessInfo.processInfo.arguments.contains("-refreshStream") {
                StreamingGeometryProbe().frame(width: 1, height: 1).allowsHitTesting(false)
            }
            // How many reloads the chat has asked for, so a test can't miss one that ends
            // before it looks for "Refreshing" (#2966).
            if ProcessInfo.processInfo.arguments.contains("-refreshCountReloads") {
                Color.clear.frame(width: 1, height: 1).allowsHitTesting(false)
                    .accessibilityElement()
                    .accessibilityLabel("Reloads")
                    .accessibilityValue("\(reloads.count)")
                    .accessibilityIdentifier("refresh.reloads")
            }
        }
        .environment(store)
        .task {
            store.load()
            _ = try? await store.pair(PairingLink(relayUrl: "ws://localhost:1440", room: "a1b2c3d4e5f60718",
                                                key: "00112233445566778899aabbccddeeff",
                                                hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=", pair: "ABCD2345"))
            if let id = store.activeId { store.rename(id, to: "Gomi") }
            ready = true
        }
    }
}

@MainActor @Observable private final class RefreshFixtureReloads {
    static let shared = RefreshFixtureReloads()
    var count = 0
}

private final class RefreshFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class RefreshFixtureConnection: RemoteConnection, @unchecked Sendable {
    private let lock = NSLock()
    var sessionPages: Bool { ProcessInfo.processInfo.arguments.contains(where: { $0 == "-refreshPages" || $0 == "-refreshLongTurns" }) }
    private var reads = 0
    /// The words streamed before the person pressed Stop (`-refreshStream`).
    private var streamed = ""
    private var stopped = false
    private var event: (@Sendable (String, JSONValue) -> Void)?
    private var status: (@Sendable (RelayStatus) -> Void)?
    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?,
                     onWelcome: (@Sendable (WelcomedDevice) -> Void)?) { lock.withLock { event = onEvent; status = onStatus } }
    /// `-refreshOnline`: the computer answers, so a stopped reply offers Continue and Edit.
    func connect() {
        guard ProcessInfo.processInfo.arguments.contains("-refreshOnline") else { return }
        lock.withLock { status }?(RelayStatus(.online))
    }
    func close() {}
    func nudge() {}
    func reconnect() {}
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}
    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        let launch = ProcessInfo.processInfo.arguments
        let smartCoding = launch.contains("-refreshSmartCoding")
        let smartGeneral = launch.contains("-refreshSmartGeneral")
        if channel == "workspace:gitStatus", smartGeneral { return ["repo": true] }
        // Also compiled against the pre-paging app by the matched evidence harness.
        if sessionPages && (channel == Channels.sessionGet || channel == "session:page") {
            // Five turns of 80 messages, nearly all tool steps: a page of them folds to one line.
            if launch.contains("-refreshLongTurns") {
                var end = 400
                if args.count > 1, case .string(let id) = args[1] { end = Int(id.dropFirst(2)) ?? 0 }
                if args.count > 1 { try await Task.sleep(for: .milliseconds(400)) }
                var limit = 40
                if args.count > 2, case .int(let n) = args[2] { limit = Int(n) }
                let from = max(0, end - limit)
                let rows: [JSONValue] = (from..<end).map { i in
                    let id = JSONValue.string("m-\(i)")
                    switch i % 80 {
                    case 0: return ["id": id, "role": "user", "content": .string("Request \(i / 80 + 1): check the next part of the project.")]
                    case 79: return ["id": id, "role": "assistant", "content": .string((1...12).map { "Result \(i / 80 + 1).\($0): this part of the project was checked and works as it should." }.joined(separator: "\n\n"))]
                    case let n where n % 2 == 1:
                        return ["id": id, "role": "assistant", "toolCalls": [["id": .string("c-\(i)"), "name": "read_file", "input": ["path": "notes.txt"]]]]
                    default: return ["id": id, "role": "tool", "toolResult": ["toolCallId": .string("c-\(i - 1)"), "output": "ok"]]
                    }
                }
                return ["id": "refresh-fixture", "title": "Project notes", "omittedMessages": .int(Int64(from)), "messages": .array(rows)]
            }
            if args.count > 1 {
                guard args[1] == .string("m-1") else { return .null }
                try await Task.sleep(for: .seconds(2))
                return ["id": "refresh-fixture", "messages": [["id": "m-0", "role": "assistant", "content": "Earlier stop"]]]
            }
            let rows: [JSONValue] = (1...40).map { i in
                ["id": .string("m-\(i)"), "role": .string(i.isMultiple(of: 2) ? "assistant" : "user"),
                 "content": .string("Project update \(i): reviewing the next steps.")]
            }
            return ["id": "refresh-fixture", "title": "Project notes", "omittedMessages": 1, "messages": .array(rows)]
        }
        if channel == Channels.chatAbort {
            // As the computer does: the turn ends with an error "Stopped", and the chat keeps what was written.
            let handler = lock.withLock { stopped = true; return event }
            handler?(Events.agentEvent, ["type": "error", "sessionId": "refresh-fixture", "message": "Stopped"])
            return .null
        }
        guard channel == Channels.sessionGet else { return .null }
        if smartCoding || smartGeneral {
            let messages: [JSONValue] = [
                ["id": "u1", "role": "user", "content": .string(smartCoding ? "Explain this Python stack trace." : "Compare flights to Osaka.")],
                ["id": "a1", "role": "assistant", "toolCalls": [["id": "check", "name": "read_file", "input": ["path": "notes.txt"]]]],
                ["id": "t1", "role": "tool", "toolResult": ["toolCallId": "check", "output": "ok"]],
                ["id": "a2", "role": "assistant", "content": "Here is what I found."],
            ]
            var sample: [String: JSONValue] = ["id": "refresh-fixture", "title": "Smart working steps", "modelId": "claude-opus-5-5",
                                                "updatedAt": 1793800000000, "messages": .array(messages)]
            if smartGeneral { sample["workspaceId"] = "code" }
            return .object(sample)
        }
        let read = lock.withLock { reads += 1; return reads }
        if read > 1 {
            await MainActor.run { RefreshFixtureReloads.shared.count = read - 1 }
            try await Task.sleep(for: .seconds(3))
        }
        // The transcript arrives after the empty chat is on screen, as from a computer far away.
        else if ProcessInfo.processInfo.arguments.contains("-refreshSlowFirstRead") { try await Task.sleep(for: .seconds(1)) }
        // The loading state held on screen for captures (the skeleton while a chat has nothing to show yet).
        else if ProcessInfo.processInfo.arguments.contains("-refreshHoldFirstRead") { try await Task.sleep(for: .seconds(600)) }
        if read == 1 && ProcessInfo.processInfo.arguments.contains("-refreshStream") {
            let handler = lock.withLock { event }
            Task {
                try? await Task.sleep(for: .seconds(4))
                let words = (1...120).map { "Streaming line \($0): the incoming answer should stay steady while words arrive.\n\n" }.joined().split(separator: " ", omittingEmptySubsequences: false)
                for word in words {
                    let going = lock.withLock { if !stopped { streamed += String(word) + " " }; return !stopped }
                    guard going else { return }
                    handler?(Events.agentEvent, ["type": "text", "sessionId": "refresh-fixture", "delta": .string(String(word) + " ")])
                    try? await Task.sleep(for: .milliseconds(70))
                }
            }
        }
        if ProcessInfo.processInfo.arguments.contains("-refreshStrategy") {
            let direct: JSONValue = ["tools": "list", "orchestration": "direct", "reason": "not-needed", "modelId": "claude-opus-5-5"]
            let coordinator: JSONValue = ["tools": "code", "orchestration": "coordinator", "reason": "requested", "modelId": "claude-opus-5-5", "subagentModelId": "claude-sonnet-5-5"]
            let messages: [JSONValue] = [
                ["id": "u1", "role": "user", "content": "Read the project brief.", "turnStrategy": direct],
                ["id": "a1", "role": "assistant", "content": "The brief calls for checking both ledgers."],
                ["id": "u2", "role": "user", "content": "What is the review cycle?", "turnStrategy": direct],
                ["id": "a2", "role": "assistant", "content": "The review cycle is 17 days."],
                ["id": "u3", "role": "user", "content": "Delegate the ledger review.", "turnStrategy": coordinator],
                ["id": "a3", "role": "assistant", "content": "The ledgers agree with the audit totals."],
            ]
            return ["id": "refresh-fixture", "title": "Ledger audit", "modelId": "claude-opus-5-5",
                    "updatedAt": 1793800000000, "messages": .array(messages)]
        }
        if ProcessInfo.processInfo.arguments.contains("-refreshAsk") {
            // A Claude Code chat's question (`AskUserQuestion`, its own wording) and a skipped one of Nekko's own.
            let ask: (String, String, JSONValue) -> JSONValue = { id, q, tool in
                ["id": .string("a-\(id)"), "role": "assistant", "content": "", "toolCalls": [["id": .string(id), "name": tool,
                 "input": ["questions": [["id": "q1", "question": .string(q), "options": [["label": "Staging"], ["label": "Production"]]]]]]]]
            }
            let messages: [JSONValue] = [
                ["id": "u1", "role": "user", "content": "Ship the release."],
                ask("ask1", "Where should the release go first?", "AskUserQuestion"),
                ["id": "r1", "role": "tool", "content": "", "toolResult": ["toolCallId": "ask1", "output":
                    "The user answered: \"Where should the release go first?\"=\"Staging\". Read the answers carefully and follow what they actually say."]],
                ask("ask2", "Should I post in the team channel?", "ask_user"),
                ["id": "r2", "role": "tool", "content": "", "toolResult": ["toolCallId": "ask2", "output":
                    "The user did not answer. Do not ask again: pick the most reasonable option, say which one you picked and why, and carry on."]],
                ["id": "a3", "role": "assistant", "content": "Staging has the release. I didn’t post in the team channel."],
            ]
            return ["id": "refresh-fixture", "title": "Ship the release", "modelId": "claude-opus-5-5",
                    "updatedAt": 1793800000000, "messages": .array(messages)]
        }
        // A reload that changes how long the chat is: long to short, or short to long (#5963).
        let count = launch.contains("-refreshShrinkOnReload") ? (read == 1 ? 30 : 2)
            : launch.contains("-refreshGrowOnReload") ? (read == 1 ? 2 : 30)
            : launch.contains("-refreshLongChat") ? 30 : 2
        var messages: [JSONValue] = (1...count).map { i in
            ["id": .string("m-\(i)"), "role": .string(i % 2 == 0 ? "assistant" : "user"),
             "content": .string(i == count ? "You are at the latest message." : "Message \(i): let’s check the refresh at the end of this chat.")]
        }
        let (cut, partial) = lock.withLock { (stopped, streamed) }
        guard cut else {
            return ["id": "refresh-fixture", "title": "Refresh from the latest", "modelId": "claude-opus-5-5",
                    "updatedAt": 1793800000000, "messages": .array(messages)]
        }
        messages.append(["id": "stopped-reply", "role": "assistant", "content": .string(partial)])
        return ["id": "refresh-fixture", "title": "Refresh from the latest", "modelId": "claude-opus-5-5",
                "updatedAt": 1793800000000, "messages": .array(messages),
                "turnFailure": ["message": "Stopped", "afterMessageId": "stopped-reply"]]
    }
}
#endif
