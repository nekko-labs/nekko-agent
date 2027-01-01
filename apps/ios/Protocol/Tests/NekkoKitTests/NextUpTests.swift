import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Next up on the phone (#5368): the computer's to-dos and notes, read, changed
/// item by item through `notebook:update`, and followed by `notebook:changed`.
@MainActor
final class NextUpTests: XCTestCase {
    let room = "a1b2c3d4e5f60718"
    let key = "00112233445566778899aabbccddeeff"
    var connections: [FakeConnection] = []
    /// The computer's notebook, changed as the engine changes it.
    var server = Notebook(todos: [NotebookTodo(id: "t1", text: "Buy milk", createdAt: 10)],
                          notes: [NotebookNote(id: "n1", text: "Ideas", createdAt: 5, updatedAt: 5)])
    var refuse: String?
    var clock: Int64 = 1_000
    var ids = 0

    func makeStore() async throws -> (ComputersStore, FakeConnection) {
        var n = 0
        let s = ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = FakeConnection(config: cfg)
                c.replies = [
                    Channels.notebookGet: { _ in Self.json(self.server) },
                    Channels.notebookUpdate: { args in
                        if let refuse = self.refuse { throw RelayError(refuse, fromComputer: true) }
                        let ops = try XCTUnwrap(args.first?.array).map(Self.op)
                        self.server = self.server.applying(ops)
                        return Self.json(self.server)
                    },
                ]
                self.connections.append(c)
                return c
            },
            deviceName: { "iPhone" },
            deriveKey: { _, _ in Data(repeating: 7, count: 32) },
            newId: { n += 1; return "id-\(n)" },
            now: { 1_000 },
            summariesDebounce: 0.01)
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: room, key: key, hostKey: testHostKey))
        let c = try XCTUnwrap(connections.last)
        c.online()
        await settle()
        return (s, c)
    }

    func model(_ s: ComputersStore) -> NextUpModel {
        NextUpModel(store: s, now: { self.clock }, newId: { self.ids += 1; return "new\(self.ids)" })
    }

    func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 30_000_000)
        for _ in 0..<20 { await Task.yield() }
    }

    /// The notebook as the engine answers it (`notebook.rs`'s `view`).
    nonisolated static func json(_ b: Notebook) -> JSONValue {
        func plain(_ op: NotebookOp) -> JSONValue {
            guard case .object(var o) = op.json["item"] ?? .null else { return .null }
            o["kind"] = nil
            return .object(o)
        }
        return ["todos": .array(b.todos.map { plain(.put(.todo($0))) }), "notes": .array(b.notes.map { plain(.put(.note($0))) })]
    }

    /// What the engine reads from one op.
    nonisolated static func op(_ v: JSONValue) throws -> NotebookOp {
        switch v.str("op") {
        case "put":
            let item = try XCTUnwrap(v["item"])
            let wrapped: JSONValue = ["todos": item.str("kind") == "todo" ? [item] : [], "notes": item.str("kind") == "note" ? [item] : []]
            let b = try XCTUnwrap(Notebook.from(wrapped))
            XCTAssertTrue(NotebookLimits.validId(item.str("id") ?? ""), "every id the phone makes is one the engine takes")
            if let t = b.todos.first { return .put(.todo(t)) }
            return .put(.note(try XCTUnwrap(b.notes.first)))
        case "remove":
            return .remove(try XCTUnwrap(NotebookKind(rawValue: v.str("kind") ?? "")), try XCTUnwrap(v.str("id")))
        default:
            throw RelayError("Each change is a put or a remove.", fromComputer: true)
        }
    }

    func testReadsAddsTicksEditsAndDeletesThroughTheComputer() async throws {
        let (s, c) = try await makeStore()
        let m = model(s)
        await m.load()
        XCTAssertNil(m.error)
        XCTAssertEqual(m.todos.map(\.text), ["Buy milk"])
        XCTAssertEqual(m.notes.map(\.text), ["Ideas"])

        // Add: trimmed, with an id the engine takes, at the end of the open ones.
        clock = 2_000
        let added = try await m.addTodo("  Call Sam \n")
        XCTAssertEqual(added?.id, "new1")
        XCTAssertEqual(m.todos.map(\.text), ["Buy milk", "Call Sam"])
        XCTAssertEqual(c.callsTo(Channels.notebookUpdate).last,
                       [[["op": "put", "item": ["kind": "todo", "id": "new1", "text": "Call Sam", "done": false, "createdAt": 2_000]]]])
        let blank = try await m.addTodo("   ")
        XCTAssertNil(blank, "blank adds nothing")
        XCTAssertEqual(c.callsTo(Channels.notebookUpdate).count, 1)

        // Tick off: done moves below the open ones, with when.
        clock = 3_000
        try await m.toggle("t1")
        XCTAssertEqual(m.todos.map(\.id), ["new1", "t1"])
        XCTAssertEqual(server.todos.first { $0.id == "t1" }?.doneAt, 3_000)
        try await m.toggle("t1")
        XCTAssertEqual(m.todos.map(\.id), ["t1", "new1"], "opened again, back in the order added")
        XCTAssertNil(server.todos.first { $0.id == "t1" }?.doneAt)

        // Edit; the same words send nothing.
        try await m.edit(todo: "t1", text: "Buy oat milk")
        XCTAssertEqual(server.todos.first { $0.id == "t1" }?.text, "Buy oat milk")
        let before = c.callsTo(Channels.notebookUpdate).count
        try await m.edit(todo: "t1", text: "Buy oat milk ")
        XCTAssertEqual(c.callsTo(Channels.notebookUpdate).count, before)

        // Notes: a new one and an edit go to the top.
        clock = 4_000
        try await m.addNote("\n\nFirst line\n\n  indented\n")
        XCTAssertEqual(m.notes.map(\.text), ["First line\n\n  indented", "Ideas"], "inner blank lines and indent stay")
        clock = 5_000
        try await m.edit(note: "n1", text: "Ideas, more")
        XCTAssertEqual(m.notes.map(\.id), ["n1", "new2"])
        XCTAssertEqual(server.notes.first { $0.id == "n1" }?.updatedAt, 5_000)

        // Delete with Undo: what was taken comes back as it was.
        let gone = try await m.delete(.todo, "t1")
        XCTAssertEqual(m.todos.map(\.id), ["new1"])
        XCTAssertEqual(c.callsTo(Channels.notebookUpdate).last, [[["op": "remove", "kind": "todo", "id": "t1"]]])
        try await m.restore(try XCTUnwrap(gone))
        XCTAssertEqual(m.todos.map(\.text), ["Buy oat milk", "Call Sam"])
        // Emptying a note deletes it, and answers it for Undo.
        let emptied = try await m.edit(note: "new2", text: "  \n ")
        XCTAssertEqual(emptied?.id, "new2")
        XCTAssertEqual(server.notes.map(\.id), ["n1"])
        // Only the notebook's channels, never a signed Change.
        XCTAssertTrue(c.calls.allSatisfy { !$0.0.hasPrefix("notebook:") || $0.0 == Channels.notebookGet || $0.0 == Channels.notebookUpdate })
    }

    func testFollowsTheComputersEventsAndKeepsChangesOnTheirWay() async throws {
        let (s, c) = try await makeStore()
        let m = model(s)
        m.start()
        await m.load()
        // Another window or computer changed it.
        c.emit(Events.notebookChanged, ["todos": [["id": "x", "text": "From the desktop", "done": false, "createdAt": 1]], "notes": []])
        await settle()
        XCTAssertEqual(m.todos.map(\.text), ["From the desktop"])
        XCTAssertTrue(m.notes.isEmpty)
        c.emit(Events.notebookChanged, ["unrelated": true])
        await settle()
        XCTAssertEqual(m.todos.count, 1, "a payload that is not a notebook changes nothing")
        // Off the screen, events no longer reach it.
        m.stop()
        c.emit(Events.notebookChanged, ["todos": [], "notes": []])
        await settle()
        XCTAssertEqual(m.todos.count, 1)
    }

    func testRefusedOrOfflineChangesLeaveTheComputersNotebook() async throws {
        let (s, c) = try await makeStore()
        let m = model(s)
        await m.load()
        refuse = "Not allowed from a paired phone (change-off)"
        do {
            try await m.toggle("t1")
            XCTFail("the computer's Change switch applies")
        } catch {}
        XCTAssertEqual(m.book, server, "what the computer last said stands")
        XCTAssertFalse(m.todos[0].done)

        refuse = nil
        c.status(RelayStatus(.offline))
        await settle()
        let sent = c.callsTo(Channels.notebookUpdate).count
        do {
            _ = try await m.addTodo("Later")
            XCTFail("offline changes are refused, never sent later")
        } catch {
            XCTAssertEqual(error.localizedDescription, NextUpModel.reconnectToChange)
        }
        XCTAssertEqual(c.callsTo(Channels.notebookUpdate).count, sent)
        XCTAssertEqual(m.todos.map(\.text), ["Buy milk"])
    }

    func testLongTextIsCutAndAFullListTakesNoMore() async throws {
        server = Notebook(todos: (0..<NotebookLimits.items).map { NotebookTodo(id: "t\($0)", text: "x", createdAt: Int64($0)) })
        let (s, c) = try await makeStore()
        let m = model(s)
        await m.load()
        do {
            _ = try await m.addTodo("One more")
            XCTFail("a full list takes no more")
        } catch {
            XCTAssertEqual(error.localizedDescription, NextUpModel.todosFull)
        }
        XCTAssertTrue(c.callsTo(Channels.notebookUpdate).isEmpty)
        let note = try await m.addNote(String(repeating: "é", count: 15_000))
        XCTAssertEqual(note?.text.utf8.count, NotebookLimits.noteBytes, "cut at a character boundary within 20,000 bytes")
    }

    func testAnOlderComputerSaysSo() async throws {
        let (s, c) = try await makeStore()
        c.replies[Channels.notebookGet] = { _ in throw RelayError("Not allowed from a paired phone (channel-denied)", fromComputer: true) }
        let m = model(s)
        await m.load()
        XCTAssertTrue(m.loaded)
        XCTAssertNotNil(m.error)
        XCTAssertTrue(m.book.isEmpty)
    }

    func testMadeIdsAreOnesTheEngineTakes() async {
        for _ in 0..<50 { XCTAssertTrue(NotebookLimits.validId(NextUpModel.makeId(now: 1_766_000_000_000))) }
    }
}
