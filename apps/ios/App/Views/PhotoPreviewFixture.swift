#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// The real composers and chat, backed by an in-memory computer. No relay,
/// credentials, provider requests or persisted user data are used.
struct PhotoPreviewFixture: View {
    @State private var store = ComputersStore(store: PhotoFixtureSecrets(), makeConnection: { _ in PhotoFixtureConnection() },
                                              deviceName: { "Photo preview test" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) })
    @State private var ready = false
    @State private var path: [Route] = []

    var body: some View {
        NavigationStack {
            if ready {
                if ProcessInfo.processInfo.arguments.contains("-photoNewChat") {
                    NewChatView(path: $path)
                } else {
                    ChatView(sessionId: "photo-fixture")
                }
            }
        }
        .environment(store)
        .task {
            store.changeSigner = SoftwareChangeSigner()
            store.load()
            try? await store.pair(PairingLink(relayUrl: "wss://fixture.invalid", room: "a1b2c3d4e5f60718",
                                            key: "00112233445566778899aabbccddeeff",
                                            hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            await store.refresh()
            let args = ProcessInfo.processInfo.arguments
            let photos = args.contains("-duplicatePhotos") ? [Self.photos[0], Self.photos[0]] : Self.photos
            let draft = Draft(text: args.contains("-photoOnly") ? "" : "Here are the photos. What do you see?", images: photos, providerId: "fixture", modelId: "fixture")
            store.drafts.set("photo-fixture", draft)
            store.drafts.set(DraftStore.newChat, draft)
            ready = true
        }
    }

    /// Original test artwork, deliberately distinct so order/removal is visible.
    static var photos: [String] {
        [UIColor.systemTeal, UIColor.systemOrange].enumerated().map { i, color in
            let image = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 240)).image { ctx in
                color.setFill()
                ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
                UIImage(systemName: i == 0 ? "mountain.2.fill" : "sun.max.fill")?
                    .withTintColor(.white, renderingMode: .alwaysOriginal)
                    .draw(in: CGRect(x: 96, y: 56, width: 128, height: 128))
            }
            return "data:image/jpeg;base64," + image.jpegData(compressionQuality: 0.8)!.base64EncodedString()
        }
    }
}

private final class PhotoFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class PhotoFixtureConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    private let lock = NSLock()
    private var status: (@Sendable (RelayStatus) -> Void)?
    private var event: (@Sendable (String, JSONValue) -> Void)?
    private var messages: [JSONValue] = []
    /// Edit message cut the opening chat back.
    private var cut = false
    private var ids: [JSONValue] = []
    /// `-uiTestSavedModes`: the computer sends saved modes and the chat is in Phil's
    /// (`-uiTestModeEdited`: with its effort moved to Max).
    private let savedModes = ProcessInfo.processInfo.arguments.contains("-uiTestSavedModes")
    private lazy var chatMode: [String: JSONValue] = [
        "savedModeId": "phils", "mode": "yolo", "executionMode": "worktree",
        "effort": ProcessInfo.processInfo.arguments.contains("-uiTestModeEdited") ? "max" : "high",
        // Advanced's other rows (#5707): a skill, a saved prompt, one MCP server off.
        "approachSkills": ["review"], "savedPromptIds": ["tests"], "disabledMcpServers": ["browser"],
    ]

    /// The computer's MCP servers, connectors and saved prompts, as a phone receives them with the settings (#5707).
    private static let lists: [String: JSONValue] = [
        "mcpServers": [["id": "files", "name": "Files", "enabled": true], ["id": "browser", "name": "Browser", "enabled": true],
                       ["id": "figma", "name": "Figma", "enabled": false]],
        "connectors": [["kind": "github", "connected": true], ["kind": "linear", "connected": true]],
        "prompts": [["id": "tests", "name": "Run the tests", "body": "Run the full test suite before you finish."],
                    ["id": "tone", "name": "Plain words", "body": "Write for someone new to the codebase."]],
    ]

    private static func mode(_ id: String, _ name: String, _ icon: String, _ options: [String: JSONValue]) -> JSONValue {
        var o: [String: JSONValue] = ["executionMode": "worktree", "mode": "guardrails", "offline": false, "incognito": false, "disabledTools": []]
        o.merge(options) { $1 }
        return ["id": .string(id), "name": .string(name), "icon": .string(icon), "options": .object(o)]
    }

    private static let modes: [JSONValue] = [
        mode("phils", "Phil's", "bolt", ["mode": "yolo", "effort": "high"]),
        mode("night", "Night shift", "dial", ["effort": "max", "executionMode": "unified"]),
        mode("reviews", "Reviews", "cap", ["mode": "ask", "effort": "high"]),
        mode("cloud", "Cloud only", "cloud", ["models": "cloud"]),
        mode("fusion", "Fusion", "route", ["models": "fusion"]),
        mode("local", "Local only", "laptop", ["models": "local", "offline": true]),
        mode("risky-business", "Risky business", "box", ["executionMode": "sandbox", "mode": "ask", "offline": true]),
    ]

    /// `-uiTestStoppedReply`: a chat whose last reply hit the plan's limit, as it opens later.
    /// `-uiTestStoppedByPerson`: one whose last reply the person stopped. `-uiTestChoices`: one
    /// whose last reply offers choices. `-uiTestSecureRun`: one that asks for a key on the computer, and with
    /// `-uiTestSecureRunEnded` cards that ended before it. The computer's own shapes (`turnFailure`, the fences).
    private static let opening: [String: JSONValue] = {
        let args = ProcessInfo.processInfo.arguments
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        func turn(_ prompt: String, _ reply: String) -> JSONValue {
            [["id": "u1", "role": "user", "content": .string(prompt), "createdAt": .int(now - 600_000)],
             ["id": "a1", "role": "assistant", "content": .string(reply), "createdAt": .int(now - 60_000)]]
        }
        if args.contains("-uiTestStoppedReply") {
            let reset = Date(timeIntervalSinceNow: 3 * 3600)
            let words = DateFormatter()
            words.locale = Locale(identifier: "en_US_POSIX")
            words.dateFormat = "h:mma"
            return ["messages": turn("Check the long chat fade on Android too", "The fade now covers the first row. Next I run the Android tests."),
                    "turnFailure": ["message": .string("You've hit your 5-hour limit · resets \(words.string(from: reset).lowercased()) (\(TimeZone.current.identifier)) · out of usage credits"),
                                    "afterMessageId": "a1"]]
        }
        if args.contains("-uiTestStoppedByPerson") {
            return ["messages": turn("Check the long chat fade on Android too", "The fade now covers the first row. Next I run the Android tests."),
                    "turnFailure": ["message": "Stopped", "afterMessageId": "a1"]]
        }
        if args.contains("-uiTestChoices") {
            return ["messages": turn("What could we clean up in the composer?", """
            The composer works, and there are a few things worth tidying.

            ```choices
            Which cleanups should I do?
            - [x] Remove the unused `legacyAuth` flag
            - Delete the old migration scripts in `db/legacy/`
            - [x] Rename `fetchAll` to `listAll` across the client, the tests and the docs that name it
            - Add a test for **long** drafts
            ```
            """)]
        }
        if args.contains("-uiTestSecureRun") {
            let push = """
            The relay is missing Apple's push key, so iPhones get no notifications.

            ```secure-run
            Set up iPhone push notifications
            file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
            text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
            text APNS_TEAM_ID: Team ID (10 characters)
            use fly-io-api-token
            run fly secrets import -a nekko-agent-relay
            input
            APNS_KEY_P8=\"\"\"{{APNS_KEY_P8}}\"\"\"
            APNS_KEY_ID={{APNS_KEY_ID}}
            APNS_TEAM_ID={{APNS_TEAM_ID}}
            ```
            """
            let ended: [(String, String)] = [
                ("Set up push notifications for the iPhone app", push),
                ("Ran: Set up iPhone push notifications. It failed with exit code 1.", "The app name was wrong. Try it again:\n\n```secure-run\nSet up the push relay\nsecret TOKEN: Relay token\nrun fly secrets import -a relay\n```"),
                ("Ran: Set up the push relay. It worked.", "Push is on. This checks that your Stripe key works:\n\n```secure-run\nCheck the Stripe key\nsecret STRIPE_KEY: Secret key\nrun curl https://api.stripe.com/v1/balance --config -\ninput\noauth2-bearer = {{STRIPE_KEY}}\n```"),
                ("Skipped: Check the Stripe key.", "Skipped. Nothing else needs a key."),
            ]
            guard args.contains("-uiTestSecureRunEnded") else { return ["messages": turn(ended[0].0, push)] }
            return ["messages": .array(ended.enumerated().flatMap { i, t -> [JSONValue] in
                [["id": .string("u\(i + 1)"), "role": "user", "content": .string(t.0), "createdAt": .int(now - Int64(600_000 - i * 60_000))],
                 ["id": .string("a\(i + 1)"), "role": "assistant", "content": .string(t.1), "createdAt": .int(now - Int64(570_000 - i * 60_000))]]
            })]
        }
        return [:]
    }()

    /// `-uiTestFolders`: a computer with folders and repositories saved, two of them starred, and a chat with three.
    private static let manyFolders = ProcessInfo.processInfo.arguments.contains("-uiTestFolders")
    private static let folders: JSONValue = [
        ["id": "app", "name": "nekko-agent", "path": "/Users/alex/code/nekko-agent", "repo": ["provider": "github", "fullName": "nekko-labs/nekko-agent"]],
        ["id": "design", "name": "design-notes", "path": "/Users/alex/Documents/design-notes"],
        ["id": "billing", "name": "billing", "path": "/Users/alex/code/billing", "repo": ["provider": "gitlab", "fullName": "acme/payments/billing"]],
        ["id": "docs", "name": "docs", "path": "/Users/alex/code/docs"],
        ["id": "infra", "name": "infra", "path": "/Users/alex/work/infra"],
        ["id": "site", "name": "site", "path": "/Users/alex/code/site", "repo": ["provider": "github", "fullName": "nekko-labs/site"]],
        ["id": "tree", "name": "calm-teal", "path": "/Users/alex/code/nekko-agent/.git/nekko-worktrees/calm-teal"],
    ]
    private var supporting: JSONValue = manyFolders ? ["design", "billing"] : []
    private var starred: JSONValue = manyFolders ? ["app", "design"] : []

    static let suggestion = "Run the snapshot tests on iPad too, and update the reference images if the banner changed them, then tell me which ones moved and why"

    private func chat() -> JSONValue {
        lock.withLock {
            var o: [String: JSONValue] = ["id": "photo-fixture", "title": "Photo previews", "providerId": "fixture", "modelId": "fixture", "workspaceId": "app",
                                          "messages": .array(messages), "queue": [], "clientMessageIds": .array(ids), "supportingWorkspaceIds": supporting]
            if savedModes { o.merge(chatMode) { $1 } } else if let picked = chatMode["modelId"] { o["modelId"] = picked }
            if messages.isEmpty, !cut { o.merge(Self.opening) { $1 } }
            return .object(o)
        }
    }

    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?,
                     onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { status = onStatus; event = onEvent }
    }
    func connect() { lock.withLock { status }?(RelayStatus(.online)) }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    /// A signed change (the chat's folders): the fixture takes any key and proof.
    func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        channel == ChangeProof.keyChannel ? ["registered": true] : try await call(channel, args, timeout: timeout)
    }

    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.settingsGet:
            guard savedModes else { return ["defaultProviderId": "fixture", "defaultModelId": "fixture"] }
            var settings: [String: JSONValue] = ["defaultProviderId": "fixture", "defaultModelId": "fixture", "savedModes": .array(Self.modes), "defaultSavedModeId": "phils"]
            settings.merge(Self.lists) { $1 }
            settings["defaultWorkspaceIds"] = lock.withLock { starred }
            return .object(settings)
        case Channels.settingsUpdate:
            if let ids = args.first?["defaultWorkspaceIds"] { lock.withLock { starred = ids } }
            return try await call(Channels.settingsGet, [], timeout: timeout)
        case Channels.sessionSetSupportingWorkspaces:
            if args.count > 1 { lock.withLock { supporting = args[1] } }
            return chat()
        // A change from Configurations lands on the chat, as the computer saves it.
        case Channels.sessionSetOptions:
            guard savedModes || ProcessInfo.processInfo.arguments.contains("-photoBlind"), let patch = args.dropFirst().first?.object else { return chat() }
            lock.withLock { chatMode.merge(patch) { $1 } }
            return chat()
        case Channels.skillsRunnable:
            return [["name": "review", "description": "Review the change for bugs"], ["name": "plan", "description": "Plan before editing"],
                    ["name": "tidy", "description": "Tidy what you touched"]]
        case Channels.chatPending: return [:]
        case Channels.sessionGet: return chat()
        // Putting the chat in a mode: its settings become the mode's (a sandbox stays on the computer).
        case Channels.savedModesApply:
            let id = args.dropFirst().first?.string
            guard let m = Self.modes.first(where: { $0.str("id") == id }), let o = m["options"] else { return chat() }
            lock.withLock {
                chatMode["savedModeId"] = .string(id ?? "")
                chatMode["mode"] = o["mode"] ?? "guardrails"
                chatMode["effort"] = o["effort"] ?? .null
            }
            if o.str("executionMode") == "sandbox" { return ["session": chat(), "needsComputer": "sandbox"] }
            return chat()
        // The chat's folder, shown after + in the composer (#2448).
        case Channels.workspaceList: return Self.manyFolders ? Self.folders : [["id": "app", "name": "nekko-agent", "path": "/code/nekko-agent"]]
        // A model whose window the catalog reports, and the context the ring counts (phone-shaped
        // `context:preview` totals): the chat's, or what a new chat starts with.
        case Channels.providersList: return [["id": "fixture", "kind": "anthropic", "label": "Claude API", "enabled": true]]
        // `-photoBlind`: a local model that can't see the photos, beside one that can (#6060);
        // `-photoNeedsFile`: one that lacks its vision file.
        case Channels.modelsList where ProcessInfo.processInfo.arguments.contains("-photoBlind"):
            return [["id": "fixture", "name": "Qwen3 8B", "sizeBytes": 5_000_000_000, "details": ["inputModalities": "text"]],
                    ["id": "seeing", "name": "Gemma 4 E4B", "sizeBytes": 5_000_000_000, "details": ["inputModalities": "text,image"]]]
        case Channels.modelsList where ProcessInfo.processInfo.arguments.contains("-photoNeedsFile"):
            return [["id": "fixture", "name": "Qwen3.8 27B", "sizeBytes": 17_000_000_000, "details": ["inputModalities": "text", "visionFile": "missing"]]]
        case Channels.modelsList: return [["id": "fixture", "name": "Opus 5.5", "contextLength": 200000]]
        case MonitorChannels.contextPreview:
            if args.first?.string == "photo-fixture" {
                return ["usedTokens": 128400, "contextWindow": 200000,
                        "sources": ["conversation": 82100, "attached-file": 18300, "system": 14200, "guideline": 8600, "memory": 3900, "connector": 1300]]
            }
            return ["usedTokens": 11200, "contextWindow": 128000, "sources": ["system": 7200, "guideline": 2800, "memory": 1200]]
        // `-uiTestSuggestion`: after a turn, a next message long enough to wrap on any iPhone (#5241).
        case MonitorChannels.chatSuggest:
            guard ProcessInfo.processInfo.arguments.contains("-uiTestSuggestion") else { return .null }
            return ["next": .string(Self.suggestion), "options": []]
        // Edit message on the opening chat's only prompt: nothing before it is left.
        case Channels.sessionTruncate:
            lock.withLock { cut = true; messages = [] }
            return .null
        case Channels.chatSend:
            let prompt = args.first ?? .null
            lock.withLock {
                // A resume adds no message of the person's own.
                let said: [JSONValue] = prompt["resume"] == true ? [] : [["id": "saved-photo", "role": "user", "content": .string(prompt.str("text") ?? ""), "images": prompt["images"] ?? []]]
                messages = (cut ? [] : Self.opening["messages"]?.array ?? []) + said + [["id": "saved-reply", "role": "assistant", "content": "A mountain and a sun."]]
                ids = [prompt["clientMessageId"] ?? .null]
            }
            let callback = lock.withLock { event }
            callback?("agent:event", ["type": "text", "sessionId": "photo-fixture", "delta": "A mountain and a sun."])
            callback?("agent:event", ["type": "done", "sessionId": "photo-fixture"])
            return .null
        default: return .null
        }
    }
}
#endif
