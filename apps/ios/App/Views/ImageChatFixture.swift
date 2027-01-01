#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Native evidence only: the real views over an in-memory, signed-call computer.
/// The existing -uiTestNewChat route isolates AppModel from user data/transports.
@MainActor
struct ImageChatFixture: View {
    @State private var store: ComputersStore
    @State private var ready = false
    @State private var opened = ProcessInfo.processInfo.arguments.contains("-imageVideoChat")
    @State private var path: [Route] = []

    init() {
        let image = PhotoPreviewFixture.photos[0] // Original synthetic artwork, not a generated/provider image.
        let edited = PhotoPreviewFixture.photos[1]
        _store = State(initialValue: ComputersStore(store: ImageFixtureSecrets(),
            makeConnection: { _ in ImageFixtureConnection(image: image, edited: edited) },
            deviceName: { "Image evidence iPhone" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) }))
    }

    var body: some View {
        NavigationStack {
            if ready {
                if opened { ChatView(sessionId: "image-fixture") }
                else { NewChatView(path: $path, opened: { _ in opened = true }) }
            }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            store.load()
            store.changeSigner = SoftwareChangeSigner()
            if let id = try? await store.pair(PairingLink(relayUrl: "wss://fixture.invalid", room: "a1b2c3d4e5f60718",
                key: "00112233445566778899aabbccddeeff", hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=")) {
                store.rename(id, to: "Image Studio")
            }
            await store.refresh()
            store.drafts.set(DraftStore.newChat, Draft(text: "A mountain under a teal sky"))
            ready = true
        }
    }
}

private final class ImageFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class ImageFixtureConnection: RemoteConnection, ProofCaller, @unchecked Sendable {
    private let lock = NSLock()
    private let image: String
    private let edited: String
    private var status: (@Sendable (RelayStatus) -> Void)?
    private var params = ImageChatParams(modelId: ProcessInfo.processInfo.arguments.contains("-imageVideoChat") ? "wan-clip" : "flux-local")
    private var messages: [JSONValue] = []
    init(image: String, edited: String) {
        self.image = image
        self.edited = edited
    }
    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?, onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { status = onStatus }
    }
    func connect() { lock.withLock { status }?(RelayStatus(.online)) }
    func close() {}
    func nudge() {}
    func reconnect() { connect() }
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}

    private var session: JSONValue {
        lock.withLock { ["id": "image-fixture", "title": "Local image chat", "chatType": .string(ProcessInfo.processInfo.arguments.contains("-imageVideoChat") ? "video" : "image"), "imageParams": params.json,
                         "messages": .array(messages), "queue": []] }
    }
    private let configs = FixtureConfigurations(list: [
        ["id": "wide-flux", "name": "Wide FLUX", "mode": "photo", "params": ["modelId": "flux-local", "width": 1024, "height": 576, "steps": 4, "cfgScale": 1, "seed": -1]],
        ["id": "square-sdxl", "name": "Square SDXL", "mode": "photo", "params": ["modelId": "sdxl-local", "width": 1024, "height": 1024, "steps": 28, "cfgScale": 4, "seed": -1]],
        ["id": "story-clip", "name": "Story clip", "mode": "video", "params": ["modelId": "wan-clip", "width": 576, "height": 1024]],
    ], stars: ["photo": "wide-flux", "video": "story-clip"])

    func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        if Channels.mediaConfigurationsWrite.contains(channel) {
            guard proof != nil else { throw RelayError("Change proof required.") }
            return try configs.write(channel, args) { mode in
                let p = lock.withLock { params }.json
                var out: [String: JSONValue] = ["modelId": p["modelId"] ?? .null, "width": p["width"] ?? .null, "height": p["height"] ?? .null]
                if mode == "photo" { for k in ["steps", "cfgScale", "seed"] { out[k] = p[k] } }
                return .object(out.filter { $0.value != .null })
            }
        }
        guard channel == Channels.chatGenerateImage else { return try await call(channel, args, timeout: timeout) }
        guard proof != nil else { throw RelayError("Change proof required.") }
        let prompt = args.first?.str("prompt") ?? ""
        // With photos it is an edit (decision 0069): the reply is the second synthetic picture.
        let photos = args.first?["images"]?.array ?? []
        let size = args.first?["size"]
        lock.withLock {
            let n = messages.count
            let made: JSONValue = photos.isEmpty ? .string(image) : .string(edited)
            let generated: JSONValue = ["modelId": .string(params.modelId ?? "flux-local"),
                                        "width": size?["width"] ?? .int(Int64(params.width)),
                                        "height": size?["height"] ?? .int(Int64(params.height))]
            messages += [["id": .string("prompt-\(n)"), "role": "user", "content": .string(prompt), "images": .array(photos)],
                         ["id": .string("generated-\(n)"), "role": "assistant", "content": .string(photos.isEmpty ? "Generated local image (synthetic evidence fixture)" : "Edited local image (synthetic evidence fixture)"), "images": [made], "generated": generated]]
        }
        return session
    }
    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case Channels.appInfo:
            return ["capabilities": ["imageGeneration": .bool(!ProcessInfo.processInfo.arguments.contains("-imageOldHost"))]]
        case Channels.engineModels:
            return ProcessInfo.processInfo.arguments.contains("-imageNoModels") ? [] : [["id": "flux-local", "name": "FLUX local", "kind": "image", "format": "gguf", "state": "idle"],
                                                                                                              ["id": "sdxl-local", "name": "SDXL local", "kind": "image", "format": "gguf", "state": "idle"],
                                                                                                              ["id": "wan-clip", "name": "Wan clip", "kind": "image", "format": "gguf", "state": "idle", "video": true]]
        case Channels.sessionCreate, Channels.sessionGet: return session
        case Channels.sessionSetOptions:
            if let p = ImageChatParams.from(args.last?["imageParams"]) { lock.withLock { params = p } }
            return session
        case Channels.sessionPhoto:
            // The full size of the asked-for message's picture.
            let id = args.count > 1 ? args[1].string : nil
            return lock.withLock { messages.first { $0.str("id") == id }?["images"]?.array?.first } ?? .string(image)
        case Channels.sessionsSummaries: return [session]
        case Channels.settingsGet:
            return configs.settings
        case Channels.mediaConfigurationsApply:
            let id = args.last?.string ?? ""
            lock.withLock {
                if id == "wide-flux" { params.modelId = "flux-local"; params.width = 1024; params.height = 576; params.steps = 4; params.cfgScale = 1 }
                if id == "square-sdxl" { params.modelId = "sdxl-local"; params.width = 1024; params.height = 1024; params.steps = 28; params.cfgScale = 4 }
                if id == "story-clip" { params.modelId = "wan-clip"; params.width = 576; params.height = 1024 }
            }
            return session
        case Channels.chatPending: return [:]
        case ChangeProof.keyChannel: return ["ok": true]
        case Channels.chatGenerateImage: throw RelayError("Use the existing Change proof.")
        case Channels.chatSend, Channels.chatQueue: throw RelayError("Image prompts must never use text routing.")
        default: return .null
        }
    }
}
#endif
