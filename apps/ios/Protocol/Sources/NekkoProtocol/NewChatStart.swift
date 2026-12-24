import Foundation

/// New chat's settings before the chat exists (#5724): the computer's starred configuration, the one
/// picked over it, and what was changed by hand. `session` is the chat they would make, so New chat shows
/// the same Advanced rows an open chat does; `toSend` is what the computer is asked for once it exists.
/// Android's twin is `NewChatStart.kt`; change both together.
public struct NewChatStart: Equatable, Sendable {
    /// The configuration the computer starts every chat in.
    public var starred: SavedMode?
    /// The one picked for this chat, applied over it; nil when that is the starred one.
    public var picked: SavedMode?
    /// The model picked runs in the cloud: a configuration can't then block the internet.
    public var cloudModel: Bool
    /// The settings changed by hand, by their `session:setOptions` key.
    public var options: [String: JSONValue]
    public var mode: String?
    public var effort: String?
    public var workspaceId: String?
    public var supportingWorkspaceIds: [String]

    public init(starred: SavedMode? = nil, picked: SavedMode? = nil, cloudModel: Bool = false, options: [String: JSONValue] = [:],
                mode: String? = nil, effort: String? = nil, workspaceId: String? = nil, supportingWorkspaceIds: [String] = []) {
        self.starred = starred
        self.picked = picked?.id == starred?.id ? nil : picked
        self.cloudModel = cloudModel
        self.options = options
        self.mode = mode
        self.effort = effort
        self.workspaceId = workspaceId
        self.supportingWorkspaceIds = supportingWorkspaceIds
    }

    public var configuration: SavedMode? { picked ?? starred }

    // MARK: Keys

    /// Settings that name something on one computer: they do not follow the draft to another.
    static let ofOneComputer: Set<String> = ["approachSkills", "savedPromptIds", "disabledTools", "disabledMcpServers", "disabledConnectors"]
    /// Settings no configuration holds: picking one leaves them.
    static let ofNoConfiguration: Set<String> = ["readOtherChats", "savedPromptIds"]
    /// Every setting New chat can change by hand, beside the model, effort and Approvals.
    static let keys: Set<String> = ofOneComputer.union(ofNoConfiguration)
        .union(["gitIsolation", "memory", "incognito", "offline", "orchestrationMode", "toolApproach", "autoModel", "cloudOnly"])
    /// The ones the computer takes only with this phone's signature (`PHONE_GUARDED_OPTION_KEYS`).
    static let guarded: Set<String> = ["gitIsolation", "memory", "incognito", "readOtherChats", "offline", "cloudOnly",
                                       "disabledTools", "disabledMcpServers", "disabledConnectors"]

    /// `options` without anything New chat does not set (a draft from another version).
    public static func known(_ options: [String: JSONValue]) -> [String: JSONValue] { options.filter { keys.contains($0.key) } }

    /// What stays of the choices when a configuration is picked: only what it does not cover.
    public static func afterPicking(_ options: [String: JSONValue]) -> [String: JSONValue] {
        options.filter { ofNoConfiguration.contains($0.key) }
    }

    /// What stays when the chat moves to another computer.
    public static func afterMoving(_ options: [String: JSONValue]) -> [String: JSONValue] {
        options.filter { !ofOneComputer.contains($0.key) }
    }

    /// Whether any of these needs Face ID or the passcode.
    public static func needsConfirming(_ options: [String: JSONValue]) -> Bool { options.keys.contains { guarded.contains($0) } }

    // MARK: The chat it makes

    /// The chat as the configurations alone would start it.
    private var base: [String: JSONValue] {
        // A chat that never chose starts on Fusion, in its own worktree.
        var o: [String: JSONValue] = ["id": "new-chat", "title": "", "executionMode": "worktree", "autoModel": true, "autoProviderSwitch": true]
        if let starred {
            Self.put(starred.options, on: &o, cloudModel: false)
            // Incognito is a choice for one chat: no chat starts in it by itself.
            o["incognito"] = false
            // An offline chat stays on its model.
            if starred.options.offline && starred.options.models != .fusion { o["autoModel"] = false }
        }
        if let picked {
            let place = o["executionMode"]
            Self.put(picked.options, on: &o, cloudModel: cloudModel)
            // A Sandbox is set up on the computer: a configuration picked here leaves where the chat runs.
            if picked.options.executionMode == "sandbox" { o["executionMode"] = place }
        }
        if let id = configuration?.id { o["savedModeId"] = .string(id) }
        return o
    }

    /// `sessionPatchForMode`, for what the phone knows of a configuration.
    private static func put(_ c: SavedModeOptions, on o: inout [String: JSONValue], cloudModel: Bool) {
        func list(_ v: [String]) -> JSONValue { .array(v.map(JSONValue.string)) }
        o["executionMode"] = .string(c.executionMode)
        o["mode"] = .string(c.mode.rawValue)
        if !(cloudModel && c.offline) { o["offline"] = .bool(c.offline) }
        o["incognito"] = .bool(c.incognito)
        o["disabledTools"] = list(c.disabledTools)
        if let v = c.effort { o["effort"] = .string(v.rawValue) }
        if let v = c.disabledMcpServers { o["disabledMcpServers"] = list(v) }
        if let v = c.disabledConnectors { o["disabledConnectors"] = list(v) }
        if let v = c.approachSkills { o["approachSkills"] = list(v) }
        if let v = c.memory { o["memory"] = .string(v) }
        if let v = c.guidance { o["guidance"] = .string(v) }
        if let v = c.orchestrationMode { o["orchestrationMode"] = .string(v) }
        if let v = c.toolApproach { o["toolApproach"] = .string(v) }
        switch c.models {
        case .cloud: o["cloudOnly"] = true
        case .fusion: o["cloudOnly"] = false; o["autoModel"] = true; o["autoProviderSwitch"] = true
        case .local: o["cloudOnly"] = false
        case nil: break
        }
    }

    private func made(_ o: [String: JSONValue]) -> Session {
        Session.from(.object(o)) ?? Session(id: "new-chat", title: "", providerId: nil, modelId: nil, workspaceId: nil, mode: nil,
                                            messages: [], omittedMessages: 0, queue: [], updatedAt: 0)
    }

    /// The chat these choices make, with no messages yet.
    public var session: Session {
        var o = base
        for (key, value) in options { o[key] = value }
        // A Sandbox works on its own copy: there is no worktree to choose.
        if let own = options["gitIsolation"]?.bool, o["executionMode"]?.string != "sandbox" { o["executionMode"] = own ? "worktree" : "unified" }
        if let mode { o["mode"] = .string(mode) }
        if let effort { o["effort"] = .string(effort) }
        if let workspaceId { o["workspaceId"] = .string(workspaceId) }
        if !supportingWorkspaceIds.isEmpty { o["supportingWorkspaceIds"] = .array(supportingWorkspaceIds.map(JSONValue.string)) }
        return made(o)
    }

    /// What was changed from the configuration, in words ("memory", "approvals"); empty for a chat with none.
    public var changed: [String] {
        guard configuration != nil else { return [] }
        func options(_ s: Session) -> SavedModeOptions { SavedModes.optionsOf(s, defaultMode: .guardrails, defaultEffort: nil) }
        return SavedModes.differences(options(made(base)), options(session))
    }

    /// The set choices no summary of a configuration names, in words, for Simple's last line: none is a surprise.
    public var alsoSet: [String] {
        let s = session
        func count(_ n: Int, _ one: String, _ many: String) -> String? { n == 0 ? nil : "\(n) \(n == 1 ? one : many)" }
        return [
            s.executionMode == "unified" ? "no worktree" : nil,
            s.readOtherChats == false ? "other chats not read" : nil,
            count(s.approachSkills?.count ?? 0, "skill", "skills"),
            count(s.savedPromptIds.count, "saved prompt", "saved prompts"),
            count(s.disabledMcpServers?.count ?? 0, "MCP server off", "MCP servers off"),
            count(s.disabledConnectors?.count ?? 0, "connector off", "connectors off"),
            options["orchestrationMode"] == nil ? nil : "orchestration",
        ].compactMap { $0 }
    }

    // MARK: What the computer is asked for

    /// The choices, with a picked configuration's own privacy spelled out: were the computer to turn the
    /// configuration down, the chat must not go ahead without it.
    public var toSend: [String: JSONValue] {
        var o = options
        guard let c = picked?.options else { return o }
        if c.incognito && o["incognito"] == nil { o["incognito"] = true }
        if c.offline && !cloudModel && o["offline"] == nil { o["offline"] = true }
        return o
    }

    /// The part of `options` the chat does not already have. Naming a guarded setting asks for Face ID even
    /// when it changes nothing, so one already as chosen is left out.
    public static func missing(_ options: [String: JSONValue], from chat: Session) -> [String: JSONValue] {
        func names(_ v: JSONValue) -> [String] { (v.array ?? []).compactMap(\.string) }
        func same(_ v: JSONValue, _ list: [String]?) -> Bool { names(v).sorted() == (list ?? []).sorted() }
        func on(_ key: String) -> Bool { chat.runOptions[key]?.bool == true }
        return options.filter { key, value in
            switch key {
            case "gitIsolation":
                guard let mode = chat.executionMode else { return true }
                return mode != "sandbox" && (mode == "worktree") != (value.bool == true)
            case "incognito", "offline", "cloudOnly": return on(key) != (value.bool == true)
            case "readOtherChats": return (chat.readOtherChats != false) != (value.bool == true)
            case "memory": return (chat.runOptions[key]?.string ?? "all") != value.string
            case "disabledTools": return !same(value, chat.disabledTools)
            case "disabledMcpServers": return !same(value, chat.disabledMcpServers)
            case "disabledConnectors": return !same(value, chat.disabledConnectors)
            // The order added is the order they run in.
            case "approachSkills": return names(value) != (chat.approachSkills ?? [])
            case "savedPromptIds": return names(value) != chat.savedPromptIds
            default: return true
            }
        }
    }
}
