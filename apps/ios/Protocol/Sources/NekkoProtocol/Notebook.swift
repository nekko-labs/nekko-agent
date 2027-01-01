import Foundation

// Next up's own to-dos and notes (#5366), kept by the paired computer's engine
// (`crates/nekkod/src/notebook.rs`). `notebook:get` (read class) answers the
// whole notebook; `notebook:update` (agent class: the Change switch applies, no
// proof per call) takes per-item changes and answers the whole notebook. Every
// change anywhere goes out as `notebook:changed` with the notebook. Shapes mirror
// `Notebook` and `NotebookOp` in `packages/shared/src/ipc.ts`.

/// One to-do: open until ticked off; `doneAt` says when it was.
public struct NotebookTodo: Equatable, Sendable, Identifiable {
    public let id: String
    public var text: String
    public var done: Bool
    public let createdAt: Int64
    public var doneAt: Int64?

    public init(id: String, text: String, done: Bool = false, createdAt: Int64, doneAt: Int64? = nil) {
        self.id = id
        self.text = text
        self.done = done
        self.createdAt = createdAt
        self.doneAt = doneAt
    }

    static func from(_ v: JSONValue) -> NotebookTodo? {
        guard let id = v.str("id"), let text = v.str("text") else { return nil }
        let done = v.flag("done")
        return NotebookTodo(id: id, text: text, done: done, createdAt: v.long("createdAt") ?? 0, doneAt: done ? v.long("doneAt") : nil)
    }
}

/// One note: free text, ordered by when it was last edited.
public struct NotebookNote: Equatable, Sendable, Identifiable {
    public let id: String
    public var text: String
    public let createdAt: Int64
    public var updatedAt: Int64

    public init(id: String, text: String, createdAt: Int64, updatedAt: Int64) {
        self.id = id
        self.text = text
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    static func from(_ v: JSONValue) -> NotebookNote? {
        guard let id = v.str("id"), let text = v.str("text") else { return nil }
        let created = v.long("createdAt") ?? 0
        return NotebookNote(id: id, text: text, createdAt: created, updatedAt: v.long("updatedAt") ?? created)
    }
}

/// A to-do or a note: what a delete takes away and Undo puts back.
public enum NotebookItem: Equatable, Sendable {
    case todo(NotebookTodo)
    case note(NotebookNote)

    public var kind: NotebookKind {
        switch self {
        case .todo: return .todo
        case .note: return .note
        }
    }

    public var id: String {
        switch self {
        case .todo(let t): return t.id
        case .note(let n): return n.id
        }
    }
}

public enum NotebookKind: String, Equatable, Sendable {
    case todo, note
}

/// The engine's limits (`nekko_cloud::reusable`, `notebook.rs`).
public enum NotebookLimits {
    /// A to-do's text, in UTF-8 bytes.
    public static let todoBytes = 2_000
    /// A note's text, in UTF-8 bytes.
    public static let noteBytes = 20_000
    /// To-dos, and notes, one notebook keeps.
    public static let items = 2_000

    public static func bytes(_ kind: NotebookKind) -> Int { kind == .todo ? todoBytes : noteBytes }

    /// `[A-Za-z0-9._-]{1,128}`.
    public static func validId(_ id: String) -> Bool {
        guard (1...128).contains(id.utf8.count) else { return false }
        return id.utf8.allSatisfy { c in
            (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c == 0x2E || c == 0x5F || c == 0x2D
        }
    }

    /// `text` cut to at most `max` UTF-8 bytes, never mid-character (the desktop's `fitText`).
    public static func fit(_ text: String, _ max: Int) -> String {
        guard text.utf8.count > max else { return text }
        var out = ""
        var used = 0
        for ch in text {
            used += String(ch).utf8.count
            if used > max { break }
            out.append(ch)
        }
        return out
    }
}

/// One change to the notebook: an item added or replaced by id, or one removed.
public enum NotebookOp: Equatable, Sendable {
    case put(NotebookItem)
    case remove(NotebookKind, String)

    /// The op as `notebook:update` takes it. Only whole-number times, so it always serializes the same way.
    public var json: JSONValue {
        switch self {
        case .put(.todo(let t)):
            var item: [String: JSONValue] = ["kind": "todo", "id": .string(t.id), "text": .string(t.text), "done": .bool(t.done),
                                             "createdAt": .int(max(0, t.createdAt))]
            if t.done, let at = t.doneAt { item["doneAt"] = .int(max(0, at)) }
            return ["op": "put", "item": .object(item)]
        case .put(.note(let n)):
            return ["op": "put", "item": ["kind": "note", "id": .string(n.id), "text": .string(n.text),
                                          "createdAt": .int(max(0, n.createdAt)), "updatedAt": .int(max(0, n.updatedAt))]]
        case .remove(let kind, let id):
            return ["op": "remove", "kind": .string(kind.rawValue), "id": .string(id)]
        }
    }

    /// `notebook:update`'s args: the list of changes as its one argument.
    public static func args(_ ops: [NotebookOp]) -> [JSONValue] { [.array(ops.map(\.json))] }
}

/// The whole notebook as the computer keeps it.
public struct Notebook: Equatable, Sendable {
    public var todos: [NotebookTodo]
    public var notes: [NotebookNote]

    public init(todos: [NotebookTodo] = [], notes: [NotebookNote] = []) {
        self.todos = todos
        self.notes = notes
    }

    /// `notebook:get`, `notebook:update`'s answer or a `notebook:changed` payload; nil when it is not a notebook.
    public static func from(_ v: JSONValue?) -> Notebook? {
        guard let v, v.object != nil else { return nil }
        guard v["todos"]?.array != nil || v["notes"]?.array != nil else { return nil }
        var seenTodos = Set<String>(), seenNotes = Set<String>()
        let todos = (v["todos"]?.array ?? []).compactMap(NotebookTodo.from).filter { seenTodos.insert($0.id).inserted }
        let notes = (v["notes"]?.array ?? []).compactMap(NotebookNote.from).filter { seenNotes.insert($0.id).inserted }
        return Notebook(todos: todos, notes: notes)
    }

    public var isEmpty: Bool { todos.isEmpty && notes.isEmpty }

    /// Open to-dos first in the order added, then done ones, the newest done first (the desktop's `sortTodos`).
    public var sortedTodos: [NotebookTodo] {
        let open = todos.enumerated().filter { !$0.element.done }
            .sorted { $0.element.createdAt != $1.element.createdAt ? $0.element.createdAt < $1.element.createdAt : $0.offset < $1.offset }
            .map(\.element)
        let done = todos.enumerated().filter { $0.element.done }
            .sorted { ($0.element.doneAt ?? 0) != ($1.element.doneAt ?? 0) ? ($0.element.doneAt ?? 0) > ($1.element.doneAt ?? 0) : $0.offset < $1.offset }
            .map(\.element)
        return open + done
    }

    /// The newest edited first.
    public var sortedNotes: [NotebookNote] {
        notes.enumerated()
            .sorted { $0.element.updatedAt != $1.element.updatedAt ? $0.element.updatedAt > $1.element.updatedAt : $0.offset < $1.offset }
            .map(\.element)
    }

    public var openCount: Int { todos.filter { !$0.done }.count }

    public func item(_ kind: NotebookKind, _ id: String) -> NotebookItem? {
        switch kind {
        case .todo: return todos.first { $0.id == id }.map(NotebookItem.todo)
        case .note: return notes.first { $0.id == id }.map(NotebookItem.note)
        }
    }

    /// The notebook after `ops`, as the engine applies them: a put replaces by id or adds while the list has room.
    public func applying(_ ops: [NotebookOp]) -> Notebook {
        var book = self
        for op in ops {
            switch op {
            case .put(.todo(let t)):
                if let i = book.todos.firstIndex(where: { $0.id == t.id }) { book.todos[i] = t }
                else if book.todos.count < NotebookLimits.items { book.todos.append(t) }
            case .put(.note(let n)):
                if let i = book.notes.firstIndex(where: { $0.id == n.id }) { book.notes[i] = n }
                else if book.notes.count < NotebookLimits.items { book.notes.append(n) }
            case .remove(.todo, let id):
                book.todos.removeAll { $0.id == id }
            case .remove(.note, let id):
                book.notes.removeAll { $0.id == id }
            }
        }
        return book
    }
}
