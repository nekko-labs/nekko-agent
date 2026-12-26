#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// `-uiTestUsageEvidence`: the real Usage and limits screen over an in-memory computer that
/// answers with synthetic amounts. Nothing leaves the simulator and no secret, key or account
/// exists. `-uiTestUsageLimit80` and `-uiTestUsageLimit100` add a monthly limit at that level.
/// Compiled out of release builds, and only routed to from a `-uiTest` launch argument.
@MainActor
struct UsageEvidenceFixture: View {
    @State private var store = ComputersStore(
        store: UsageEvidenceSecrets(),
        makeConnection: { UsageEvidenceConnection(config: $0) },
        deviceName: { "Test iPhone" },
        deriveKey: { _, _ in Data(repeating: 7, count: 32) },
        stayConnected: true)
    @State private var phone = PhoneChats(secrets: UsageEvidenceSecrets(), files: nil, http: FixturePhoneHTTP())
    @State private var ready = false

    var body: some View {
        NavigationStack {
            if ready { UsageView() }
        }
        .environment(store)
        .environment(phone)
        .task {
            guard !ready else { return }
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

private final class UsageEvidenceSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class UsageEvidenceConnection: RemoteConnection, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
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
        let arguments = ProcessInfo.processInfo.arguments
        switch channel {
        case Channels.usageSummary:
            let at100 = arguments.contains("-uiTestUsageLimit100")
            let capped = at100 || arguments.contains("-uiTestUsageLimit80")
            var spending: JSONValue = ["month": "2026-12", "reportedUsd": 30, "estimatedUsd": 12, "peerUsd": at100 ? 8 : 0,
                                       "cacheNetUsd": 6, "codeModeNetUsd": 4, "unpricedRecords": 0]
            if capped, case .object(var o) = spending {
                o["limitUsd"] = 50
                o["alertPercent"] = .int(at100 ? 100 : 80)
                spending = .object(o)
            }
            return ["totalInput": 1_800_000, "totalOutput": 420_000, "totalCost": 42,
                    "byModel": [["model": "claude-opus-5-5", "input": 900_000, "output": 210_000, "cost": 0, "subscription": true],
                                ["model": "gpt-5", "input": 900_000, "output": 210_000, "cost": 42]],
                    "daily": [["date": "2026-12-24", "input": 300_000, "output": 70_000, "cost": 7],
                              ["date": "2026-12-25", "input": 500_000, "output": 120_000, "cost": 12]],
                    "spending": spending]
        case Channels.providersList:
            return [["id": "claude", "kind": "anthropic", "label": "Claude", "enabled": true, "auth": "subscription"],
                    ["id": "openai", "kind": "openai", "label": "OpenAI", "enabled": true]]
        case Channels.limitsGet:
            guard args.first?.string == "claude" else { return .null }
            return ["planType": "max", "updatedAt": 1_793_800_000_000,
                    "windows": [["id": "five_hour", "label": "5 hours", "usedPercent": 42, "status": "allowed"],
                                ["id": "seven_day", "label": "Week", "usedPercent": 18, "status": "allowed"]]]
        default: return .null
        }
    }
}
#endif
