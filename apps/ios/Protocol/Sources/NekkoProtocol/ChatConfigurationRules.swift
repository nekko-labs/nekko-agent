import Foundation

// What Advanced Configurations shows for a chat, and why a row is off: the desktop panel's rules
// (`apps/desktop/src/renderer/components/ModePanel.tsx`) so both phones show the same rows the same
// way. Android's twin is `ChatConfigurationRules.kt`; change both together (#5707).

/// One MCP server the computer runs (`settings.mcpServers`, as `PHONE_MCP_SERVER_VIEW`): never its command or URL.
public struct McpServerInfo: Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// On for every chat in the computer's Settings; a chat can only switch off one that is on there.
    public let enabled: Bool

    public init(id: String, name: String, enabled: Bool) {
        self.id = id
        self.name = name
        self.enabled = enabled
    }

    public static func list(_ v: JSONValue?) -> [McpServerInfo] {
        (v?.array ?? []).compactMap { m in
            guard let id = m.str("id"), let name = m.str("name") else { return nil }
            return McpServerInfo(id: id, name: name, enabled: m["enabled"]?.bool ?? true)
        }
    }
}

/// How the chat's agents delegate (`OrchestrationStrategy`), in the desktop panel's order.
public enum OrchestrationChoice: String, CaseIterable, Sendable {
    case solo, swarm, balanced

    /// The desktop's tile labels (`ORCHESTRATION_CHOICES`).
    public var label: String {
        switch self {
        case .solo: String(localized: "No subagents")
        case .swarm: String(localized: "Swarm only")
        case .balanced: String(localized: "Optimized")
        }
    }

    /// The chat's strategy (`chatStrategy`): the computer's No subagents is a ceiling, else the
    /// chat's own choice, else the computer's, else Optimized.
    public static func effective(chat: String?, computer: String?) -> OrchestrationChoice {
        if computer == Self.solo.rawValue { return .solo }
        return (chat ?? computer).flatMap(Self.init(rawValue:)) ?? .balanced
    }
}

public enum ChatConfigurationRules {
    /// The engine that runs a chat's turns, as far as the code mode and subagent rows care.
    public enum Engine: Equatable, Sendable {
        case nekko, claudeCode, agentApp, unknown

        /// From the chat's provider kind (`providers:list`, `chatEngine`): nil while the list has not placed it.
        public static func of(providerKind: String?) -> Engine {
            switch providerKind {
            case nil: .unknown
            case "claude-code": .claudeCode
            case "acp-agent": .agentApp
            default: .nekko
            }
        }
    }

    /// The facts about a chat the rows depend on.
    public struct Facts: Equatable, Sendable {
        public var sandbox = false
        public var incognito = false
        public var offline = false
        public var cloudModel = false
        public var engine: Engine = .nekko
        /// The computer's orchestration strategy (`settings.orchestration.strategy`).
        public var computerStrategy: String? = nil
        public var spawnAgentOff = false
        /// The chat has messages: where it runs is fixed (the computer refuses to move a started chat).
        public var started = false

        public init(sandbox: Bool = false, incognito: Bool = false, offline: Bool = false, cloudModel: Bool = false, engine: Engine = .nekko,
                    computerStrategy: String? = nil, spawnAgentOff: Bool = false, started: Bool = false) {
            self.sandbox = sandbox
            self.incognito = incognito
            self.offline = offline
            self.cloudModel = cloudModel
            self.engine = engine
            self.computerStrategy = computerStrategy
            self.spawnAgentOff = spawnAgentOff
            self.started = started
        }
    }

    /// Why Use worktrees can't change, or nil.
    public static func worktreeLock(_ f: Facts) -> String? {
        if f.sandbox { return String(localized: "Not needed in Sandbox, which already works on a copy.") }
        if f.started { return String(localized: "Set before the first message. Start a new chat to change it.") }
        return nil
    }

    /// Why Memory can't change, or nil.
    public static func memoryLock(_ f: Facts) -> String? {
        if f.sandbox { return String(localized: "Off in Sandbox.") }
        if f.incognito { return String(localized: "Off while incognito: an incognito chat reads no memory notes.") }
        return nil
    }

    /// Why Read other chats is off without the chat's own choice changing, or nil.
    public static func readOtherChatsLock(_ f: Facts) -> String? {
        if f.sandbox { return String(localized: "Off in Sandbox, which reads nothing outside its container.") }
        if f.incognito { return String(localized: "Off while incognito. Your choice comes back when incognito is off.") }
        return nil
    }

    /// Why Internet access can't be switched off, or nil.
    public static func internetLock(_ f: Facts) -> String? {
        f.cloudModel && !f.offline ? String(localized: "A cloud model needs the internet. Pick a local model to block it.") : nil
    }

    /// Why the MCP servers and connectors are off for this chat, or nil.
    public static func outsideLock(_ f: Facts) -> String? {
        if f.sandbox { return String(localized: "Off in Sandbox") }
        if f.offline { return String(localized: "Off while offline") }
        return nil
    }

    /// Why saved prompts are skipped, or nil.
    public static func savedPromptsLock(_ f: Facts) -> String? {
        f.sandbox ? String(localized: "Off in Sandbox") : nil
    }

    /// Why the chat can't pick an orchestration mode, or nil (`delegationLock`).
    public static func orchestrationLock(_ f: Facts) -> String? {
        switch f.engine {
        case .claudeCode: return String(localized: "Claude Code manages its own subagents.")
        case .agentApp: return String(localized: "The agent app manages its own subagents.")
        default: break
        }
        if f.computerStrategy == OrchestrationChoice.solo.rawValue { return String(localized: "No subagents is set in Settings → Agents on the computer.") }
        if f.sandbox || f.incognito || f.offline || f.spawnAgentOff { return String(localized: "Subagents are unavailable with these chat settings.") }
        return nil
    }

    /// Why code mode is off and can't be turned on, or nil (`toolApproachLock`).
    public static func codeModeLock(_ f: Facts) -> String? {
        if f.sandbox { return String(localized: "Sandbox chats always use the tool list.") }
        switch f.engine {
        case .claudeCode: return String(localized: "Claude Code doesn’t allow this. It has its own, internal approach.")
        case .agentApp: return String(localized: "Agent apps don’t allow this. They run their own tools.")
        case .unknown: return String(localized: "Checking which model runs this chat.")
        case .nekko: return nil
        }
    }

    /// Whether the chat runs code mode: a chat that never chose does (`effectiveToolApproach`).
    public static func codeMode(toolApproach: String?) -> Bool { toolApproach != "list" }

    /// `list` with `name` added at the end or taken out, in the order picked (`pickInList`).
    public static func picked(_ list: [String], _ name: String, on: Bool) -> [String] {
        let rest = list.filter { $0 != name }
        return on ? rest + [name] : rest
    }

    /// A set of off switches (`disabledMcpServers`, `disabledConnectors`) with `id` on or off, sorted as the desktop writes it.
    public static func offList(_ off: [String], _ id: String, on: Bool) -> [String] {
        var set = Set(off)
        if on { set.remove(id) } else { set.insert(id) }
        return set.sorted()
    }

    /// "2 of 3 on", as the desktop's rows say it.
    public static func countOn(_ on: Int, of all: Int) -> String { String(localized: "\(on) of \(all) on") }

    /// The words for a connector's kind (`CONNECTOR_CATALOG` labels); an unknown kind as itself.
    public static func connectorName(_ kind: String) -> String {
        switch kind {
        case "github": "GitHub"
        case "gitlab": "GitLab"
        case "ghe": "GitHub Enterprise Server"
        case "gitea": "Gitea"
        case "forgejo": "Forgejo"
        case "bitbucket": "Bitbucket Cloud"
        case "azure": "Azure DevOps"
        case "linear": "Linear"
        case "slack": "Slack"
        case "discord": "Discord"
        case "jira": "Jira"
        case "teams": "Microsoft Teams"
        case "gmail": "Gmail"
        case "gdrive": "Google Drive"
        case "gdocs": "Google Docs"
        case "applenotes": "Apple Notes"
        case "gcal": "Google Calendar"
        case "outlook": "Outlook mail"
        case "outlookcal": "Outlook calendar"
        case "onedrive": "OneDrive"
        case "trello": "Trello"
        case "asana": "Asana"
        case "todoist": "Todoist"
        case "clickup": "ClickUp"
        case "tasksfile": "Tasks file"
        case "applereminders": "Apple Reminders"
        case "floop": "Floop"
        default: kind
        }
    }
}
