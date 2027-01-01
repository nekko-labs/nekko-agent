import Foundation

/// Bringing two people's edits of one shared text together (#5733): the desktop's three-way merge by line
/// (`apps/desktop/src/renderer/textMerge.ts`), step for step, so two devices never settle the same edits differently
/// (`scripts/fixtures/text-merge-vectors.json` holds them equal). Edits to different lines all stay. Where both changed
/// the same lines `mine` wins and `conflict` is true, so the caller can keep the other version whole.
///
/// Lines are compared as bytes: Swift's own `==` calls two spellings of "é" equal, and reads CRLF as one character.
public enum TextMerge {
    public struct Merged: Equatable, Sendable {
        public var text: String
        public var conflict: Bool
    }

    private typealias Line = ArraySlice<UInt8>

    private struct Hunk: Equatable {
        var from: Int
        var to: Int
        var lines: [Line]

        /// Whether two edits touch the same lines; two insertions at one place do too.
        func clashes(_ o: Hunk) -> Bool {
            (from < o.to && o.from < to) || (from == o.from && (from == to || o.from == o.to))
        }
    }

    /// Past this many differences the changed middle counts as one edit, which bounds the work on two unrelated files.
    private static let maxEdits = 2_000

    private static func lines(_ text: String) -> [Line] {
        Array(text.utf8).split(separator: 0x0A, omittingEmptySubsequences: false)
    }

    /// What turns `a` into `b`, as replaced line ranges of `a` (Myers' diff, after trimming what both share at the ends).
    private static func diff(_ a: [Line], _ b: [Line]) -> [Hunk] {
        var start = 0
        while start < a.count, start < b.count, a[start] == b[start] { start += 1 }
        var endA = a.count
        var endB = b.count
        while endA > start, endB > start, a[endA - 1] == b[endB - 1] { endA -= 1; endB -= 1 }
        if start == endA, start == endB { return [] }
        let whole = [Hunk(from: start, to: endA, lines: Array(b[start..<endB]))]
        let n = endA - start
        let m = endB - start
        if n == 0 || m == 0 { return whole }

        // Furthest reach per diagonal (-1 where none has been), one snapshot per edit count, then walked backwards.
        let mid = min(maxEdits, n + m) + 2
        var v = [Int](repeating: -1, count: 2 * mid + 1)
        v[mid + 1] = 0
        var trace: [[Int]] = []
        var d = 0
        search: while true {
            if d > maxEdits { return whole }
            trace.append(Array(v[(mid - d - 1)...(mid + d + 1)]))
            var k = -d
            while k <= d {
                let down = k == -d || (k != d && v[mid + k - 1] < v[mid + k + 1])
                var x = down ? max(0, v[mid + k + 1]) : max(0, v[mid + k - 1]) + 1
                while x < n, x - k < m, a[start + x] == b[start + x - k] { x += 1 }
                v[mid + k] = x
                if x >= n, x - k >= m { break search }
                k += 2
            }
            d += 1
        }
        var steps: [(x: Int, y: Int, insert: Bool)] = []
        var x = n
        var y = m
        for at in stride(from: trace.count - 1, to: 0, by: -1) {
            let snap = trace[at]
            let center = at + 1
            let k = x - y
            let down = k == -at || (k != at && snap[center + k - 1] < snap[center + k + 1])
            let from = down ? k + 1 : k - 1
            x = max(0, snap[center + from])
            y = x - from
            steps.append((x, y, down))
        }
        var hunks: [Hunk] = []
        for s in steps.reversed() {
            let at = start + s.x
            if hunks.last?.to != at { hunks.append(Hunk(from: at, to: at, lines: [])) }
            if s.insert { hunks[hunks.count - 1].lines.append(b[start + s.y]) } else { hunks[hunks.count - 1].to = at + 1 }
        }
        return hunks
    }

    public static func merge(base: String, mine: String, theirs: String) -> Merged {
        if same(mine, theirs) || same(theirs, base) { return Merged(text: mine, conflict: false) }
        if same(mine, base) { return Merged(text: theirs, conflict: false) }
        let was = lines(base)
        let ours = diff(was, lines(mine))
        var conflict = false
        let kept = diff(was, lines(theirs)).filter { q in
            let hit = ours.filter { $0.clashes(q) }
            if hit.contains(where: { $0 != q }) { conflict = true }
            return hit.isEmpty
        }
        // In order of where they start, then end; ours first where both are equal, as the desktop's stable sort leaves them.
        let all = (ours + kept).enumerated().sorted { ($0.element.from, $0.element.to, $0.offset) < ($1.element.from, $1.element.to, $1.offset) }
        var out: [Line] = []
        var at = 0
        for (_, h) in all {
            if h.from > at { out += was[at..<h.from] }
            out += h.lines
            at = h.to
        }
        out += was[at...]
        return Merged(text: String(decoding: Array(out.joined(separator: [0x0A])), as: UTF8.self), conflict: conflict)
    }

    /// Where the caret at `at` in `before` sits once the text became `after`: it stays beside the same text. In UTF-16
    /// units, as a text view counts.
    public static func follow(_ before: String, _ after: String, at: Int) -> Int {
        let b = Array(before.utf16)
        let a = Array(after.utf16)
        var head = 0
        while head < at, head < a.count, head < b.count, b[head] == a[head] { head += 1 }
        if head == at { return at }
        var tail = 0
        while tail < b.count - head, tail < a.count - head, b[b.count - 1 - tail] == a[a.count - 1 - tail] { tail += 1 }
        return at >= b.count - tail ? at + a.count - b.count : min(at, a.count - tail)
    }

    /// The same bytes, not only the same characters.
    public static func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

    public static func lf(_ text: String) -> String {
        guard hasCRLF(text) else { return text }
        var out: [UInt8] = []
        out.reserveCapacity(text.utf8.count)
        for b in text.utf8 {
            if b == 0x0A, out.last == 0x0D { out.removeLast() }
            out.append(b)
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// `text` with the line endings `like` uses: a text box turns CRLF into LF, which is not an edit.
    public static func endingsLike(_ text: String, _ like: String) -> String {
        let plain = lf(text)
        guard hasCRLF(like) else { return plain }
        var out: [UInt8] = []
        out.reserveCapacity(plain.utf8.count)
        for b in plain.utf8 {
            if b == 0x0A { out.append(0x0D) }
            out.append(b)
        }
        return String(decoding: out, as: UTF8.self)
    }

    private static func hasCRLF(_ text: String) -> Bool {
        var last: UInt8 = 0
        for b in text.utf8 {
            if b == 0x0A, last == 0x0D { return true }
            last = b
        }
        return false
    }
}
