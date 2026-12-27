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
            if ready { AutomationsView() }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            if ProcessInfo.processInfo.arguments.contains("-uiTestAutomationOfficeReset") {
                UserDefaults.standard.removeObject(forKey: "automation_office_dismissed")
            }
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

private final class AutomationOfficeConnection: RemoteConnection, @unchecked Sendable {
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

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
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
        case Channels.workflowsList: return []
        default: return .null
        }
    }
}
#endif
