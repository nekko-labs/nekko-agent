import Foundation

// Saved modes on the iPhone (#5140, decision 0187): the paired computer's one list of named bundles
// of a chat's settings, its star, and what a chat's settings say about the mode it is in. Mirrors
// `packages/shared/src/saved-modes.ts` and Android's `SavedModes.kt`; nothing is stored on the
// phone, every change goes through `savedModes:apply` and `savedModes:edit`.

/// Where a chat's models run (`ModelScope` in shared). Named apart from the model picker's `ModelScope` tabs.
public enum ModeModels: String, CaseIterable, Sendable {
    case cloud, fusion, local

    /// The words the summary uses for it.
    public var label: String {
        switch self {
        case .cloud: "cloud models"
        case .fusion: "local + cloud"
        case .local: "local models"
        }
    }
}

/// A chat's settings in saved-mode form (`SavedModeOptions`). A field the computer left unset (a mode
/// saved before it was per chat) or the phone cannot see is nil and matches any value.
public struct SavedModeOptions: Equatable, Sendable {
    /// `worktree`, `unified` or `sandbox`.
    public var executionMode: String
    public var mode: PcSettings.ChatMode
    public var offline: Bool
    public var incognito: Bool
    public var disabledTools: [String] = []
    public var effort: Effort? = nil
    public var models: ModeModels? = nil
    public var memory: String? = nil
    public var guidance: String? = nil
    public var toolApproach: String? = nil
    public var approachSkills: [String]? = nil
    public var disabledMcpServers: [String]? = nil
    public var disabledConnectors: [String]? = nil
    public var orchestrationMode: String? = nil

    public init(executionMode: String, mode: PcSettings.ChatMode, offline: Bool, incognito: Bool, disabledTools: [String] = [],
                effort: Effort? = nil, models: ModeModels? = nil, memory: String? = nil, guidance: String? = nil,
                toolApproach: String? = nil, approachSkills: [String]? = nil, disabledMcpServers: [String]? = nil,
                disabledConnectors: [String]? = nil, orchestrationMode: String? = nil) {
        self.executionMode = executionMode
        self.mode = mode
        self.offline = offline
        self.incognito = incognito
        self.disabledTools = disabledTools
        self.effort = effort
        self.models = models
        self.memory = memory
        self.guidance = guidance
        self.toolApproach = toolApproach
        self.approachSkills = approachSkills
        self.disabledMcpServers = disabledMcpServers
        self.disabledConnectors = disabledConnectors
        self.orchestrationMode = orchestrationMode
    }

    public static func from(_ v: JSONValue?) -> SavedModeOptions {
        SavedModeOptions(
            executionMode: v?.str("executionMode") ?? "worktree",
            mode: v?.str("mode").flatMap(PcSettings.ChatMode.init(rawValue:)) ?? .guardrails,
            offline: v?.flag("offline") ?? false,
            incognito: v?.flag("incognito") ?? false,
            disabledTools: (strings(v?["disabledTools"]) ?? []).sorted(),
            effort: v?.str("effort").flatMap(Effort.init(rawValue:)),
            models: v?.str("models").flatMap(ModeModels.init(rawValue:)),
            memory: v?.str("memory"),
            guidance: v?.str("guidance"),
            toolApproach: v?.str("toolApproach"),
            approachSkills: strings(v?["approachSkills"]),
            disabledMcpServers: strings(v?["disabledMcpServers"])?.sorted(),
            disabledConnectors: strings(v?["disabledConnectors"])?.sorted(),
            orchestrationMode: v?.str("orchestrationMode"))
    }

    /// A list of strings, or nil when the key is absent (so it matches any value).
    static func strings(_ v: JSONValue?) -> [String]? { v?.array?.compactMap(\.string) }
}

/// One saved mode (`SavedMode`): `icon` is the computer's glyph name (`bolt`, `cloud`, `box`...).
public struct SavedMode: Equatable, Sendable, Identifiable {
    public let id: String
    public var name: String
    public var icon: String
    public var options: SavedModeOptions

    public init(id: String, name: String, icon: String, options: SavedModeOptions) {
        self.id = id
        self.name = name
        self.icon = icon
        self.options = options
    }

    /// The computer's list in its own order, or nil when the computer sent none (an older one).
    public static func list(_ v: JSONValue?) -> [SavedMode]? {
        v?.array?.compactMap { m in
            guard let id = m.str("id") else { return nil }
            return SavedMode(id: id, name: m.str("name") ?? id, icon: m.str("icon") ?? "bolt", options: .from(m["options"]))
        }
    }
}

/// One item of a mode's summary: which setting, its value, and the words for it (`SavedModeSummaryPart`).
public struct SavedModeSummaryPart: Equatable, Sendable {
    public let key: String
    public let value: String
    public let label: String
}

/// What a chat's settings say about the saved mode it is in.
public struct ModeState: Equatable, Sendable {
    /// False when the computer sends no saved modes (an older one): the line reads "Custom" and the sheet has no list.
    public let supported: Bool
    public let modes: [SavedMode]
    public let current: SavedModeOptions
    /// The mode the chat is in while its settings still match it.
    public var active: SavedMode? = nil
    /// The mode the chat was put in and has since moved away from, for Update and Revert.
    public var edited: SavedMode? = nil
    /// The settings that moved away from `edited`, in words ("effort", "approvals").
    public var changed: [String] = []

    /// The mode line's name: the mode, "Name (edited)", or nil for Custom.
    public var name: String? { active?.name ?? edited.map { "\($0.name) (edited)" } }

    /// The mode this chat is named by, edited or not.
    public var named: SavedMode? { active ?? edited }

    /// One icon per setting that differs from the baseline, as the desktop's Mode button draws them.
    public var parts: [SavedModeSummaryPart] { SavedModes.iconParts(current) }
}

public enum SavedModes {
    /// The longest name the computer keeps.
    public static let nameLimit = 32

    /// A chat's current settings in saved-mode form (`sessionModeOptions`).
    public static func optionsOf(_ session: Session, defaultMode: PcSettings.ChatMode, defaultEffort: Effort?) -> SavedModeOptions {
        let ro = session.runOptions
        func on(_ key: String) -> Bool { ro[key]?.bool == true }
        func text(_ key: String) -> String? { ro[key]?.string }
        let execution = session.executionMode ?? (ro["gitIsolation"]?.bool == false ? "unified" : "worktree")
        let models: ModeModels? =
            if on("offline") { .local }
            else if on("cloudOnly") { .cloud }
            // The phone is not always told `autoProviderSwitch`: Auto alone then reads as Fusion.
            else if on("autoModel") && session.autoProviderSwitch != false { .fusion }
            else { nil }
        return SavedModeOptions(
            executionMode: execution,
            // The computer forces Ask in a sandbox; read it the way the engine runs it.
            mode: execution == "sandbox" ? .ask : session.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? defaultMode,
            offline: on("offline"),
            incognito: on("incognito"),
            disabledTools: session.disabledTools.sorted(),
            effort: session.effort.flatMap(Effort.init(rawValue:)) ?? defaultEffort,
            models: models,
            memory: text("memory") ?? "all",
            guidance: text("guidance") ?? "rules",
            toolApproach: text("toolApproach"),
            approachSkills: session.approachSkills,
            disabledMcpServers: session.disabledMcpServers,
            disabledConnectors: session.disabledConnectors,
            orchestrationMode: session.orchestrationMode)
    }

    private static func same(_ a: [String]?, _ b: [String]?) -> Bool {
        guard let a, let b else { return true }
        return a.sorted() == b.sorted()
    }

    private static func differ<T: Equatable>(_ a: T?, _ b: T?) -> Bool {
        guard let a, let b else { return false }
        return a != b
    }

    /// Whether two option sets would run a chat the same way (`sameModeOptions`); a field either side leaves unset matches any.
    public static func sameOptions(_ a: SavedModeOptions, _ b: SavedModeOptions) -> Bool { differences(a, b).isEmpty }

    /// The settings in which `a` and `b` differ, in words; the rules of `sameModeOptions`.
    public static func differences(_ a: SavedModeOptions, _ b: SavedModeOptions) -> [String] {
        let sandboxed = a.executionMode == "sandbox"
        var out: [String] = []
        if a.executionMode != b.executionMode { out.append("where it runs") }
        if a.incognito != b.incognito { out.append("incognito") }
        // In a sandbox the approvals are always Ask and the container has no network.
        if !sandboxed && a.mode != b.mode { out.append("approvals") }
        if !sandboxed && a.offline != b.offline { out.append("offline") }
        if a.models != b.models { out.append("models") }
        if differ(a.effort, b.effort) { out.append("effort") }
        if !same(a.disabledMcpServers, b.disabledMcpServers) { out.append("MCP servers") }
        if !same(a.disabledConnectors, b.disabledConnectors) { out.append("connectors") }
        if !same(a.approachSkills, b.approachSkills) { out.append("skills") }
        if differ(a.memory, b.memory) { out.append("memory") }
        if differ(a.guidance, b.guidance) { out.append("project rules") }
        if differ(a.orchestrationMode, b.orchestrationMode) { out.append("orchestration") }
        if differ(a.toolApproach, b.toolApproach) { out.append("code mode") }
        if a.disabledTools.sorted() != b.disabledTools.sorted() { out.append("tools") }
        return out
    }

    /// `m`'s options with what it leaves unset filled in from the chat, so it compares only on what it pins.
    private static func filled(_ m: SavedMode, _ c: SavedModeOptions) -> SavedModeOptions {
        var o = m.options
        o.effort = o.effort ?? c.effort
        o.disabledMcpServers = o.disabledMcpServers ?? c.disabledMcpServers
        o.disabledConnectors = o.disabledConnectors ?? c.disabledConnectors
        o.models = o.models ?? c.models
        o.approachSkills = o.approachSkills ?? c.approachSkills
        o.memory = o.memory ?? c.memory
        o.guidance = o.guidance ?? c.guidance
        o.toolApproach = o.toolApproach ?? c.toolApproach
        o.orchestrationMode = o.orchestrationMode ?? c.orchestrationMode
        return o
    }

    private static func pinned(_ m: SavedMode) -> Int {
        let o = m.options
        let set: [Bool] = [o.effort != nil, o.models != nil, o.memory != nil, o.guidance != nil, o.toolApproach != nil,
                           o.approachSkills != nil, o.disabledMcpServers != nil, o.disabledConnectors != nil, o.orchestrationMode != nil]
        return set.filter { $0 }.count + 5
    }

    /// The saved mode a chat's settings match, when several fit the one that pins the most (ties keep the
    /// list's order). Only the fallback for a chat with no recorded mode (`matchSavedMode`).
    public static func match(_ modes: [SavedMode], _ current: SavedModeOptions) -> SavedMode? {
        modes.filter { sameOptions(filled($0, current), current) }
            .reduce(nil as SavedMode?) { best, m in best.map { pinned(m) > pinned($0) ? m : $0 } ?? m }
    }

    /// The saved mode a chat is in (`active`), or the one it was put in and has since moved away from
    /// (`edited`). A chat is named by the mode it was put in (`Session.savedModeId`), never by whichever
    /// mode its settings happen to fit; only a chat with no recorded mode (or whose mode was deleted)
    /// falls back to matching (`chatModeState`).
    public static func state(_ session: Session, modes: [SavedMode]?, defaultMode: PcSettings.ChatMode, defaultEffort: Effort?) -> ModeState {
        let current = optionsOf(session, defaultMode: defaultMode, defaultEffort: defaultEffort)
        guard let modes else { return ModeState(supported: false, modes: [], current: current) }
        guard let own = session.savedModeId.flatMap({ id in modes.first { $0.id == id } }) else {
            return ModeState(supported: true, modes: modes, current: current, active: match(modes, current))
        }
        let changed = differences(filled(own, current), current)
        return changed.isEmpty
            ? ModeState(supported: true, modes: modes, current: current, active: own)
            : ModeState(supported: true, modes: modes, current: current, edited: own, changed: changed)
    }

    /// Where it runs, then anything unusual, as parts (`savedModeSummaryParts`).
    public static func summaryParts(_ o: SavedModeOptions) -> [SavedModeSummaryPart] {
        let where_ = switch o.executionMode { case "sandbox": "sandbox"; case "worktree": "worktree"; default: "local" }
        // Local models are offline by definition, and a sandbox has no network.
        let offline = o.offline && o.models != .local ? (o.executionMode == "sandbox" ? "no network" : "offline") : nil
        let approvals: String? = switch o.mode { case .ask: "always ask"; case .yolo: "no restrictions"; case .guardrails: nil }
        var out = [SavedModeSummaryPart(key: "where", value: where_, label: where_)]
        if let m = o.models { out.append(.init(key: "models", value: m.rawValue, label: m.label)) }
        if let approvals { out.append(.init(key: "approvals", value: o.mode.rawValue, label: approvals)) }
        if let offline { out.append(.init(key: "offline", value: offline, label: offline)) }
        if o.incognito { out.append(.init(key: "incognito", value: "on", label: "incognito")) }
        if let e = o.effort, e != .normal { out.append(.init(key: "effort", value: e.rawValue, label: e.rawValue)) }
        if let m = o.memory, m != "all" { out.append(.init(key: "memory", value: m, label: "memory \(m)")) }
        if let g = o.guidance, g != "rules" { out.append(.init(key: "guidance", value: g, label: "rules \(g)")) }
        if o.toolApproach == "code" { out.append(.init(key: "code", value: "code", label: "code mode")) }
        return out
    }

    /// The parts the mode line draws as icons: running locally is the baseline and has none.
    public static func iconParts(_ o: SavedModeOptions) -> [SavedModeSummaryPart] {
        summaryParts(o).filter { !($0.key == "where" && $0.value == "local") }
    }

    /// What Save as new suggests: the edited mode's name and the first thing that changed.
    public static func suggestedName(_ state: ModeState) -> String {
        guard let edited = state.edited else { return "" }
        let name = state.changed.first.map { "\(edited.name), \($0)" } ?? edited.name
        return String(name.prefix(nameLimit))
    }

    // MARK: the calls

    /// `savedModes:apply` args: put the chat in the mode.
    public static func applyArgs(sessionId: String, modeId: String) -> [JSONValue] { [.string(sessionId), .string(modeId)] }

    /// `savedModes:edit` ops (always a signed Change).
    public static func saveFromChat(chatId: String, name: String, star: Bool) -> JSONValue {
        var o: [String: JSONValue] = ["kind": .string("saveFromChat"), "chatId": .string(chatId), "name": .string(name)]
        if star { o["star"] = .bool(true) }
        return .object(o)
    }
    public static func updateFromChat(chatId: String, modeId: String) -> JSONValue {
        .object(["kind": .string("updateFromChat"), "chatId": .string(chatId), "modeId": .string(modeId)])
    }
    public static func rename(modeId: String, name: String) -> JSONValue {
        .object(["kind": .string("rename"), "modeId": .string(modeId), "name": .string(name)])
    }
    public static func duplicate(modeId: String) -> JSONValue { .object(["kind": .string("duplicate"), "modeId": .string(modeId)]) }
    public static func delete(modeId: String) -> JSONValue { .object(["kind": .string("delete"), "modeId": .string(modeId)]) }
    /// Star a mode as the start of new chats; nil clears the star.
    public static func star(modeId: String?) -> JSONValue {
        .object(["kind": .string("star"), "modeId": modeId.map(JSONValue.string) ?? .null])
    }
}

/// What `savedModes:apply` answers: the updated chat, and what it could not do on a phone.
public struct SavedModeApplyResult: Equatable, Sendable {
    public let session: Session?
    /// `sandbox` when the mode would move the chat into Sandbox: set on the computer.
    public let needsComputer: String?

    public static func from(_ v: JSONValue?) -> SavedModeApplyResult {
        guard let v, v.object != nil else { return SavedModeApplyResult(session: nil, needsComputer: nil) }
        let nested = v["session"].flatMap { $0.object != nil ? $0 : nil }
        return SavedModeApplyResult(session: Session.from(nested ?? v), needsComputer: v.str("needsComputer"))
    }
}

/// What `savedModes:edit` answers: the list as it is now.
public struct SavedModeList: Equatable, Sendable {
    public let modes: [SavedMode]
    public let defaultId: String?

    public static func from(_ v: JSONValue?) -> SavedModeList? {
        guard let v, let modes = SavedMode.list(v["savedModes"]) else { return nil }
        return SavedModeList(modes: modes, defaultId: v.str("defaultSavedModeId"))
    }
}
