import Foundation
import NekkoProtocol

/// What Advanced Configurations reads and changes: an open chat (`ChatModel`), or New chat's choices
/// before there is a chat (`NewChatSettings`), so both phones' panels stay one panel (#5724).
@MainActor
public protocol AdvancedChat: Sendable {
    /// The chat as it is, or as the choices would start it.
    var session: Session? { get }
    var runOptions: [String: JSONValue] { get }
    var providerId: String? { get }
    var running: Bool { get }
    var skills: [SkillSummary] { get }
    var disabledTools: [String] { get }
    var allowedMcpTools: [String] { get }
    var knownRecipients: [String] { get }
    var hasGrants: Bool { get }

    func loadSkills() async
    func tools() async throws -> [ToolInfo]
    func setRunOption(_ key: String, _ value: JSONValue) async throws
    func setTool(_ name: String, on: Bool) async throws
    func setApproachSkill(_ name: String, on: Bool) async throws
    func setSavedPrompt(_ id: String, on: Bool) async throws
    func setMcpServer(_ id: String, on: Bool) async throws
    func setConnector(_ kind: String, on: Bool) async throws
    func revokeAlwaysAllowed(_ tool: String) async throws
    func forgetRecipient(_ recipient: String) async throws

    func foldersToPick() async throws -> [WorkspaceFolder]
    func addSavedFolder(_ folder: WorkspaceFolder) async throws -> String
    func addTypedFolder(_ path: String) async throws -> String
    func removeFolder(_ id: String) async throws
}

extension AdvancedChat {
    public var runOptions: [String: JSONValue] { session?.runOptions ?? [:] }
    public var disabledTools: [String] { session?.disabledTools ?? [] }
}

extension ChatModel: AdvancedChat {}

/// New chat's Advanced settings: every change goes to the draft, and to the computer when the chat starts.
public struct NewChatSettings: AdvancedChat {
    private let store: ComputersStore
    /// The choices now, read from the screen that holds them.
    private let current: @MainActor () -> NewChatStart
    public let providerId: String?
    public let skills: [SkillSummary]
    private let load: @MainActor () async -> Void
    private let set: @MainActor (String, JSONValue) -> Void
    /// The main folder and the others, as chosen here.
    private let setFolders: @MainActor (String?, [String]) -> Void

    public init(store: ComputersStore, providerId: String?, skills: [SkillSummary], current: @escaping @MainActor () -> NewChatStart,
                loadSkills: @escaping @MainActor () async -> Void, set: @escaping @MainActor (String, JSONValue) -> Void,
                setFolders: @escaping @MainActor (String?, [String]) -> Void) {
        self.store = store
        self.providerId = providerId
        self.skills = skills
        self.current = current
        self.load = loadSkills
        self.set = set
        self.setFolders = setFolders
    }

    public var session: Session? { current().session }
    public var running: Bool { false }
    public var allowedMcpTools: [String] { [] }
    public var knownRecipients: [String] { [] }
    public var hasGrants: Bool { false }

    public func loadSkills() async { await load() }

    public func tools() async throws -> [ToolInfo] {
        guard store.conn == .online else { throw RelayError("Reconnect to see this computer’s tools.") }
        return ToolInfo.list(try await store.remote().call(Channels.toolsList))
    }

    public func setRunOption(_ key: String, _ value: JSONValue) async throws { set(key, value) }

    public func setTool(_ name: String, on: Bool) async throws {
        var off = disabledTools.filter { $0 != name }
        if !on { off.append(name) }
        put("disabledTools", off)
    }

    public func setApproachSkill(_ name: String, on: Bool) async throws {
        put("approachSkills", ChatConfigurationRules.picked(session?.approachSkills ?? [], name, on: on))
    }

    public func setSavedPrompt(_ id: String, on: Bool) async throws {
        put("savedPromptIds", ChatConfigurationRules.picked(session?.savedPromptIds ?? [], id, on: on))
    }

    public func setMcpServer(_ id: String, on: Bool) async throws {
        put("disabledMcpServers", ChatConfigurationRules.offList(session?.disabledMcpServers ?? [], id, on: on))
    }

    public func setConnector(_ kind: String, on: Bool) async throws {
        put("disabledConnectors", ChatConfigurationRules.offList(session?.disabledConnectors ?? [], kind, on: on))
    }

    private func put(_ key: String, _ list: [String]) { set(key, .array(list.map(JSONValue.string))) }

    /// A chat that doesn't exist has allowed nothing yet.
    public func revokeAlwaysAllowed(_ tool: String) async throws {}
    public func forgetRecipient(_ recipient: String) async throws {}

    // MARK: Folders

    /// The computer's saved folders not chosen yet; the ones last seen while it is out of reach.
    public func foldersToPick() async throws -> [WorkspaceFolder] {
        let saved = store.conn == .online ? try await store.refreshWorkspaces() : store.workspaces
        let now = current()
        return ChatEnvironment.pickable(saved, primary: now.workspaceId, supporting: now.supportingWorkspaceIds)
    }

    public func addSavedFolder(_ folder: WorkspaceFolder) async throws -> String {
        add(folder.id)
        return ChatEnvironment.note(folder: folder.name, at: folder.path ?? folder.name)
    }

    /// A path typed on the phone is saved on the computer first, which asks for Face ID.
    public func addTypedFolder(_ path: String) async throws -> String {
        let p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty else { throw RelayError("Type the folder’s path on the computer.") }
        guard store.conn == .online else { throw RelayError("Reconnect to add a folder by its path.") }
        guard let folder = try await store.addWorkspaceFolder(path: p) else {
            throw RelayError("Couldn’t add \(p): the computer doesn’t list it as a folder.")
        }
        return try await addSavedFolder(folder)
    }

    /// The first folder is the main one, as on the computer.
    private func add(_ id: String) {
        let now = current()
        guard let main = now.workspaceId else { return setFolders(id, now.supportingWorkspaceIds.filter { $0 != id }) }
        if let ids = ChatEnvironment.supporting(adding: id, primary: main, supporting: now.supportingWorkspaceIds) { setFolders(main, ids) }
    }

    /// Taking out the main folder makes the next one the main folder.
    public func removeFolder(_ id: String) async throws {
        let now = current()
        let others = now.supportingWorkspaceIds.filter { $0 != id }
        if now.workspaceId == id { setFolders(others.first, Array(others.dropFirst())) } else { setFolders(now.workspaceId, others) }
    }

    /// Makes a folder already in the chat its main one; the old main folder stays in the chat.
    public func makeMain(_ id: String) {
        let now = current()
        guard now.workspaceId != id else { return }
        setFolders(id, ((now.workspaceId.map { [$0] } ?? []) + now.supportingWorkspaceIds).filter { $0 != id })
    }
}
