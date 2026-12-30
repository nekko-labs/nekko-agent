#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Isolated automation screen over an in-memory computer.
@MainActor
struct AutomationOfficeFixture: View {
    @State private var store = ComputersStore(
        store: AutomationOfficeSecrets(),
        makeConnection: { AutomationOfficeConnection(config: $0) },
        deviceName: { "Test iPhone" },
        deriveKey: { _, _ in Data(repeating: 7, count: 32) },
        stayConnected: true)
    @State private var ready = false

    var body: some View {
        NavigationStack {
            if ready {
                AutomationsView().navigationDestination(for: Route.self) { route in
                    if case .automationQuestion(let id) = route { AutomationQuestionView(runId: id) }
                }
            }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            if ProcessInfo.processInfo.arguments.contains("-uiTestAutomationOfficeReset") {
                UserDefaults.standard.removeObject(forKey: "automation_office_dismissed")
            }
            store.changeSigner = SoftwareChangeSigner()
            store.load()
            let key = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="
            let link = PairingLink(relayUrl: "wss://fixture.invalid", room: "bbbb", key: "00112233445566778899aabbccddeeff",
                                   hostKey: key, pair: nil, alts: [])
            if let id = try? await store.pair(link) { store.rename(id, to: "Studio Mac") }
            for _ in 0..<20 { await Task.yield() }
            await store.refresh()
            ready = true
        }
    }
}

private final class AutomationOfficeSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class AutomationOfficeConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
    private var taskReads = 0
    private var onStatus: (@Sendable (RelayStatus) -> Void)?
    private var onWelcome: (@Sendable (WelcomedDevice) -> Void)?
    init(config: RelayConfig) { self.config = config }
    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?, onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { self.onStatus = onStatus; self.onWelcome = onWelcome }
    }
    func connect() {
        let (status, welcome) = lock.withLock { (onStatus, onWelcome) }
        welcome?(WelcomedDevice(id: config.deviceId, name: config.deviceName, platform: "ios", protocolVersion: 1))
        status?(RelayStatus(.online))
    }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    private var answered: Set<String> = []
    private var asksAgain = false
    private func has(_ flag: String) -> Bool { ProcessInfo.processInfo.arguments.contains(flag) }

    /// The runs that wait: one shown whole, one with a password in it, one whose question changes when it is answered.
    private var questions: JSONValue {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        func run(_ id: String, _ name: String, _ step: String, _ text: String, _ more: [String: JSONValue] = [:]) -> JSONValue {
            .object(["runId": .string(id), "workflowId": .string("w-" + id), "name": .string(name), "step": .string(step), "hash": .string("h-" + id),
                     "text": .string(text), "askedAt": .int(now - 60_000), "expiresAt": .int(now + 86_400_000), "files": []]
                .merging(more) { _, new in new })
        }
        let again = lock.withLock { asksAgain }
        return .array([
            run("invoice", "Send the monthly invoice", "Send the invoice to Mori Design?",
                "To: accounts@mori.example\nSubject: Invoice 2026-12\n\nHello Mori Design,\n\nHere is the invoice for December: ¥330,000, due on January 31.\n\nThank you.",
                ["files": [["name": "invoice-2026-12.txt", "size": 74], ["name": "hours.csv", "size": 40]]]),
            run("post", "Weekly update", again ? "Post this new update?" : "Post this update?", again ? "Version 2 is out today." : "Version 2 is out.",
                ["editable": true, "changed": .bool(again), "hash": .string(again ? "h-post-2" : "h-post")]),
            run("deploy", "Renew the server", "Run this on the server?", "Sign in with [hidden]\nthen renew the certificate", ["blocked": "hidden"]),
        ].filter { q in !lock.withLock { answered.contains(q.str("runId") ?? "") } })
    }

    func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        guard channel == Channels.workflowAnswer, let id = args.first?.str("runId") else { return ["registered": true] }
        guard proof != nil else { throw RelayError("Not allowed from a paired phone (proof-required): \(channel)", fromComputer: true) }
        if id == "post", !lock.withLock({ asksAgain }) {
            lock.withLock { asksAgain = true }
            return ["ok": false, "why": "changed"]
        }
        lock.withLock { _ = answered.insert(id) }
        return ["ok": true]
    }

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.automationsWaiting:
            if has("-uiTestAutomationWaitingOldComputer") {
                throw RelayError("Not allowed from a paired phone (channel-denied): \(channel)", fromComputer: true)
            }
            return has("-uiTestAutomationWaiting") ? questions : []
        case Channels.automationsFile:
            return args.last?.int64 == 0
                ? ["path": "invoice-2026-12.txt", "name": "invoice-2026-12.txt", "size": 74, "kind": "text",
                   "content": "Invoice 2026-12\nMori Design\nDesign work, December   ¥330,000\nDue January 31"]
                : ["path": "hours.csv", "name": "hours.csv", "size": 40, "kind": "text", "content": "day,hours\n2026-12-01,7\n2026-12-02,8\n"]
        case Channels.tasksList:
            let read = lock.withLock { taskReads += 1; return taskReads }
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-uiTestAutomationOfficeError"), read > 1 {
                try await Task.sleep(nanoseconds: 5_000_000_000)
                throw RelayError("Fixture could not load automations", fromComputer: true)
            }
            if args.contains("-uiTestAutomationOfficePopulated") || args.contains("-uiTestAutomationOfficeError") {
                return [["id": "t1", "title": "Nightly tests", "kind": "recurring", "intervalMs": 86400000, "status": "active"]]
            }
            return []
        case Channels.workflowsList:
            if has("-uiTestAutomationWaitingOldComputer") {
                return [["id": "w-invoice", "name": "Send the monthly invoice", "enabled": true, "stepCount": 4, "lastStatus": "waiting"]]
            }
            if has("-uiTestAutomationWaiting") {
                return [["id": "w-invoice", "name": "Send the monthly invoice", "enabled": true, "stepCount": 4,
                         "lastStatus": .string(lock.withLock { answered.contains("invoice") } ? "running" : "waiting")],
                        ["id": "w-review", "name": "Review pull requests", "enabled": true, "stepCount": 3, "lastStatus": "success"]]
            }
            return []
        default: return .null
        }
    }
}
#endif
