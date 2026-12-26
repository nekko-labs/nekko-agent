import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Waits for a condition. Outside the test classes: a method of an XCTestCase taking a non-escaping closure and
/// awaiting makes Xcode 27's emit-module fail ("escaping local function captures non-escaping value").
struct NeverHappened: Error, CustomStringConvertible { let description: String }
@MainActor
func until(_ what: String, _ check: () -> Bool) async throws {
    let started = ContinuousClock.now
    while !check() {
        if started.duration(to: .now) > .seconds(5) { throw NeverHappened(description: "never: \(what)") }
        try await Task.sleep(for: .milliseconds(2))
    }
}

/// The client half of a live room, against `StandInRoom`: the desktop's share-live.test.ts, for what the client decides,
/// and Android's `LiveShareTest`, case for case.
@MainActor
final class LiveShareTests: XCTestCase {
    nonisolated static let id = "AAAAAAAAAAAAAAAAAAAAAA"
    nonisolated static let key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    nonisolated static let base = "one\ntwo\nthree\n"

    let room = StandInRoom()

    @MainActor
    final class Person {
        var up = true
        var events: [LiveEvent] = []
        var live: LiveShare!
        let room: StandInRoom
        init(_ room: StandInRoom, _ name: String, role: String = "editor", text: String = LiveShareTests.base, base: String? = nil, view: Bool = false, key: String = LiveShareTests.key) {
            self.room = room
            live = try! LiveShare(share: LiveShareTests.id, key: key, text: text, base: base ?? text, transport: room, retry: 0.005, batch: 0.001, connect: { [unowned self] r in
                guard self.up else { throw URLError(.notConnectedToInternet) }
                return room.ticket(name, name, view ? "viewer" : role, r)
            }, on: { [unowned self] in self.events.append($0) })
            live.start()
        }
        func cut() {
            up = false
            room.cut(live.peers.first { $0.id == live.me }?.person)
        }
        func back() { up = true; live.tryAgain() }
    }

    var people: [Person] = []
    func person(_ name: String, role: String = "editor", text: String = LiveShareTests.base, base: String? = nil, view: Bool = false) -> Person {
        let p = Person(room, name, role: role, text: text, base: base, view: view)
        people.append(p)
        return p
    }
    override func tearDown() async throws {
        for p in people { await p.live.leave() }
        try await Task.sleep(for: .milliseconds(20))
        people = []
    }

    func inStep(_ all: Person...) async throws {
        try await until("in step") { all.allSatisfy { $0.live.status == .live && $0.live.text == all[0].live.text && (!$0.live.editor || $0.live.settled) } }
    }

    func testTheProtocolsSealedFramesOpenHereAndOnlyWhereTheyBelong() throws {
        let v = try JSONValue.parse(Data(contentsOf: LiveTextTests.fixtures.appendingPathComponent("live-share-v1-vector.json")))
        let epoch = try XCTUnwrap(v.str("epoch"))
        let cipher = try LiveCipher(share: XCTUnwrap(v.str("share")), linkKey: XCTUnwrap(v.str("key")))
        let lineage = try SyncCrypto.fromBase64url(XCTUnwrap(v["doc"]?.str("lineage")))
        for k in ["doc", "edit"] {
            let f = try XCTUnwrap(v[k])
            let data = try XCTUnwrap(f.str("data"))
            let plain = try lineage + SyncCrypto.fromBase64url(XCTUnwrap(f.str("update")))
            XCTAssertEqual(cipher.open(.doc, epoch: epoch, data), plain)
            XCTAssertEqual(try cipher.seal(.doc, epoch: epoch, plain, nonce: .init(data: SyncCrypto.fromBase64url(XCTUnwrap(f.str("nonce"))))), data)
            XCTAssertNil(cipher.open(.cursor, epoch: epoch, data), "another kind")
            XCTAssertNil(cipher.open(.doc, epoch: "CBBBBBBBBBBBBBBBBBBBBB", data), "another room")
            var bytes = try SyncCrypto.fromBase64url(data)
            for n in [0, 12, 30, bytes.count - 1] {
                bytes[n] ^= 1
                XCTAssertNil(cipher.open(.doc, epoch: epoch, SyncCrypto.base64url(bytes)), "a changed byte")
                bytes[n] ^= 1
            }
        }
        XCTAssertEqual(cipher.open(.cursor, epoch: epoch, try XCTUnwrap(v["cursor"]?.str("data"))).map { String(decoding: $0, as: UTF8.self) }, v["cursor"]?.str("plain"))
        XCTAssertNil(try LiveCipher(share: "BAAAAAAAAAAAAAAAAAAAAA", linkKey: XCTUnwrap(v.str("key"))).open(.doc, epoch: epoch, XCTUnwrap(v["doc"]?.str("data"))), "another file")
        XCTAssertNil(cipher.open(.doc, epoch: epoch, "AAAA"))
        XCTAssertNil(cipher.open(.doc, epoch: epoch, "not base64!"))
    }

    func testEveryoneSeesEachOthersWordsAndPlacesAndNekkoCloudSeesNoneOfIt() async throws {
        let a = person("Ana")
        try await inStep(a)
        let b = person("Ben")
        let c = person("Cho", role: "viewer")
        try await inStep(a, b, c)
        a.live.edit("one\nSECRET two\nthree\n")
        b.live.edit("one\ntwo\nthree\nfour\n")
        try await inStep(a, b, c)
        XCTAssertEqual(c.live.text, "one\nSECRET two\nthree\nfour\n")
        b.live.select(anchor: 4, head: 10)
        try await until("Ben's place") { a.live.carets.contains { $0.peer.name == "Ben" && $0.anchor == 4 && $0.head == 10 } && c.live.carets.count == 1 }
        a.live.edit("zero\n" + a.live.text)
        try await inStep(a, b, c)
        XCTAssertEqual(c.live.carets.first?.anchor, 9, "it moves with the text")
        c.live.edit("a viewer types")
        XCTAssertEqual(c.live.text, a.live.text, "nothing")
        let wire = room.wire.joined()
        for word in ["SECRET", "two", Self.key] { XCTAssertFalse(wire.contains(word)) }
        XCTAssertTrue(a.live.isKeeper && !b.live.isKeeper)
    }

    func testUndoTakesBackOnlyMyWordsAPauseAtATime() async throws {
        let a = person("Ana")
        let b = person("Ben")
        try await inStep(a, b)
        a.live.edit("mine \(Self.base)")
        try await inStep(a, b)
        b.live.edit(b.live.text + "theirs\n")
        try await inStep(a, b)
        XCTAssertFalse(a.live.canRedo)
        a.live.undo()
        try await inStep(a, b)
        XCTAssertEqual(b.live.text, Self.base + "theirs\n")
        a.live.redo()
        try await inStep(a, b)
        XCTAssertEqual(b.live.text, "mine \(Self.base)theirs\n")
        XCTAssertFalse(b.live.canRedo)
    }

    func testTypedWhileAwayIsKeptAndSentOnReturn() async throws {
        let a = person("Ana")
        let b = person("Ben")
        try await inStep(a, b)
        b.cut()
        try await until("away") { b.live.status == .offline }
        b.live.edit(Self.base + "typed away\n")
        a.live.edit("first\n" + a.live.text)
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertEqual(b.live.text, Self.base + "typed away\n")
        b.back()
        try await inStep(a, b)
        XCTAssertEqual(a.live.text, "first\n\(Self.base)typed away\n")
    }

    func testARoomThatLostEverythingIsFilledAgainOnce() async throws {
        let a = person("Ana")
        let b = person("Ben")
        try await inStep(a, b)
        a.live.edit(Self.base + "a\n")
        try await inStep(a, b)
        room.restart()
        b.live.edit(b.live.text + "b\n")
        try await until("back") { a.live.status == .live && b.live.status == .live }
        try await inStep(a, b)
        XCTAssertEqual(a.live.text, "\(Self.base)a\nb\n")
    }

    func testTextWithAnotherHistoryIsMergedNeverDoubled() async throws {
        let a = person("Ana", text: "ONE\ntwo\nthree\n", base: Self.base)
        try await inStep(a)
        let b = person("Ben", text: "one\ntwo\nTHREE\n", base: Self.base)
        try await inStep(a, b)
        XCTAssertEqual(a.live.text, "ONE\ntwo\nTHREE\n")
        let c = person("Cho", text: "uno\ntwo\nthree\n", base: Self.base)
        try await until("asked") { c.events.contains(.conflict) }
        // Two empty rooms filled at once: one wins, and neither is doubled.
        room.restart()
        try await inStep(a, b, c)
        XCTAssertEqual(a.live.text.split(separator: "\n").count, 3)
    }

    func testLosingCanEditStopsTypingAtOnce() async throws {
        let a = person("Ana")
        let b = person("Ben")
        try await inStep(a, b)
        room.role("Ben", "viewer")
        try await until("told") { !b.live.editor }
        b.live.edit("late")
        XCTAssertEqual(b.live.text, Self.base)
        room.cut("Ben", code: 4403)
        try await until("over") { b.live.ended == .denied }
        XCTAssertTrue(b.events.contains(.role))
        room.cut("Ana", code: 4410)
        try await until("gone") { a.live.ended == .gone }
    }

    func testAViewerWaitsForAnEditorAndAFrameNobodyCanReadIsSkipped() async throws {
        let c = person("Cho", view: true)
        try await until("waiting") { c.live.status == .waiting }
        XCTAssertEqual(c.live.text, Self.base, "the saved version meanwhile")
        let a = person("Ana", text: Self.base + "newer\n", base: Self.base)
        try await inStep(a, c)
        let bad = Person(room, "Eve", text: "x", key: SyncCrypto.base64url(Data(repeating: 9, count: 32)))
        people.append(bad)
        try await until("in") { room.here.contains("Eve") }
        a.live.edit(a.live.text + "still here\n")
        try await inStep(a, c)
        room.compact()
        await bad.live.leave()
        let late = person("Dee", text: "", base: "")
        try await inStep(a, c, late)
        XCTAssertEqual(late.live.text, "\(Self.base)newer\nstill here\n")
    }

    func testOffMeansNothingConnects() async throws {
        let l = try LiveShare(share: Self.id, key: Self.key, text: Self.base, base: Self.base, transport: room, connect: { _ in throw LiveRefused(status: 404) }, on: { _ in })
        l.start()
        try await until("off") { l.ended == .off }
        XCTAssertTrue(room.wire.isEmpty && room.here.isEmpty)
    }
}
