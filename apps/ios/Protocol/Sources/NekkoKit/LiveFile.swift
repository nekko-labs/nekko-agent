import Foundation
import NekkoProtocol

/// One shared file being edited together (#5721): the live room's text, the copy on this iPhone and the versions stored
/// in Nekko Cloud, kept in step, as the desktop's liveFile.ts and Android's LiveFile.kt do. While it runs the copy's
/// ordinary sending waits. One editor's app, the keeper, stores versions for everyone. Nothing here runs unless Nekko
/// Cloud hands out a ticket, which it does only while `library-multiplayer` is on for the file's owner.
@MainActor
final class LiveFile {
    enum Change: Equatable {
        case text
        /// People, carets or the connection.
        case people
        /// Editing together is over here; ordinary saving goes on.
        case over
        /// The same, for want of a connection: worth another try in a while.
        case lost
        /// A version saved outside the room changed the same lines. The room's text was kept.
        case conflict
    }

    /// The waits, in seconds: the copy after the last change; a stored version once changes pause, and at least this
    /// often; without a room; between tries.
    struct Times: Sendable {
        var keep: TimeInterval = 0.9
        var store: TimeInterval = 10
        var storeMax: TimeInterval = 60
        var lost: TimeInterval = 60
        var retry: TimeInterval = 1
    }

    private let id: String
    /// False for someone who only watches: nothing is kept or stored.
    let writes: Bool
    private let edits: SharedEdits
    private let times: Times
    private let on: @MainActor (Change) -> Void
    private var room: LiveShare!
    private var closed = false
    /// The stored version the room's text is known to include.
    private var base = (revision: Int64(0), text: "")
    /// Texts this room has been through, so an older one saved by another app isn't taken for a new edit.
    private var seen: [String] = []
    private var keeping: Task<Void, Never>?
    private var storing: Task<Void, Never>?
    private var losing: Task<Void, Never>?
    private var storeBy: TimeInterval = 0
    private var work: Task<Void, Never>?

    private init(id: String, writes: Bool, edits: SharedEdits, times: Times, on: @escaping @MainActor (Change) -> Void) {
        self.id = id
        self.writes = writes
        self.edits = edits
        self.times = times
        self.on = on
    }

    /// Joins the room of share `id`, or answers nil: editing together is off, or this isn't the moment. With `writes` this
    /// iPhone keeps a copy the account may edit; without, `saved` is what is shown until the room answers.
    static func open(id: String, key: String, writes: Bool, saved: String, edits: SharedEdits, transport: any WsTransport,
                     times: Times = Times(), on: @escaping @MainActor (Change) -> Void) async -> LiveFile? {
        guard let ticket = try? await edits.cloud.liveTicket(id, view: !writes, resume: nil) else { return nil }
        var first: LiveTicket? = ticket
        let me = LiveFile(id: id, writes: writes, edits: edits, times: times, on: on)
        var text = TextMerge.lf(saved)
        if writes {
            edits.hold(id, true)
            // Everyone starts from the same version: what is unsent goes first, and the newest comes in.
            let check = await edits.sync(id)
            guard [.current, .saved, .updated].contains(check), let newest = try? await edits.newest(id, key: key), let kept = edits.copies.read(id) else {
                edits.hold(id, false)
                return nil
            }
            me.base = (newest.revision, TextMerge.lf(newest.text))
            text = TextMerge.lf(kept.text)
        }
        guard let room = try? LiveShare(share: id, key: key, text: text, base: writes ? me.base.text : text, transport: transport, retry: times.retry, connect: { resume in
            if let t = first { first = nil; return t }
            return try await edits.cloud.liveTicket(id, view: !writes, resume: resume)
        }, on: { [weak me] in me?.heard($0) }) else {
            if writes { edits.hold(id, false) }
            return nil
        }
        me.room = room
        me.watch()
        room.start()
        return me
    }

    var text: String { room.text }
    var status: LiveStatus { room.status }
    var me: String { room.me }
    /// Everyone else here.
    var peers: [LivePeer] { room.peers.filter { $0.id != room.me } }
    /// Everyone here in one order for all of them, so each person has one colour on every screen.
    var people: [String] { Set(room.peers.map(\.person)).sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) } }
    var carets: [LiveCaret] { room.carets.filter { $0.peer.id != room.me } }
    var canUndo: Bool { room.canUndo }
    var canRedo: Bool { room.canRedo }
    func undo() { room.undo() }
    func redo() { room.redo() }
    func select(anchor: Int, head: Int) { room.select(anchor: anchor, head: head) }
    func tryAgain() { room.tryAgain() }
    func renew() { room.renew() }

    /// The field went from `before` to `next`. Someone's words may have arrived that it doesn't show yet. Answers the text now.
    @discardableResult
    func type(_ before: String, _ next: String) -> String {
        let now = room.text
        if TextMerge.same(before, now) { room.edit(next) } else if let c = LiveShare.changed(before, next) {
            let from = TextMerge.follow(before, now, at: c.at)
            let to = max(from, TextMerge.follow(before, now, at: c.at + c.remove))
            let units = Array(now.utf16)
            room.edit(String(decoding: units[..<from] + Array(c.insert.utf16) + units[to...], as: UTF16.self))
        }
        return room.text
    }

    private func heard(_ e: LiveEvent) {
        guard !closed else { return }
        switch e {
        case .text:
            seen.append(SharedEdits.digest(Data(room.text.utf8)))
            if seen.count > 2_000 { seen.removeFirst(500) }
            on(.text)
            keepSoon()
            if room.isKeeper { storeSoon() }
        case .saved(let live): storedElsewhere(live)
        case .conflict: on(.conflict)
        case .role: if room.editor != writes { over(.over) }
        case .status, .people:
            if room.status == .ended { return over(.over) }
            if e == .status { watch() }
            if room.isKeeper { storeSoon() }
            on(.people)
        }
    }

    private func after(_ wait: TimeInterval, _ then: @escaping @MainActor (LiveFile) -> Void) -> Task<Void, Never> {
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(wait)) } catch { return }
            guard !Task.isCancelled, let self else { return }
            then(self)
        }
    }

    /// One thing at a time touches the copy and the stored versions. What has started is never cut short.
    @discardableResult
    private func inTurn(_ run: @escaping @MainActor () async -> Void) -> Task<Void, Never> {
        let before = work
        let next = Task {
            await before?.value
            await run()
        }
        work = next
        return next
    }

    private func watch() {
        losing?.cancel()
        if !closed, room.status != .live, room.status != .waiting { losing = after(times.lost) { $0.over(.lost) } }
    }

    // MARK: Leaving

    /// Done, or the app going away: the copy now, and a stored version from whoever keeps them.
    func save() async {
        await inTurn { [self] in
            keep(room.text)
            await store()
        }.value
    }

    /// Leaves the room; the copy and the stored version catch up first.
    func close() async {
        guard !closed else { return }
        closed = true
        stop()
        await inTurn { [self] in
            keep(room.text)
            await store()
        }.value
        let others = room.settled && peers.contains { $0.editor }
        await room.leave()
        // Someone who is still there saves this text too; sending it from here as well would only be an echo.
        letGo(resume: !others)
    }

    private func over(_ why: Change) {
        guard !closed else { return }
        closed = true
        stop()
        // What was typed here stays in the copy, and ordinary saving says what became of it.
        let text = room.text
        // No longer allowed to edit, with every word already in the room: nothing is left to send.
        let done = writes && room.given && (!room.editor || room.ended == .denied)
        let ended = inTurn { [self] in
            keep(text)
            if done, let kept = edits.copies.read(id) { edits.stored(id, revision: base.revision, kept.bytes) }
        }
        Task {
            await ended.value
            await room.leave()
            letGo(resume: true)
            on(why)
        }
    }

    private func stop() {
        keeping?.cancel()
        storing?.cancel()
        losing?.cancel()
    }

    private func letGo(resume: Bool) {
        guard writes else { return }
        edits.hold(id, false)
        if resume, edits.isUnsent(id) { edits.sendSoon(id, after: .zero) }
    }

    // MARK: The copy, and the stored versions

    private func keepSoon() {
        guard writes, !closed else { return }
        keeping?.cancel()
        keeping = after(times.keep) { me in me.inTurn { me.keep(me.room.text) } }
    }

    private func keep(_ text: String) { if writes { edits.keep(id, text) } }

    private func storeSoon() {
        guard !closed, writes, !TextMerge.same(room.text, base.text) else { return }
        let now = LiveShare.now()
        if storeBy == 0 { storeBy = now + times.storeMax }
        storing?.cancel()
        // Once its wait is over a save takes its turn, where a new change can't cut it short.
        storing = after(max(0, min(times.store, storeBy - now))) { me in me.inTurn { await me.store() } }
    }

    private func store(tries: Int = 3) async {
        storeBy = 0
        let text = room.text
        guard writes, room.isKeeper, !TextMerge.same(text, base.text) else { return }
        do {
            base = (try await edits.store(id, text, revision: base.revision, epoch: room.epoch), text)
        } catch {
            guard (error as? CloudError)?.code == "conflict", tries > 0 else { return storeSoon() }
            do { try await takeOutside() } catch { return storeSoon() }
            return await store(tries: tries - 1)
        }
        if !TextMerge.same(room.text, text) { storeSoon() }
    }

    /// A version someone stored without being in the room.
    private func takeOutside() async throws {
        guard let key = edits.copies.read(id)?.copy.key else { return }
        let theirs = try await edits.newest(id, key: key)
        guard theirs.revision > base.revision else { return }
        let text = TextMerge.lf(theirs.text)
        let merged = seen.contains(SharedEdits.digest(Data(text.utf8))) ? TextMerge.Merged(text: room.text, conflict: false)
            : TextMerge.merge(base: base.text, mine: room.text, theirs: text)
        base = (theirs.revision, text)
        if merged.conflict { on(.conflict) }
        if !TextMerge.same(merged.text, room.text) { room.edit(merged.text) }
    }

    private func storedElsewhere(_ live: Bool) {
        guard writes else { return }
        inTurn { [self] in
            guard !closed, room.revision > base.revision else { return }
            do {
                if !live {
                    guard room.isKeeper else { return }
                    try await takeOutside()
                    return storeSoon()
                }
                guard let key = edits.copies.read(id)?.copy.key else { return }
                let now = try await edits.newest(id, key: key)
                guard now.revision == room.revision else { return }
                base = (now.revision, TextMerge.lf(now.text))
                edits.stored(id, revision: now.revision, Data(now.text.utf8))
            } catch { if room.isKeeper { storeSoon() } }
        }
    }
}
