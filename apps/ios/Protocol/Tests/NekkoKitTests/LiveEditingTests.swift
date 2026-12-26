import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// An open file's seat in its room (#5721): the text on screen, the caret in it, and going live and back.
@MainActor
final class LiveEditingTests: LiveCloudCase {
    var seats: [LiveEditing] = []
    var events: [String] = []

    private func seat(_ p: Phone, times: LiveFile.Times = Phone.quick) -> LiveEditing {
        p.edits.live = s.room
        p.edits.liveTimes = times
        let live = LiveEditing(target: LiveTarget(id: Self.id, key: Self.key, writes: s.roles[p.who] == "editor"), edits: p.edits) { p.copy.text }
        live.event = { [weak self] e in
            switch e {
            case .joined: self?.events.append("joined")
            case .over(let lost): self?.events.append(lost ? "lost" : "over")
            case .conflict: self?.events.append("conflict")
            }
        }
        live.join()
        seats.append(live)
        return live
    }
    override func tearDown() async throws {
        for l in seats { l.leave() }
        try await super.tearDown()
    }
    private func write(_ l: LiveEditing, _ text: String, at: Int, composing: Bool = false) { l.typed(text, selection: NSRange(location: at, length: 0), composing: composing) }

    func testOffIsTheOrdinaryPage() async throws {
        s.on = false
        let a = seat(try await phone("ana"))
        try await until("asked") { s.tickets == 1 }
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertFalse(a.on)
        XCTAssertTrue(s.room.wire.isEmpty && events.isEmpty && a.people.isEmpty)
    }

    func testOthersWordsComeInUnderTheCaretAndNotIntoAWordBeingComposed() async throws {
        let a = seat(try await phone("ana"))
        try await until("in") { a.on && a.status == .live }
        let b = seat(try await phone("ben"))
        try await until("both in") { b.on && b.status == .live && a.people.map(\.name) == ["ben"] }
        XCTAssertNotEqual(a.people[0].color, b.people[0].color, "one colour each, on every screen")
        write(b, "one\ntwo!\nthree\n", at: 8)
        try await until("arrived") { a.text == "one\ntwo!\nthree\n" }
        try await until("their caret") { a.carets.first?.head == 8 }
        write(a, "zero\none\ntwo!\nthree\n", at: 5)
        try await until("the caret moves with its word") { b.text.hasPrefix("zero\n") && b.selection.location == 13 }
        // A word being composed is left alone; what came meanwhile goes in after it.
        write(a, "zero\none\ntwo!\nthree\nか", at: 21, composing: true)
        write(b, "ZERO\none\ntwo!\nthree\n", at: 4)
        // Until it has reached this iPhone, not a fixed time: a busy machine took longer than 60 ms.
        try await until("their word is here") { a.file?.text.hasPrefix("ZERO") == true }
        XCTAssertTrue(a.text.hasPrefix("zero"))
        write(a, "zero\none\ntwo!\nthree\n火", at: 21)
        XCTAssertEqual(a.text, "ZERO\none\ntwo!\nthree\n火")
        XCTAssertEqual(a.selection.location, 21)
        try await until("in step") { b.text == a.text }
    }

    func testUndoAndFollowing() async throws {
        let a = seat(try await phone("ana"))
        try await until("in") { a.on && a.status == .live }
        let b = seat(try await phone("ben"))
        let c = seat(try await phone("cho"))
        try await until("all in") { b.status == .live && c.status == .live && a.people.count == 2 && c.people.count == 2 }
        write(a, "mine \(Self.base)", at: 5)
        try await until("seen") { b.text.hasPrefix("mine") }
        write(b, b.text + "theirs\n", at: 5)
        try await until("seen") { a.text.hasSuffix("theirs\n") && a.canUndo }
        a.undo()
        XCTAssertEqual(a.text, Self.base + "theirs\n")
        XCTAssertTrue(a.canRedo)
        a.redo()
        XCTAssertEqual(a.text, "mine \(Self.base)theirs\n")
        // Someone who only views has no caret to go to; typing ends following.
        a.follow("cho")
        XCTAssertNil(a.following)
        a.follow("ben")
        XCTAssertEqual(a.following, "ben")
        write(a, a.text + "x", at: a.text.utf16.count + 1)
        XCTAssertNil(a.following)
        c.follow("ben")
        write(c, "a viewer types", at: 1)
        XCTAssertNotEqual(c.text, "a viewer types")
        XCTAssertEqual(c.following, "ben")
        b.leave()
        try await until("they left") { c.following == nil }
    }

    func testAnOpenEditorGoesLiveWithWhatItHeldAndComesBackWithIt() async throws {
        let p = try await phone("ana")
        let editor = try XCTUnwrap(SharedEditing(id: Self.id, edits: p.edits))
        let a = seat(p, times: .init(keep: 0.005, store: 5, lost: 0.05, retry: 0.005))
        a.event = { [unowned a, unowned self] e in
            switch e {
            case .joined: a.takeOver(editor); events.append("joined")
            case .over(let lost): events.append(lost ? "lost" : "over")
            case .conflict: break
            }
        }
        editor.typed(Self.base + "typed before", selection: NSRange(location: 26, length: 0), composing: false)
        try await until("in") { a.on && a.status == .live }
        XCTAssertEqual(a.text, Self.base + "typed before")
        XCTAssertEqual(a.selection.location, 26)
        s.room.up = false
        s.room.cut()
        write(a, a.text + ", and after", at: 37)
        try await until("lost") { events == ["joined", "lost"] }
        XCTAssertFalse(a.on)
        XCTAssertEqual(p.copy.text, Self.base + "typed before, and after")
        try await until("sent the ordinary way") { latest() == p.copy.text }
        s.room.up = true
        a.back()
        try await until("in again") { a.on && a.status == .live }
    }

    func testAConnectionThatDiedOutOfSightIsMadeAgain() async throws {
        let a = seat(try await phone("ana"))
        try await until("in") { a.on && a.status == .live }
        let b = seat(try await phone("ben"))
        try await until("in") { b.on && b.status == .live }
        a.file?.renew()
        write(a, a.text + "back\n", at: 0)
        try await until("in step") { a.status == .live && b.text.hasSuffix("back\n") }
        XCTAssertEqual(b.text, Self.base + "back\n")
    }
}
