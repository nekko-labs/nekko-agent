import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import NekkoProtocol

/// Seals what goes through a live room (docs/library-live-protocol.md): AES-256-GCM with a key made from the link's own,
/// bound to the share, the room and the kind of frame. Nekko Cloud passes frames on and can read none of them.
struct LiveCipher: Sendable {
    enum Kind: String, Sendable { case doc, cursor }
    private let share: String
    private let key: SymmetricKey

    init(share: String, linkKey: String) throws {
        self.share = share
        key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: try SyncCrypto.fromBase64url(linkKey)), salt: Data(share.utf8),
                                     info: Data("nekko-live-v1".utf8), outputByteCount: 32)
    }

    private func bound(_ kind: Kind, _ epoch: String) -> Data { Data("nekko-live-v1:\(kind.rawValue):\(share):\(epoch)".utf8) }

    func seal(_ kind: Kind, epoch: String, _ plain: Data, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> String {
        let box = try AES.GCM.seal(plain, using: key, nonce: nonce, authenticating: bound(kind, epoch))
        return SyncCrypto.base64url(Data(nonce) + box.ciphertext + box.tag)
    }

    /// What was sealed, or nil for a frame that was changed or belongs elsewhere.
    func open(_ kind: Kind, epoch: String, _ data: String) -> Data? {
        guard let raw = try? SyncCrypto.fromBase64url(data), let box = try? AES.GCM.SealedBox(combined: raw) else { return nil }
        return try? AES.GCM.open(box, using: key, authenticating: bound(kind, epoch))
    }
}

/// Someone in the room. `person` is the same on all of one person's devices; the name comes from Nekko Cloud, never from an app.
public struct LivePeer: Equatable, Sendable {
    public let id: String
    public let person: String
    public let name: String
    public let editor: Bool
}

/// Where someone is in the text now, and when they last moved there (`LiveShare.now`).
public struct LiveCaret: Equatable, Sendable {
    public let peer: LivePeer
    public let anchor: Int
    public let head: Int
    public let at: TimeInterval
}

public enum LiveStatus: Sendable {
    case connecting
    /// Connected, and nobody who can edit has opened the text yet: whoever only views sees the saved version.
    case waiting
    case live
    /// Trying again.
    case offline
    case ended
}

enum LiveEnd: Sendable { case off, gone, denied, signIn, tooLarge, error, left }

enum LiveEvent: Equatable, Sendable {
    case text(mine: Bool)
    /// Who is here, or where they are.
    case people
    case status
    case role
    /// A new version is stored in Nekko Cloud; `live` when it was saved from this room.
    case saved(live: Bool)
    /// What was typed here while away and the room's text changed the same lines.
    case conflict
}

struct LiveTicket: Sendable { let ticket: String, url: String, `protocol`: String }
struct LiveResume: Equatable, Sendable { let epoch: String, seq: Int64 }
/// The service's answer to asking for a ticket, when it isn't one.
struct LiveRefused: Error { let status: Int }

/// The client half of a live room (#5721): the desktop's live-share.ts, rule for rule, as Android has it. The text is a
/// `LiveText` whose edits are sealed here and passed around by a room in Nekko Cloud.
@MainActor
final class LiveShare {
    private(set) var status = LiveStatus.connecting
    private(set) var ended: LiveEnd?
    private(set) var editor = false
    private(set) var me = ""
    private(set) var keeper = ""
    private(set) var peers: [LivePeer] = []
    /// The newest stored version the room has told this iPhone about.
    private(set) var revision: Int64 = 0
    /// The room, for the save that says it came from here.
    private(set) var epoch = ""

    private let cipher: LiveCipher
    private let transport: any WsTransport
    /// `POST /v1/s/:id/live`; throws `LiveRefused` for an answer that isn't a ticket.
    private let connect: @MainActor (LiveResume?) async throws -> LiveTicket
    private let retry: TimeInterval
    private let batch: TimeInterval
    private let on: @MainActor (LiveEvent) -> Void

    private var doc: LiveText?
    private var lineage: Data?
    /// The text while there is no document yet.
    private var loose: String
    /// The text both sides last had, to merge from when this iPhone meets a room with other history.
    private var agreed: String

    private enum Heard: Sendable { case message(String), closed(Int) }
    /// One connection. What it hears is read in order; what arrived before the close is read first, since it may say why.
    private final class Link {
        var ws: WsConnection?
        var reading: Task<Void, Never>?
    }
    private var link: Link?
    private var outgoing: Task<Void, Never>?
    private var seq: Int64 = 0
    private var roomLineage: Data?
    /// Frames that came before `ready`.
    private var replay: [Data]?
    private var seeding = false
    private var nextID: Int64 = 1
    private var sent: [(id: Int64, update: Data)] = []
    private var outbox: [Data] = []
    /// Typed here and not sent: from this many of this iPhone's characters on, and what was deleted.
    private var typedFrom: Int?
    private var typedOut = LiveText.Ranges()
    private var places: [String: (a: Data, h: Data, at: TimeInterval)] = [:]
    private var selection: (anchor: Int, head: Int)?
    private var flushing: Task<Void, Never>?
    private var pointing: Task<Void, Never>?
    private var retrying: Task<Void, Never>?
    private var quiet: Task<Void, Never>?
    private var heardAt: TimeInterval = 0
    private var tries = 0
    private struct Step { var changes: [LiveText.Change]; var at: TimeInterval }
    private var undone: [Step] = []
    private var done: [Step] = []

    /// `text` is this iPhone's now and `base` the saved version it started from, both with `\n`.
    init(share: String, key: String, text: String, base: String, transport: any WsTransport, retry: TimeInterval = 1, batch: TimeInterval = 0.04,
         connect: @escaping @MainActor (LiveResume?) async throws -> LiveTicket, on: @escaping @MainActor (LiveEvent) -> Void) throws {
        cipher = try LiveCipher(share: share, linkKey: key)
        self.transport = transport
        self.connect = connect
        self.retry = retry
        self.batch = batch
        self.on = on
        loose = text
        agreed = base
    }

    /// Joins, once whoever listens is ready to.
    func start() { Task { await open() } }

    static func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

    var text: String { doc?.text ?? loose }
    private var unsent: Bool { !sent.isEmpty || !outbox.isEmpty || typedFrom != nil }
    /// Whether the room has everything typed here, connected or not.
    var given: Bool { doc != nil && !unsent && !seeding }
    var settled: Bool { status == .live && given }
    var isKeeper: Bool { status == .live && !me.isEmpty && keeper == me }

    // MARK: Typing

    /// The field's new contents.
    func edit(_ next: String) {
        if !editor, doc != nil { return }
        guard let c = Self.changed(text, next) else { return }
        guard let doc else { loose = next; return }
        let made = typed { doc.edit(at: c.at, remove: c.remove, insert: c.insert) }
        undone.removeAll()
        // One pause, one undo.
        if let last = done.last, Self.now() - last.at < Self.stepGap {
            done[done.count - 1].changes.append(made)
            done[done.count - 1].at = Self.now()
        } else { done.append(Step(changes: [made], at: Self.now())) }
        on(.text(mine: true))
    }

    var canUndo: Bool { editor && !done.isEmpty }
    var canRedo: Bool { editor && !undone.isEmpty }
    /// Takes back only what was typed here, never someone else's words.
    func undo() { step(\.done, \.undone) }
    func redo() { step(\.undone, \.done) }
    private func step(_ from: ReferenceWritableKeyPath<LiveShare, [Step]>, _ to: ReferenceWritableKeyPath<LiveShare, [Step]>) {
        guard let doc, editor else { return }
        while true {
            let before = doc.text
            guard let s = self[keyPath: from].popLast() else { return }
            let back = s.changes.reversed().map { c in typed { doc.revert(c) } }
            self[keyPath: to].append(Step(changes: back, at: -.infinity))
            // Someone else may have deleted all of it already: then the step before is what is meant.
            if !TextMerge.same(doc.text, before) { break }
        }
        on(.text(mine: true))
    }

    private func typed(_ work: () -> LiveText.Change) -> LiveText.Change {
        let from = doc!.typed
        let c = work()
        if !c.isEmpty {
            typedFrom = min(typedFrom ?? from, from)
            typedOut.add(c.deleted)
            flushSoon()
        }
        return c
    }

    func select(anchor: Int, head: Int) {
        selection = (anchor, head)
        guard pointing == nil else { return }
        pointing = after(Self.cursorGap) { me in
            me.pointing = nil
            me.point()
        }
    }

    var carets: [LiveCaret] {
        guard let doc else { return [] }
        return peers.compactMap { p in
            guard let at = places[p.id], let a = (try? doc.index(of: at.a)) ?? nil, let h = (try? doc.index(of: at.h)) ?? nil else { return nil }
            return LiveCaret(peer: p, anchor: a, head: h, at: at.at)
        }
    }

    // MARK: Coming and going

    /// Leaves, after sending what is still waiting.
    func leave() async {
        guard status != .ended else { return }
        flush()
        await outgoing?.value
        end(.left)
    }

    /// Tries again now, for a phone that just woke or came back online.
    func tryAgain() {
        guard status == .offline, retrying != nil else { return }
        retrying?.cancel()
        retrying = nil
        Task { await open() }
    }

    /// Connects anew, for an app whose connection may have died while it was stopped.
    func renew() {
        guard ended == nil else { return }
        retrying?.cancel()
        retrying = nil
        disconnect()
        tries = max(tries, 1)
        Task { await open() }
    }

    private func after(_ wait: TimeInterval, _ work: @escaping @MainActor (LiveShare) async -> Void) -> Task<Void, Never> {
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(wait)) } catch { return }
            guard !Task.isCancelled, let self else { return }
            await work(self)
        }
    }

    private func set(_ next: LiveStatus) {
        guard status != next else { return }
        status = next
        on(.status)
    }

    private func end(_ why: LiveEnd) {
        guard status != .ended else { return }
        ended = why
        disconnect()
        retrying?.cancel()
        pointing?.cancel()
        peers = []
        places = [:]
        set(.ended)
    }

    private func open() async {
        guard ended == nil, link == nil else { return }
        set(tries > 0 ? .offline : .connecting)
        do {
            let t = try await connect(epoch.isEmpty ? nil : LiveResume(epoch: epoch, seq: seq))
            guard ended == nil, link == nil else { return }
            guard let url = URL(string: t.url) else { throw LiveRefused(status: 404) }
            let l = Link()
            let (heard, inbox) = AsyncStream.makeStream(of: Heard.self)
            l.ws = try transport.open(url: url, protocols: [t.protocol, "ticket.\(t.ticket)"], handlers: WsHandlers(
                onOpen: {}, onMessage: { inbox.yield(.message($0)) },
                onClosed: { code, _ in inbox.yield(.closed(code)); inbox.finish() }))
            link = l
            heardAt = Self.now()
            l.reading = Task { [weak self] in
                for await h in heard {
                    guard let self, self.link === l else { return }
                    switch h {
                    case .message(let text): await self.hear(l, text)
                    case .closed(let code): self.lost(code)
                    }
                }
            }
            listen()
            l.ws?.start()
        } catch {
            if let why = (error as? LiveRefused).flatMap({ Self.ends[$0.status] }) { end(why) } else { again() }
        }
    }

    /// Nothing heard for a minute is a connection that died without saying so.
    private func listen() {
        quiet = after(Self.silent / 4) { me in
            if Self.now() - me.heardAt > Self.silent { me.lost(0) } else { me.listen() }
        }
    }

    private func lost(_ code: Int) {
        disconnect()
        guard ended == nil else { return }
        if let why = Self.ends[code] { end(why) } else { again() }
    }

    private func disconnect() {
        let l = link
        link = nil
        quiet?.cancel()
        flushing?.cancel()
        flushing = nil
        l?.ws?.close(code: 1000, reason: "")
        // Not acknowledged is not sent. Applying one twice changes nothing.
        outbox = sent.map(\.update) + outbox
        sent = []
        seeding = false
        replay = nil
    }

    private func again() {
        guard ended == nil else { return }
        let wait = min(30, retry * pow(2, Double(min(tries, 5)))) * Double.random(in: 0.75...1.25)
        tries += 1
        set(.offline)
        // Whoever was told may have ended it.
        guard ended == nil else { return }
        retrying?.cancel()
        retrying = after(wait) { me in
            me.retrying = nil
            await me.open()
        }
    }

    // MARK: Saying

    private func send(_ to: Link?, _ message: [String: JSONValue]) {
        guard let to, to === link else { return }
        to.ws?.send(JSONValue.object(message).serialized())
    }

    /// Seals and sends in order; dropped when the connection it was meant for is gone.
    private func seal(_ kind: LiveCipher.Kind, _ plain: Data, _ message: [String: JSONValue]) {
        let (before, to, room, cipher) = (outgoing, link, epoch, cipher)
        outgoing = Task { [weak self] in
            await before?.value
            // Larger frames are sealed off the main thread.
            let data = plain.count < Self.small ? try? cipher.seal(kind, epoch: room, plain)
                : await Task.detached { try? cipher.seal(kind, epoch: room, plain) }.value
            guard let data else { return }
            var whole = message
            whole["data"] = .string(data)
            self?.send(to, whole)
        }
    }

    private func framed(_ update: Data) -> Data { lineage! + update }

    private func unsealed(_ kind: LiveCipher.Kind, _ data: String) async -> Data? {
        let (room, cipher) = (epoch, cipher)
        if data.utf8.count < Self.small { return cipher.open(kind, epoch: room, data) }
        return await Task.detached { cipher.open(kind, epoch: room, data) }.value
    }

    // MARK: Hearing

    private func hear(_ from: Link, _ raw: String) async {
        heardAt = Self.now()
        guard let f = try? JSONValue.parse(raw) else { return }
        switch f.str("t") {
        case "welcome":
            if f.str("epoch") != epoch || !f.flag("resumed") { roomLineage = nil; seq = 0 }
            epoch = f.str("epoch") ?? ""
            me = f.str("me") ?? ""
            editor = f.str("role") == SharedEdits.editor
            if let n = f.long("revision"), n > 0 { revision = n }
            replay = []
            meet(f)
            on(.role)
        case "peers": meet(f)
        case "update":
            seq = max(seq, f.long("seq") ?? 0)
            // One frame that can't be read is one person's broken app: the room goes on.
            guard let plain = await unsealed(.doc, f.str("data") ?? ""), plain.count > Self.lineageBytes, link === from else { return }
            if replay != nil { replay!.append(plain) } else { take([plain]) }
        case "ready": ready(f.long("seq") ?? 0)
        case "cursor":
            guard let who = f.str("from"), let plain = await unsealed(.cursor, f.str("data") ?? ""), link === from, let v = try? JSONValue.parse(plain),
                  let a = v.str("a").flatMap({ try? SyncCrypto.fromBase64url($0) }), let h = v.str("h").flatMap({ try? SyncCrypto.fromBase64url($0) }) else { return }
            places[who] = (a, h, Self.now())
            on(.people)
        case "ack":
            sent.removeAll { $0.id == f.long("id") }
            seq = max(seq, f.long("seq") ?? 0)
            if seeding {
                seeding = false
                roomLineage = lineage
                nowLive()
            }
            agree()
            flushSoon()
        case "refused":
            sent.removeAll { $0.id == f.long("id") }
            switch f.str("error") {
            case "seeded":
                // Someone else's text got in first. Same history: the room only needs what it lacks.
                seeding = false
                if let doc, let lineage, lineage == roomLineage { outbox.append(doc.update()); flushSoon() }
                nowLive()
            case "too-large", "full": end(.tooLarge)
            default: break
            }
        case "role":
            editor = f.str("role") == SharedEdits.editor
            on(.role)
            if !editor, ended == nil, unsent {
                // Words the room will never take: the listener above has seen them, and the text goes back to the room's.
                disconnect()
                drop()
                lineage = nil
                epoch = ""
                Task { await open() }
            }
        case "compact":
            guard let doc, lineage != nil, editor else { return }
            let id = nextID
            nextID += 1
            seal(.doc, framed(doc.update()), ["t": "snapshot", "id": .int(id), "upto": .int(seq)])
        case "saved":
            if let n = f.long("revision"), n > 0 { revision = n }
            on(.saved(live: f.flag("live")))
        case "ping": send(from, ["t": "pong"])
        default: break
        }
    }

    private func meet(_ f: JSONValue) {
        keeper = f.str("keeper") ?? ""
        peers = (f["peers"]?.array ?? []).compactMap { p in
            p.str("id").map { LivePeer(id: $0, person: p.str("person") ?? "", name: p.str("name") ?? "", editor: p.str("role") == SharedEdits.editor) }
        }
        places = places.filter { place in peers.contains { $0.id == place.key && $0.editor } }
        on(.people)
    }

    private func ready(_ at: Int64) {
        let frames = replay ?? []
        replay = nil
        tries = 0
        if at == 0 { return editor ? seed() : set(.waiting) }
        let whole = roomLineage == nil
        take(frames)
        if whole, let doc, let lineage, lineage == roomLineage {
            // The whole log came. If it lacks something this iPhone has, send all of it once.
            let room = LiveText()
            for f in frames where f.prefix(Self.lineageBytes) == lineage { try? room.apply(f.dropFirst(Self.lineageBytes)) }
            let lacking = doc.update(known: room.state)
            let before = room.text
            try? room.apply(lacking)
            if editor, !outbox.isEmpty || typedFrom != nil || !TextMerge.same(room.text, before) {
                drop()
                outbox = [lacking]
            }
        }
        if !editor { drop() }
        nowLive()
    }

    private func drop() {
        outbox = []
        typedFrom = nil
        typedOut = LiveText.Ranges()
    }

    private func nowLive() {
        guard doc != nil else { return set(.waiting) }
        set(.live)
        flush()
        agree()
        point()
    }

    private func seed() {
        if doc == nil {
            let first = LiveText()
            first.edit(at: 0, insert: loose)
            use(first, Data((0..<Self.lineageBytes).map { _ in UInt8.random(in: 0 ... .max) }))
        }
        seeding = true
        drop()
        let id = nextID
        nextID += 1
        let state = doc!.update()
        sent.append((id, state))
        seal(.doc, framed(state), ["t": "seed", "id": .int(id)])
    }

    /// Frames from the room, in order.
    private func take(_ frames: [Data]) {
        guard let first = frames.first else { return }
        let room = roomLineage ?? Data(first.prefix(Self.lineageBytes))
        roomLineage = room
        // One that isn't an update is one person's broken app.
        func put(into doc: LiveText) { for f in frames where f.prefix(Self.lineageBytes) == room { try? doc.apply(f.dropFirst(Self.lineageBytes)) } }
        let before = text
        if let doc, lineage == room {
            put(into: doc)
            agree()
            if !TextMerge.same(text, before) { on(.text(mine: false)) }
            return
        }
        // Another history: the room's text is the text now, and what was typed here goes in on top.
        let next = LiveText()
        put(into: next)
        let theirs = next.text
        drop()
        sent = []
        use(next, room)
        let merged = editor && !TextMerge.same(before, agreed) ? TextMerge.merge(base: agreed, mine: before, theirs: theirs) : TextMerge.Merged(text: theirs, conflict: false)
        agreed = theirs
        if merged.conflict { on(.conflict) }
        if !TextMerge.same(merged.text, theirs) { edit(merged.text) }
        if status == .waiting { nowLive() }
        on(.text(mine: false))
    }

    private func agree() { if !unsent { agreed = text } }

    private func use(_ next: LiveText, _ from: Data) {
        doc = next
        lineage = from
        places = [:]
        done = []
        undone = []
    }

    private func flushSoon() {
        guard !outbox.isEmpty || typedFrom != nil, flushing == nil else { return }
        flushing = after(batch) { me in
            me.flushing = nil
            me.flush()
        }
    }

    private func flush() {
        guard let doc, let lineage, lineage == roomLineage, !outbox.isEmpty || typedFrom != nil, !seeding, replay == nil, editor, link != nil else { return }
        let out = outbox + (typedFrom.map { [doc.update(from: $0, deleted: typedOut)] } ?? [])
        drop()
        for update in out {
            let id = nextID
            nextID += 1
            sent.append((id, update))
            seal(.doc, framed(update), ["t": "update", "id": .int(id)])
        }
    }

    private func point() {
        guard let selection, let doc, status == .live, editor else { return }
        func at(_ i: Int) -> JSONValue { .string(SyncCrypto.base64url(doc.place(at: min(i, doc.length)))) }
        seal(.cursor, Data(JSONValue.object(["a": at(selection.anchor), "h": at(selection.head)]).serialized().utf8), ["t": "cursor"])
    }

    // MARK: Constants

    private static let lineageBytes = 16
    private static let silent: TimeInterval = 60
    private static let cursorGap: TimeInterval = 0.06
    private static let stepGap: TimeInterval = 0.5
    private static let small = 64_000
    private static let ends: [Int: LiveEnd] = [4404: .off, 4410: .gone, 4403: .denied, 4400: .error, 404: .off, 410: .gone, 403: .denied, 401: .signIn]

    /// What changed between two texts, in UTF-16 units, never splitting a surrogate pair.
    nonisolated static func changed(_ before: String, _ after: String) -> (at: Int, remove: Int, insert: String)? {
        let b = Array(before.utf16)
        let a = Array(after.utf16)
        if a == b { return nil }
        var head = 0
        while head < b.count, head < a.count, b[head] == a[head] { head += 1 }
        var tail = 0
        while tail < b.count - head, tail < a.count - head, b[b.count - 1 - tail] == a[a.count - 1 - tail] { tail += 1 }
        func high(_ s: [UInt16], _ i: Int) -> Bool { i >= 0 && UTF16.isLeadSurrogate(s[i]) }
        if head > 0, high(b, head - 1) { head -= 1 }
        if tail > 0, high(b, b.count - tail - 1) || high(a, a.count - tail - 1) { tail -= 1 }
        return (head, b.count - tail - head, String(decoding: a[head..<(a.count - tail)], as: UTF16.self))
    }
}
