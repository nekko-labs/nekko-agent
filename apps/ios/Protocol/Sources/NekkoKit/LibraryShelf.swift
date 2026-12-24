import Foundation

/// Library v2 on the phone (design: nekko-designs/phone-library-tour-and-cards-design-v2.html): files sit as cards
/// in groups, one group per kind, and a first visit gets a welcome and a short tour. This file holds the pure parts
/// the page draws from: the groups and how many of each are built (`LibraryShelf`), the tour's steps
/// (`LibraryTour`), the size a card's picture is decoded at (`LibraryThumbSize`) and the capped cache the decoded
/// pictures live in (`BoundedCache`).
public enum LibraryShelf {
    /// A group starts with this many cards built.
    public static let firstBatch = 12
    /// Each Show more builds this many more.
    public static let batch = 100
    /// The id of the Shared with you group, which comes first when there is one.
    public static let sharedGroup = "shared"
    /// The tour's example file. It joins Designs for the tour and leaves with it; it is never a real file.
    public static let exampleId = "library.example"

    /// The order groups come in, as on the desktop: Designs first.
    public static let order: [LibraryKind] = [.design, .doc, .web, .diagram, .data, .office, .image]

    public struct Group: Equatable, Sendable, Identifiable {
        /// A kind's raw value, or `sharedGroup`.
        public let id: String
        /// Every file in the group that matches the search, newest first.
        public let entries: [LibraryEntry]
        /// How many cards are built: the rest wait behind Show more.
        public let built: Int

        public var kind: LibraryKind? { LibraryKind(rawValue: id) }
        public var total: Int { entries.count }
        public var shown: ArraySlice<LibraryEntry> { entries.prefix(built) }
        /// How many the next Show more adds, or nil when every card is built.
        public var more: Int? { built < total ? min(LibraryShelf.batch, total - built) : nil }
    }

    /// The example file the tour opens: a design, "Kyoto weekend".
    public static func example(title: String, now: Date = Date()) -> LibraryEntry {
        LibraryEntry(id: exampleId, deviceId: "", device: "", path: "/example/kyoto-weekend.html", title: title, kind: LibraryKind.design.rawValue,
                     chat: "", modifiedAt: now.timeIntervalSince1970 * 1000, size: 0, thumbOnly: true, hasThumb: false,
                     fileName: "kyoto-weekend.html")
    }

    /// Words a search matches against: the title, the chat, the computer, and `extra` (Shared with you, for a copy).
    public static func matches(_ e: LibraryEntry, query: String, extra: String = "") -> Bool {
        let words = query.lowercased().split(whereSeparator: { $0 == " " }).map(String.init)
        guard !words.isEmpty else { return true }
        let hay = "\(e.displayTitle) \(e.chat) \(e.device) \(extra)".lowercased()
        return words.allSatisfy { hay.contains($0) }
    }

    /// The groups the page shows: Shared with you first (copies kept from a share link), then one per kind in
    /// `order`, each newest first, only files matching `query`, and none that is empty. `built` says how many cards
    /// each group has built so far (by group id; a group not in it has `firstBatch`). `example`, during the tour,
    /// goes first in Designs, which it makes when there is none.
    public static func groups(_ entries: [LibraryEntry], query: String = "", sharedWords: String = "",
                              built: [String: Int] = [:], example: LibraryEntry? = nil) -> [Group] {
        let newest: (LibraryEntry, LibraryEntry) -> Bool = { ($0.modifiedAt, $0.id) > ($1.modifiedAt, $1.id) }
        let found = entries.filter { $0.id != exampleId && matches($0, query: query, extra: $0.isShared ? sharedWords : "") }
        func make(_ id: String, _ files: [LibraryEntry]) -> Group? {
            guard !files.isEmpty else { return nil }
            let n = max(firstBatch, built[id] ?? firstBatch)
            return Group(id: id, entries: files, built: min(n, files.count))
        }
        var out: [Group] = []
        if let shared = make(sharedGroup, found.filter(\.isShared).sorted(by: newest)) { out.append(shared) }
        let own = found.filter { !$0.isShared }
        for kind in order {
            var files = own.filter { $0.kind == kind.rawValue }.sorted(by: newest)
            if kind == .design, let example { files.insert(example, at: 0) }
            if let g = make(kind.rawValue, files) { out.append(g) }
        }
        return out
    }

    /// How many cards a group has built after one more Show more.
    public static func showMore(_ group: Group) -> Int { min(group.total, group.built + batch) }

    /// How a card says when its file changed: the time today, Yesterday, the weekday within the week, else the date.
    public enum When: Equatable, Sendable {
        case time, yesterday, weekday, date
    }

    public static func when(_ date: Date, now: Date, calendar: Calendar = .current) -> When {
        if calendar.isDate(date, inSameDayAs: now) { return .time }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: y) { return .yesterday }
        let start = calendar.startOfDay(for: now)
        if let weekAgo = calendar.date(byAdding: .day, value: -6, to: start), date >= weekAgo, date < start { return .weekday }
        return .date
    }
}

/// The first-visit tour (design v2's "The tour"). Nekko does each thing, then waits: a tap anywhere or Next goes on,
/// Back goes back, Skip leaves. The example is the only file it opens, and nothing is shared or sent.
public enum LibraryTour {
    public enum Step: String, CaseIterable, Sendable {
        /// "Your files, grouped by kind."
        case look
        /// "Each kind starts with twelve."
        case more
        /// "Tap a card to open it."
        case open
        /// "Share it from the top corner."
        case share
        /// "Add someone, and choose what they can do."
        case add
        /// "Send it."
        case send
        /// "When they open it, you see them here." Waits for writing together in Nekko Cloud.
        case here
        /// "You can both write at once." Waits for writing together.
        case write
        /// "Tap someone to follow along." Waits for writing together.
        case follow
        /// "That's your Library."
        case again
    }

    /// Steps 7 to 9 need writing together, cursors and following, which are switched off in Nekko Cloud. Until
    /// they are on the tour is steps 1 to 6 and 10.
    public static func steps(writingTogether: Bool) -> [Step] {
        writingTogether ? Step.allCases : Step.allCases.filter { ![.here, .write, .follow].contains($0) }
    }

    /// Whether Library greets this visit with the welcome: once, the first time it lists files, and never while a
    /// shared link is opening over it.
    public static func welcomes(seen: Bool, listing: Bool, files: Int, openingLink: Bool) -> Bool {
        !seen && listing && files > 0 && !openingLink
    }

    /// Where the tour is: which step, and what Back and Next do there.
    public struct Position: Equatable, Sendable {
        public let steps: [Step]
        public private(set) var index: Int

        public init(steps: [Step], index: Int = 0) {
            self.steps = steps
            self.index = min(max(index, 0), max(steps.count - 1, 0))
        }

        public var step: Step { steps[index] }
        public var canGoBack: Bool { index > 0 }
        public var isLast: Bool { index == steps.count - 1 }

        /// The next step, or nil when Next on the last one finishes the tour.
        public func next() -> Position? { isLast ? nil : Position(steps: steps, index: index + 1) }
        public func back() -> Position { Position(steps: steps, index: index - 1) }
    }
}

/// The size a card's picture is decoded at: just enough pixels for it to fill its box, never the full image.
public enum LibraryThumbSize {
    /// The longest side, in pixels, to decode an `imageWidth` x `imageHeight` picture at so that, scaled to fill a
    /// `boxWidth` x `boxHeight` point box at `scale` pixels per point, it still covers the box. Never larger than
    /// the image itself; 0 when either size is empty.
    public static func fillLongestSide(imageWidth: Double, imageHeight: Double, boxWidth: Double, boxHeight: Double,
                                       scale: Double) -> Int {
        guard imageWidth > 0, imageHeight > 0, boxWidth > 0, boxHeight > 0, scale > 0 else { return 0 }
        let k = min(1, max(boxWidth * scale / imageWidth, boxHeight * scale / imageHeight))
        return Int((max(imageWidth, imageHeight) * k).rounded(.up))
    }
}

/// A cache with a cap on the total cost of what it holds (bytes, for decoded pictures). Past the cap the least
/// recently used go first; something larger than the cap is not kept at all. Not thread-safe: wrap it in a lock.
public struct BoundedCache<Key: Hashable, Value> {
    public let costLimit: Int
    public private(set) var totalCost = 0
    private var items: [Key: (value: Value, cost: Int, used: UInt64)] = [:]
    private var clock: UInt64 = 0

    public init(costLimit: Int) { self.costLimit = costLimit }

    public var count: Int { items.count }

    /// The value, which counts as a use.
    public mutating func value(for key: Key) -> Value? {
        guard var item = items[key] else { return nil }
        clock += 1
        item.used = clock
        items[key] = item
        return item.value
    }

    public func contains(_ key: Key) -> Bool { items[key] != nil }

    public mutating func insert(_ value: Value, for key: Key, cost: Int) {
        remove(key)
        guard cost <= costLimit else { return }
        clock += 1
        items[key] = (value, cost, clock)
        totalCost += cost
        while totalCost > costLimit, let oldest = items.min(by: { $0.value.used < $1.value.used })?.key {
            remove(oldest)
        }
    }

    public mutating func remove(_ key: Key) {
        if let old = items.removeValue(forKey: key) { totalCost -= old.cost }
    }

    public mutating func removeAll() {
        items.removeAll()
        totalCost = 0
    }
}
