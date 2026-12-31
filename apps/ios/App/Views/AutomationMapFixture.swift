#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Isolated Automations map over in-memory computers (`-uiTestAutomationMap`). Everything is made up: a Studio Mac
/// that answers, a Travel laptop that is either answering or asleep with the list this phone last read from it,
/// and a chat that answers with a drafted change or a new automation. Nothing leaves the process.
@MainActor
struct AutomationMapFixture: View {
    @State private var store = ComputersStore(
        store: MapSecrets(),
        makeConnection: { MapConnection(config: $0) },
        deviceName: { "Test iPhone" },
        deriveKey: { _, _ in Data(repeating: 7, count: 32) },
        stayConnected: true)
    @State private var ready = false

    var body: some View {
        NavigationStack {
            if ready {
                AutomationsView().navigationDestination(for: Route.self) { route in
                    switch route {
                    case .automationQuestion(let id): AutomationQuestionView(runId: id)
                    case .chat(let id): Text("Chat \(id)").accessibilityIdentifier("fixture.chat")
                    default: EmptyView()
                    }
                }
            }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            UserDefaults.standard.set(true, forKey: "automation_office_dismissed")
            store.changeSigner = SoftwareChangeSigner()
            store.load()
            let key = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="
            // The laptop is paired first so the Studio Mac, paired last, is the one that is connected and active.
            if !ProcessInfo.processInfo.arguments.contains("-uiTestAutomationMapOneComputer") {
                let second = PairingLink(relayUrl: "wss://fixture.invalid", room: "cccc", key: "00112233445566778899aabbccddeeff", hostKey: String(key.dropLast(2)) + "A=", pair: nil, alts: [])
                if let id = try? await store.pair(second) {
                    store.rename(id, to: "Travel laptop")
                    if ProcessInfo.processInfo.arguments.contains("-uiTestAutomationMapAsleep") {
                        store.keepAutomationRows(.init(at: Date().addingTimeInterval(-3 * 3600), rows: MapConnection.laptopRows), for: id)
                    }
                }
            }
            let link = PairingLink(relayUrl: "wss://fixture.invalid", room: "bbbb", key: "00112233445566778899aabbccddeeff", hostKey: key, pair: nil, alts: [])
            if let id = try? await store.pair(link) { store.rename(id, to: "Studio Mac") }
            for _ in 0..<20 { await Task.yield() }
            await store.refresh()
            ready = true
        }
    }
}

private final class MapSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class MapConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
    private var onStatus: (@Sendable (RelayStatus) -> Void)?
    private var onEvent: (@Sendable (String, JSONValue) -> Void)?
    private var onWelcome: (@Sendable (WelcomedDevice) -> Void)?
    private var updated = false
    private var askedOnce = false
    init(config: RelayConfig) { self.config = config }

    private static let flags = ProcessInfo.processInfo.arguments
    private static func has(_ f: String) -> Bool { flags.contains(f) }
    private var laptop: Bool { config.room == "cccc" }

    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?, onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { self.onStatus = onStatus; self.onEvent = onEvent; self.onWelcome = onWelcome }
    }
    func connect() {
        let (status, welcome) = lock.withLock { (onStatus, onWelcome) }
        if laptop && Self.has("-uiTestAutomationMapAsleep") { status?(RelayStatus(.connecting)); return }
        welcome?(WelcomedDevice(id: config.deviceId, name: config.deviceName, platform: "ios", protocolVersion: 1))
        status?(RelayStatus(.online))
    }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    // MARK: Made-up automations

    private static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    private static func wf(_ id: String, _ name: String, _ shape: [String], status: String? = "success", ran: Int64 = 5 * 3_600_000, next: Int64? = nil, enabled: Bool = true) -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "name": .string(name), "enabled": .bool(enabled), "stepCount": .int(Int64(shape.count)),
                                       "shape": .array(shape.map(JSONValue.string)), "lastRunAt": .int(now - ran)]
        if let status { o["lastStatus"] = .string(status) }
        if let next { o["nextRunAt"] = .int(now + next) }
        return .object(o)
    }

    static let laptopRows: [ListedAutomation] = [
        ListedAutomation(id: "brief", name: "Weekly calendar brief", lastRunAt: now - 86_400_000, lastStatus: "success", nextRunAt: now + 86_400_000,
                         shape: ["start:schedule", "action:gcal", "prompt", "action:gmail"]),
        ListedAutomation(id: "scan", name: "File scanned receipts", enabled: true, shape: ["start:schedule", "prompt", "action:gdrive"]),
    ]

    private var workflows: JSONValue {
        if laptop {
            return .array([Self.wf("brief", "Weekly calendar brief", ["start:schedule", "action:gcal", "prompt", "action:gmail"], ran: 86_400_000, next: 86_400_000),
                           Self.wf("scan", "File scanned receipts", ["start:schedule", "prompt", "action:gdrive"], status: nil)])
        }
        if Self.has("-uiTestAutomationMapMany") {
            let apps = ["gmail", "slack", "github", "linear", "gcal", "gdrive"]
            return .array((0..<100).map { i in
                Self.wf("m\(i)", "Automation \(i)", i % 3 == 0 ? ["start:git:github", "shell", "action:\(apps[i % 6])"] : i % 3 == 1 ? ["start:schedule", "prompt", "action:\(apps[i % 6])"] : ["start:connector:\(apps[i % 6])", "prompt"],
                        status: i % 11 == 0 ? "running" : i % 7 == 0 ? "failure" : "success", next: i % 3 == 1 ? 3_600_000 : nil)
            })
        }
        return .array([
            Self.wf("report", "Monthly report", ["start:schedule", "prompt", "action:gmail", "approve"], status: "failure", ran: 6 * 3_600_000, next: 18 * 3_600_000),
            Self.wf("mail", "Morning mail", ["start:schedule", "prompt", "action:slack"], next: 3 * 3_600_000),
            Self.wf("bugs", "File new bug reports", ["start:connector:gmail", "prompt", "approve", "action:linear"], ran: 3_600_000),
            Self.wf("checks", "Pull request checks", ["start:git:github", "shell", "prompt", "action:github"], status: "running", ran: 60_000),
            .object(["id": "legacy", "name": "Legacy chores", "enabled": true, "stepCount": 2, "lastRunAt": .int(Self.now - 86_400_000), "lastStatus": "success", "nextRunAt": .int(Self.now + 7_200_000)]),
        ])
    }

    private var tasks: JSONValue {
        laptop || Self.has("-uiTestAutomationMapMany") ? [] : [["id": "receipts", "title": "File scanned receipts", "kind": "recurring", "status": "active",
                                                                "nextRunAt": .int(Self.now + 7_200_000), "waitingSince": .int(Self.now - 60_000)]]
    }

    private func flow(_ id: String) throws -> JSONValue {
        let bumped = lock.withLock { updated }
        let stale = Self.has("-uiTestAutomationMapChanged")
        switch id {
        case "report":
            return ["workflow": ["id": "report", "name": "Monthly report", "enabled": true, "updatedAt": .int(stale ? 7 : bumped ? 6 : 5),
                                 "triggers": [["id": "t1", "kind": "schedule", "cron": bumped ? "0 10 * * 1-5" : "7 9 * * *"]],
                                 "steps": [["id": "check", "kind": "prompt", "name": "Check against the brief", "run": "Compare the numbers with the brief and list anything missing."],
                                           ["id": "draft", "kind": "action", "name": "Write the email", "run": "gmail.createDraft"],
                                           ["id": "ask", "kind": "approve", "name": "Review and send", "run": "{{steps.draft.output}}"]]],
                    "runs": [["id": "r1", "status": "failure", "startedAt": .int(Self.now - 6 * 3_600_000),
                              "steps": [["stepId": "check", "status": "success", "attempt": 1, "startedAt": 1], ["stepId": "draft", "status": "failure", "attempt": 1, "startedAt": 2, "error": "no"]]]]]
        case "bugs":
            return ["workflow": ["id": "bugs", "name": "File new bug reports", "enabled": true, "updatedAt": 3,
                                 "triggers": [["id": "t1", "kind": "connector", "connector": "gmail", "event": "message"]],
                                 "steps": [["id": "a", "kind": "prompt", "name": "Is it a bug?", "run": "Decide whether this message reports a bug."],
                                           ["id": "b", "kind": "approve", "name": "Confirm before filing", "run": "Create an issue?"],
                                           ["id": "c", "kind": "action", "name": "Create an issue", "run": ["hidden": true]],
                                           ["id": "d", "kind": "shell", "name": ["hidden": true], "run": ["hidden": true, "hint": "tracker.example"]]]], "runs": []]
        case "legacy":
            throw RelayError("Not allowed from a paired phone (channel-denied): \(Channels.automationsFlow)", fromComputer: true)
        default:
            return ["workflow": ["id": .string(id), "name": .string(id), "enabled": true, "updatedAt": 1, "triggers": [["id": "t", "kind": "schedule", "intervalMs": 3_600_000]],
                                 "steps": [["id": "s", "kind": "prompt", "name": "Work on it", "run": "Do it."]]], "runs": []]
        }
    }

    private func answerChat(_ text: String) {
        let handler = lock.withLock { onEvent }
        let sid = "chat1"
        func send(_ o: [String: JSONValue]) { handler?(Events.agentEvent, .object(o.merging(["sessionId": .string(sid)]) { a, _ in a })) }
        let isNew = text.lowercased().contains("new automation")
        let silent = text.lowercased().contains("say nothing")
        Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if silent { return send(["type": "done"]) }
            send(["type": "text", "delta": "Here is "])
            send(["type": "text", "delta": isNew ? "a new automation." : "a change for you."])
            let automation: JSONValue = isNew
                ? ["kind": "new", "at": .int(Self.now), "draft": ["name": "Weekday digest", "triggers": [["id": "n", "kind": "schedule", "cron": "0 8 * * 1-5"]],
                    "steps": [["id": "a", "kind": "prompt", "name": "Summarise the mail", "run": "Summarise it."], ["id": "b", "kind": "action", "name": "Post it", "run": "slack.postMessage"]]],
                   "refused": Self.has("-uiTestAutomationMapRefused") ? "This model does not run on its own." : nil].compactMapValuesNull()
                : ["kind": "change", "at": .int(Self.now), "workflowId": "report", "name": "Monthly report", "updatedAt": 5,
                   "atComputer": Self.has("-uiTestAutomationMapAtComputer") ? true : nil,
                   "patch": ["triggers": [["id": "n2", "kind": "schedule", "cron": "0 10 * * 1-5"]],
                             "steps": [["keep": "check", "set": ["name": "Read the brief"]], ["keep": "draft"], ["keep": "ask"],
                                       ["add": ["id": "tell", "kind": "action", "name": "Tell Slack it is sent", "run": "slack.postMessage"]]]]].compactMapValuesNull()
            send(["type": "tool_result", "result": ["toolCallId": "call1", "output": "Drafted.", "automation": automation]])
            send(["type": "done"])
        }
    }

    func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.workflowUpdate:
            guard proof != nil else { throw RelayError("Not allowed from a paired phone (proof-required): \(channel)", fromComputer: true) }
            if Self.has("-uiTestAutomationMapFirstTime"), lock.withLock({ let first = !askedOnce; askedOnce = true; return first }) {
                throw RelayError("Not allowed from a paired phone (automations-ask): \(channel)", fromComputer: true)
            }
            if Self.has("-uiTestAutomationMapLostReply") { lock.withLock { updated = true }; throw RelayError("The connection was lost.") }
            lock.withLock { updated = true }
            return ["id": args.first ?? "report", "updatedAt": 6]
        case Channels.workflowCreate:
            guard proof != nil else { throw RelayError("Not allowed from a paired phone (proof-required): \(channel)", fromComputer: true) }
            return ["id": "w-new"]
        default: return ["registered": true]
        }
    }

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.settingsGet:
            return ["experimental": ["newAutomations": .bool(!Self.has("-uiTestAutomationMapOff"))], "defaultProviderId": "p", "defaultModelId": "m"]
        case Channels.workflowsList: return workflows
        case Channels.tasksList: return tasks
        case Channels.automationsFlow: return try flow(args.first?.string ?? "")
        case Channels.automationsWaiting:
            guard Self.has("-uiTestAutomationMapWaiting") else { return [] }
            return [["runId": "invoice", "workflowId": "w-invoice", "name": "Send the monthly invoice", "step": "Send the invoice to Mori Design?", "hash": "h", "text": "Hello",
                     "askedAt": .int(Self.now - 60_000), "expiresAt": .int(Self.now + 86_400_000), "files": []]]
        case Channels.sessionCreate: return ["id": "chat1", "title": "", "messages": []]
        case Channels.sessionGet: return ["id": "chat1", "messages": []]
        case Channels.chatSend:
            answerChat(args.first?.str("text") ?? "")
            return .null
        case Channels.workflowRun, Channels.taskRunNow: return ["id": "run1"]
        default: return .null
        }
    }
}

private extension Dictionary where Key == String, Value == JSONValue {
    /// A fixture's optional parts are written as null and dropped here.
    func compactMapValuesNull() -> JSONValue { .object(filter { !$0.value.isNull }) }
}
#endif
