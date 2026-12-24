import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Can edit (#5733): the iPhone that shared a file and an editor's iPhone against one stand-in Nekko Cloud, which answers
/// as `apps/nekko-agent-api/src/shares.ts` does and only ever holds sealed bytes. The desktop's `sharedEdit.test.ts` and
/// Android's `SharedEditsTest`, case for case.
@MainActor
final class SharedEditsTests: XCTestCase {
    nonisolated static let id = "AAAAAAAAAAAAAAAAAAAAAA"
    nonisolated static let base = "one\ntwo\nthree\nfour\nfive"

    /// The one share, and what the editor may do on it.
    final class Shared: @unchecked Sendable {
        var versions: [String] = []
        var role: String? = "editor"
        var offline = false
        var deleted = false
        var sent = ""
    }

    final class As: CloudHTTP, @unchecked Sendable {
        let inner = CloudSyncTests.FakeCloud()
        let owner: Bool
        let s: Shared
        init(owner: Bool, _ s: Shared) {
            self.owner = owner
            self.s = s
            inner.features = .object(["library-cloud": true])
        }

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            let p = url.path
            guard p.hasPrefix("/v1/shares") || p.hasPrefix("/v1/s/") else { return try await inner.send(method, url, headers: headers, body: body) }
            if s.offline { throw URLError(.notConnectedToInternet) }
            s.sent += p + (body.map { String(decoding: $0, as: UTF8.self) } ?? "")
            let (status, v) = answer(method, p, body.flatMap { try? JSONValue.parse($0) } ?? .null)
            return (status, Data(v.serialized().utf8))
        }

        private func no(_ status: Int, _ error: String) -> (Int, JSONValue) { (status, ["error": .string(error)]) }
        private func blob(_ revision: Int, role: String = "editor") -> (Int, JSONValue) {
            (200, ["id": .string(id), "revision": .int(Int64(revision)), "blob": .string(s.versions[revision - 1]), "role": .string(role), "access": "people"])
        }

        private func answer(_ method: String, _ p: String, _ b: JSONValue) -> (Int, JSONValue) {
            let may = owner ? "editor" : s.role
            let now = JSONValue.int(Int64(s.versions.count))
            if p == "/v1/shares/suggest" { return (200, ["people": .array([]), "orgs": .array([])]) }
            if p == "/v1/shares" {
                if method == "GET" { return (200, ["shares": .array([.object(["id": .string(id), "revision": now])])]) }
                s.versions = [b.str("blob")!]
                s.deleted = false
                return (201, ["id": .string(id), "revision": 1])
            }
            if s.deleted, method != "POST" { return no(410, "no-longer-shared") }
            if p == "/v1/s/\(id)" { return may.map { blob(s.versions.count, role: $0) } ?? no(403, "no-access") }
            if p == "/v1/shares/\(id)/restore" { s.deleted = false; return (200, .object([:])) }
            // Someone who may not change it is told nothing is there.
            guard may == "editor" else { return no(404, "not-found") }
            if p == "/v1/shares/\(id)" {
                switch method {
                case "GET": return (200, ["id": .string(id), "revision": now, "deletedAt": .null, "access": "people", "linkRole": "viewer"])
                case "DELETE": s.deleted = true; return (204, .null)
                default:
                    guard b.long("revision") == Int64(s.versions.count) else { return no(409, "conflict") }
                    s.versions.append(b.str("blob")!)
                    return (200, ["id": .string(id), "revision": .int(Int64(s.versions.count))])
                }
            }
            if p == "/v1/shares/\(id)/versions" { return (200, ["current": .object(["revision": now]), "versions": .array([])]) }
            let n = Int(p.split(separator: "/").last ?? "") ?? 0
            return n >= 1 && n < s.versions.count ? blob(n) : no(404, "not-found")
        }
        private var id: String { SharedEditsTests.id }
    }

    struct Phone {
        let cloud: CloudSync
        let edits: SharedEdits
    }

    let share = Shared()
    var file: URL!
    var owner: Phone!
    var editor: Phone!
    var key = ""
    let entry = LibraryEntry(id: "entry-1", deviceId: "d", device: "Studio Mac", path: "/Users/ada/notes.md", title: "Notes", kind: "doc", chat: "",
                             modifiedAt: 1, size: 1, thumbOnly: false, hasThumb: false, fileName: "notes.md")

    func phone(owner: Bool) async throws -> Phone {
        let c = CloudSync(api: URL(string: "https://api.example")!, http: As(owner: owner, share), secrets: CloudSyncTests.MemorySecrets(),
                          files: MemoryOfflineFiles(), deviceLabel: "iPhone", retry: .instant, key: { SyncCrypto.SoftwareKey() })
        try await c.verifyCode(email: "ada@example.com", code: "123456")
        return Phone(cloud: c, edits: SharedEdits(cloud: c, copies: SharedWithYou(files: MemoryLibraryFiles(), index: MemoryOfflineFiles(), pace: {})))
    }

    override func setUp() async throws {
        file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).md")
        try write(Self.base)
        owner = try await phone(owner: true)
        editor = try await phone(owner: false)
        key = try await owner.cloud.createShare(entry, url: file, access: .people, orgId: nil).key
        await editor.edits.copies.open(SharedLink(id: Self.id, key: key)!) { try await self.editor.cloud.fetchShare($0) }
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: file) }

    func write(_ text: String) throws { try Data(text.utf8).write(to: file) }
    func opened(_ blob: String) throws -> String { String(decoding: try SharedSeal.open(blob: blob, key: key).bytes, as: UTF8.self) }
    func latest() throws -> String { try opened(XCTUnwrap(share.versions.last)) }
    var copy: KeptCopy { editor.edits.copies.read(Self.id)! }
    /// What the owner's iPhone shows: the shared version once there is one, else the synced file.
    func shown() throws -> String { try owner.edits.copies.own(entry.id)?.text ?? String(contentsOf: file, encoding: .utf8) }
    func edit(_ text: String) { editor.edits.keep(Self.id, text) }
    @discardableResult func send(_ choose: KeepVersion? = nil) async -> CopyCheck { await editor.edits.sync(Self.id, choose: choose) }
    func refresh(_ latest: Int = 0) async throws { try await owner.cloud.refreshShare(entry, url: file, latest: Int64(latest)) }

    // MARK: Someone with Can edit

    func testItSavesANewVersionAndTheOwnersPhoneShowsIt() async throws {
        XCTAssertTrue(SharedEdits.canEdit(copy.copy))
        edit("one\ntwo\nTHREE\nfour\nfive")
        XCTAssertEqual(share.versions.count, 1, "kept here first")
        var check = await send()
        XCTAssertEqual(check, .saved)
        XCTAssertEqual(try latest(), "one\ntwo\nTHREE\nfour\nfive")
        XCTAssertEqual(copy.copy.revision, 2)
        check = await send()
        XCTAssertEqual(check, .current, "nothing more to send")
        XCTAssertEqual(share.versions.count, 2)
        XCTAssertFalse(share.sent.contains("THREE"), "Nekko Cloud never sees the text")

        try await refresh(2)
        XCTAssertEqual(try shown(), "one\ntwo\nTHREE\nfour\nfive")
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), Self.base, "the synced file is the computer's")
        XCTAssertEqual(owner.edits.arrival?.read, Self.base)
        XCTAssertEqual(owner.edits.arrival?.written, try shown())
        XCTAssertTrue(owner.edits.copies.entries.isEmpty, "not a file shared with them")
        try await refresh()
        XCTAssertEqual(share.versions.count, 2, "taking it in is not an edit of the owner's")
    }

    func testTheOwnersRefreshNeverGoesOnTopOfAnEdit() async throws {
        edit("one\ntwo\nthree\nfour\nFIVE")
        await send()
        try write("ONE\ntwo\nthree\nfour\nfive")
        try await refresh()
        XCTAssertEqual(try shown(), "ONE\ntwo\nthree\nfour\nFIVE")
        XCTAssertEqual(try latest(), try shown())
        let check = await send()
        XCTAssertEqual(check, .updated)
        XCTAssertEqual(copy.text, try shown())
        // The computer's file changes again, against what it was, not against the merged text.
        try write("ONE\n2\nthree\nfour\nfive")
        try await refresh()
        XCTAssertEqual(try latest(), "ONE\n2\nthree\nfour\nFIVE")
    }

    func testTheOwnerIsAskedWhenTheComputerChangedTheSameLines() async throws {
        edit("one\neditor\nthree\nfour\nFIVE")
        await send()
        try await refresh(2)
        try write("one\nowner\nthree\nfour\nfive")
        try await refresh()
        XCTAssertEqual(owner.edits.results[Self.id], .conflict)
        XCTAssertEqual(try shown(), "one\neditor\nthree\nfour\nFIVE")
        XCTAssertEqual(share.versions.count, 2, "nothing goes until then")
        await owner.cloud.chooseShared(entry, url: file, .mine)
        XCTAssertEqual(try latest(), "one\nowner\nthree\nfour\nFIVE", "the owner's lines, and their others")
        XCTAssertEqual(try shown(), try latest())

        await send()
        edit("one\neditor again\nthree\nfour\nFIVE")
        await send()
        try await refresh(share.versions.count)
        try write("one\nowner again\nthree\nfour\nfive")
        try await refresh()
        await owner.cloud.chooseShared(entry, url: file, .theirs)
        XCTAssertEqual(try shown(), "one\neditor again\nthree\nfour\nFIVE")
        try await refresh()
        XCTAssertEqual(owner.edits.results[Self.id], .current, "not asked twice")
    }

    func testBothChangingTheSameLinesBeforeTheOwnerLooks() async throws {
        edit("one\neditor\nthree\nfour\nfive")
        await send()
        try write("one\nowner\nthree\nfour\nfive")
        try await refresh(2)
        XCTAssertEqual(owner.edits.results[Self.id], .conflict)
        XCTAssertEqual(try latest(), "one\neditor\nthree\nfour\nfive")
        await owner.cloud.chooseShared(entry, url: file, .mine)
        XCTAssertEqual(try latest(), "one\nowner\nthree\nfour\nfive")
    }

    func testWithTheVersionBothStartedFromGoneADifferenceIsAskedAbout() async throws {
        edit("one\ntwo\nthree\nfour\nFIVE")
        await send()
        try write("ONE\ntwo\nthree\nfour\nfive")
        share.versions[0] = "gone"
        try await refresh(2)
        XCTAssertEqual(owner.edits.results[Self.id], .conflict)
        XCTAssertEqual(try shown(), "one\ntwo\nthree\nfour\nFIVE")
    }

    func testItKeepsLineEndingsATextBoxDrops() async throws {
        try write("a\r\nb\r\nc")
        try await refresh()
        await send()
        edit("a\nB\nc")
        await send()
        XCTAssertTrue(TextMerge.same(try latest(), "a\r\nB\r\nc"))
        try await refresh(share.versions.count)
        XCTAssertTrue(TextMerge.same(try shown(), "a\r\nB\r\nc"))
    }

    func testItMergesWithWhatSomeoneSavedInBetween() async throws {
        try write("ONE\ntwo\nthree\nfour\nfive")
        try await refresh()
        edit(Self.base + "\nsix")
        let check = await send()
        XCTAssertEqual(check, .saved)
        XCTAssertEqual(try latest(), "ONE\ntwo\nthree\nfour\nfive\nsix")
        XCTAssertEqual(copy.text, try latest())
        XCTAssertEqual(editor.edits.arrival?.written, try latest(), "the open file hears it")
    }

    func testItAsksWhichVersionStaysWhenBothChangedTheSameLines() async throws {
        try write("owner\ntwo\nthree\nfour\nfive")
        try await refresh()
        edit("editor\ntwo\nthree\nfour\nfive")
        var check = await send()
        XCTAssertEqual(check, .conflict)
        XCTAssertTrue(editor.edits.isHeld(Self.id))
        XCTAssertEqual(share.versions.count, 2)
        XCTAssertEqual(copy.text, "editor\ntwo\nthree\nfour\nfive")
        check = await send(.mine)
        XCTAssertEqual(check, .saved)
        XCTAssertEqual(try latest(), "editor\ntwo\nthree\nfour\nfive")
        XCTAssertFalse(editor.edits.isHeld(Self.id))

        try await refresh(3)
        owner.edits.keep(Self.id, "owner again\ntwo\nthree\nfour\nfive")
        await owner.edits.sync(Self.id)
        edit("editor again\ntwo\nthree\nfour\nfive")
        check = await send()
        XCTAssertEqual(check, .conflict)
        check = await send(.theirs)
        XCTAssertEqual(check, .current)
        XCTAssertEqual(copy.text, "owner again\ntwo\nthree\nfour\nfive")
    }

    func testAnEditMadeOfflineIsKeptAndSentLater() async throws {
        share.offline = true
        edit("offline")
        let check = await send()
        XCTAssertEqual(check, .unchecked(.unavailable))
        XCTAssertTrue(editor.edits.isHeld(Self.id))
        let link = SharedLink(id: Self.id, key: key)!
        XCTAssertEqual(editor.edits.here(link)?.id, copy.copy.entryId, "its link opens the kept copy, not a fetch over it")
        share.offline = false
        await editor.edits.sendUnsent()
        XCTAssertEqual(try latest(), "offline")
        XCTAssertEqual(editor.edits.results[Self.id], .saved)
        XCTAssertNil(editor.edits.here(link))
        XCTAssertNil(owner.edits.here(link), "the owner's file is not in this list")
    }

    func testNothingIsSentOnceCanEditIsTakenAway() async throws {
        edit("late")
        share.role = "viewer"
        var check = await send()
        XCTAssertEqual(check, .refused)
        XCTAssertEqual(share.versions.count, 1)
        XCTAssertEqual(copy.text, "late")
        XCTAssertFalse(SharedEdits.canEdit(copy.copy))
        check = await send()
        XCTAssertEqual(check, .refused, "still kept when looked at again")
        share.role = "editor"
        check = await send()
        XCTAssertEqual(check, .saved, "and sent if it is given back")
        XCTAssertEqual(try latest(), "late")
        share.role = nil
        edit("later")
        check = await send()
        XCTAssertEqual(check, .unchecked(.denied))
        XCTAssertEqual(copy.text, "later")
    }

    func testAChangedRoleArrivesWithoutAnEdit() async throws {
        share.role = "viewer"
        await send()
        XCTAssertFalse(SharedEdits.canEdit(copy.copy))
        share.role = "editor"
        await send()
        XCTAssertTrue(SharedEdits.canEdit(copy.copy))
        // A copy kept before Can edit learns it the same way.
        editor.edits.copies.change(Self.id) { k in
            var old = k
            old.copy.role = ""
            old.copy.sent = ""
            return old
        }
        await send()
        XCTAssertTrue(SharedEdits.canEdit(copy.copy))
        share.deleted = true
        let check = await send()
        XCTAssertEqual(check, .gone)
        XCTAssertEqual(copy.text, Self.base, "the last version stays")
    }

    func testSignedOutAnEditWaitsAndSaysSo() async throws {
        edit("mine")
        await editor.cloud.signOut()
        let check = await send()
        XCTAssertEqual(check, .unchecked(.signIn))
        XCTAssertEqual(copy.text, "mine", "signing out never drops what someone wrote")
    }

    func testCopiesSurviveARestart() async throws {
        let files = MemoryLibraryFiles()
        let index = MemoryOfflineFiles()
        SharedWithYou(files: files, index: index).put(KeptCopy(copy: copy.copy, bytes: Data("typed".utf8)))
        let again = SharedWithYou(files: files, index: index)
        XCTAssertEqual(again.read(Self.id)?.copy, copy.copy)
        XCTAssertEqual(again.read(Self.id)?.text, "typed")
    }

    // MARK: The open editor

    func testTypingIsKeptThenSentAndAnEditComesInUnderTheCaret() async throws {
        let e = try XCTUnwrap(SharedEditing(id: Self.id, edits: editor.edits))
        e.typed(Self.base + "\nsix", selection: NSRange(location: 27, length: 0), composing: false)
        try write("ONE and more\ntwo\nthree\nfour\nfive")
        try await refresh()
        e.flush()
        while editor.edits.results[Self.id] == .sending { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(editor.edits.results[Self.id], .saved)
        XCTAssertEqual(e.text, "ONE and more\ntwo\nthree\nfour\nfive\nsix")
        XCTAssertEqual(try latest(), e.text)
        XCTAssertEqual(e.selection.location, 27 + 9, "beside the same word")
        e.close()
        XCTAssertNil(editor.edits.open)
    }

    func testAnEditWaitsForAWordStillBeingComposed() async throws {
        let e = try XCTUnwrap(SharedEditing(id: Self.id, edits: editor.edits))
        e.typed(Self.base + "\nに", selection: NSRange(location: 25, length: 0), composing: true)
        try write("ONE\ntwo\nthree\nfour\nfive")
        try await refresh()
        await send()
        XCTAssertEqual(e.text, Self.base + "\nに", "never in the middle of a word")
        XCTAssertEqual(copy.text, "ONE\ntwo\nthree\nfour\nfive")
        e.typed(Self.base + "\n日", selection: NSRange(location: 25, length: 0), composing: false)
        XCTAssertEqual(e.text, "ONE\ntwo\nthree\nfour\nfive\n日")
        e.close()
        XCTAssertEqual(copy.text, e.text)
    }

    // MARK: The owner's own choices

    func testTheOwnerTakesOneEditBackOutAndKeepsWhatCameAfter() async throws {
        edit("one\ntwo\nTHREE\nfour\nfive")
        await send()
        try await refresh(2)
        let first = try XCTUnwrap(owner.edits.arrival)
        edit("one\ntwo\nTHREE\nfour\nFIVE")
        await send()
        try await refresh(3)
        owner.edits.undo(first)
        await owner.edits.sync(Self.id)
        XCTAssertEqual(try latest(), "one\ntwo\nthree\nfour\nFIVE")
    }

    func testTheOwnerCanGoBackToTheComputersFileAndUndoThat() async throws {
        edit("one\ntwo\nTHREE\nfour\nfive")
        await send()
        try await refresh(2)
        XCTAssertEqual(owner.edits.arrival?.theirs, true)
        let undo = await owner.cloud.useComputersFile(entry, url: file)
        await owner.edits.sync(Self.id)
        XCTAssertEqual(try latest(), Self.base)
        XCTAssertEqual(owner.edits.arrival?.theirs, false, "putting it back is not someone else's edit")
        try XCTUnwrap(undo)()
        await owner.edits.sync(Self.id)
        XCTAssertEqual(try latest(), "one\ntwo\nTHREE\nfour\nfive")
    }

    func testEditsStayWhenSharingStopsAndAreWhatIsSharedAgain() async throws {
        edit("one\ntwo\nTHREE\nfour\nfive")
        await send()
        try await refresh(2)
        _ = try await owner.cloud.stopShare(entry.id)
        XCTAssertEqual(try shown(), "one\ntwo\nTHREE\nfour\nfive")
        key = try await owner.cloud.createShare(entry, url: file, access: .people, orgId: nil).key
        XCTAssertEqual(try latest(), "one\ntwo\nTHREE\nfour\nfive")
        XCTAssertEqual(owner.edits.copies.copies.count, 1)
    }

    func testOfflineTheOwnersPhoneKeepsWhatItHas() async throws {
        edit("one\ntwo\nTHREE\nfour\nfive")
        await send()
        try write("ONE\ntwo\nthree\nfour\nfive")
        share.offline = true
        try? await refresh(2)
        XCTAssertTrue(owner.edits.copies.copies.isEmpty)
        share.offline = false
        try await refresh(2)
        XCTAssertEqual(try latest(), "ONE\ntwo\nTHREE\nfour\nfive")
    }
}
