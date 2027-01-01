import Foundation

/// Fleet's Allocation as the connected computer answers it (`fleet:allocation`, spec/automation/flow-map.md): which
/// computer takes which size of task, with which model, and where the next one goes. The computer works all of it out;
/// the phone shows it and sends one change at a time (`fleet:setAllocation`).
public struct FleetAllocation: Equatable, Sendable {
    public enum Preference: String, CaseIterable, Sendable { case balanced = "Balanced", dedicated = "Dedicated", personal = "Personal" }
    public enum Size: String, CaseIterable, Sendable { case quick = "Quick", standard = "Standard", heavy = "Heavy" }
    public enum When: String, CaseIterable, Sendable { case always, idle, hours, off }
    public enum Live: String, Sendable { case free, person, working, strained, hours, unset, paused, offline, unknown }

    /// `days`: 0 is Sunday. Minutes into the day, on the clock of the computer running Fleet.
    public struct Hours: Equatable, Sendable {
        public var days: Set<Int>
        public var from: Int
        public var to: Int
        public init(days: Set<Int>, from: Int, to: Int) { self.days = days; self.from = from; self.to = to }
        public static let usual = Hours(days: Set(0...6), from: 18 * 60, to: 8 * 60)
        /// It belongs to the day it starts on.
        public var overnight: Bool { to < from }

        static func from(_ v: JSONValue?) -> Hours? {
            guard let v, let days = v["days"]?.array, let from = minutes(v.str("from")), let to = minutes(v.str("to")) else { return nil }
            return Hours(days: Set(days.compactMap { $0.int64.map(Int.init) }.filter { (0...6).contains($0) }), from: from, to: to)
        }
        static func minutes(_ s: String?) -> Int? {
            let p = (s ?? "").split(separator: ":", omittingEmptySubsequences: false)
            guard p.count == 2, let h = Int(p[0]), let m = Int(p[1]), (0..<24).contains(h), (0..<60).contains(m) else { return nil }
            return h * 60 + m
        }
        var json: JSONValue {
            let t = { (m: Int) in JSONValue.string(String(format: "%02d:%02d", m / 60, m % 60)) }
            return ["days": .array(days.sorted().map { .int(Int64($0)) }), "from": t(from), "to": t(to)]
        }
    }

    public struct Computer: Equatable, Identifiable, Sendable {
        public var id: String
        /// Nil for the computer that answered.
        public var name: String?
        public var live: Live
        public var model: String?
        /// Nil until it says.
        public var loaded: [String]?
        public var size: Size
        public var when: When
        public var hours: Hours?
        public var isServer: Bool
        /// What its Model menu offers: what is loaded, and the chosen one when it is not.
        public var models: [String] { (loaded ?? []) + (model.map { m in (loaded ?? []).contains(m) ? [] : [m] } ?? []) }
    }

    public enum Next: Equatable, Sendable {
        /// The next one goes to this computer, by id.
        case to(String)
        case any(Int)
        case waits
        case nobody
    }

    /// Whose Allocation this is on that computer: sent back with a change, which is refused once another profile is active there.
    public var profile: String?
    public var preference: Preference
    public var next: [Size: Next]
    public var computers: [Computer]

    /// Nil while Fleet is off on the computer.
    public static func from(_ v: JSONValue) -> FleetAllocation? {
        guard let rows = v["computers"]?.array else { return nil }
        var next: [Size: Next] = [:]
        for s in v["sizes"]?.array ?? [] {
            guard let size = s.str("size").flatMap(Size.init(rawValue:)) else { continue }
            let first = (s["first"]?.array ?? []).compactMap(\.string)
            next[size] = first.count == 1 ? .to(first[0]) : !first.isEmpty ? .any(first.count) : (s.long("can") ?? 0) > 0 ? .waits : .nobody
        }
        return FleetAllocation(
            profile: v.str("profile"), preference: v.str("preference").flatMap(Preference.init(rawValue:)) ?? .balanced, next: next,
            computers: rows.compactMap { c in
                guard let id = c.str("id"), !id.isEmpty else { return nil }
                return Computer(id: id, name: c.str("name"), live: c.str("live").flatMap(Live.init(rawValue:)) ?? .unknown, model: c.str("model"),
                                loaded: c["loaded"]?.array?.compactMap(\.string), size: c.str("tier").flatMap(Size.init(rawValue:)) ?? .standard,
                                when: c.str("when").flatMap(When.init(rawValue:)) ?? .idle, hours: Hours.from(c["hours"]), isServer: ["server", "vm"].contains(c.str("form")))
            })
    }

    /// One thing a person changed.
    public enum Change: Equatable, Sendable {
        case preference(Preference)
        /// Nil takes the model away, so it takes no work.
        case model(String, String?)
        case size(String, Size)
        case when(String, When)
        case hours(String, Hours)

        public var json: JSONValue {
            let host = { (id: String, part: JSONValue) -> JSONValue in ["hosts": .object([id: part])] }
            return switch self {
            case .preference(let p): ["preference": .string(p.rawValue)]
            case .model(let id, let m): host(id, ["model": .string(m ?? "")])
            case .size(let id, let s): host(id, ["tier": .string(s.rawValue)])
            case .when(let id, let w): host(id, ["when": .string(w.rawValue)])
            case .hours(let id, let h): host(id, ["when": "hours", "hours": h.json])
            }
        }
    }

    /// What is sent for a change made to this Allocation.
    public func request(_ change: Change) -> JSONValue {
        guard let profile, case .object(var o) = change.json else { return change.json }
        o["profile"] = .string(profile)
        return .object(o)
    }

    /// The change as it will read, until the computer answers with where work goes now.
    public func applying(_ change: Change) -> FleetAllocation {
        var out = self
        func edit(_ id: String, _ f: (inout Computer) -> Void) {
            if let i = out.computers.firstIndex(where: { $0.id == id }) { f(&out.computers[i]) }
        }
        switch change {
        case .preference(let p): out.preference = p
        case .model(let id, let m): edit(id) { $0.model = m }
        case .size(let id, let s): edit(id) { $0.size = s }
        case .when(let id, let w): edit(id) { $0.when = w; if w == .hours, $0.hours == nil { $0.hours = .usual } }
        case .hours(let id, let h): edit(id) { $0.when = .hours; $0.hours = h }
        }
        return out
    }
}
