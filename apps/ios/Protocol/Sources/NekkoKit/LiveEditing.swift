import Foundation
import NekkoProtocol
import Observation

/// What a text view types into: an ordinary editor's text (`SharedEditing`), or a live room's (`LiveEditing`).
@MainActor
public protocol SharedTyping: AnyObject {
    var text: String { get }
    /// Where the caret (or selection) is, in UTF-16 units.
    var selection: NSRange { get }
    /// What the text view holds now. `composing` while the keyboard has a word it has not settled on.
    func typed(_ next: String, selection: NSRange, composing: Bool)
}

extension SharedEditing: SharedTyping {}

/// A shared text file this iPhone may join live: its share, and whether its account may write there.
public struct LiveTarget: Equatable, Sendable {
    public let id: String
    public let key: String
    public let writes: Bool
    public init(id: String, key: String, writes: Bool) {
        self.id = id
        self.key = key
        self.writes = writes
    }
}

/// One open file's seat in its live room (#5721): joins when the file opens, keeps the text on screen and the room's
/// text the same, and leaves with the page. `on` stays false while Nekko Cloud has editing together switched off, and
/// the page is then exactly the ordinary one. Android's `LiveEditing`, rule for rule.
@MainActor
@Observable
public final class LiveEditing: SharedTyping {
    /// Someone else who is here, and their place in the room's order, which is their colour on every screen.
    public struct Person: Equatable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let editor: Bool
        public let color: Int
    }

    /// A caret as this page draws it: `anchor` and `head` are places in the text on screen.
    public struct Caret: Equatable, Identifiable, Sendable {
        public let id: String
        public let person: String
        public let name: String
        public let color: Int
        public let anchor: Int
        public let head: Int
        /// When they last moved.
        public let at: TimeInterval
    }

    public enum Event: Sendable {
        /// In the room: what an ordinary editor held goes in with `takeOver`.
        case joined
        /// Out of it. Ordinary saving goes on, from the copy. `lost` is for want of a connection.
        case over(lost: Bool)
        /// A version saved outside the room changed the same lines. The room's text was kept.
        case conflict
    }

    public let target: LiveTarget
    public private(set) var on = false
    public private(set) var text = ""
    public private(set) var selection = NSRange(location: 0, length: 0)
    public private(set) var status = LiveStatus.connecting
    public private(set) var people: [Person] = []
    public private(set) var carets: [Caret] = []
    public private(set) var canUndo = false
    public private(set) var canRedo = false
    /// The person whose place this screen goes to.
    public private(set) var following: String?
    @ObservationIgnored public var event: (Event) -> Void = { _ in }

    private let edits: SharedEdits
    private let saved: @MainActor () async -> String?
    @ObservationIgnored private(set) var file: LiveFile?
    @ObservationIgnored private var gone = false
    @ObservationIgnored private var joining: Task<Void, Never>?
    @ObservationIgnored private var again: Task<Void, Never>?
    @ObservationIgnored private var leaving: Task<Void, Never>?
    @ObservationIgnored private var awayAt: Date?
    @ObservationIgnored private var typing = false
    @ObservationIgnored private var composing = false

    /// After losing the room for want of a connection.
    static let againAfter: TimeInterval = 60
    /// Out of sight this long gives the seat up: others should not see someone who has gone.
    static let awayFor: TimeInterval = 30

    /// `saved` is the version on this iPhone, shown until the room answers.
    public init(target: LiveTarget, edits: SharedEdits, saved: @escaping @MainActor () async -> String?) {
        self.target = target
        self.edits = edits
        self.saved = saved
    }

    // MARK: Coming and going

    public func join() {
        guard !gone, file == nil, joining == nil, let transport = edits.live else { return }
        again?.cancel()
        joining = Task {
            defer { joining = nil }
            guard let text = await saved() else { return }
            var ended = false
            let room = await LiveFile.open(id: target.id, key: target.key, writes: target.writes, saved: text, edits: edits, transport: transport, times: edits.liveTimes) { [weak self] change in
                if change == .over || change == .lost { ended = true }
                self?.heard(change)
            }
            guard let room, !ended else { return }
            if gone { return await room.close() }
            file = room
            self.text = room.text
            selection = NSRange(location: 0, length: 0)
            composing = false
            event(.joined)
            refresh()
            on = true
        }
    }

    /// Leaves with the page. What is typed is kept, and stored when this iPhone is the one that stores.
    public func leave() {
        gone = true
        again?.cancel()
        leaving?.cancel()
        if let room = out() { Task { await room.close() } }
    }

    /// The app went out of sight: what is typed is saved now, and the seat is given up after a while.
    public func away() {
        guard let room = file else { return }
        awayAt = .now
        leaving?.cancel()
        leaving = Task {
            await room.save()
            do { try await Task.sleep(for: .seconds(Self.awayFor)) } catch { return }
            guard !Task.isCancelled, out() != nil else { return }
            await room.close()
            event(.over(lost: true))
        }
    }

    public func back() {
        leaving?.cancel()
        leaving = nil
        guard let room = file else { return join() }
        // iOS stops an app out of sight, and its connection with it, without a word.
        if let awayAt, Date.now.timeIntervalSince(awayAt) > Self.awayFor { room.renew() } else { room.tryAgain() }
        awayAt = nil
    }

    /// The connection is back.
    public func tryAgain() { file?.tryAgain() }

    /// Done: the copy now, and a stored version when this iPhone is the one that stores.
    public func save() { if let room = file { Task { await room.save() } } }

    private func out() -> LiveFile? {
        defer {
            file = nil
            on = false
            following = nil
            people = []
            carets = []
        }
        return file
    }

    private func heard(_ change: LiveFile.Change) {
        guard let room = file else { return }
        switch change {
        case .text:
            if !typing { takeIn() }
            refresh()
        case .people: refresh()
        case .conflict: event(.conflict)
        case .over, .lost:
            show(room.text)
            _ = out()
            let lost = change == .lost
            guard !gone else { return }
            if lost {
                again = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(Self.againAfter)) } catch { return }
                    if !Task.isCancelled { self?.join() }
                }
            }
            event(.over(lost: lost))
        }
    }

    // MARK: Typing

    /// What an ordinary editor had typed since `from`, when the room was entered with that editor open.
    public func takeOver(_ editor: SharedEditing) {
        guard let room = file else { return }
        let from = editor.handOver()
        text = editor.text
        selection = editor.selection
        typing = true
        room.type(from, editor.text)
        typing = false
        takeIn()
    }

    public func typed(_ next: String, selection: NSRange, composing: Bool) {
        guard let room = file else { return }
        let before = text
        let changed = !TextMerge.same(next, before)
        if changed, !target.writes { return }
        self.selection = selection
        self.composing = composing
        if changed {
            text = next
            following = nil
            typing = true
            room.type(before, next)
            typing = false
        }
        takeIn()
        if target.writes { point() }
        refresh()
    }

    private func point() {
        guard let room = file else { return }
        let whole = room.text
        func place(_ i: Int) -> Int { TextMerge.same(whole, text) ? i : TextMerge.follow(text, whole, at: i) }
        room.select(anchor: place(selection.location), head: place(selection.location + selection.length))
    }

    /// The room's text goes in under the caret, but not into a word the keyboard is still composing.
    private func takeIn() {
        guard let room = file, !composing else { return }
        show(room.text)
    }

    private func show(_ next: String) {
        guard !TextMerge.same(next, text) else { return }
        let start = TextMerge.follow(text, next, at: selection.location)
        let end = TextMerge.follow(text, next, at: selection.location + selection.length)
        text = next
        selection = NSRange(location: start, length: max(0, end - start))
    }

    /// Takes back only what was typed here, never someone else's words.
    public func undo() { step { $0.undo() } }
    public func redo() { step { $0.redo() } }
    private func step(_ go: (LiveFile) -> Void) {
        guard let room = file else { return }
        go(room)
        // The button ended the word.
        composing = false
        takeIn()
        refresh()
    }

    public func follow(_ person: String?) { following = person.flatMap { p in people.contains { $0.id == p && $0.editor } ? p : nil } }

    private func refresh() {
        guard let room = file else { return }
        let order = room.people
        func color(_ person: String) -> Int { order.firstIndex(of: person) ?? 0 }
        func put<T: Equatable>(_ key: ReferenceWritableKeyPath<LiveEditing, T>, _ value: T) { if self[keyPath: key] != value { self[keyPath: key] = value } }
        put(\.status, room.status)
        var seen = Set<String>()
        put(\.people, room.peers.filter { seen.insert($0.person).inserted }.map { Person(id: $0.person, name: $0.name, editor: $0.editor, color: color($0.person)) })
        let whole = room.text
        let behind = !TextMerge.same(whole, text)
        func place(_ i: Int) -> Int { behind ? TextMerge.follow(whole, text, at: i) : i }
        put(\.carets, room.carets.map {
            Caret(id: $0.peer.id, person: $0.peer.person, name: $0.peer.name, color: color($0.peer.person), anchor: place($0.anchor), head: place($0.head), at: $0.at)
        })
        put(\.canUndo, room.canUndo)
        put(\.canRedo, room.canRedo)
        if let who = following, !people.contains(where: { $0.id == who && $0.editor }) { following = nil }
    }
}
