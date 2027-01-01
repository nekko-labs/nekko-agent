import Foundation

/// How the phone's chat list arranges its chats: what it groups them by, the
/// order inside each group, and what it shows. The desktop Agents panel's view
/// menu (apps/desktop/src/renderer/views/agentPanelView.ts) on the iPhone, kept
/// as a phone preference rather than a computer setting.
///
/// Defaults match desktop: activity groups, most recently updated first, with
/// empty groups hidden. There is no manual order (#4557, as the desktop dropped
/// it in #4556). Explicitly saved choices remain intact.
public struct ChatListView: Codable, Equatable, Sendable {
    /// `computer`: one group per place a chat runs (each paired computer, and this
    /// iPhone when it runs chats itself), as the desktop's Group by → Computer.
    public enum GroupBy: String, Codable, CaseIterable, Sendable { case project, status, date, computer, none }
    /// No "Date created" as on the desktop: the phone's summaries carry only the last update.
    public enum SortBy: String, Codable, CaseIterable, Sendable { case updated, name }

    public var groupBy: GroupBy = .status
    public var sortBy: SortBy = .updated
    public var ascending = false
    public var showModel = true
    public var showContext = true
    public var showPullRequests = true
    public var showUpdated = true
    /// The sub-agents a chat spawned, one row each under it, with the model each runs on.
    public var showSubagents = true
    /// Archived chats, after their group's active ones (in an Archived group when not by project).
    public var showArchived = true  // encoded as "showCompleted": persisted in saved views
    /// Keep even groups with no chats visible.
    public var showEmptyGroups = false
    /// With chats from more than one place: each row names where it runs.
    public var showComputer = true
    /// ...with that computer's icon, when it has one.
    public var showComputerIcons = true

    public init() {}

    public static let standard = ChatListView()
    public var isStandard: Bool { self == .standard }

    /// Groups keep a dragged order only when they are the project folders; the
    /// status and date groups have a fixed order.
    public var canReorderGroups: Bool { groupBy == .project }

    /// Pick a sort. Names start A to Z and dates newest first, as on the desktop.
    public func withSort(_ s: SortBy) -> ChatListView {
        guard s != sortBy else { return self }
        var v = self
        v.sortBy = s
        v.ascending = s == .name
        return v
    }

    public static func parse(_ data: Data?) -> ChatListView {
        guard let data, let v = try? JSONDecoder().decode(ChatListView.self, from: data) else { return .standard }
        return v
    }

    public var encoded: Data? { try? JSONEncoder().encode(self) }

    private enum CodingKeys: String, CodingKey {
        case groupBy, sortBy, ascending, showArchived = "showCompleted", showEmptyGroups, showComputer, showComputerIcons, showModel, showContext, showPullRequests, showUpdated, showSubagents
    }

    /// A saved view keeps every field that is still valid; the rest fall back to the defaults.
    /// A view saved on the old Manual sort reads as Last updated, newest first.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = ChatListView.standard
        groupBy = (try? c.decodeIfPresent(GroupBy.self, forKey: .groupBy)) ?? d.groupBy
        sortBy = (try? c.decodeIfPresent(SortBy.self, forKey: .sortBy)) ?? d.sortBy
        let savedManual = (try? c.decodeIfPresent(String.self, forKey: .sortBy)) == "manual"
        ascending = savedManual ? d.ascending : (try? c.decodeIfPresent(Bool.self, forKey: .ascending)) ?? d.ascending
        showModel = (try? c.decodeIfPresent(Bool.self, forKey: .showModel)) ?? d.showModel
        showContext = (try? c.decodeIfPresent(Bool.self, forKey: .showContext)) ?? d.showContext
        showPullRequests = (try? c.decodeIfPresent(Bool.self, forKey: .showPullRequests)) ?? d.showPullRequests
        showUpdated = (try? c.decodeIfPresent(Bool.self, forKey: .showUpdated)) ?? d.showUpdated
        showSubagents = (try? c.decodeIfPresent(Bool.self, forKey: .showSubagents)) ?? d.showSubagents
        showArchived = (try? c.decodeIfPresent(Bool.self, forKey: .showArchived)) ?? d.showArchived
        showEmptyGroups = (try? c.decodeIfPresent(Bool.self, forKey: .showEmptyGroups)) ?? d.showEmptyGroups
        showComputer = (try? c.decodeIfPresent(Bool.self, forKey: .showComputer)) ?? d.showComputer
        showComputerIcons = (try? c.decodeIfPresent(Bool.self, forKey: .showComputerIcons)) ?? d.showComputerIcons
    }
}

/// One render of Agents. Resolve activity for the whole list once, never inside
/// a row predicate: combining computers can visit every saved chat (#5957).
public struct ChatListSnapshot: Sendable {
    public let activity: [String: Activity]
    public let filtered: [SessionSummary]
    public let snippets: [String: String]
    public let needsYou: [SessionSummary]

    public init(_ chats: [SessionSummary], activity: [String: Activity], groupBy: ChatListView.GroupBy,
                query: String, texts: [String: FinderChat]) {
        self.activity = activity
        if query.isEmpty {
            filtered = chats
            snippets = [:]
            // Status already has its own Needs you group.
            needsYou = groupBy == .status ? [] : chats.filter { activity[$0.id] == .needsYou }
        } else {
            let hits = FinderSearch.hits(chats, query, texts: texts)
            filtered = hits.map { $0.chat }
            snippets = Dictionary(hits.compactMap { h in h.snippet.map { (h.chat.id, $0) } }, uniquingKeysWith: { a, _ in a })
            needsYou = []
        }
    }
}

/// A place chats run, for Group by → Computer: a paired computer, or this iPhone.
public struct ChatSource: Equatable, Sendable {
    public let id: String
    public let name: String
    public init(id: String, name: String) { self.id = id; self.name = name }

    /// The group's key: `computer:<id>`.
    public var groupKey: String { "computer:\(id)" }
}

/// One group of the chat list as the view arranges it.
public struct ChatSection: Equatable, Sendable, Identifiable {
    // The value stays "__completed": it is persisted in saved group orders.
    public static let archivedKey = "__completed"
    public let key: String
    public let name: String
    /// Active chats in the view's order, then archived ones (most recently archived first).
    public let chats: [SessionSummary]
    public let activeCount: Int
    public let archivedCount: Int
    public var id: String { key }

    /// Ungrouped chats have no disclosure; search temporarily reveals every match.
    public func isOpen(opened: Set<String>, searching: Bool) -> Bool {
        searching || key == ChatGroup.general || key == "all" || opened.contains(key)
    }

    /// Attention wins over work, then armed watches, then finished chats.
    /// Archived chats do not make a group appear busy.
    public func headerActivity(_ activity: [String: Activity]) -> Activity? {
        let active = chats.filter { !$0.archived }
        if active.contains(where: { activity[$0.id] == .needsYou }) { return .needsYou }
        if active.contains(where: { activity[$0.id] == .running }) { return .running }
        return nil
    }

    public var watchingCount: Int64 {
        chats.filter { !$0.archived }.reduce(0) { $0 + $1.watching }
    }
}

public enum ChatSections {
    /// A group shows at most this many chats before "Show more"...
    public static let shownLimit = 8
    /// ...and only those touched in this window (ms).
    public static let recentWindow: Int64 = 14 * 24 * 60 * 60 * 1000

    /// The status groups, most urgent first. A stopped chat is Watching while a
    /// watch is armed on it, otherwise Done, as the desktop’s Agents panel splits them.
    public static let statusGroups: [GroupDef] = [
        GroupDef("status:input", "Needs input"), GroupDef("status:draft", "Draft"),
        GroupDef("status:building", "Building"), GroupDef("status:verifying", "Verifying"),
        GroupDef("status:watching", "Watching"), GroupDef("status:done", "Done"),
    ]

    /// The date groups, newest first, counted in local calendar days.
    public static let dateGroups: [GroupDef] = [
        GroupDef("date:today", "Today"), GroupDef("date:yesterday", "Yesterday"), GroupDef("date:week", "Previous 7 days"),
        GroupDef("date:month", "Previous 30 days"), GroupDef("date:older", "Older"),
    ]

    public struct GroupDef: Sendable {
        public let key: String
        public let name: String
        init(_ key: String, _ name: String) { self.key = key; self.name = name }
    }

    /// The list's groups for `view`. Project groups follow `groupOrder` (folder
    /// ids and `ChatGroup.general`, as dragged on the phone); folders it doesn't
    /// name keep the computer's order after the ones it does.
    ///
    /// By computer, `sources` are the groups in order and `sourceOf` names the
    /// one a chat runs on; a chat it can't place joins the first. Each group
    /// keeps its own archived chats after its active ones, like a project's.
    public static func make(_ chats: [SessionSummary], folders: [WorkspaceFolder], view: ChatListView,
                            activity: [String: Activity], groupOrder: [String] = [],
                            sources: [ChatSource] = [], sourceOf: (SessionSummary) -> String? = { _ in nil },
                            now: Int64, calendar: Calendar = .current) -> [ChatSection] {
        let sort = compare(view)
        let done: ([SessionSummary]) -> [SessionSummary] = { list in
            view.showArchived ? list.filter(\.archived).sorted { ($0.archivedAt ?? 0) > ($1.archivedAt ?? 0) } : []
        }
        func section(_ key: String, _ name: String, active: [SessionSummary], archived: [SessionSummary]) -> ChatSection {
            ChatSection(key: key, name: name, chats: active + archived, activeCount: active.count, archivedCount: archived.count)
        }

        if view.groupBy == .project {
            let groups = ChatGroup.of(chats, folders: folders).compactMap { g -> ChatSection? in
                let s = section(g.key, g.name, active: g.active.sorted(by: sort), archived: done(g.archived))
                // General is listed only when it has chats; a folder unless empty ones are hidden.
                if s.chats.isEmpty && (g.key == ChatGroup.general || !view.showEmptyGroups) { return nil }
                return s
            }
            let order = ChatGroupOrder.apply(groups.map(\.key), saved: groupOrder)
            return order.compactMap { k in groups.first { $0.key == k } }
        }

        if view.groupBy == .computer, let first = sources.first {
            let known = Set(sources.map(\.id))
            let bySource = Dictionary(grouping: chats) { s in sourceOf(s).flatMap { known.contains($0) ? $0 : nil } ?? first.id }
            return sources.compactMap { src in
                let all = bySource[src.id] ?? []
                let s = section(src.groupKey, src.name, active: all.filter { !$0.archived }.sorted(by: sort), archived: done(all))
                return s.chats.isEmpty && !view.showEmptyGroups ? nil : s
            }
        }

        let active = chats.filter { !$0.archived }.sorted(by: sort)
        let archivedAll = done(chats)
        let archivedSection = archivedAll.isEmpty ? [] : [section(ChatSection.archivedKey, "Archived", active: [], archived: archivedAll)]
        // By computer with no computer to name: one list.
        if view.groupBy == .none || view.groupBy == .computer {
            return (active.isEmpty ? [] : [section("all", "All chats", active: active, archived: [])]) + archivedSection
        }
        let defs = view.groupBy == .status ? statusGroups : dateGroups
        let groupOf: (SessionSummary) -> String = view.groupBy == .status
            ? { statusKey(activity[$0.id], chat: $0) }
            : { dateKey($0.updatedAt, now: now, calendar: calendar) }
        let grouped = Dictionary(grouping: active, by: groupOf)
        return defs.compactMap { d in
            let items = grouped[d.key] ?? []
            return items.isEmpty && !view.showEmptyGroups ? nil : section(d.key, d.name, active: items, archived: [])
        } + archivedSection
    }

    /// The chats a group shows before "Show more", and how many that leaves out:
    /// up to `shownLimit` touched within `recentWindow`, in order. A chat that
    /// is working, needs you or is pinned is always shown.
    public static func split(_ s: ChatSection, activity: [String: Activity], now: Int64) -> (shown: [SessionSummary], hidden: Int) {
        let since = now - recentWindow
        var shown: [SessionSummary] = []
        var hidden = 0
        for c in s.chats {
            let always = activity[c.id] != nil || c.pinned
            let recent = max(c.updatedAt, c.archivedAt ?? 0) >= since
            if always || (recent && shown.count < shownLimit) { shown.append(c) } else { hidden += 1 }
        }
        return (shown, hidden)
    }

    public static func statusKey(_ activity: Activity?, chat: SessionSummary? = nil) -> String {
        if activity == .needsYou { return "status:input" }
        if activity == .running || activity == .failed || chat?.running == true {
            return chat?.phase == "verifying" || chat?.phase == "shipping" ? "status:verifying" : "status:building"
        }
        if chat?.exchangeCount == 0 { return "status:draft" }
        return (chat?.watching ?? 0) > 0 ? "status:watching" : "status:done"
    }

    public static func dateKey(_ at: Int64, now: Int64, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(at) / 1000)
        let today = calendar.startOfDay(for: Date(timeIntervalSince1970: TimeInterval(now) / 1000))
        func daysBack(_ n: Int) -> Date { calendar.date(byAdding: .day, value: -n, to: today) ?? today }
        if date >= today { return "date:today" }
        if date >= daysBack(1) { return "date:yesterday" }
        if date >= daysBack(7) { return "date:week" }
        if date >= daysBack(30) { return "date:month" }
        return "date:older"
    }

    /// Active chats in the view's order. A chat's saved `order` (an old desktop drag) is not read.
    static func compare(_ view: ChatListView) -> (SessionSummary, SessionSummary) -> Bool {
        switch view.sortBy {
        case .updated:
            return { a, b in view.ascending ? a.updatedAt < b.updatedAt : a.updatedAt > b.updatedAt }
        case .name:
            return { a, b in
                let r = a.title.localizedStandardCompare(b.title)
                if r == .orderedSame { return a.updatedAt > b.updatedAt }
                return view.ascending ? r == .orderedAscending : r == .orderedDescending
            }
        }
    }
}

/// The project groups' order as dragged on the phone.
public enum ChatGroupOrder {
    /// `keys` in the saved order; keys the saved order doesn't name follow, in their own order.
    public static func apply(_ keys: [String], saved: [String]) -> [String] {
        let present = Set(keys)
        let known = saved.filter(present.contains)
        let seen = Set(known)
        return known + keys.filter { !seen.contains($0) }
    }

    /// Move `key` to just before `target` (to the end when nil). Unchanged when either is unknown.
    public static func move(_ keys: [String], _ key: String, before target: String?) -> [String] {
        guard keys.contains(key), key != target else { return keys }
        var out = keys.filter { $0 != key }
        if let target {
            guard let i = out.firstIndex(of: target) else { return keys }
            out.insert(key, at: i)
        } else {
            out.append(key)
        }
        return out
    }
}

/// One colour per place a chat runs: the desktop's `COMPUTER_COLORS`
/// (packages/shared/src/computers.ts). None of them is a status colour, which
/// mean working, warning, needs you and error.
public enum ComputerColors {
    public static let all: [UInt32] = [0x5b8def, 0xa57cf0, 0x2fb7b1, 0xe26fb4, 0x7f8cf5, 0x8aa0b8]
    /// This iPhone, when it runs chats itself: the last colour, which no computer takes.
    public static let phone: UInt32 = 0x8aa0b8

    /// A paired computer's, by its place among the paired computers.
    public static func computer(at index: Int) -> UInt32 { all[max(0, index) % (all.count - 1)] }
}
