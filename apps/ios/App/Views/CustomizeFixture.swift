#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Customize over an in-memory computer that keeps the tone it is sent. `-customizeOld`: one from
/// before it took a tone. `-customizeRefuses`: one that turns the change down.
@MainActor
struct CustomizeFixture: View {
    @State private var store = ComputersStore(
        store: CustomizeSecrets(), makeConnection: { CustomizeConnection(config: $0) },
        deviceName: { "Test iPhone" }, deriveKey: { _, _ in Data(repeating: 7, count: 32) }, stayConnected: true)
    @State private var ready = false

    var body: some View {
        NavigationStack {
            ZStack { if ready { CustomizeView() } }
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .simpleMode: SimpleModeSettingsView()
                    case .accessibility: AccessibilitySettingsView()
                    default: EmptyView()
                    }
                }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            store.load()
            let key = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="
            let link = PairingLink(relayUrl: "wss://fixture.invalid", room: "bbbb", key: "00112233445566778899aabbccddeeff", hostKey: key, pair: nil, alts: [])
            if let id = try? await store.pair(link) { store.rename(id, to: "MacBook Pro") }
            for _ in 0..<20 { await Task.yield() }
            await store.refresh()
            ready = true
        }
    }
}

private final class CustomizeSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class CustomizeConnection: RemoteConnection, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
    private var tone: JSONValue = "Friendly"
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
        let flags = ProcessInfo.processInfo.arguments
        switch channel {
        case Channels.settingsUpdate where flags.contains("-customizeRefuses"):
            throw RelayError("Changes from this phone are off.")
        case Channels.settingsGet, Channels.settingsUpdate:
            if let next = args.first?["agentTone"] { lock.withLock { tone = next } }
            return flags.contains("-customizeOld") ? ["theme": "dark"] : ["theme": "dark", "agentTone": lock.withLock { tone }]
        default: return .null
        }
    }
}
#endif
