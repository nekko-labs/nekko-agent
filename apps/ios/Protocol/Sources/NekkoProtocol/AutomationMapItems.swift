import Foundation

// The rows of the Automations map: what a computer's lists say about its automations, which state each is
// in, what is tagged, and the words a message to the agent starts with. A port of `flowModel.ts`.

/// One row as a computer's `workflows:list` and `tasks:list` carry it: only what a list may say, never a step.
/// This is also all the phone keeps of another computer (name, state, times, shape).
public struct ListedAutomation: Equatable, Codable, Sendable {
    public enum Source: String, Codable, Sendable { case workflow, task }
    public var id: String
    public var name: String
    public var source: Source
    public var enabled: Bool
    public var lastRunAt: Int64?
    public var lastStatus: String?
    public var nextRunAt: Int64?
    public var waitingSince: Int64?
    /// A task's own state: `active`, `paused`, `error`, `done`.
    public var taskStatus: String?
    public var shape: [String]?
    public var sessionId: String?
    /// Why it needs its person, in the computer's fixed words (`automationWhy`): `paused`, `needs:connector:gmail`, `run:network`.
    public var why: [String]?

    public init(id: String, name: String, source: Source = .workflow, enabled: Bool = true, lastRunAt: Int64? = nil, lastStatus: String? = nil,
                nextRunAt: Int64? = nil, waitingSince: Int64? = nil, taskStatus: String? = nil, shape: [String]? = nil, sessionId: String? = nil, why: [String]? = nil) {
        self.id = id; self.name = name; self.source = source; self.enabled = enabled; self.lastRunAt = lastRunAt; self.lastStatus = lastStatus
        self.nextRunAt = nextRunAt; self.waitingSince = waitingSince; self.taskStatus = taskStatus; self.shape = shape; self.sessionId = sessionId; self.why = why
    }

    /// The workflows, then the tasks the list does not already have by the same id.
    public static func list(workflows: JSONValue?, tasks: JSONValue?) -> [ListedAutomation] {
        let flows: [ListedAutomation] = (workflows?.array ?? []).compactMap { w in
            guard let id = w.str("id"), let name = w.str("name") else { return nil }
            return ListedAutomation(id: id, name: name, enabled: w.flag("enabled"), lastRunAt: w.long("lastRunAt"), lastStatus: w.str("lastStatus"),
                                    nextRunAt: w.long("nextRunAt"), waitingSince: w.long("waitingSince"),
                                    shape: w["shape"]?.array.map { $0.compactMap(\.string) }, why: w["why"]?.array.map { $0.compactMap(\.string) })
        }
        let known = Set(flows.map(\.id))
        let rest: [ListedAutomation] = (tasks?.array ?? []).compactMap { t in
            guard let id = t.str("id"), let title = t.str("title"), !known.contains(id) else { return nil }
            return ListedAutomation(id: id, name: title, source: .task, enabled: t.str("status") == "active", lastRunAt: t.long("lastRunAt"),
                                    nextRunAt: t.long("nextRunAt"), waitingSince: t.long("waitingSince"), taskStatus: t.str("status") ?? "active",
                                    sessionId: t.str("lastSessionId"))
        }
        return flows + rest
    }
}

public enum FlowNext: Equatable, Sendable {
    case at(Int64)
    case starts(FlowName)
}

public struct FlowItem: Equatable, Identifiable, Sendable {
    public var key: String
    public var id: String
    public var kind: FlowKind
    public var title: String
    public var computer: String
    public var state: FlowState
    public var note: FlowNote
    public var next: FlowNext?
    public var stops: [FlowStop]
    public var apps: [String]
    public var sessionId: String?
    /// Read from another computer, or kept from when it was last read: it opens no further and nothing is kept on it.
    public var remote = false
    /// When the phone last read it, for a computer that is not answering.
    public var asOf: Date?
    /// A list that said nothing of its starts: its steps are not known, so its stops are told on the computer.
    public var shapeless = false
    /// A task, not a workflow: it has no steps to read.
    public var isTask = false

    public init(key: String, id: String, kind: FlowKind, title: String, computer: String, state: FlowState, note: FlowNote, next: FlowNext? = nil,
                stops: [FlowStop] = [], apps: [String] = [], sessionId: String? = nil, remote: Bool = false, asOf: Date? = nil, shapeless: Bool = false, isTask: Bool = false) {
        self.key = key; self.id = id; self.kind = kind; self.title = title; self.computer = computer; self.state = state; self.note = note
        self.next = next; self.stops = stops; self.apps = apps; self.sessionId = sessionId; self.remote = remote; self.asOf = asOf; self.shapeless = shapeless; self.isTask = isTask
    }
}

public enum FlowItems {
    public static func key(_ computer: String, _ id: String) -> String { "\(computer)/\(id)" }

    static func kind(ofStarts starts: [(kind: String, app: String?)]) -> FlowKind {
        if starts.contains(where: { $0.app.map(FlowApps.code.contains) == true }) { return .ci }
        if starts.contains(where: { $0.kind == "schedule" }) { return .scheduled }
        return starts.contains(where: { $0.kind != "manual" && $0.kind != "cli" }) ? .event : .hand
    }

    /// Stops that are nobody's to put right: the next run tries again (`stateOf`).
    static let passing: Set<String> = ["run:network", "run:interrupted", "run:busy"]

    /// How it is doing, from what a list says (`stateOf`). A computer from before `why` says only that it stopped.
    public static func state(_ l: ListedAutomation) -> (FlowState, FlowNote) {
        let ran: FlowNote = l.lastRunAt.map { .ran(at: $0) } ?? .notRun
        if l.source == .task {
            switch l.taskStatus {
            case "error": return (.needs, .stopped(at: l.lastRunAt))
            case "paused": return (.off, .off)
            case "done": return (.off, .off)
            default: break
            }
            if l.nextRunAt == nil, l.lastRunAt != nil, l.waitingSince == nil { return (.running, .running(since: nil)) }
            if l.waitingSince != nil { return (.waiting, .waitsUntilFree) }
            return (.ready, ran)
        }
        if l.lastStatus == "running" || l.lastStatus == "queued" { return (.running, .running(since: nil)) }
        if l.lastStatus == "waiting" { return (.needs, .waitsForYes) }
        let why = l.why ?? []
        if !l.enabled { return why.contains("paused") ? (.needs, .pausedItself) : (.off, .off) }
        let needs = why.compactMap(FlowNeed.from(word:))
        if !needs.isEmpty { return (.needs, .needs(needs)) }
        if l.lastStatus == "failure", passing.isDisjoint(with: why) { return (.needs, .stopped(at: l.lastRunAt)) }
        if l.waitingSince != nil { return (.waiting, .waitsUntilFree) }
        return (.ready, ran)
    }

    public static func item(_ l: ListedAutomation, computer: String, remote: Bool = false, asOf: Date? = nil) -> FlowItem {
        let (state, note) = state(l)
        var stops: [FlowStop]
        if l.source == .task {
            stops = [FlowStop(key: "t:time", role: .start, name: .words(.onSchedule)), FlowStop(key: "s:agent", role: .agent, name: .words(.agentWorks))]
        } else {
            stops = Flow.stops(shape: l.shape ?? [])
        }
        let starts = (l.shape ?? []).filter { $0.hasPrefix("start:") }.map { w -> (kind: String, app: String?) in
            let p = w.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            return (p[1], p.count > 2 ? p[2] : nil)
        }
        let kind: FlowKind = l.source == .task ? .scheduled
            : !starts.isEmpty ? kind(ofStarts: starts) : (l.nextRunAt != nil || l.waitingSince != nil ? .scheduled : .hand)
        var next: FlowNext?
        if l.enabled || l.source == .task, state != .off {
            if let at = l.nextRunAt { next = .at(at) }
            else if starts.contains(where: { $0.kind != "manual" }), let first = stops.first(where: { $0.role == .start }) { next = .starts(first.name) }
        }
        return FlowItem(key: key(computer, l.id), id: l.id, kind: kind, title: l.name, computer: computer, state: state, note: note, next: next, stops: stops,
                        apps: FlowStop.apps(of: stops), sessionId: remote ? nil : l.sessionId, remote: remote, asOf: asOf,
                        shapeless: l.source == .workflow && l.shape == nil, isTask: l.source == .task)
    }

    // MARK: Groups and counts

    public enum Page: String, Sendable { case fleet, automations }

    public struct Group: Equatable, Identifiable, Sendable {
        public enum Head: Equatable, Hashable, Sendable { case computer(String), kind(FlowKind) }
        public var head: Head
        public var items: [FlowItem]
        public var id: Head { head }
    }

    /// Fleet groups by computer, in the order given; Automations by kind. A group with nothing in it is left out.
    public static func groups(_ items: [FlowItem], page: Page, computers: [String]) -> [Group] {
        switch page {
        case .fleet:
            return computers.compactMap { c in
                let mine = items.filter { $0.computer == c }
                return mine.isEmpty ? nil : Group(head: .computer(c), items: mine)
            }
        case .automations:
            return FlowKind.allCases.compactMap { k in
                let mine = items.filter { $0.kind == k }
                return mine.isEmpty ? nil : Group(head: .kind(k), items: mine)
            }
        }
    }

    /// Past this many rows, groups fold to a heading with counts and open one at a time.
    public static let foldAfter = 40

    public static func counts(_ items: [FlowItem]) -> [FlowState: Int] {
        var out: [FlowState: Int] = [:]
        for i in items { out[i.state, default: 0] += 1 }
        return out
    }

    /// The apps on the rail, with how many automations use each, in the order first met.
    public static func rail(_ items: [FlowItem]) -> [(app: String, uses: Int)] {
        var order: [String] = [], n: [String: Int] = [:]
        for i in items { for a in i.apps { if n[a] == nil { order.append(a) }; n[a, default: 0] += 1 } }
        return order.map { ($0, n[$0] ?? 0) }
    }
}

// MARK: - Tags

/// What the person tapped: one of each kind. (People are never a heading on a phone today, so there is no person tag.)
public struct FlowTags: Equatable, Sendable {
    public enum Kind: CaseIterable, Sendable { case computer, kind, app, state }
    public var computer: String?
    public var app: String?
    public var state: FlowState?
    public var kind: FlowKind?
    public init(computer: String? = nil, app: String? = nil, state: FlowState? = nil, kind: FlowKind? = nil) {
        self.computer = computer; self.app = app; self.state = state; self.kind = kind
    }
    public var isEmpty: Bool { computer == nil && app == nil && state == nil && kind == nil }

    public func hits(_ i: FlowItem) -> Bool {
        (computer == nil || i.computer == computer) && (app == nil || i.apps.contains(app!)) && (state == nil || i.state == state) && (kind == nil || i.kind == kind)
    }

    /// The tags as (kind, value) in a fixed order, for the chips.
    public var list: [(kind: Kind, value: String)] {
        [computer.map { (.computer, $0) }, kind.map { (.kind, $0.rawValue) }, app.map { (.app, $0) }, state.map { (.state, $0.rawValue) }].compactMap { $0 }
    }

    /// Tapping adds to what is tagged while something still matches; otherwise it starts again from what was tapped.
    /// Tapping a tag again takes it away (`tapTag`).
    public func tapped(_ k: Kind, _ value: String, items: [FlowItem]) -> FlowTags {
        var next = self
        switch k {
        case .computer: if computer == value { next.computer = nil; return next }; next.computer = value
        case .app: if app == value { next.app = nil; return next }; next.app = value
        case .state: guard let s = FlowState(rawValue: value) else { return self }; if state == s { next.state = nil; return next }; next.state = s
        case .kind: guard let s = FlowKind(rawValue: value) else { return self }; if kind == s { next.kind = nil; return next }; next.kind = s
        }
        if items.contains(where: next.hits) { return next }
        var only = FlowTags()
        switch k {
        case .computer: only.computer = value
        case .app: only.app = value
        case .state: only.state = FlowState(rawValue: value)
        case .kind: only.kind = FlowKind(rawValue: value)
        }
        return only
    }

    public func removing(_ k: Kind) -> FlowTags {
        var t = self
        switch k { case .computer: t.computer = nil; case .app: t.app = nil; case .state: t.state = nil; case .kind: t.kind = nil }
        return t
    }
}

// MARK: - A message about what is in view

/// The words a message starts with so the agent knows what it is about (`withScope`). The phrases are the person's
/// language; the defaults are English.
public struct ScopeWords: Sendable {
    public var about: @Sendable (_ name: String, _ id: String) -> String
    public var aboutStep: @Sendable (_ name: String, _ id: String, _ step: String) -> String
    public var looking: @Sendable (_ what: String) -> String
    public var kind: @Sendable (FlowKind) -> String
    public var state: @Sendable (FlowState) -> String
    /// Starts a message with nothing tagged or open.
    public var plain: String
    /// Starts the next message in a chat whose last draft was turned down, once.
    public var tookBack: String
    /// Said when a reply ends with no words and no draft.
    public var noAnswer: String
    /// Said when the model is an agent app, which brings its own tools and cannot draft here.
    public var agentApp: @Sendable (String) -> String
    public var stopped: String

    public init(about: @escaping @Sendable (String, String) -> String, aboutStep: @escaping @Sendable (String, String, String) -> String,
                looking: @escaping @Sendable (String) -> String, kind: @escaping @Sendable (FlowKind) -> String, state: @escaping @Sendable (FlowState) -> String,
                plain: String = "On my automations map:", tookBack: String = "I took back your last change, so leave it out.",
                noAnswer: String = "No answer came back. The chat shows what happened.",
                agentApp: @escaping @Sendable (String) -> String = { "\($0) cannot change automations from here yet. Add another model on the computer." },
                stopped: String = "Stopped.") {
        self.about = about; self.aboutStep = aboutStep; self.looking = looking; self.kind = kind; self.state = state
        self.plain = plain; self.tookBack = tookBack; self.noAnswer = noAnswer; self.agentApp = agentApp; self.stopped = stopped
    }

    public static let english = ScopeWords(
        about: { "About my automation \"\($0)\" (\($1)):" },
        aboutStep: { "About my automation \"\($0)\" (\($1)), at \"\($2)\":" },
        looking: { "Looking at \($0) on my automations map:" },
        kind: { switch $0 { case .scheduled: "Scheduled"; case .event: "On an event"; case .hand: "You start it"; case .ci: "CI"; case .builtin: "Built in"; case .agent: "Agents" } },
        state: { switch $0 { case .needs: "Needs you"; case .running: "Running"; case .waiting: "Waiting"; case .off: "Off"; case .ready: "Ready" } })
}

public func withScope(_ text: String, tags: FlowTags, item: FlowItem?, step: String?, computerName: (String) -> String?, words: ScopeWords = .english) -> String {
    if let item {
        let about = step.map { words.aboutStep(item.title, item.id, $0) } ?? words.about(item.title, item.id)
        return "\(about)\n\n\(text)"
    }
    let picked = [tags.computer.flatMap(computerName), tags.app.map(FlowApps.label), tags.kind.map(words.kind), tags.state.map(words.state)].compactMap { $0 }
    return "\(picked.isEmpty ? words.plain : words.looking(picked.joined(separator: ", ")))\n\n\(text)"
}
