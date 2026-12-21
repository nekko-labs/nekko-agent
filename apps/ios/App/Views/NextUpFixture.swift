#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// Next up (#5368) over an in-memory computer (`-uiTestNextUp`): the side panel's Next up row opens the real
/// screen, whose to-dos and notes a stand-in engine keeps as `notebook.rs` does, answering `notebook:update`
/// with the whole notebook and announcing each change as `notebook:changed`. No relay, keys or network.
@MainActor
struct NextUpFixture: View {
    @State private var path: [Route] = []
    @State private var feedback = false
    @State private var store = ComputersStore(
        store: NextUpFixtureSecrets(),
        makeConnection: { NextUpFixtureConnection(config: $0) },
        deviceName: { "Test iPhone" },
        deriveKey: { _, _ in Data(repeating: 7, count: 32) },
        stayConnected: true)
    @State private var ready = false

    var body: some View {
        SidePanelHost(go: { r in if let r { path.append(r) } else { path.removeAll() } }, edgeSwipe: false) {
            NavigationStack(path: $path) {
                ZStack {
                    Color.clear
                    if ready {
                        List { Text("Agents on Studio Mac") }
                            .navigationTitle("Agents")
                            .toolbar {
                                ToolbarItem(placement: .topBarLeading) { ComputerMenu(path: $path, feedback: $feedback) }
                            }
                    }
                }
                .navigationDestination(for: Route.self) { route in
                    if case .nextUp = route { NextUpView() }
                }
            }
        }
        .environment(store)
        .task {
            guard !ready else { return }
            store.load()
            let key = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="
            let link = PairingLink(relayUrl: "wss://fixture.invalid", room: "cccc", key: "00112233445566778899aabbccddeeff",
                                   hostKey: key, pair: nil, alts: [])
            if let id = try? await store.pair(link) { store.rename(id, to: "Studio Mac") }
            for _ in 0..<20 { await Task.yield() }
            ready = true
            // `-uiTestNextUpOpen`: straight to the screen, for evidence of the screen alone.
            if ProcessInfo.processInfo.arguments.contains("-uiTestNextUpOpen") { path = [.nextUp] }
        }
    }
}

private final class NextUpFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class NextUpFixtureConnection: RemoteConnection, @unchecked Sendable {
    let config: RelayConfig
    private let lock = NSLock()
    private var onStatus: (@Sendable (RelayStatus) -> Void)?
    private var onEvent: (@Sendable (String, JSONValue) -> Void)?
    private var onWelcome: (@Sendable (WelcomedDevice) -> Void)?
    private var book: Notebook

    init(config: RelayConfig) {
        self.config = config
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let hour: Int64 = 3_600_000
        let empty = ProcessInfo.processInfo.arguments.contains("-uiTestNextUpEmpty")
        book = empty ? Notebook() : Notebook(
            todos: [
                NotebookTodo(id: "fx-pricing", text: "Review the pricing page copy", createdAt: now - 30 * hour),
                NotebookTodo(id: "fx-invoice", text: "Send the March invoice", done: true, createdAt: now - 40 * hour, doneAt: now - 2 * hour),
                NotebookTodo(id: "fx-venue", text: "Book the venue for Friday", createdAt: now - 20 * hour),
            ],
            notes: [
                NotebookNote(id: "fx-ideas", text: "Ideas for the brief: lead with what waits longest.", createdAt: now - 50 * hour,
                             updatedAt: now - 26 * hour),
                NotebookNote(id: "fx-launch", text: "Launch checklist\n- Post on Tuesday\n- Tell the team", createdAt: now - 10 * hour,
                             updatedAt: now - hour),
            ])
    }

    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?,
                     onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {
        lock.withLock { self.onStatus = onStatus; self.onEvent = onEvent; self.onWelcome = onWelcome }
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
        case Channels.notebookGet:
            return lock.withLock { Self.view(book) }
        case Channels.notebookUpdate:
            let ops = try (args.first?.array ?? []).map(Self.op)
            let (doc, event) = lock.withLock { () -> (JSONValue, (@Sendable (String, JSONValue) -> Void)?) in
                book = book.applying(ops)
                return (Self.view(book), onEvent)
            }
            event?(Events.notebookChanged, doc)
            return doc
        default:
            return .null
        }
    }

    /// The notebook as the engine answers it: each item without its kind.
    private static func view(_ b: Notebook) -> JSONValue {
        func plain(_ op: NotebookOp) -> JSONValue {
            guard case .object(var o) = op.json["item"] ?? .null else { return .null }
            o["kind"] = nil
            return .object(o)
        }
        return ["todos": .array(b.todos.map { plain(.put(.todo($0))) }), "notes": .array(b.notes.map { plain(.put(.note($0))) })]
    }

    private static func op(_ v: JSONValue) throws -> NotebookOp {
        switch v.str("op") {
        case "put":
            guard let item = v["item"] else { break }
            let kind = item.str("kind")
            let one = Notebook.from(["todos": kind == "todo" ? [item] : [], "notes": kind == "note" ? [item] : []])
            if let t = one?.todos.first { return .put(.todo(t)) }
            if let n = one?.notes.first { return .put(.note(n)) }
        case "remove":
            if let kind = NotebookKind(rawValue: v.str("kind") ?? ""), let id = v.str("id") { return .remove(kind, id) }
        default:
            break
        }
        throw RelayError("Not allowed from a paired phone (value-invalid): That to-do or note is not valid.", fromComputer: true)
    }
}
#endif
