import Foundation
import XCTest
@testable import NekkoProtocol

/// Next up's to-dos and notes (#5366, #5368): what `notebook:get` answers, the ops
/// `notebook:update` takes, the engine's limits and the desktop panel's order.
final class NotebookTests: XCTestCase {
    func testDecodesTheComputersNotebook() throws {
        let raw = try JSONValue.parse("""
        {"todos":[{"id":"a","text":"Buy milk","done":false,"createdAt":1},
                  {"id":"b","text":"Call Sam","done":true,"createdAt":2,"doneAt":9},
                  {"id":"c","text":"Done, no time","done":true,"createdAt":3},
                  {"id":"a","text":"duplicate id","done":false,"createdAt":4},
                  {"text":"no id"}],
         "notes":[{"id":"n1","text":"Ideas","createdAt":5,"updatedAt":7},{"id":"n2","text":"Old","createdAt":3}]}
        """)
        let book = try XCTUnwrap(Notebook.from(raw))
        XCTAssertEqual(book.todos.map(\.id), ["a", "b", "c"], "the first of an id wins; an entry without one is skipped")
        XCTAssertEqual(book.todos[1], NotebookTodo(id: "b", text: "Call Sam", done: true, createdAt: 2, doneAt: 9))
        XCTAssertNil(book.todos[2].doneAt)
        XCTAssertEqual(book.notes[1].updatedAt, 3, "a note without updatedAt counts from when it was made")
        XCTAssertEqual(book.openCount, 1)
        XCTAssertEqual(Notebook.from(["todos": [], "notes": []]), Notebook())
        XCTAssertNil(Notebook.from(.null))
        XCTAssertNil(Notebook.from(["error": "nope"]), "an answer without either list is not a notebook")
    }

    func testOrdersLikeTheDesktopPanel() {
        let book = Notebook(todos: [
            NotebookTodo(id: "late", text: "x", createdAt: 30),
            NotebookTodo(id: "doneOld", text: "x", done: true, createdAt: 1, doneAt: 10),
            NotebookTodo(id: "early", text: "x", createdAt: 10),
            NotebookTodo(id: "doneNew", text: "x", done: true, createdAt: 2, doneAt: 50),
            NotebookTodo(id: "mid", text: "x", createdAt: 20),
        ], notes: [
            NotebookNote(id: "old", text: "x", createdAt: 1, updatedAt: 5),
            NotebookNote(id: "edited", text: "x", createdAt: 1, updatedAt: 90),
            NotebookNote(id: "new", text: "x", createdAt: 40, updatedAt: 40),
        ])
        XCTAssertEqual(book.sortedTodos.map(\.id), ["early", "mid", "late", "doneNew", "doneOld"],
                       "open in the order added, then done, newest done first")
        XCTAssertEqual(book.sortedNotes.map(\.id), ["edited", "new", "old"], "newest edit first")
    }

    func testOpsAreWhatTheEngineTakes() throws {
        let open = NotebookTodo(id: "a", text: "Buy milk", createdAt: 1, doneAt: 4)
        let done = NotebookTodo(id: "b", text: "Call", done: true, createdAt: 2, doneAt: 5)
        let note = NotebookNote(id: "n", text: "Hi", createdAt: 3, updatedAt: 6)
        XCTAssertEqual(NotebookOp.put(.todo(open)).json.serialized(),
                       #"{"item":{"createdAt":1,"done":false,"id":"a","kind":"todo","text":"Buy milk"},"op":"put"}"#,
                       "an open to-do sends no doneAt")
        XCTAssertEqual(NotebookOp.put(.todo(done)).json["item"]?.long("doneAt"), 5)
        XCTAssertEqual(NotebookOp.put(.note(note)).json.serialized(),
                       #"{"item":{"createdAt":3,"id":"n","kind":"note","text":"Hi","updatedAt":6},"op":"put"}"#)
        XCTAssertEqual(NotebookOp.remove(.note, "n").json.serialized(), #"{"id":"n","kind":"note","op":"remove"}"#)
        let args = NotebookOp.args([.remove(.todo, "a"), .put(.note(note))])
        XCTAssertEqual(args.count, 1, "the changes go as one list argument")
        XCTAssertEqual(args[0].array?.count, 2)
    }

    func testApplyingMirrorsTheEngine() {
        let a = NotebookTodo(id: "a", text: "x", createdAt: 1)
        var book = Notebook(todos: [a])
        var edited = a
        edited.text = "y"
        book = book.applying([.put(.todo(edited)), .put(.todo(NotebookTodo(id: "b", text: "z", createdAt: 2))), .remove(.note, "a")])
        XCTAssertEqual(book.todos.map(\.text), ["y", "z"], "a put replaces in place or adds at the end; a remove of the other kind touches nothing")
        book = book.applying([.remove(.todo, "a")])
        XCTAssertEqual(book.todos.map(\.id), ["b"])
        let full = Notebook(todos: (0..<NotebookLimits.items).map { NotebookTodo(id: "t\($0)", text: "x", createdAt: Int64($0)) })
        XCTAssertEqual(full.applying([.put(.todo(NotebookTodo(id: "more", text: "x", createdAt: 0)))]).todos.count, NotebookLimits.items,
                       "a full list takes no more")
    }

    func testLimits() {
        XCTAssertTrue(NotebookLimits.validId("mj3k2a.b_c-9"))
        XCTAssertFalse(NotebookLimits.validId(""))
        XCTAssertFalse(NotebookLimits.validId("../x"))
        XCTAssertFalse(NotebookLimits.validId("é"))
        XCTAssertFalse(NotebookLimits.validId(String(repeating: "a", count: 129)))
        XCTAssertTrue(NotebookLimits.validId(String(repeating: "a", count: 128)))
        XCTAssertEqual(NotebookLimits.fit("hello", 5), "hello")
        XCTAssertEqual(NotebookLimits.fit("héllo", 2), "h", "never cut inside a character")
        XCTAssertEqual(NotebookLimits.fit("ab😀", 5), "ab")
        XCTAssertEqual(NotebookLimits.bytes(.todo), 2_000)
        XCTAssertEqual(NotebookLimits.bytes(.note), 20_000)
    }

    func testTheChannelsAndEventAreTheComputers() {
        XCTAssertEqual(Channels.notebookGet, "notebook:get")
        XCTAssertEqual(Channels.notebookUpdate, "notebook:update")
        XCTAssertEqual(Events.notebookChanged, "notebook:changed")
        XCTAssertTrue(Channels.all.contains(Channels.notebookGet))
        XCTAssertTrue(Channels.all.contains(Channels.notebookUpdate))
        XCTAssertFalse(Channels.change.contains(Channels.notebookUpdate), "agent class: no Face ID per tick")
    }

    /// The relay agent forwards `notebook:changed` to a phone (`RELAYED_EVENTS`), or the screen never follows it.
    func testTheRelayForwardsTheEvent() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("crates/nekko-remote/tests/golden/agent.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("repository sources not available") }
        let golden = try JSONValue.parse(data)
        XCTAssertTrue(golden["relayedEvents"]?.array?.contains(.string(Events.notebookChanged)) == true)
    }
}
