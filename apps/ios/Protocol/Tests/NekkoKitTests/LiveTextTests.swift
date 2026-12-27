import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// The text people type in together, held to Yjs both ways: what Yjs made is read here, and what is made here is read by
/// Yjs (`apps/desktop/src/renderer/liveText.test.ts`). Android's `LiveTextTest`, case for case.
final class LiveTextTests: XCTestCase {
    static let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../scripts/fixtures")
    private func read(_ name: String) throws -> JSONValue { try JSONValue.parse(Data(contentsOf: Self.fixtures.appendingPathComponent(name))) }
    private func bytes(_ s: String?) throws -> Data { try SyncCrypto.fromBase64url(XCTUnwrap(s)) }
    private func updates(_ run: JSONValue) throws -> [Data] { try XCTUnwrap(run["updates"]?.array).map { try bytes($0.string) } }

    /// Small and seeded, so what it types is the same on every run.
    private struct Dice: RandomNumberGenerator {
        var seed: UInt64
        mutating func next() -> UInt64 {
            seed &+= 0x9E37_79B9_7F4A_7C15
            var z = seed
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
        mutating func roll(_ n: Int) -> Int { Int(next() % UInt64(n)) }
    }

    func testItEndsUpWhereYjsDoesInWhateverOrderEditsArrive() throws {
        let runs = try XCTUnwrap(read("live-text-vectors.json")["runs"]?.array)
        XCTAssertEqual(runs.count, 60)
        var dice = Dice(seed: 1)
        for (n, run) in runs.enumerated() {
            let all = try updates(run)
            let text = try XCTUnwrap(run.str("text"))
            let places = try XCTUnwrap(run["places"]?.array)
            for order in [all, all.reversed(), all.shuffled(using: &dice), all + all] {
                let t = LiveText()
                for u in order { try t.apply(u) }
                XCTAssertEqual(t.text, text, "run \(n)")
                XCTAssertEqual(t.length, text.utf16.count)
                for p in places { XCTAssertEqual(try t.index(of: bytes(p.str("place"))), p.long("at").map(Int.init), "run \(n)") }
            }
            let t = LiveText()
            try t.apply(bytes(run.str("whole")))
            XCTAssertEqual(t.text, text)
            for p in places { XCTAssertEqual(SyncCrypto.base64url(t.place(at: Int(p.long("at")!))), p.str("place"), "run \(n)") }
            let passed = LiveText()
            try passed.apply(t.update())
            XCTAssertEqual(passed.text, text, "and passes it on whole")
        }
    }

    /// Two of these beside what Yjs typed, written down for `liveText.test.ts` to read with Yjs itself.
    func testWhatIsTypedHereReadsTheSameInYjs() throws {
        let runs = try XCTUnwrap(read("live-text-vectors.json")["runs"]?.array)
        var out = "{\"about\":\"Written by LiveTextTests.swift (NEKKO_WRITE_FIXTURES=1): what the iPhone app's own text sends, for liveText.test.ts to read with Yjs.\",\"runs\":["
        for n in 0..<40 { out += (n == 0 ? "" : ",") + (try typed(n, updates(runs[n]))) }
        out += "]}\n"
        let file = Self.fixtures.appendingPathComponent("live-text-ios.json")
        if ProcessInfo.processInfo.environment["NEKKO_WRITE_FIXTURES"] == "1" { try Data(out.utf8).write(to: file) }
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), out)
    }

    private func typed(_ n: Int, _ before: [Data]) throws -> String {
        var dice = Dice(seed: UInt64(n) + 5721)
        let words = ["a", "Kyoto", "\n", "🐈", "計画", " the end"]
        var log = before
        final class Side {
            let t: LiveText
            var heard = 0
            var steps: [LiveText.Change] = []
            init(_ client: Int) { t = LiveText(client: client) }
        }
        let sides = [Side(7 + n), Side(4_294_967_295 - n)]
        func whole(_ s: [UInt16], _ i: Int) -> Int { i > 0 && i < s.count && UTF16.isTrailSurrogate(s[i]) ? i - 1 : i }
        for _ in 0..<(15 + dice.roll(25)) {
            let s = sides[dice.roll(2)]
            let now = Array(s.t.text.utf16)
            let was = s.t.typed
            switch dice.roll(8) {
            case 0...3:
                let at = whole(now, dice.roll(now.count + 1))
                let to = whole(now, min(now.count, at + (dice.roll(3) == 0 ? dice.roll(6) : 0)))
                let c = s.t.edit(at: at, remove: max(0, to - at), insert: words[dice.roll(words.count)])
                s.steps.append(c)
                log.append(s.t.update(from: was, deleted: c.deleted))
            case 4:
                guard let step = s.steps.popLast() else { break }
                let c = s.t.revert(step)
                log.append(s.t.update(from: was, deleted: c.deleted))
                // Taken back, then typed again.
                if dice.roll(2) == 0 {
                    let at = s.t.typed
                    let redo = s.t.revert(c)
                    s.steps.append(redo)
                    log.append(s.t.update(from: at, deleted: redo.deleted))
                }
            default:
                for _ in 0..<dice.roll(log.count - s.heard + 1) { try s.t.apply(log[s.heard]); s.heard += 1 }
            }
            XCTAssertEqual(s.t.text.utf16.count, s.t.length)
        }
        for s in sides { for u in log { try s.t.apply(u) } }
        let text = sides[0].t.text
        XCTAssertEqual(text, sides[1].t.text, "run \(n)")
        let place = dice.roll(text.utf16.count + 1)
        func json(_ v: JSONValue) -> String { v.serialized() }
        return "{\"text\":\(json(.string(text))),\"updates\":\(json(.array(log.map { .string(SyncCrypto.base64url($0)) }))),"
            + "\"whole\":\(json(.string(SyncCrypto.base64url(sides[1].t.update())))),\"at\":\(place),\"place\":\(json(.string(SyncCrypto.base64url(sides[0].t.place(at: place))))),\"typed\":\(log.count - before.count)}"
    }

    func testTheProtocolsOwnVector() throws {
        let v = try read("live-share-v1-vector.json")
        let t = LiveText()
        try t.apply(bytes(v["doc"]?.str("update")))
        XCTAssertEqual(t.text, v["doc"]?.str("text"))
        XCTAssertEqual(t.state, [1: 12])
        try t.apply(bytes(v["edit"]?.str("update")))
        XCTAssertEqual(t.text, v["edit"]?.str("text"))
        let cursor = try JSONValue.parse(XCTUnwrap(v["cursor"]?.str("plain")))
        XCTAssertEqual(try t.index(of: bytes(cursor.str("a"))), v["cursor"]?.long("anchor").map(Int.init))
        XCTAssertEqual(try t.index(of: bytes(cursor.str("h"))), v["cursor"]?.long("head").map(Int.init))
        // The same typing makes the same bytes as Yjs.
        let mine = LiveText(client: 2)
        try mine.apply(bytes(v["doc"]?.str("update")))
        let c = mine.edit(at: 8, remove: 3, insert: "Zwei")
        XCTAssertEqual(mine.update(from: 0, deleted: c.deleted), try bytes(v["edit"]?.str("update")))
    }

    func testUndoTakesBackOnlyWhatWasTypedHere() throws {
        let a = LiveText(client: 1)
        let b = LiveText(client: 2)
        let first = a.edit(at: 0, insert: "one two three")
        try b.apply(a.update())
        let cut = a.edit(at: 4, remove: 4)
        b.edit(at: 6, insert: "XX")
        try a.apply(b.update())
        try b.apply(a.update())
        XCTAssertEqual(a.text, "one XXthree")
        XCTAssertEqual(b.text, a.text)
        let undone = a.revert(cut)
        XCTAssertEqual(a.text, "one twXXo three")
        _ = a.revert(undone)
        XCTAssertEqual(a.text, "one XXthree")
        // Taking back the first typing after an undo typed some of it again leaves only the other person's words.
        let again = LiveText(client: 3)
        let typed = again.edit(at: 0, insert: "abcdef")
        let gone = again.edit(at: 1, remove: 4)
        _ = again.revert(gone)
        XCTAssertEqual(again.text, "abcdef")
        _ = again.revert(typed)
        XCTAssertEqual(again.text, "")
        _ = a.revert(first)
        XCTAssertEqual(a.text, "XX")
        try b.apply(a.update())
        XCTAssertEqual(b.text, "XX")
    }

    func testAPlaceStaysWithItsCharacter() throws {
        let a = LiveText(client: 1)
        a.edit(at: 0, insert: "one two")
        let place = a.place(at: 4)
        let end = a.place(at: 7)
        a.edit(at: 0, insert: "zero ")
        XCTAssertEqual(try a.index(of: place), 9)
        XCTAssertEqual(try a.index(of: end), 12)
        a.edit(at: 8, remove: 4)
        XCTAssertEqual(try a.index(of: place), 8, "where it was")
        XCTAssertNil(try LiveText(client: 2).index(of: place), "not arrived yet")
        XCTAssertThrowsError(try a.index(of: Data([0, 0x80])))
    }

    func testHalfACharacterIsNeverSent() throws {
        let a = LiveText(client: 1)
        a.edit(at: 0, insert: "x🐈y")
        a.edit(at: 2, insert: "-")
        let b = LiveText(client: 2)
        try b.apply(a.update())
        XCTAssertEqual(a.text, "x\u{FFFD}-\u{FFFD}y")
        XCTAssertEqual(b.text, a.text)
    }

    func testBytesThatAreNotATextsChangeNothing() throws {
        let from = LiveText(client: 1)
        from.edit(at: 0, insert: "hello")
        let good = from.update()
        let t = LiveText(client: 2)
        t.edit(at: 0, insert: "mine")
        for n in 0..<(good.count - 1) { XCTAssertThrowsError(try t.apply(good.prefix(n))) }
        // Bold, from an app that formats; and a word said to come before itself.
        XCTAssertThrowsError(try t.apply(Data([1, 1, 9, 0, 6, 1, 4]) + Data("text".utf8) + Data([1]) + Data("b".utf8) + Data([1]) + Data("1".utf8) + Data([0])))
        XCTAssertThrowsError(try t.apply(Data([1, 1, 9, 0, 0x84, 9, 5, 1]) + Data("x".utf8) + Data([0])))
        XCTAssertEqual(t.text, "mine")
        // Whatever arrives, it is refused or read; it never stops the app. Longer ones than a word, too.
        let runs = try XCTUnwrap(read("live-text-vectors.json")["runs"]?.array)
        var dice = Dice(seed: 3)
        for n in 0..<6_000 {
            var bad = n % 2 == 0 ? good : try bytes(runs[dice.roll(runs.count)].str("whole"))
            for _ in 0...dice.roll(3) { bad[dice.roll(bad.count)] = UInt8(dice.roll(256)) }
            let copy = LiveText(client: 3)
            copy.edit(at: 0, insert: "mine")
            do {
                try copy.apply(bad)
                try copy.apply(good)
                XCTAssertEqual(copy.text.utf16.count, copy.length)
                _ = copy.update()
            } catch { if copy.state.count == 1 { XCTAssertEqual(copy.text, "mine", "run \(n)") } }
        }
    }

    func testTypingALongPageStaysQuickAndSmall() throws {
        let a = LiveText(client: 1)
        let b = LiveText(client: 2)
        let started = ContinuousClock.now
        for n in 0..<20_000 {
            let c = a.edit(at: n, insert: n % 60 == 59 ? "\n" : "a")
            try b.apply(a.update(from: n, deleted: c.deleted))
        }
        XCTAssertEqual(a.text, b.text)
        XCTAssertLessThan(a.update().count, 20_100)
        XCTAssertLessThan(started.duration(to: .now), .seconds(20))
    }
}
