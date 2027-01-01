import Foundation
import NekkoProtocol
import Observation

/// Next up on the phone (#5368): the paired computer's own to-dos and notes,
/// read with `notebook:get` and changed item by item with `notebook:update`
/// (agent class: the computer's Change switch applies, no Face ID per tick).
/// Changes show at once and are sent straight away, never later: offline they
/// are refused. What the computer answers, and every `notebook:changed` it
/// sends, replaces what is shown, with the changes still on their way laid on top.
@MainActor
@Observable
public final class NextUpModel {
    /// What is shown: the computer's notebook with the changes not yet answered.
    public private(set) var book = Notebook()
    public private(set) var loading = false
    public private(set) var loaded = false
    public private(set) var error: String?

    /// The notebook as the computer last said it was.
    @ObservationIgnored private var confirmed = Notebook()
    /// Changes sent and not yet answered, in the order they were made.
    @ObservationIgnored private var pending: [(seq: Int, ops: [NotebookOp])] = []
    @ObservationIgnored private var seq = 0
    @ObservationIgnored private var subscription: UUID?
    @ObservationIgnored private var computer: String?

    private let store: ComputersStore
    private let now: () -> Int64
    private let newId: () -> String

    public static let reconnectToChange = "Reconnect to change your to-dos and notes. Nothing is sent later."
    public static let todosFull = "Your to-do list is full (2,000). Delete some done ones first."
    public static let notesFull = "Your notes are full (2,000). Delete some first."

    public init(store: ComputersStore,
                now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
                newId: (() -> String)? = nil) {
        self.store = store
        self.now = now
        self.newId = newId ?? { NextUpModel.makeId(now: now()) }
    }

    /// The desktop's `newId`: the time in base 36 and six random characters.
    public nonisolated static func makeId(now: Int64) -> String {
        let alphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")
        return String(max(0, now), radix: 36) + String((0..<6).map { _ in alphabet.randomElement()! })
    }

    public var todos: [NotebookTodo] { book.sortedTodos }
    public var notes: [NotebookNote] { book.sortedNotes }

    /// Follow `notebook:changed` while the screen is open.
    public func start() {
        guard subscription == nil else { return }
        subscription = store.subscribeNotebook { [weak self] payload in
            guard let self, let next = Notebook.from(payload) else { return }
            self.confirmed = next
            self.show()
        }
    }

    public func stop() {
        if let subscription { store.unsubscribeNotebook(subscription) }
        subscription = nil
    }

    /// Read the notebook again (the screen appearing, pull to refresh, another computer).
    public func load() async {
        loading = true
        defer { loading = false }
        let asked = store.activeId
        if computer != asked {
            // Another computer's notebook: nothing of the last one stays on screen.
            confirmed = Notebook()
            pending = []
            book = Notebook()
            loaded = false
            computer = asked
        }
        do {
            let reply = try await store.remote().call(Channels.notebookGet)
            guard store.activeId == asked else { return }
            guard let next = Notebook.from(reply) else {
                throw RelayError("\(store.active?.name ?? "Your computer") didn’t send its to-dos and notes. Update Nekko Agent there.")
            }
            confirmed = next
            error = nil
            show()
        } catch {
            self.error = store.readable(error).localizedDescription
        }
        loaded = true
    }

    // MARK: To-dos

    /// Add a to-do at the end of the open ones. Blank text adds nothing.
    @discardableResult
    public func addTodo(_ text: String) async throws -> NotebookTodo? {
        let fitted = NotebookLimits.fit(text.trimmingCharacters(in: .whitespacesAndNewlines), NotebookLimits.todoBytes)
        guard !fitted.isEmpty else { return nil }
        guard book.todos.count < NotebookLimits.items else { throw RelayError(Self.todosFull) }
        let todo = NotebookTodo(id: newId(), text: fitted, createdAt: now())
        try await send([.put(.todo(todo))])
        return todo
    }

    /// Tick a to-do off, or open it again.
    public func toggle(_ id: String) async throws {
        guard var todo = book.todos.first(where: { $0.id == id }) else { return }
        todo.done.toggle()
        todo.doneAt = todo.done ? now() : nil
        try await send([.put(.todo(todo))])
    }

    /// Change a to-do's words. Blank text deletes it; the answer is what was deleted, for Undo.
    @discardableResult
    public func edit(todo id: String, text: String) async throws -> NotebookItem? {
        guard var todo = book.todos.first(where: { $0.id == id }) else { return nil }
        let fitted = NotebookLimits.fit(text.trimmingCharacters(in: .whitespacesAndNewlines), NotebookLimits.todoBytes)
        if fitted.isEmpty { return try await delete(.todo, id) }
        guard fitted != todo.text else { return nil }
        todo.text = fitted
        try await send([.put(.todo(todo))])
        return nil
    }

    // MARK: Notes

    /// Write a new note. Blank text adds nothing.
    @discardableResult
    public func addNote(_ text: String) async throws -> NotebookNote? {
        let fitted = NotebookLimits.fit(Self.trimmed(text), NotebookLimits.noteBytes)
        guard !fitted.isEmpty else { return nil }
        guard book.notes.count < NotebookLimits.items else { throw RelayError(Self.notesFull) }
        let at = now()
        let note = NotebookNote(id: newId(), text: fitted, createdAt: at, updatedAt: at)
        try await send([.put(.note(note))])
        return note
    }

    /// Change a note, which moves it to the top. Blank text deletes it; the answer is what was deleted, for Undo.
    @discardableResult
    public func edit(note id: String, text: String) async throws -> NotebookItem? {
        guard var note = book.notes.first(where: { $0.id == id }) else { return nil }
        let fitted = NotebookLimits.fit(Self.trimmed(text), NotebookLimits.noteBytes)
        if fitted.isEmpty { return try await delete(.note, id) }
        guard fitted != note.text else { return nil }
        note.text = fitted
        note.updatedAt = max(now(), note.updatedAt)
        try await send([.put(.note(note))])
        return nil
    }

    // MARK: Delete and Undo

    /// Delete a to-do or a note; the answer is what was deleted, for Undo.
    @discardableResult
    public func delete(_ kind: NotebookKind, _ id: String) async throws -> NotebookItem? {
        guard let item = book.item(kind, id) else { return nil }
        try await send([.remove(kind, id)])
        return item
    }

    /// Put back what a delete took away, as it was.
    public func restore(_ item: NotebookItem) async throws {
        try await send([.put(item)])
    }

    // MARK: Sending

    /// A note keeps its inner blank lines and leading indent; only blank lines around it go.
    static func trimmed(_ text: String) -> String {
        var lines = text.components(separatedBy: "\n")
        while let first = lines.first, first.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeFirst() }
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        guard !lines.isEmpty else { return "" }
        lines[lines.count - 1] = String(lines[lines.count - 1].reversed().drop { $0 == " " || $0 == "\t" }.reversed())
        return lines.joined(separator: "\n")
    }

    private func send(_ ops: [NotebookOp]) async throws {
        guard store.conn == .online else { throw RelayError(Self.reconnectToChange) }
        let r: RemoteConnection
        do { r = try store.remote() } catch { throw RelayError(Self.reconnectToChange) }
        seq += 1
        let mine = seq
        pending.append((mine, ops))
        show()
        do {
            let reply = try await r.call(Channels.notebookUpdate, NotebookOp.args(ops))
            pending.removeAll { $0.seq == mine }
            if let next = Notebook.from(reply) { confirmed = next } else { confirmed = confirmed.applying(ops) }
            error = nil
            show()
        } catch {
            // Refused or lost: what the computer last said stands.
            pending.removeAll { $0.seq == mine }
            show()
            throw store.readable(error)
        }
    }

    private func show() {
        let next = pending.reduce(confirmed) { $0.applying($1.ops) }
        if next != book { book = next }
    }
}
