import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Phones on one share, against a stand-in Nekko Cloud and its room.
@MainActor
class LiveCloudCase: XCTestCase {
    nonisolated static let id = LiveShareTests.id
    nonisolated static let key = LiveShareTests.key
    nonisolated static let base = LiveShareTests.base

    /// Nekko Cloud, for one share.
    final class Shared: @unchecked Sendable {
        let room = StandInRoom()
        var versions: [String] = []
        var roles = ["ana": "editor", "ben": "editor", "cho": "viewer"]
        /// Who stored each version, and from which room.
        var stored: [(who: String, live: String?)] = []
        var on = true
        var tickets = 0
    }

    final class As: CloudHTTP, @unchecked Sendable {
        let who: String
        let s: Shared
        let inner = CloudSyncTests.FakeCloud()
        init(_ who: String, _ s: Shared) { self.who = who; self.s = s }

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            guard url.path.hasPrefix("/v1/s/") || url.path.hasPrefix("/v1/shares") else { return try await inner.send(method, url, headers: headers, body: body) }
            let b = body.flatMap { try? JSONValue.parse($0) } ?? .null
            // The room is on the main actor, as its clients are.
            let (status, v) = await MainActor.run { answer(method, url.path, b) }
            return (status, Data(v.serialized().utf8))
        }

        private func no(_ status: Int, _ error: String) -> (Int, JSONValue) { (status, ["error": .string(error)]) }
        private func answer(_ method: String, _ p: String, _ b: JSONValue) -> (Int, JSONValue) {
            guard let role = s.roles[who] else { return no(403, "no-access") }
            let id = LiveCloudCase.id
            let now = JSONValue.int(Int64(s.versions.count))
            if p == "/v1/s/\(id)/live" {
                s.tickets += 1
                guard s.on else { return no(404, "not-found") }
                let resume = b["resume"].flatMap { r in r.str("epoch").map { LiveResume(epoch: $0, seq: r.long("seq")!) } }
                let t = s.room.ticket(who, who, b.flag("view") ? "viewer" : role, resume)
                return (201, ["ticket": .string(t.ticket), "url": .string(t.url), "protocol": .string(t.protocol)])
            }
            if p == "/v1/s/\(id)" { return (200, ["blob": .string(s.versions.last!), "revision": now, "role": .string(role), "access": "people"]) }
            guard role == "editor" else { return no(404, "not-found") }
            if p == "/v1/shares/\(id)/versions" { return (200, ["current": .object(["revision": now])]) }
            if method == "GET" { return (200, ["blob": .string(s.versions[Int(p.split(separator: "/").last!)! - 1])]) }
            guard b.long("revision") == Int64(s.versions.count) else { return no(409, "conflict") }
            s.versions.append(b.str("blob")!)
            s.stored.append((who, b.str("live")))
            s.room.saved(Int64(s.versions.count), live: b.str("live") != nil)
            return (200, ["revision": .int(Int64(s.versions.count))])
        }
    }

    @MainActor
    final class Phone {
        let who: String
        let edits: SharedEdits
        let s: Shared
        var changes: [LiveFile.Change] = []
        var live: LiveFile!
        init(_ who: String, _ edits: SharedEdits, _ s: Shared) { self.who = who; self.edits = edits; self.s = s }
        var copy: KeptCopy { edits.copies.read(LiveCloudCase.id)! }
        nonisolated static let quick = LiveFile.Times(keep: 0.005, store: 0.03, storeMax: 0.2, lost: 5, retry: 0.005)
        @discardableResult
        func open(times: LiveFile.Times = Phone.quick) async -> LiveFile? {
            live = await LiveFile.open(id: LiveCloudCase.id, key: LiveCloudCase.key, writes: s.roles[who] == "editor", saved: copy.text, edits: edits, transport: s.room, times: times) { [weak self] in
                self?.changes.append($0)
            }
            return live
        }
        func type(_ next: String) { live.type(live.text, next) }
    }

    let s = Shared()
    var phones: [Phone] = []

    override func setUp() async throws { try save(Self.base) }
    override func tearDown() async throws {
        for p in phones { await p.live?.close() }
        try await Task.sleep(for: .milliseconds(20))
        phones = []
    }

    func phone(_ who: String, _ text: String = LiveCloudCase.base) async throws -> Phone {
        let c = CloudSync(api: URL(string: "https://api.example")!, http: As(who, s), secrets: CloudSyncTests.MemorySecrets(),
                          files: MemoryOfflineFiles(), deviceLabel: "iPhone", retry: .instant, key: { SyncCrypto.SoftwareKey() })
        try await c.verifyCode(email: "\(who)@example.com", code: "123456")
        let copies = SharedWithYou(files: MemoryLibraryFiles(), index: MemoryOfflineFiles(), pace: {})
        let at = s.versions.count
        await copies.open(SharedLink(id: Self.id, key: Self.key)!) { try await c.fetchShare($0) }
        XCTAssertEqual(copies.read(Self.id)?.copy.revision, Int64(at))
        let p = Phone(who, SharedEdits(cloud: c, copies: copies), s)
        if text != Self.base { p.edits.keep(Self.id, text) }
        phones.append(p)
        return p
    }

    func save(_ text: String) throws {
        s.versions.append(try SharedSeal.seal(SharedFile(name: "notes.md", type: "text/markdown", bytes: Data(text.utf8)), key: SyncCrypto.fromBase64url(Self.key)))
    }
    func latest() -> String { (try? SharedSeal.open(blob: s.versions.last!, key: Self.key)).map { String(decoding: $0.bytes, as: UTF8.self) } ?? "" }
    func until(_ what: String, _ check: () -> Bool) async throws { try await LiveShareTests.until(what, check) }
}

/// A shared file edited together on phones (#5721): the room, each phone's copy and the stored versions, kept in step.
/// Android's `LiveFileTest`, case for case.
@MainActor
final class LiveFileTests: LiveCloudCase {
    func testOffIsOrdinarySavingAndNothingConnects() async throws {
        s.on = false
        let a = try await phone("ana")
        let live = await a.open()
        XCTAssertNil(live)
        XCTAssertEqual(s.tickets, 1)
        XCTAssertTrue(s.room.wire.isEmpty)
        a.edits.keep(Self.id, Self.base + "ordinary\n")
        let check = await a.edits.sync(Self.id)
        XCTAssertEqual(check, .saved)
        XCTAssertEqual(s.stored.map(\.who), ["ana"])
        XCTAssertNil(s.stored[0].live)
    }

    func testTwoEditorsAndOneVersion() async throws {
        let a = try await phone("ana")
        let b = try await phone("ben")
        await a.open()
        try await until("first in") { a.live.status == .live }
        await b.open()
        try await until("both in") { b.live.status == .live }
        a.type("ONE\ntwo\nthree\n")
        b.type(b.live.text + "four\n")
        try await until("in step") { a.live.text == b.live.text && a.live.text.contains("four") && b.live.text.contains("ONE") }
        try await until("one phone stores for both") { s.versions.count > 1 && latest() == "ONE\ntwo\nthree\nfour\n" }
        XCTAssertEqual(Set(s.stored.map(\.who)), ["ana"])
        XCTAssertTrue(s.stored.allSatisfy { $0.live != nil })
        try await until("both copies hold it") { a.copy.text == latest() && b.copy.text == latest() && b.copy.copy.revision == Int64(s.versions.count) }
        XCTAssertFalse(b.edits.isUnsent(Self.id))
        let before = s.versions.count
        await a.live.close()
        try await until("the next one stores") { b.live.peers.isEmpty }
        b.type(b.live.text + "five\n")
        await b.live.close()
        XCTAssertEqual(s.stored.last?.who, "ben")
        XCTAssertEqual(latest(), "ONE\ntwo\nthree\nfour\nfive\n")
        XCTAssertEqual(s.versions.count, before + 1, "closing sends no echo")
        _ = await a.edits.sync(Self.id)
        XCTAssertEqual(a.copy.text, latest())
    }

    func testAnEditNotSentGoesFirstAndOneThatClashesIsAskedAboutBeforeJoining() async throws {
        let a = try await phone("ana", Self.base + "offline\n")
        let live = await a.open()
        XCTAssertNotNil(live)
        XCTAssertEqual(latest(), Self.base + "offline\n", "before the room")
        try await until("in") { a.live.status == .live }
        XCTAssertEqual(a.live.text, latest())
        await a.live.close()
        let b = try await phone("ben")
        b.edits.keep(Self.id, latest().replacingOccurrences(of: "two", with: "zwei"))
        try save(latest().replacingOccurrences(of: "two", with: "deux"))
        let second = await b.open()
        XCTAssertNil(second)
        XCTAssertEqual(b.edits.results[Self.id], .conflict)
        let check = await b.edits.sync(Self.id, choose: .mine)
        XCTAssertEqual(check, .saved, "and ordinary sending is not held up")
    }

    func testAVersionSavedOutsideTheRoomComesIn() async throws {
        let a = try await phone("ana")
        await a.open()
        try await until("in") { a.live.status == .live }
        a.type(Self.base + "live\n")
        try save("ONE\ntwo\nthree\n")
        s.room.saved(2, live: false)
        try await until("merged and stored") { latest() == "ONE\ntwo\nthree\nlive\n" }
        XCTAssertEqual(a.live.text, latest())
        XCTAssertFalse(a.changes.contains(.conflict))
    }

    func testLosingCanEditKeepsTheWordsHereAndSendsNone() async throws {
        let a = try await phone("ana")
        let b = try await phone("ben")
        await a.open()
        await b.open()
        try await until("in") { b.live.status == .live && a.live.status == .live }
        s.room.up = false
        s.room.cut("ben")
        b.type(b.live.text + "late\n")
        s.roles["ben"] = "viewer"
        s.room.up = true
        try await until("over") { b.changes.contains(.over) }
        try await until("ordinary saving says so") { b.edits.results[Self.id] == .refused }
        XCTAssertTrue(b.copy.text.contains("late"))
        XCTAssertFalse(a.live.text.contains("late"))
        // With every word already in the room there is nothing left to say.
        s.roles["cho"] = "editor"
        let c = try await phone("cho")
        await c.open()
        try await until("in") { c.live.status == .live }
        c.type(c.live.text + "in time\n")
        try await until("heard") { a.live.text.contains("in time") }
        s.roles["cho"] = "viewer"
        s.room.role("cho", "viewer")
        try await until("over") { c.changes.contains(.over) }
        XCTAssertFalse(c.edits.isUnsent(Self.id))
        XCTAssertTrue(c.copy.text.contains("in time"))
    }

    func testWithoutAConnectionForLongOrdinarySavingTakesOver() async throws {
        let a = try await phone("ana")
        await a.open(times: .init(keep: 0.005, store: 5, lost: 0.06, retry: 0.005))
        try await until("in") { a.live.status == .live }
        s.room.up = false
        s.room.cut()
        a.type(Self.base + "kept\n")
        try await until("lost") { a.changes.contains(.lost) }
        try await until("sent the ordinary way") { latest() == Self.base + "kept\n" }
        XCTAssertNil(s.stored.last!.live)
    }

    func testAViewerWatchesAndKeepsNothing() async throws {
        let a = try await phone("ana")
        let c = try await phone("cho")
        await a.open()
        await c.open()
        try await until("in") { c.live.status == .live }
        a.type(Self.base + "seen\n")
        try await until("seen") { c.live.text.contains("seen") }
        c.type("typed")
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertTrue(c.live.text.contains("seen"))
        XCTAssertEqual(c.copy.text, Self.base, "their copy is the version they opened")
        XCTAssertEqual(c.live.peers.map(\.name), ["ana"])
        XCTAssertEqual(a.live.people, c.live.people, "one order for everyone")
    }

    func testTypingBehindTheRoomLandsWhereItWasMeant() async throws {
        let a = try await phone("ana")
        let b = try await phone("ben")
        await a.open()
        await b.open()
        try await until("in") { b.live.status == .live && a.live.status == .live }
        let shown = a.live.text
        b.type("zero\n" + b.live.text)
        try await until("arrived") { a.live.text.contains("zero") }
        // The field still shows the text from before Ben's line.
        XCTAssertEqual(a.live.type(shown, "one\ntwo!\nthree\n"), "zero\none\ntwo!\nthree\n")
    }

    func testTheFilesLineEndingsStay() async throws {
        try save(Self.base.replacingOccurrences(of: "\n", with: "\r\n"))
        let a = try await phone("ana")
        await a.open()
        try await until("in") { a.live.status == .live }
        XCTAssertEqual(a.live.text, Self.base)
        a.type(Self.base + "four\n")
        await a.live.close()
        XCTAssertTrue(TextMerge.same(latest(), (Self.base + "four\n").replacingOccurrences(of: "\n", with: "\r\n")))
    }
}
