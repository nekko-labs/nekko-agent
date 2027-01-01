#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit

/// Real New chat, with an offline draft and no pairing or network side effects.
struct NewChatFixture: View {
    @Environment(ComputersStore.self) private var store
    @State private var path: [Route] = []
    @State private var ready = false

    /// `-uiTestLimits 83`: the fixture account's session is that much spent, and its week less.
    private var fixtureLimits: [String: JSONValue] {
        guard let spent = UserDefaults.standard.object(forKey: "uiTestLimits").flatMap({ Double("\($0)") }) else { return [:] }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return ["fixture": ["planType": "team", "windows": [
            ["id": "session", "label": "Current session", "usedPercent": .double(spent), "resetAt": .int(now + 5_160_000), "status": "allowed"],
            ["id": "week", "label": "This week", "usedPercent": 31, "resetAt": .int(now + 3 * 86_400_000), "status": "allowed"],
        ]]]
    }

    @ViewBuilder var body: some View {
        if ProcessInfo.processInfo.arguments.contains("-uiTestDraftSelection") {
            DraftSelectionFixture()
        } else {
            composerFixture
        }
    }

    private var composerFixture: some View {
        NavigationStack {
            if ProcessInfo.processInfo.arguments.contains("-uiTestVoiceChat") {
                VoiceChatFixture()
            } else if ProcessInfo.processInfo.arguments.contains("-uiTestImageChat") {
                ImageChatFixture()
            } else if ProcessInfo.processInfo.arguments.contains("-uiTestReusableNewChat") {
                AutomaticMachineFixture(reusable: true)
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
            let args = ProcessInfo.processInfo.arguments
            if !["-uiTestImageChat", "-uiTestVoiceChat", "-uiTestReusableNewChat", "-uiTestAutomatic"].contains(where: args.contains) && !firstModelLimitFixture {
                // The draft's model and its effort catalog: since #5122 the effort levels come from the catalog,
                // so without it the model chip has no effort to show.
                let level = { (e: String) -> JSONValue in ["effort": .string(e)] }
                store.seedModelsForUITest(providers: [["id": "fixture", "kind": "anthropic", "label": "Claude API", "enabled": true]], models: [
                    "fixture": [["id": "claude-opus-5-5", "name": "Claude Opus 5.5",
                                 "effort": ["levels": [level("low"), level("medium"), level("high"), level("max")], "default": "medium"]]],
                ], limits: fixtureLimits)
            }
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
                // `-uiTestManyChats 1500`: that many chats on each of three computers, and an unsent message with a photo (#5956).
                let many = UserDefaults.standard.integer(forKey: "uiTestManyChats")
                let scrollableNotes = ProcessInfo.processInfo.arguments.contains("-uiTestScrollableNewChatNotes")
                if many > 0 || scrollableNotes {
                    prefs.firstPromptIntroSeen = true
                    if !scrollableNotes { prefs.firstMessageSent = true }
                    store.seedManyChatsFixture(each: scrollableNotes ? 0 : many)
                    let photo = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 900)).jpegData(withCompressionQuality: 0.8) { c in
                        UIColor.systemIndigo.setFill()
                        c.fill(CGRect(x: 0, y: 0, width: 600, height: 900))
                    }
                    let text = scrollableNotes ? (1...12).map { "Draft line \($0)" }.joined(separator: "\n") : ""
                    let onCredits = ProcessInfo.processInfo.arguments.contains("-uiTestFableOnCredits")
                    let modelId = onCredits ? "claude-fable-5-1" : "claude-opus-5-6"
                    store.drafts.set(DraftStore.newChat, Draft(text: text, images: ["data:image/jpeg;base64," + photo.base64EncodedString()], providerId: "personal", modelId: modelId))
                    if onCredits {
                        store.seedModelsForUITest(providers: [["id": "personal", "kind": "claude-code", "label": "Claude subscription", "enabled": true,
                                                               "account": ["signedIn": true, "plan": "pro"]]],
                                                  models: ["personal": [["id": .string(modelId), "name": "Claude Fable 5.1"]]])
                    } else if let spent = UserDefaults.standard.object(forKey: "uiTestLimits").flatMap({ Double("\($0)") }) {
                        // `-uiTestLimits 72`: the account's session is that much spent, for the limit line over a tall draft.
                        store.seedModelsForUITest(providers: [["id": "personal", "kind": "anthropic", "label": "Claude API", "enabled": true]],
                                                  models: ["personal": [["id": "claude-opus-5-6", "name": "Claude Opus 5.6"]]],
                                                  limits: ["personal": ["windows": [["id": "session", "label": "Current session", "usedPercent": .double(spent),
                                                                                     "resetAt": .int(Int64(Date().timeIntervalSince1970 * 1000) + 5_160_000), "status": "allowed"]]]])
                    }
                    return
                }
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
    @State private var picked: (String, String)?

    var body: some View {
        // A ZStack, not a Group: an empty Group never appears, so its task would never run.
        ZStack {
            Color.clear
            if ready { ModelPicker(selected: picked ?? (accounts ? ("personal", "opus") : ("anthropic", "claude-opus-5-5"))) { picked = ($0, $1) } }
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
                ], limits: [
                    "personal": ["windows": [["id": "session", "label": "Current session", "usedPercent": 8, "status": "allowed"]]],
                    "acme": ["windows": [["id": "session", "label": "Current session", "usedPercent": 88, "status": "allowed"]]],
                ])
                ready = true
                return
            }
            if ProcessInfo.processInfo.arguments.contains("-uiTestModelSetup") {
                store.seedModelsForUITest(providers: [
                    ["id": "anthropic", "kind": "anthropic", "label": "Claude API", "enabled": true],
                    ["id": "nekko-engine", "kind": "llamacpp", "label": "Model Server", "enabled": true],
                ], models: [
                    "anthropic": [["id": "claude-opus-5-5", "name": "Claude Opus 5.5"]],
                    "nekko-engine": [["id": "qwen3:8b", "providerId": "nekko-engine", "name": "Qwen3 8B", "loaded": true]],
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
    var reusable = false
    @Environment(AppModel.self) private var app
    @State private var cloud = reusableCloud()
    @State private var openedChat: String?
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
            if ready {
                if reusable {
                    Group {
                        if let openedChat { ChatView(sessionId: openedChat) }
                        else { NewChatView(path: $path, opened: { openedChat = $0 }) }
                    }.environment(store).environment(cloud)
                }
                else { NewChatView(path: $path).environment(store) }
            }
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
            // New Chat opens from the last paired computer, not Automatic routing.
            app.prefs.chatsFilter = reusable ? store.activeId : nil
            if let id = store.activeId { app.prefs.lastFolder[id] = nil }
            if reusable {
                app.prefs.firstPromptIntroSeen = true
                app.prefs.firstMessageSent = true
                store.drafts.clear(DraftStore.newChat)
            } else if !firstModelLimitFixture {
                store.drafts.set(DraftStore.newChat, Draft(text: "Explain this local model", providerId: "mac-ollama", modelId: "qwen3:8b"))
            }
            ready = true
        }
    }
}

@MainActor
private func reusableCloud() -> CloudSync {
    let secrets = AutomaticMachineSecrets()
    if ProcessInfo.processInfo.arguments.contains("-uiTestReusableCasey") {
        secrets.set("cloud.token", "fixture-token")
        secrets.set("cloud.state", """
        {"account":{"id":"fixture-account","email":"casey@example.test","plan":"free","canSync":false},"cursor":0,"revisions":{},"waiting":false,"machines":false}
        """)
    }
    return CloudSync(api: URL(string: "https://fixture.invalid")!, http: ReusableProfileHTTP(),
                     secrets: secrets, files: nil, deviceLabel: "Test iPhone",
                     key: { fatalError("New Chat evidence does not use sync keys") })
}

private struct ReusableProfileHTTP: CloudHTTP {
    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        guard method == "GET", url.path == "/v1/account/profile" else { return (404, Data()) }
        return (200, Data(#"{"displayName":"Casey Example"}"#.utf8))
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
    private var fixtureSend: JSONValue?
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
                let reset: JSONValue = 1796337600000
                return ["windows": [
                    ["id": "shared", "label": "7-day", "usedPercent": 12, "resetAt": reset],
                    ["id": "astra", "label": "5-hour", "usedPercent": 35, "resetAt": reset, "scope": "model", "modelFamily": "astra"],
                    ["id": "sol", "label": "1-day", "usedPercent": 42, "resetAt": reset, "scope": "model", "modelFamily": "sol"],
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
        case Channels.skillsRunnable:
            guard ProcessInfo.processInfo.arguments.contains("-uiTestReusableNewChat"), config.room == "aaaa" else { return [] }
            return [["name": "review", "description": "Review a change", "category": "Skills", "source": "user"]]
        case Channels.settingsGet:
            guard ProcessInfo.processInfo.arguments.contains("-uiTestReusableNewChat") else { return .null }
            let prompts: JSONValue = config.room == "aaaa" ? [["id": "outline", "name": "outline", "body": "Outline the next release."]] : []
            return ["prompts": prompts, "defaultProviderId": .string(provider), "defaultModelId": "qwen3:8b"]
        case Channels.sessionCreate, Channels.sessionSetOptions, Channels.sessionGet:
            guard ProcessInfo.processInfo.arguments.contains("-uiTestReusableNewChat") else { return .null }
            var session: JSONValue = ["id": "fixture-reusable-chat", "title": "Reuse fixture", "providerId": .string(provider), "modelId": "qwen3:8b"]
            if let sent = lock.withLock({ fixtureSend }), let clientId = sent["clientMessageId"] {
                let signature = "Host received \(sent["skill"]?.str("name") ?? "no skill"): \(sent["skill"]?.str("input") ?? "no input")"
                session = ["id": "fixture-reusable-chat", "title": "Reuse fixture", "providerId": .string(provider), "modelId": "qwen3:8b",
                           "clientMessageIds": .array([clientId]), "messages": [["id": "received", "role": "assistant", "content": .string(signature)]]]
                // A plain first message, as a computer keeps it, with a reply that is already there (#5186).
                if ProcessInfo.processInfo.arguments.contains("-uiTestChatStart") {
                    let typed = sent.str("content") ?? sent.str("text") ?? sent.str("prompt") ?? ""
                    session = ["id": "fixture-reusable-chat", "title": "Weekend in Kyoto", "providerId": .string(provider), "modelId": "qwen3:8b",
                               "clientMessageIds": .array([clientId]),
                               "messages": [["id": "first", "role": "user", "content": .string(typed)],
                                            ["id": "reply", "role": "assistant", "content": "Start in Higashiyama before the crowds, then walk the Philosopher’s Path to Ginkaku-ji.\n\nOn the second day, take the train to Arashiyama and see the bamboo grove at opening time."]]]
                }
            }
            return session
        case Channels.chatSend:
            guard ProcessInfo.processInfo.arguments.contains("-uiTestReusableNewChat") else { return .null }
            lock.withLock { fixtureSend = args.first }
            return .null
        case Channels.workspaceList:
            return [["id": "project", "name": "Project", "path": "/fixture/project"]]
        default: return .null
        }
    }
}

#endif
