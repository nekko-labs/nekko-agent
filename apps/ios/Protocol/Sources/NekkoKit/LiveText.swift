import Foundation

/// One text that several people type in at once (#5721, docs/library-live-protocol.md): the part of Yjs that a room
/// uses, in Swift. A document holds one `Y.Text` named `text` with plain strings, and reads and writes Yjs's own v1
/// updates and relative positions, so it converges with the desktop's document. Anything else in an update (formatting,
/// embeds, other types) is refused whole. Ported from Yjs 13 (MIT, © Kevin Jahns), step for step with Android's
/// `LiveText.kt`: the integration order, splitting and update layout have to be the same to the letter, and
/// `LiveTextTests` holds them to updates that Yjs itself made.
///
/// Positions count UTF-16 units. Not safe to use from two threads at once.
final class LiveText {
    enum Bad: Error { case cutShort, tooLarge, notText, outOfOrder }

    /// A character's name: who typed it, and their how-manieth it was.
    struct ID: Hashable {
        var client: Int
        var clock: Int
    }

    /// A stretch of characters typed together. `text` is nil once they are deleted; `listed` is false for a stretch whose
    /// place is gone. Neighbours point at each other, so the document unties them when it goes.
    fileprivate final class Item {
        let client: Int
        var clock: Int
        var origin: ID?
        var rightOrigin: ID?
        var text: [UInt16]?
        var length: Int
        let listed: Bool
        var left: Item?
        var right: Item?

        init(_ client: Int, _ clock: Int, origin: ID? = nil, rightOrigin: ID? = nil, text: [UInt16]?, length: Int, listed: Bool = true) {
            self.client = client
            self.clock = clock
            self.origin = origin
            self.rightOrigin = rightOrigin
            self.text = text
            self.length = length
            self.listed = listed
        }

        var deleted: Bool { text == nil }
        var end: Int { clock + length }
        var id: ID { ID(client: client, clock: clock) }
        var lastID: ID { ID(client: client, clock: end - 1) }
    }

    /// Ranges of characters, by who typed them.
    struct Ranges {
        fileprivate var by: [Int: [(clock: Int, length: Int)]] = [:]
        var isEmpty: Bool { by.isEmpty }
        /// Yjs writes and reads the largest name first.
        fileprivate var clients: [Int] { by.keys.sorted(by: >) }

        fileprivate mutating func add(_ client: Int, _ clock: Int, _ length: Int) {
            if let last = by[client]?.last, last.clock + last.length == clock {
                by[client]![by[client]!.count - 1].length += length
            } else { by[client, default: []].append((clock, length)) }
        }
        mutating func add(_ o: Ranges) { o.each { add($0, $1, $2) } }
        fileprivate func each(_ use: (Int, Int, Int) throws -> Void) rethrows {
            for c in clients { for r in by[c]! { try use(c, r.clock, r.length) } }
        }
        fileprivate func tidied() -> Ranges {
            var out = Ranges()
            for (c, list) in by {
                var merged: [(clock: Int, length: Int)] = []
                for r in list.sorted(by: { $0.clock < $1.clock }) {
                    if let last = merged.last, last.clock + last.length >= r.clock {
                        merged[merged.count - 1].length = max(last.length, r.clock + r.length - last.clock)
                    } else { merged.append(r) }
                }
                out.by[c] = merged
            }
            return out
        }
    }

    let client: Int
    private var items: [Int: [Item]] = [:]
    private var start: Item?
    /// Read from an update, and waiting for what it builds on.
    private var waiting: [Int: [Item]] = [:]
    private var waitingDeletes = Ranges()
    private var drawn: String?

    /// UTF-16 units shown now.
    private(set) var length = 0

    init(client: Int = Int(UInt32.random(in: 0 ... .max))) { self.client = client }

    deinit {
        for list in items.values { for i in list { i.left = nil; i.right = nil } }
        for list in waiting.values { for i in list { i.left = nil; i.right = nil } }
    }

    var text: String {
        if let drawn { return drawn }
        var all: [UInt16] = []
        all.reserveCapacity(length)
        var i = start
        while let item = i {
            if let t = item.text { all += t }
            i = item.right
        }
        let s = String(decoding: all, as: UTF16.self)
        drawn = s
        return s
    }

    private func state(_ client: Int) -> Int { items[client]?.last?.end ?? 0 }
    /// How much of each person's typing is here.
    var state: [Int: Int] { items.mapValues { $0.last?.end ?? 0 } }
    /// How much was typed here.
    var typed: Int { state(client) }

    // MARK: Finding and splitting

    private static func index(_ list: [Item], _ clock: Int) -> Int {
        var lo = 0
        var hi = list.count - 1
        while lo <= hi {
            let mid = (lo + hi) / 2
            let i = list[mid]
            if clock < i.clock { hi = mid - 1 } else if clock >= i.end { lo = mid + 1 } else { return mid }
        }
        preconditionFailure("not here: \(clock)")
    }

    private func find(_ id: ID) -> Item {
        let list = items[id.client]!
        return list[Self.index(list, id.clock)]
    }

    @discardableResult
    private func split(_ i: Item, _ at: Int) -> Item {
        var head = i.text.map { Array($0[..<at]) }
        var tail = i.text.map { Array($0[at...]) }
        // Half a character on each side would not survive being sent: both sides become the replacement character, as in Yjs.
        if let last = head?.last, UTF16.isLeadSurrogate(last) {
            head![at - 1] = 0xFFFD
            tail![0] = 0xFFFD
            drawn = nil
        }
        let r = Item(i.client, i.clock + at, origin: ID(client: i.client, clock: i.clock + at - 1), rightOrigin: i.rightOrigin,
                     text: tail, length: i.length - at, listed: i.listed)
        i.text = head
        i.length = at
        if i.listed {
            r.left = i
            r.right = i.right
            i.right?.left = r
            i.right = r
        }
        items[i.client]!.insert(r, at: Self.index(items[i.client]!, i.clock) + 1)
        return r
    }

    private func cleanStart(_ id: ID) -> Item {
        let i = find(id)
        return i.clock < id.clock ? split(i, id.clock - i.clock) : i
    }
    private func cleanEnd(_ id: ID) -> Item {
        let i = find(id)
        if i.end > id.clock + 1 { split(i, id.clock + 1 - i.clock) }
        return i
    }

    // MARK: Putting a stretch in its place

    /// Yjs's `Item.integrate`: where two people typed in the same place, everyone comes to the same order.
    private func integrate(_ i: Item, skip: Int) {
        if skip > 0 {
            i.clock += skip
            i.origin = ID(client: i.client, clock: i.clock - 1)
            // Half a character here would have been split here already.
            if var t = i.text.map({ Array($0[skip...]) }) {
                if UTF16.isTrailSurrogate(t[0]) { t[0] = 0xFFFD }
                i.text = t
            }
            i.length -= skip
        }
        var listed = i.listed
        if listed {
            i.left = i.origin.map(cleanEnd)
            i.right = i.rightOrigin.map(cleanStart)
            // What it was typed beside is gone altogether, and so is it.
            if i.left?.listed == false || i.right?.listed == false { listed = false }
        }
        guard listed else {
            i.left = nil
            i.right = nil
            items[i.client, default: []].append(Item(i.client, i.clock, text: nil, length: i.length, listed: false))
            return
        }
        var left = i.left
        let right = i.right
        let beside = left.map { $0.right !== right } ?? (right == nil || right!.left != nil)
        if beside {
            var o = left == nil ? start : left!.right
            var conflicting = Set<ObjectIdentifier>()
            var before = Set<ObjectIdentifier>()
            while let other = o, other !== right {
                before.insert(ObjectIdentifier(other))
                conflicting.insert(ObjectIdentifier(other))
                if i.origin == other.origin {
                    if other.client < i.client {
                        left = other
                        conflicting.removeAll()
                    } else if i.rightOrigin == other.rightOrigin { break }
                } else if let from = other.origin.map({ ObjectIdentifier(find($0)) }), before.contains(from) {
                    if !conflicting.contains(from) {
                        left = other
                        conflicting.removeAll()
                    }
                } else { break }
                o = other.right
            }
            i.left = left
        }
        if let left {
            i.right = left.right
            left.right = i
        } else {
            i.right = start
            start = i
        }
        i.right?.left = i
        if !i.deleted { length += i.length }
        drawn = nil
        items[i.client, default: []].append(i)
    }

    /// Joins stretches that belong together, so a page typed a letter at a time stays a few stretches long.
    private func tidy(_ touched: Ranges) {
        touched.each { c, clock, len in
            guard var list = items.removeValue(forKey: c) else { return }
            var at = min(Self.index(list, min(clock + len, list.last!.end) - 1) + 1, list.count - 1)
            while at > 0 {
                let r = list[at]
                let l = list[at - 1]
                if l.listed == r.listed, l.deleted == r.deleted,
                   !l.listed || (l.right === r && r.origin == l.lastID && l.rightOrigin == r.rightOrigin) {
                    if let more = r.text { l.text!.append(contentsOf: more) }
                    l.length += r.length
                    if l.listed {
                        l.right = r.right
                        r.right?.left = l
                    }
                    r.left = nil
                    r.right = nil
                    list.remove(at: at)
                }
                if l.clock < clock { break }
                at -= 1
            }
            items[c] = list
        }
    }

    // MARK: Typing

    /// What was typed here in one go: the characters it added, and what it deleted.
    struct Change {
        fileprivate let from: Int
        fileprivate let to: Int
        let deleted: Ranges
        fileprivate let gone: [Gone]
        var isEmpty: Bool { from == to && deleted.isEmpty }
    }

    /// Text deleted here, kept so that undo can put it back.
    fileprivate struct Gone {
        let client: Int
        let clock: Int
        let text: [UInt16]
    }

    private func erase(_ i: Item, _ deleted: inout Ranges, _ gone: inout [Gone]) {
        guard let text = i.text else { return }
        gone.append(Gone(client: i.client, clock: i.clock, text: text))
        deleted.add(i.client, i.clock, i.length)
        i.text = nil
        length -= i.length
        drawn = nil
    }

    /// Replaces `remove` units at `at` with `insert`.
    @discardableResult
    func edit(at: Int, remove: Int = 0, insert: String = "") -> Change {
        precondition(at >= 0 && remove >= 0 && at + remove <= length, "outside the text")
        let from = typed
        var deleted = Ranges()
        var gone: [Gone] = []
        var left: Item?
        var right = start
        func pass(_ n: Int, _ use: (Item) -> Void) {
            var count = n
            while count > 0, let i = right {
                if !i.deleted {
                    if count < i.length { split(i, count) }
                    count -= i.length
                    use(i)
                }
                left = i
                right = i.right
            }
        }
        pass(at) { _ in }
        pass(remove) { erase($0, &deleted, &gone) }
        while let i = right, i.deleted { left = i; right = i.right }
        let units = Array(insert.utf16)
        if !units.isEmpty { place(left, right, units) }
        return done(Change(from: from, to: typed, deleted: deleted, gone: gone))
    }

    @discardableResult
    private func place(_ left: Item?, _ right: Item?, _ text: [UInt16]) -> Int {
        let i = Item(client, typed, origin: left?.lastID, rightOrigin: right?.id, text: Self.whole(text), length: text.count)
        integrate(i, skip: 0)
        return i.clock
    }

    private func done(_ c: Change) -> Change {
        var touched = c.deleted
        if c.to > c.from { touched.add(client, c.from, c.to - c.from) }
        tidy(touched.tidied())
        return c
    }

    /// Which characters undo typed again, for the steps before it that speak of the first ones.
    private var again: [(was: ID, clock: Int, length: Int)] = []
    private func follow(_ id: ID) -> ID {
        var now = id
        while let a = again.last(where: { $0.was.client == now.client && now.clock >= $0.was.clock && now.clock < $0.was.clock + $0.length }) {
            now = ID(client: client, clock: a.clock + now.clock - a.was.clock)
        }
        return now
    }

    /// Takes `c` back: only what was typed or deleted here, wherever it is by now. Answers the change that made.
    func revert(_ c: Change) -> Change {
        let from = typed
        var deleted = Ranges()
        var gone: [Gone] = []
        // First what was deleted comes back in front of where it was, unless an undo already brought it.
        for g in c.gone {
            var at = 0
            while at < g.text.count {
                let id = ID(client: g.client, clock: g.clock + at)
                func back(_ n: Int) -> Bool {
                    let was = ID(client: g.client, clock: id.clock + n)
                    let now = follow(was)
                    return now != was && !find(now).deleted
                }
                let here = back(0)
                let i = cleanStart(id)
                let most = min(i.length, g.text.count - at)
                let n = again.isEmpty ? most : (1..<max(1, most)).first { back($0) != here } ?? most
                if !here {
                    if n < i.length { split(i, n) }
                    let clock = place(i.left, i, Array(g.text[at..<(at + n)]))
                    again.append((id, clock, n))
                }
                at += n
            }
        }
        var clock = c.from
        while clock < c.to {
            let now = follow(ID(client: client, clock: clock))
            if now.clock >= from { clock += 1; continue }
            let i = cleanStart(now)
            // One character at a time only where an undo typed it again.
            var n = 1
            if now.clock == clock {
                let most = min(i.length, c.to - clock)
                n = again.isEmpty ? most : (1..<max(1, most)).first { follow(ID(client: client, clock: clock + $0)).clock != clock + $0 } ?? most
            }
            if n < i.length { split(i, n) }
            erase(i, &deleted, &gone)
            clock += n
        }
        return done(Change(from: from, to: typed, deleted: deleted.tidied(), gone: gone))
    }

    // MARK: Updates

    /// Everything typed here from `from` on, and `deleted`, as an update.
    func update(from: Int, deleted: Ranges) -> Data {
        var out = Out()
        if from >= typed { out.number(0) } else {
            out.number(1)
            structs(client, from, &out)
        }
        out.ranges(deleted.tidied())
        return out.data
    }

    /// Everything here that `known` lacks (all of it by default). Every deletion is always included, as Yjs does.
    func update(known: [Int: Int] = [:]) -> Data {
        var out = Out()
        let lacking = items.keys.filter { state($0) > known[$0] ?? 0 }.sorted(by: >)
        out.number(lacking.count)
        for c in lacking { structs(c, known[c] ?? 0, &out) }
        var deleted = Ranges()
        for (c, list) in items { for i in list where i.deleted { deleted.add(c, i.clock, i.length) } }
        out.ranges(deleted)
        return out.data
    }

    private func structs(_ client: Int, _ from: Int, _ out: inout Out) {
        let list = items[client]!
        let first = Self.index(list, from)
        out.number(list.count - first)
        out.number(client)
        out.number(from)
        for n in first..<list.count {
            let i = list[n]
            let skip = n == first ? from - i.clock : 0
            guard i.listed else {
                out.byte(0)
                out.number(i.length - skip)
                continue
            }
            let origin = skip > 0 ? ID(client: client, clock: from - 1) : i.origin
            let right = i.rightOrigin
            out.byte((i.deleted ? Self.deleted : Self.string) | (origin != nil ? 0x80 : 0) | (right != nil ? 0x40 : 0))
            if let origin { out.id(origin) }
            if let right { out.id(right) }
            if origin == nil, right == nil {
                out.number(1)
                out.string(Self.name)
            }
            if let t = i.text { out.string(String(decoding: Self.whole(Array(t[skip...])), as: UTF16.self)) } else { out.number(i.length - skip) }
        }
    }

    /// Takes in an update from someone else. Throws, changing nothing, for bytes that are not one.
    func apply(_ update: Data) throws {
        var r = In(update)
        var read: [Item] = []
        for _ in 0..<(try r.count()) {
            let structs = try r.count()
            let from = try r.number()
            var clock = try r.int()
            for _ in 0..<structs {
                let info = try r.byte()
                let kind = info & 0x1f
                let i: Item
                if kind == Self.gone || kind == Self.skip {
                    i = Item(from, clock, text: nil, length: try r.int(), listed: false)
                } else {
                    let origin = info & 0x80 != 0 ? try r.id() : nil
                    let right = info & 0x40 != 0 ? try r.id() : nil
                    // Nothing can be typed beside what comes after it.
                    for by in [origin, right].compactMap({ $0 }) where by.client == from && by.clock >= clock { throw Bad.outOfOrder }
                    if origin == nil, right == nil {
                        guard try r.int() == 1, try r.string() == Self.name, info & 0x20 == 0 else { throw Bad.notText }
                    }
                    switch kind {
                    case Self.string:
                        let t = Array(try r.string().utf16)
                        i = Item(from, clock, origin: origin, rightOrigin: right, text: t, length: t.count)
                    case Self.deleted: i = Item(from, clock, origin: origin, rightOrigin: right, text: nil, length: try r.int())
                    default: throw Bad.notText
                    }
                }
                guard i.length > 0, clock + i.length < Int(Int32.max) else { throw Bad.tooLarge }
                clock += i.length
                if kind != Self.skip { read.append(i) }
            }
        }
        var deletes = Ranges()
        for _ in 0..<(try r.count()) {
            let c = try r.number()
            for _ in 0..<(try r.count()) { deletes.add(c, try r.int(), try r.int()) }
        }

        var touched = Ranges()
        for c in Set(read.map(\.client)) {
            // In order, and as they came where two start together.
            let all = (waiting[c] ?? []) + read.filter { $0.client == c }
            waiting[c] = all.enumerated().sorted { ($0.element.clock, $0.offset) < ($1.element.clock, $1.offset) }.map(\.element)
        }
        // Whatever can go in does, until nothing more can.
        var went = true
        while went, !waiting.isEmpty {
            went = false
            for c in waiting.keys.sorted(by: >) {
                let list = waiting[c]!
                var next = 0
                while next < list.count {
                    let i = list[next]
                    let have = state(c)
                    if i.end > have {
                        if i.clock > have || !here(i.origin) || !here(i.rightOrigin) { break }
                        integrate(i, skip: have - i.clock)
                        touched.add(c, have, state(c) - have)
                        went = true
                    }
                    next += 1
                }
                waiting[c] = next == list.count ? nil : Array(list[next...])
            }
        }

        var later = Ranges()
        var kept: [Gone] = []
        for all in [waitingDeletes, deletes] {
            all.each { c, clock, len in
                let have = state(c)
                if clock + len > have { later.add(c, max(clock, have), clock + len - max(clock, have)) }
                var at = clock
                while at < min(clock + len, have) {
                    let i = find(ID(client: c, clock: at))
                    if i.deleted { at = i.end; continue }
                    let s = cleanStart(ID(client: c, clock: at))
                    if s.end > clock + len { split(s, clock + len - s.clock) }
                    erase(s, &touched, &kept)
                    at = s.end
                }
            }
        }
        waitingDeletes = later.tidied()
        tidy(touched.tidied())
    }

    private func here(_ id: ID?) -> Bool { id.map { state($0.client) > $0.clock } ?? true }

    // MARK: Places

    /// The place at `index`, which stays with the character there while others type (Yjs's relative position).
    func place(at index: Int) -> Data {
        var out = Out()
        var n = index
        var i = start
        while let item = i {
            if !item.deleted {
                if item.length > n { break }
                n -= item.length
            }
            i = item.right
        }
        if let i {
            out.byte(0)
            out.id(ID(client: i.client, clock: i.clock + n))
        } else {
            out.byte(1)
            out.string(Self.name)
        }
        out.byte(0)
        return out.data
    }

    /// Where `place` is now, or nil when what it speaks of has not arrived. Throws for bytes that are not a place.
    func index(of place: Data) throws -> Int? {
        var r = In(place)
        let at: ID
        switch try r.byte() {
        case 0: at = try r.id()
        case 1: return try r.string() == Self.name ? length : nil
        default: return nil
        }
        guard at.clock < state(at.client) else { return nil }
        let before = r.isEmpty ? false : try r.byte() & 0x40 != 0
        let id = follow(at)
        let i = find(id)
        guard i.listed else { return nil }
        var n = i.deleted ? 0 : id.clock - i.clock + (before ? 1 : 0)
        var l = i.left
        while let item = l {
            if !item.deleted { n += item.length }
            l = item.left
        }
        return n
    }

    // MARK: lib0's bytes

    private struct Out {
        var data = Data()
        mutating func byte(_ b: Int) { data.append(UInt8(b)) }
        mutating func number(_ n: Int) {
            var v = n
            while v > 0x7f {
                data.append(UInt8(v & 0x7f | 0x80))
                v >>= 7
            }
            data.append(UInt8(v))
        }
        mutating func string(_ s: String) {
            let b = Data(s.utf8)
            number(b.count)
            data.append(b)
        }
        mutating func id(_ id: ID) { number(id.client); number(id.clock) }
        mutating func ranges(_ r: Ranges) {
            let clients = r.clients
            number(clients.count)
            for c in clients {
                number(c)
                number(r.by[c]!.count)
                for x in r.by[c]! { number(x.clock); number(x.length) }
            }
        }
    }

    private struct In {
        private let b: [UInt8]
        private var at = 0
        init(_ data: Data) { b = Array(data) }
        var isEmpty: Bool { at >= b.count }
        mutating func byte() throws -> Int {
            guard at < b.count else { throw Bad.cutShort }
            at += 1
            return Int(b[at - 1])
        }
        mutating func number() throws -> Int {
            var v = 0
            var shift = 0
            while true {
                let n = try byte()
                v |= (n & 0x7f) << shift
                if n < 0x80 { return v }
                shift += 7
                guard shift <= 49 else { throw Bad.tooLarge }
            }
        }
        mutating func int() throws -> Int {
            let n = try number()
            guard n < Int(Int32.max) else { throw Bad.tooLarge }
            return n
        }
        /// How many things follow, each at least a byte long.
        mutating func count() throws -> Int {
            let n = try int()
            guard n <= b.count - at else { throw Bad.cutShort }
            return n
        }
        mutating func string() throws -> String {
            let n = try count()
            at += n
            return String(decoding: b[(at - n)..<at], as: UTF8.self)
        }
        mutating func id() throws -> ID { ID(client: try number(), clock: try int()) }
    }

    private static let name = "text"
    private static let gone = 0
    private static let deleted = 1
    private static let string = 4
    private static let skip = 10

    /// `text` with any half character replaced, which could not be sent.
    private static func whole(_ text: [UInt16]) -> [UInt16] {
        var out = text
        var i = 0
        while i < out.count {
            if UTF16.isLeadSurrogate(out[i]), i + 1 < out.count, UTF16.isTrailSurrogate(out[i + 1]) { i += 1 } else if UTF16.isSurrogate(out[i]) { out[i] = 0xFFFD }
            i += 1
        }
        return out
    }
}
