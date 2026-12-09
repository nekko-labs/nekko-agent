#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Real New chat, with an offline draft and no pairing or network side effects.
struct NewChatFixture: View {
    @Environment(ComputersStore.self) private var store
    @State private var path: [Route] = []
    @State private var ready = false

    @ViewBuilder var body: some View {
        if ProcessInfo.processInfo.arguments.contains("-uiTestDraftSelection") {
            DraftSelectionFixture()
        } else {
            composerFixture
        }
    }

    private var composerFixture: some View {
        NavigationStack {
            if ProcessInfo.processInfo.arguments.contains("-uiTestImageChat") {
                ImageChatFixture()
            } else if ProcessInfo.processInfo.arguments.contains("-uiTestAutomatic") || firstModelLimitFixture {
                AutomaticMachineFixture()
            } else if ready {
                NewChatView(path: $path)
            }
        }
        .task {
            let starred = ProcessInfo.processInfo.arguments.contains("-uiTestStarredDraft")
            store.drafts.set(DraftStore.newChat, Draft(text: starred ? "Review both folders" : "", providerId: "fixture", modelId: "claude-opus-5-5",
                                                     workspaceId: starred ? "app" : nil, useDefaultFolders: starred ? true : nil,
                                                     supportingWorkspaceIds: starred ? ["docs"] : []))
            ready = true
        }
    }
}

/// Only supplies data. The actual root, stack, list and destination handle every tap.
private struct DraftSelectionFixture: View {
    @Environment(Prefs.self) private var prefs
    @State private var store = ComputersStore(store: AutomaticMachineSecrets(),
        makeConnection: { AutomaticMachineConnection(config: $0) }, deviceName: { "Test iPhone" })

    var body: some View {
        RootView().environment(store)
            .task {
                guard !store.ready else { return }
                prefs.chatListView = .standard
                store.load()
                store.seedParityFixture()
                store.drafts.set("draft", Draft(text: "Reply only in A new idea"))
            }
    }
}

/// The computer's model picker over one cloud and one local provider (`-uiTestModelTabs`),
/// seeded as if the computer had sent them, with no pairing or network.
struct ModelTabsFixture: View {
    @Environment(ComputersStore.self) private var store
    @State private var ready = false
    /// `-uiTestClaudeAccounts`: two Claude accounts on one login instead.
    private let accounts = ProcessInfo.processInfo.arguments.contains("-uiTestClaudeAccounts")

    var body: some View {
        // A ZStack, not a Group: an empty Group never appears, so its task would never run.
        ZStack {
            Color.clear
            if ready { ModelPicker(selected: accounts ? ("personal", "opus") : ("anthropic", "claude-opus-5-5")) { _, _ in } }
        }
        .task {
            if accounts {
                // One Claude login with a personal plan and an organization seat (#2488), synthetic.
                let account = { (scope: String, name: String, plan: String) -> JSONValue in
                    ["signedIn": true, "email": "alex@example.test", "scope": .string(scope), "name": .string(name), "plan": .string(plan)]
                }
                store.seedModelsForUITest(providers: [
                    ["id": "personal", "kind": "claude-code", "label": "Claude subscription", "enabled": true, "account": account("personal", "Personal", "max")],
                    ["id": "acme", "kind": "claude-code", "label": "Claude subscription · account-2", "enabled": true, "account": account("organization", "Acme Inc", "team")],
                ], models: [
                    "personal": [["id": "opus", "name": "Claude Opus"], ["id": "sonnet", "name": "Claude Sonnet"]],
                    "acme": [["id": "opus", "name": "Claude Opus"], ["id": "sonnet", "name": "Claude Sonnet"]],
                ])
                ready = true
                return
            }
            store.seedModelsForUITest(providers: [
                ["id": "anthropic", "kind": "anthropic", "label": "Claude API", "enabled": true],
                ["id": "ollama", "kind": "ollama", "label": "Ollama", "enabled": true],
            ], models: [
                "anthropic": [["id": "claude-opus-5-5", "name": "Claude Opus 5.5"], ["id": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5"]],
                "ollama": [["id": "qwen3:8b", "name": "Qwen3 8B", "loaded": true]],
            ])
            ready = true
        }
    }
}

private var firstModelLimitFixture: Bool { ProcessInfo.processInfo.arguments.contains("-uiTestFirstModelLimit") }

/// Two scripted fleet links; nothing reaches a relay, a model server or the Keychain.
@MainActor
private struct AutomaticMachineFixture: View {
    @Environment(AppModel.self) private var app
    @State private var store = ComputersStore(
        store: AutomaticMachineSecrets(),
        makeConnection: { AutomaticMachineConnection(config: $0) },
        deviceName: { "Test iPhone" },
        deriveKey: { _, _ in Data(repeating: 7, count: 32) },
        stayConnected: true)
    @State private var path: [Route] = []
    @State private var ready = false

    var body: some View {
        ZStack {
            Color.clear
            if ready { NewChatView(path: $path).environment(store) }
        }
        .task {
            guard !ready else { return }
            store.load()
            // Two computers, two host keys: a known host key is the same computer re-paired.
            let hostKeys = ["bbbb": "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=",
                            "aaaa": String(repeating: "A", count: 87) + "="]
            let hosts = firstModelLimitFixture ? [("bbbb", "Studio Mac")] : [("bbbb", "Studio Mac"), ("aaaa", "MacBook")]
            for (room, name) in hosts {
                let hostKey = hostKeys[room]!
                let link = PairingLink(relayUrl: "wss://fixture.invalid", room: room,
                                       key: "00112233445566778899aabbccddeeff", hostKey: hostKey, pair: nil)
                if let id = try? await store.pair(link) { store.rename(id, to: name) }
                for _ in 0..<20 { await Task.yield() }
                await store.refresh()
            }
            app.prefs.chatsFilter = nil
            if let id = store.activeId { app.prefs.lastFolder[id] = nil }
            if !firstModelLimitFixture {
                store.drafts.set(DraftStore.newChat, Draft(text: "Explain this local model", providerId: "mac-ollama", modelId: "qwen3:8b"))
            }
            ready = true
        }
    }
}

private final class AutomaticMachineSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class AutomaticMachineConnection: RemoteConnection, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
    private var quotaReads = 0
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
        let busy = config.room == "aaaa" || ProcessInfo.processInfo.arguments.contains("-uiTestAllBusy")
        let provider = config.room == "aaaa" ? "mac-ollama" : "studio-ollama"
        if firstModelLimitFixture {
            switch channel {
            case Channels.providersList:
                return [["id": "fixture-chatgpt", "kind": "chatgpt", "label": "ChatGPT subscription", "enabled": true]]
            case Channels.modelsList:
                return [["id": "gpt-6.2-astra", "name": "GPT-6.2 Astra"], ["id": "gpt-6.2-sol", "name": "GPT-6.2 Sol"]]
            case Channels.limitsGet:
                guard args.first?.string == "fixture-chatgpt" else { return .null }
                let reads = lock.withLock { quotaReads += 1; return quotaReads }
                // Only an actual reread can surface the new percent; a picker read alone cannot update the composer.
                let reset: JSONValue = 1796337600000
                return ["windows": [
                    ["id": "shared", "label": "7-day", "usedPercent": 12, "resetAt": reset],
                    ["id": "astra", "label": "5-hour", "usedPercent": .int(reads >= 2 ? 35 : 21), "resetAt": reset, "scope": "model", "modelFamily": "astra"],
                    ["id": "sol", "label": "1-day", "usedPercent": .int(reads >= 4 ? 42 : 24), "resetAt": reset, "scope": "model", "modelFamily": "sol"],
                    ["id": "other", "label": "30-day", "usedPercent": 91, "resetAt": reset, "scope": "model", "modelFamily": "other"],
                ]]
            default: break
            }
        }
        switch channel {
        case "activity:state":
            // Long enough for a loaded runner to launch and read "Finding a free computer"
            // first: 3 s was not, once (#3060).
            if ProcessInfo.processInfo.arguments.contains("-uiTestSlowAuto") { try await Task.sleep(for: .seconds(10)) }
            return ["userActive": .bool(busy), "chatActive": false, "headless": false, "strain": []]
        case Channels.providersList:
            return [["id": .string(provider), "kind": "ollama", "label": "Ollama", "enabled": true]]
        case Channels.modelsList:
            return [["id": "qwen3:8b", "name": "Qwen3 8B", "loaded": true]]
        case Channels.workspaceList:
            return [["id": "project", "name": "Project", "path": "/fixture/project"]]
        default: return .null
        }
    }
}

#endif
