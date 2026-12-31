import Foundation

// The Automations map (spec/automation/flow-map.md): what a computer's automations are
// made of, as plain data. A port of the desktop's `flowModel.ts`, `kittChat.ts` (`withScope`)
// and the change logic of `automationProposal.ts` and `workflows.ts` (`editedStep`,
// `replacedByStart`). Nothing here draws or reads the network, and no word here is shown as it
// is: the screen turns each `FlowWords` and `FlowNote` into the person's language.

// MARK: - Words

public enum FlowKind: String, CaseIterable, Codable, Sendable { case scheduled, event, hand, ci, builtin, agent }
public enum FlowState: String, CaseIterable, Codable, Sendable { case needs, running, waiting, off, ready }
public enum StopRole: String, Codable, Sendable { case start, agent, app, ask, command, automation }

/// The fixed phrases a stop can say, with what fills them. The screen owns the language.
public enum FlowWords: Equatable, Sendable {
    case whenYouStartIt, onSchedule, fromTerminal, messageArrives, codeChanges, appChanges, anotherServiceCalls
    case agentWorks, agentSkill, runsAutomation, runsCommand, waitsForYes
    case somethingNewIn(app: String)
    case doesSomethingIn(app: String)
    case daily(hour: Int, minute: Int)
    case weekdays(hour: Int, minute: Int)
    case onDays([Int], hour: Int, minute: Int)
    /// Days that follow each other, Monday first (1 is Monday, 7 is Sunday).
    case dayRange(first: Int, last: Int, hour: Int, minute: Int)
    case monthDay(Int, hour: Int, minute: Int)
    case once(Date)
    case everyMinutes(Int)
    case everyHours(Int)
    case prOpens(repo: String)
    case prChanges(repo: String)
    case checksFail(repo: String)
}

/// A stop's name: what the person called it, a fixed phrase, or a value that stays on the computer.
public enum FlowName: Equatable, Sendable {
    case text(String)
    case words(FlowWords)
    case role(StopRole)
    case hidden
}

/// How an automation is doing, in a few words, with the time that goes with it.
public enum FlowNote: Equatable, Codable, Sendable {
    case running(since: Int64?)
    case waitsForYes
    case stopped(at: Int64?)
    case ran(at: Int64)
    case notRun
    case off
    case waitsUntilFree
    /// It kept failing and turned itself off.
    case pausedItself
    case needs([FlowNeed])
}

public struct FlowStop: Equatable, Identifiable, Sendable {
    public enum Did: String, Sendable { case running, done, failed, asks }
    public enum Change: String, Sendable { case new, changed, removed }
    public enum Detail: Equatable, Sendable { case none, text(String), hidden(host: String?) }
    public var key: String
    public var role: StopRole
    public var name: FlowName
    public var app: String?
    public var stepId: String?
    public var did: Did?
    public var change: Change?
    public var was: FlowName?
    public var detail: Detail = .none
    public var id: String { key }
}

// MARK: - Apps

public enum FlowApps {
    /// The apps a shape may name, with the names a person knows them by (`CONNECTOR_CATALOG`).
    public static let labels: [String: String] = [
        "github": "GitHub", "gitlab": "GitLab", "ghe": "GitHub Enterprise Server", "gitea": "Gitea", "forgejo": "Forgejo",
        "bitbucket": "Bitbucket Cloud", "azure": "Azure DevOps", "linear": "Linear", "slack": "Slack", "discord": "Discord", "jira": "Jira",
        "teams": "Microsoft Teams", "gmail": "Gmail", "gdrive": "Google Drive", "gdocs": "Google Docs", "applenotes": "Apple Notes",
        "gcal": "Google Calendar", "outlook": "Outlook mail", "outlookcal": "Outlook calendar", "onedrive": "OneDrive", "trello": "Trello",
        "asana": "Asana", "todoist": "Todoist", "clickup": "ClickUp", "tasksfile": "Tasks file", "applereminders": "Apple Reminders", "floop": "Floop",
    ]
    static let code: Set<String> = ["github", "gitlab", "bitbucket"]

    public static func label(_ app: String) -> String { labels[app] ?? app }
    /// A known app by its id. GitHub Enterprise and GitHub are one app to a person.
    public static func of(_ id: String?) -> String? {
        guard let id, labels[id] != nil else { return nil }
        return id == "ghe" ? "github" : id
    }
}

// MARK: - Stops

extension FlowStop {
    public static func apps(of stops: [FlowStop]) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for s in stops where s.change != .removed { if let a = s.app, seen.insert(a).inserted { out.append(a) } }
        return out
    }
}

enum FlowShown {
    /// A value as the computer sends it: text, or the marker `{ hidden: true }` for one that holds a key.
    static func text(_ v: JSONValue?) -> (text: String?, hidden: Bool, host: String?) {
        if case .string(let s)? = v { return (s, false, nil) }
        if v?.flag("hidden") == true { return (nil, true, v?.str("hint")) }
        return (nil, false, nil)
    }
}

public enum Flow {
    // MARK: Starts

    public static func replacedByStart(_ t: JSONValue) -> Bool {
        let kind = t.str("kind")
        return kind == "schedule" || (kind == "connector" && t.str("connector") == "github")
    }

    /// What starts it, in words (`startWords`). A cron with plain hours and one minute is said as a time.
    static func startWords(_ t: JSONValue) -> FlowWords? {
        switch t.str("kind") {
        case "manual": return .whenYouStartIt
        case "cli": return .fromTerminal
        case "slack": return .messageArrives
        case "git": return .codeChanges
        case "webhook": return .anotherServiceCalls
        case "schedule":
            if let at = t.long("runAt") { return .once(Date(timeIntervalSince1970: Double(at) / 1000)) }
            if let cron = t.str("cron"), let w = cronWords(cron) { return w }
            let minutes = Int(((Double(t.long("intervalMs") ?? 0)) / 60_000).rounded())
            if minutes > 0 { return minutes % 60 == 0 && minutes >= 60 ? .everyHours(minutes / 60) : .everyMinutes(minutes) }
            return .onSchedule
        case "connector":
            if t.str("connector") == "github", let repo = t.str("repo") {
                switch t.str("event") {
                case "pr_opened": return .prOpens(repo: repo)
                case "pr_updated": return .prChanges(repo: repo)
                case "workflow_run_failed": return .checksFail(repo: repo)
                default: break
                }
            }
            if let app = FlowApps.of(t.str("connector")) { return .somethingNewIn(app: app) }
            return .appChanges
        default: return nil
        }
    }

    static func cronWords(_ cron: String) -> FlowWords? {
        let p = cron.split(whereSeparator: \.isWhitespace).map(String.init)
        guard p.count == 5, p[3] == "*", let minute = Int(p[0]), (0..<60).contains(minute) else { return nil }
        let hours = p[1].split(separator: ",").compactMap { Int($0) }
        guard hours.count == p[1].split(separator: ",").count, hours.count == 1, (0..<24).contains(hours[0]) else { return nil }
        let (h, day, week) = (hours[0], p[2], p[4])
        if day == "*" && week == "*" { return .daily(hour: h, minute: minute) }
        if day == "*" && week == "1-5" { return .weekdays(hour: h, minute: minute) }
        let listed = week.split(separator: ",").compactMap { Int($0) }
        if day == "*", !listed.isEmpty, listed.count == week.split(separator: ",").count, listed.allSatisfy({ (0...7).contains($0) }) {
            // Monday first, so a week reads Monday to Sunday and Saturday with Sunday sit together.
            let days = Array(Set(listed.map { $0 == 0 ? 7 : $0 })).sorted()
            if days.count == 7 { return .daily(hour: h, minute: minute) }
            if days.count > 2, days[days.count - 1] - days[0] == days.count - 1 { return .dayRange(first: days[0], last: days[days.count - 1], hour: h, minute: minute) }
            return .onDays(days, hour: h, minute: minute)
        }
        if week == "*", let d = Int(day) { return .monthDay(d, hour: h, minute: minute) }
        return nil
    }

    static func startApp(_ t: JSONValue) -> String? {
        switch t.str("kind") {
        case "connector": return FlowApps.of(t.str("connector"))
        case "git": return FlowApps.of(t.str("provider"))
        case "slack": return "slack"
        default: return nil
        }
    }

    static func startStop(_ t: JSONValue) -> FlowStop {
        let words = startWords(t) ?? .onSchedule
        var detail = FlowStop.Detail.none
        if t.flag("hasSecret") { detail = .hidden(host: nil) }
        return FlowStop(key: "t:\(t.str("id") ?? "")", role: .start, name: .words(words), app: startApp(t), detail: detail)
    }

    // MARK: Steps

    static let roleOf: [String: StopRole] = ["prompt": .agent, "skill": .agent, "workflow": .automation, "shell": .command, "action": .app, "approve": .ask]

    public static func stepStop(_ s: JSONValue) -> FlowStop {
        let kind = s.str("kind") ?? "prompt", role = roleOf[kind] ?? .agent
        let name = FlowShown.text(s["name"]), run = FlowShown.text(s["run"])
        let app = kind == "action" ? FlowApps.of(run.text?.split(separator: ".").first.map(String.init)) : nil
        var title: FlowName = .role(role)
        if let t = name.text, !t.isEmpty { title = .text(t) } else if name.hidden { title = .hidden } else if let app { title = .words(.doesSomethingIn(app: app)) }
        var detail = FlowStop.Detail.none
        if let t = run.text, !t.isEmpty { detail = .text(t) } else if run.hidden { detail = .hidden(host: run.host) }
        return FlowStop(key: "s:\(s.str("id") ?? "")", role: role, name: title, app: app, stepId: s.str("id"), detail: detail)
    }

    /// A saved automation as stops, with how its last run left each one (`stopsOf`).
    public static func stops(triggers: [JSONValue], steps: [JSONValue], run: JSONValue? = nil) -> [FlowStop] {
        var starts = triggers.filter { $0.bool("enabled") != false }.map(startStop)
        if starts.isEmpty { starts = [FlowStop(key: "t:hand", role: .start, name: .words(.whenYouStartIt))] }
        let status = run?.str("status"), live = status == "running" || status == "waiting"
        var failed: String?
        if status == "failure" { failed = (run?["steps"]?.array ?? []).last { $0.str("status") == "failure" }?.str("stepId") }
        return starts + steps.map { s in
            var stop = stepStop(s)
            let last = (run?["steps"]?.array ?? []).last { $0.str("stepId") == s.str("id") }
            if status == "waiting", s.str("kind") == "approve", last?.str("status") == "running" { stop.did = .asks }
            else if let failed, failed == s.str("id") { stop.did = .failed }
            else if live, last?.str("status") == "running" { stop.did = .running }
            else if live, last?.str("status") == "success" { stop.did = .done }
            return stop
        }
    }

    static let shapeStarts: [String: FlowWords] = [
        "schedule": .onSchedule, "manual": .whenYouStartIt, "cli": .fromTerminal, "slack": .messageArrives,
        "git": .codeChanges, "connector": .appChanges, "webhook": .anotherServiceCalls,
    ]
    static let shapeSteps: [String: FlowWords] = [
        "prompt": .agentWorks, "skill": .agentSkill, "workflow": .runsAutomation, "shell": .runsCommand, "action": .doesSomethingIn(app: ""), "approve": .waitsForYes,
    ]

    /// Another computer's automation from the fixed words it shares (`automationShape`). Words this build does not know are left out.
    public static func stops(shape: [String]) -> [FlowStop] {
        shape.enumerated().compactMap { i, word in
            let p = word.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            let a = p[0], b = p.count > 1 ? p[1] : nil, c = p.count > 2 ? p[2] : nil
            if a == "start" {
                guard let b, let base = shapeStarts[b] else { return nil }
                let app = b == "slack" ? "slack" : FlowApps.of(c)
                if b == "connector", let app { return FlowStop(key: "r:\(i)", role: .start, name: .words(.somethingNewIn(app: app)), app: app) }
                return FlowStop(key: "r:\(i)", role: .start, name: .words(base), app: app)
            }
            guard let words = shapeSteps[a], let role = roleOf[a] else { return nil }
            let app = FlowApps.of(b)
            if a == "action", let app { return FlowStop(key: "r:\(i)", role: role, name: .words(.doesSomethingIn(app: app)), app: app) }
            return FlowStop(key: "r:\(i)", role: role, name: a == "action" ? .role(.app) : .words(words), app: app)
        }
    }

    // MARK: A draft on the line

    /// The stops with a proposed change laid over them. A new automation's stops are all new (`stopsWith`).
    public static func stops(with proposal: Proposal, saved: Detail?) -> [FlowStop] {
        switch proposal.kind {
        case .new(let draft):
            return stops(triggers: draft["triggers"]?.array ?? [], steps: draft["steps"]?.array ?? []).map { var s = $0; s.change = .new; return s }
        case .change(_, _, _, let patch):
            guard let saved else { return [] }
            let now = stops(triggers: saved.triggers, steps: saved.steps)
            var starts = now.filter { $0.role == .start }
            if let triggers = patch["triggers"]?.array {
                let enabled = saved.triggers.filter { $0.bool("enabled") != false }
                let gone = enabled.filter(replacedByStart), kept = enabled.filter { !replacedByStart($0) }.map(startStop)
                let was = gone.first.map { startStop($0).name }
                starts = kept + triggers.enumerated().map { i, t in
                    var s = startStop(t)
                    s.change = gone.isEmpty ? .new : .changed
                    if i == 0, let was { s.was = was }
                    return s
                }
            }
            guard let edits = patch["steps"]?.array else { return starts + now.filter { $0.role != .start } }
            let keptIds = Set(edits.compactMap { $0.str("keep") })
            let next: [FlowStop] = edits.compactMap { e in
                guard let step = editedStep(saved.steps, e) else { return nil }
                if e["add"] != nil { var s = stepStop(step); s.change = .new; return s }
                let set = e["set"]?.object ?? [:], unset = e["unset"]?.array ?? []
                if set.isEmpty && unset.isEmpty { return stepStop(step) }
                var s = stepStop(step)
                s.change = .changed
                if let old = saved.steps.first(where: { $0.str("id") == e.str("keep") }), old.str("name") != step.str("name"),
                   case .text(let was) = stepStop(old).name { s.was = .text(was) }
                return s
            }
            let removed = saved.steps.filter { !keptIds.contains($0.str("id") ?? "") }.map { s -> FlowStop in var x = stepStop(s); x.change = .removed; return x }
            return starts + next + removed
        }
    }

    /// One edit over the saved steps; nil when the step it keeps is gone (`editedStep`).
    public static func editedStep(_ saved: [JSONValue], _ edit: JSONValue) -> JSONValue? {
        if let add = edit["add"] { return add }
        guard let keep = edit.str("keep"), let was = saved.first(where: { $0.str("id") == keep })?.object else { return nil }
        var out = was
        for k in edit["unset"]?.array?.compactMap(\.string) ?? [] { out[k] = nil }
        for (k, v) in edit["set"]?.object ?? [:] { out[k] = v }
        return .object(out)
    }

    // MARK: Keep

    public enum KeepError: Error, Equatable, Sendable {
        /// It is gone, or was changed after the change was proposed.
        case gone, changed
    }

    /// Keep: the patch for `workflow:update`, laid over the automation as it is saved now. Only the fields that
    /// change go; `triggers` replace the ones `replacedByStart` names; `steps` is the whole list, with hidden
    /// markers sent back untouched.
    public static func keepPatch(_ change: Proposal, live: Detail?) throws -> (id: String, patch: JSONValue) {
        guard case .change(let id, _, let updatedAt, let patch) = change.kind else { throw KeepError.gone }
        guard let live, live.id == id else { throw KeepError.gone }
        guard live.updatedAt == updatedAt else { throw KeepError.changed }
        var out: [String: JSONValue] = [:]
        for (k, v) in patch.object ?? [:] where k != "triggers" && k != "steps" { out[k] = v }
        if let triggers = patch["triggers"]?.array { out["triggers"] = .array(live.triggers.filter { !replacedByStart($0) } + triggers) }
        if let edits = patch["steps"]?.array {
            let after = edits.map { editedStep(live.steps, $0) }
            guard !after.contains(where: { $0 == nil }) else { throw KeepError.changed }
            out["steps"] = .array(after.compactMap { $0 })
        }
        return (id, .object(out))
    }

    /// What `workflow:create` is sent for Turn on: the draft, on.
    public static func turnOn(_ draft: JSONValue) -> JSONValue {
        var o = draft.object ?? [:]
        o["enabled"] = .bool(true)
        return .object(o)
    }
}

extension JSONValue {
    fileprivate func bool(_ key: String) -> Bool? { self[key]?.bool }
}

// MARK: - A proposal and an opened automation

/// `toolResult.automation` as a phone gets it (`PhoneAutomationProposal`).
public struct Proposal: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case new(draft: JSONValue)
        case change(workflowId: String, name: String, updatedAt: Int64?, patch: JSONValue)
    }
    public var kind: Kind
    public var at: Int64
    /// Why the chat's own model may not run it with nobody there.
    public var refused: String?
    /// Something in it was left out or hidden: it is answered on the computer.
    public var atComputer: Bool
    /// The tool call it came from: the answer names it.
    public var callId: String
    public var sessionId: String

    public static func from(_ v: JSONValue?, callId: String, sessionId: String) -> Proposal? {
        guard let v, let kind = v.str("kind") else { return nil }
        let at = v.long("at") ?? 0, atComputer = v.flag("atComputer")
        switch kind {
        case "new":
            guard let draft = v["draft"], draft.object != nil else { return nil }
            return Proposal(kind: .new(draft: draft), at: at, refused: v.str("refused"), atComputer: atComputer, callId: callId, sessionId: sessionId)
        case "change":
            guard let id = v.str("workflowId"), let patch = v["patch"], patch.object != nil else { return nil }
            return Proposal(kind: .change(workflowId: id, name: v.str("name") ?? "", updatedAt: v.long("updatedAt"), patch: patch),
                            at: at, refused: nil, atComputer: atComputer, callId: callId, sessionId: sessionId)
        default: return nil
        }
    }

    public var isNew: Bool { if case .new = kind { return true } else { return false } }
    public var name: String {
        switch kind {
        case .new(let draft): return draft.str("name") ?? ""
        case .change(_, let name, _, _): return name
        }
    }
    /// The key it is drawn under: the open automation, or a new row.
    public var rowKey: String? {
        if case .change(let id, _, _, _) = kind { return id }
        return nil
    }
}

extension Proposal {
    /// A later proposal in the chat stands in for this one (`replacedLater`): same automation, or same name for a new one.
    public static func replaced(by later: [Proposal], after proposal: Proposal) -> Bool {
        func key(_ p: Proposal) -> String {
            if case .change(let id, _, _, _) = p.kind { return "id:\(id)" }
            return "name:\(p.name.trimmingCharacters(in: .whitespaces).lowercased())"
        }
        return later.contains { key($0) == key(proposal) }
    }
}

/// One automation as `automations:flow [id]` sends it: the fields to draw, and the steps and starts as they came,
/// so hidden markers go back untouched.
public struct FlowDetail: Equatable, Sendable {
    public var id: String
    public var name: String
    public var enabled: Bool
    public var updatedAt: Int64?
    public var steps: [JSONValue]
    public var triggers: [JSONValue]
    public var lastRun: JSONValue?
    public var modelId: String?
    public var toolAccess: String?
    /// What it is missing, by name. None from a computer that does not say.
    public var needs: [FlowNeed] = []
    public var paused: Paused?

    /// When it turned itself off, and after how many failures in a row.
    public struct Paused: Equatable, Sendable {
        public var failures: Int
        public var since: Int64?
    }

    public static func from(_ v: JSONValue?) -> FlowDetail? {
        guard let w = v?["workflow"], let id = w.str("id") else { return nil }
        return FlowDetail(id: id, name: w.str("name") ?? "", enabled: w.flag("enabled"), updatedAt: w.long("updatedAt"),
                          steps: w["steps"]?.array ?? [], triggers: w["triggers"]?.array ?? [],
                          lastRun: v?["runs"]?.array?.first { $0.str("status") != "queued" }, modelId: w.str("modelId"), toolAccess: w.str("toolAccess"),
                          needs: (w["needs"]?.array ?? []).compactMap(FlowNeed.from),
                          paused: w["autoPaused"].flatMap { p in p.object == nil ? nil : Paused(failures: Int(p.long("failures") ?? 0), since: p.long("since")) })
    }

    public var stops: [FlowStop] { Flow.stops(triggers: triggers, steps: steps, run: lastRun) }
}

public typealias Detail = FlowDetail
