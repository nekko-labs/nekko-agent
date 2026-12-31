import Foundation

// What an automation needs from its person, and every step in full (spec/automation/flow-map.md). Ports of the
// desktop's `AutomationRunNotes.tsx` and `FlowDetails.tsx` as plain data: the screen owns the words.

/// One thing an automation is missing. From a list it has only its kind and app; the opened automation names it.
public struct FlowNeed: Equatable, Codable, Sendable {
    public enum Kind: String, Codable, Sendable { case connector, hypergate, model }
    public var kind: Kind
    public var label: String?
    public var app: String?
    /// It exists, and is not allowed to be used yet.
    public var access = false
    public var stepIds: [String] = []

    public init(kind: Kind, label: String? = nil, app: String? = nil, access: Bool = false, stepIds: [String] = []) {
        self.kind = kind; self.label = label; self.app = app; self.access = access; self.stepIds = stepIds
    }

    static func from(_ v: JSONValue?) -> FlowNeed? {
        guard let v, let kind = v.str("kind").flatMap(Kind.init) else { return nil }
        return FlowNeed(kind: kind, label: v.str("label"), app: FlowApps.of(v.str("app")), access: v.flag("access"), stepIds: v["stepIds"]?.array?.compactMap(\.string) ?? [])
    }

    /// `needs:connector:gmail`, as a list says it.
    static func from(word: String) -> FlowNeed? {
        let p = word.split(separator: ":").map(String.init)
        guard p.count > 1, p[0] == "needs", let kind = Kind(rawValue: p[1]) else { return nil }
        return FlowNeed(kind: kind, app: FlowApps.of(p.count > 2 ? p[2] : nil))
    }
}

/// Why a run stopped, when that is something a person can act on in a known way.
public enum FlowReason: String, Sendable { case setup, signIn, network, circles, busy, interrupted }

/// What the open automation needs its person for: one or two of these, in the order to say them.
public enum FlowProblem: Equatable, Sendable {
    case pausedItself(failures: Int, since: Int64?, worked: Bool)
    case needs([FlowNeed])
    case stopped(FlowReason?, step: FlowName?, need: FlowNeed?, restDidNotRun: Bool)
}

/// One line of what a step does.
public struct FlowFact: Equatable, Sendable {
    public enum Label: Equatable, Sendable {
        case instructions, skill, command, folder, action, automation, showsYou, files, alsoTold, model, mayDo, onlyWhen, retries, givesUpAfter, ifItFails, ifYouSayNo
        /// An action's own field: `to`, `channel`.
        case field(String)
    }
    public enum Access: String, Sendable { case none, read, allowlist, workspace, workspaceAsks }
    public enum Failure: Equatable, Sendable { case goOn, end, back(String), stop }
    public enum Value: Equatable, Sendable {
        case text(String)
        /// A command or a folder: exactly as it is written.
        case code(String)
        case hidden(host: String?)
        case access(Access)
        case tools([String])
        case count(Int)
        case seconds(Int)
        case failure(Failure)
    }
    public var label: Label
    public var value: Value
    public init(_ label: Label, _ value: Value) { self.label = label; self.value = value }
}

/// How a step went the last time, with all the computer kept of what it made.
public struct FlowStepRun: Equatable, Sendable {
    public enum Status: String, Sendable { case success, failure, running, skipped, waiting }
    public var status: Status
    public var startedAt: Int64?
    public var seconds: Int?
    public var attempt: Int
    public var output: String?
    public var error: String?
    public var sessionId: String?
}

extension FlowDetail {
    /// Marks an agent leaves for the engine; never for a person.
    static func clean(_ s: String?) -> String? {
        let t = (s ?? "").replacingOccurrences(of: "⟦PASS⟧", with: "").replacingOccurrences(of: "⟦FAIL⟧", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    private func step(_ id: String?) -> JSONValue? { id.flatMap { id in steps.first { $0.str("id") == id } } }

    public func name(ofStep id: String) -> FlowName? { step(id).map { Flow.stepStop($0).name } }

    /// The step the last run stopped at: the last failure, as a retried one leaves several (`runOutcome`).
    var failedStep: String? { lastRun?["steps"]?.array?.last { $0.str("status") == "failure" }?.str("stepId") }

    /// What is wrong, when the row says the automation needs its person. A question it asks has its own place.
    public var problems: [FlowProblem] {
        let status = lastRun?.str("status")
        guard status != "waiting", status != "running" else { return [] }
        var out: [FlowProblem] = []
        if !enabled {
            guard let paused else { return [] }
            out.append(.pausedItself(failures: paused.failures, since: paused.since, worked: status == "success"))
        }
        if !needs.isEmpty { return out + [.needs(needs)] }
        guard status == "failure" else { return out }
        let reason = lastRun?["reason"]
        let failed = failedStep
        let rest = failed != nil && steps.last?.str("id") != failed
        out.append(.stopped(reason?.str("kind").flatMap(FlowReason.init), step: failed.flatMap(name(ofStep:)), need: FlowNeed.from(reason?["need"]), restDidNotRun: rest))
        return out
    }

    /// The things one step waits for.
    public func needs(ofStep id: String?) -> [FlowNeed] { needs.filter { n in id.map(n.stepIds.contains) == true } }

    // MARK: A step in full

    /// What a step does, field by field, uncut (`Does` in `FlowDetails.tsx`). `shows` says an earlier step's result by that step's name.
    public func facts(ofStep id: String?, shows: (String) -> String) -> [FlowFact] {
        guard let s = step(id), let kind = s.str("kind") else { return [] }
        func said(_ t: String) -> String {
            guard kind == "approve" else { return t }
            return steps.reduce(t) { text, other in
                guard let id = other.str("id"), case .text(let name)? = self.name(ofStep: id) else { return text }
                return text.replacingOccurrences(of: "{{steps.\(id).output}}", with: shows(name))
            }
        }
        func value(_ v: JSONValue?, code: Bool = false) -> FlowFact.Value? {
            let t = FlowShown.text(v)
            if t.hidden { return .hidden(host: t.host) }
            return t.text.flatMap { $0.isEmpty ? nil : code ? .code($0) : .text(said($0)) }
        }
        var out: [FlowFact] = []
        func add(_ label: FlowFact.Label, _ v: FlowFact.Value?) { if let v { out.append(FlowFact(label, v)) } }
        switch kind {
        case "prompt": add(.instructions, value(s["run"]))
        case "skill":
            add(.skill, value(s["run"]))
            add(.alsoTold, value(s["args"]))
        case "shell":
            add(.command, value(s["run"], code: true))
            add(.folder, value(s["cwd"], code: true))
        case "action":
            add(.action, value(s["run"]))
            for (k, v) in (s["params"]?.object ?? [:]).sorted(by: { $0.key < $1.key }) { add(.field(k), value(v)) }
        case "workflow": add(.automation, value(s["name"]) ?? value(s["run"]))
        case "approve": add(.showsYou, value(s["run"]))
        default: break
        }
        let files = s["files"]?.array?.compactMap(\.string) ?? []
        if !files.isEmpty { add(.files, .text(files.map(said).joined(separator: "\n"))) }
        add(.alsoTold, value(s["with"]))
        if kind == "prompt" || kind == "skill" {
            add(.model, value(s["modelId"]) ?? modelId.map { .text($0) })
            add(.mayDo, mayDo(s))
        }
        if case .hidden(let host)? = value(s["when"]) { add(.onlyWhen, .hidden(host: host)) } else {
            let when = (s["when"]?.array ?? []).compactMap { c in c.str("value").map { "\(said($0)): \((c["in"]?.array?.compactMap(\.string) ?? []).joined(separator: ", "))" } }
            if !when.isEmpty { add(.onlyWhen, .text(when.joined(separator: "\n"))) }
        }
        if let n = s.long("retries"), n > 0 { add(.retries, .count(Int(n))) }
        if let n = s.long("timeoutSec"), n > 0 { add(.givesUpAfter, .seconds(Int(n))) }
        add(kind == "approve" ? .ifYouSayNo : .ifItFails, failure(s, kind: kind))
        return out
    }

    private func mayDo(_ s: JSONValue) -> FlowFact.Value {
        if s.str("tools") == "none" { return .access(.none) }
        let access = FlowFact.Access(rawValue: toolAccess ?? "workspace") ?? .workspace
        if access == .allowlist {
            if FlowShown.text(s["allowedTools"]).hidden { return .hidden(host: nil) }
            let tools = s["allowedTools"]?.array?.compactMap(\.string) ?? []
            if !tools.isEmpty { return .tools(tools) }
        }
        return .access(access == .workspace && steps.contains { $0.str("kind") == "approve" } ? .workspaceAsks : access)
    }

    private func failure(_ s: JSONValue, kind: String) -> FlowFact.Value? {
        let to = s["onFailure"]?.str("goto")
        var back: String?
        if to == "step", let id = s["onFailure"]?.str("stepId"), case .text(let n)? = name(ofStep: id) { back = n }
        if kind == "approve" { return .failure(back.map { .back($0) } ?? .stop) }
        if s.flag("continueOnError") || to == "next" { return .failure(.goOn) }
        if to == "end" { return .failure(.end) }
        return back.map { .failure(.back($0)) }
    }

    /// How the step went in the last run; nil when it was not part of it.
    public func ran(step id: String?) -> FlowStepRun? {
        guard let id, let r = lastRun?["steps"]?.array?.last(where: { $0.str("stepId") == id }) else { return nil }
        let start = r.long("startedAt"), end = r.long("endedAt")
        let took = start.flatMap { a in end.map { max(0, Int(($0 - a) / 1000)) } }
        return FlowStepRun(status: r.str("status").flatMap(FlowStepRun.Status.init) ?? .waiting, startedAt: start, seconds: took,
                           attempt: Int(r.long("attempt") ?? 1), output: Self.clean(r.str("output")), error: Self.clean(r.str("error")), sessionId: r.str("sessionId"))
    }
}
