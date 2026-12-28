import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import NekkoProtocol
import Observation

/// What looking at a copy found, or what sending an edit came to (the desktop's `CopyCheck`).
public enum CopyCheck: Equatable, Sendable {
    case current
    /// An edit here is on its way.
    case sending
    /// What was changed here is the newest version now.
    case saved
    /// Both changed the same lines: whoever is here picks which stays. Nothing was sent.
    case conflict
    /// Can edit was taken away while changes here were unsent; they stay on this iPhone.
    case refused
    case updated
    case gone
    case unchecked(SharedProblem)
}

/// Which version stays when both changed the same lines.
public enum KeepVersion: Sendable { case mine, theirs }

/// Changing a file someone shared, with Can edit (#5733): the desktop's `sharedEdit.ts`, rule for rule, as Android has
/// it. What is typed is kept in the copy on this iPhone first, then sealed here and sent as the share's next version. If
/// someone saved in between, the two are merged by line; when both changed the same lines nothing is sent until a
/// version is picked. The copy says which version it came from (`revision`) and what Nekko Cloud has (`sent`), so an
/// edit made offline or cut short goes out later.
@MainActor
@Observable
public final class SharedEdits {
    nonisolated public static let editor = "editor"
    nonisolated public static let viewer = "viewer"
    /// A pause in typing before an edit is kept on the iPhone, and before it is sent.
    nonisolated static let keepAfter = Duration.milliseconds(700)
    nonisolated static let sendAfter = Duration.seconds(10)
    /// A file you may edit is looked at this often while it is open, for what others saved.
    nonisolated public static let lookEvery = Duration.seconds(30)
    nonisolated public static let checkEvery = Duration.seconds(60)
    /// Longer text than this scrolls and types too slowly in one field on a phone.
    public static let maxEdit = 100_000

    /// A copy changed because someone else's edit arrived: `read` was here, `written` is now.
    public struct Arrival: Equatable, Sendable {
        public let copy: SharedCopy
        public let read: String
        public let written: String
        /// From someone else, rather than put back or taken out here.
        public var theirs = true
        /// Counts up, so the same edit twice is two arrivals.
        public var number = 0
    }

    let cloud: CloudSync
    public let copies: SharedWithYou
    /// What is known about each copy, by share id.
    public private(set) var results: [String: CopyCheck] = [:]
    /// The newest edit that arrived, for the page to say so.
    public private(set) var arrival: Arrival?
    /// The open editor. It takes arrivals in under what is being typed.
    @ObservationIgnored weak var open: SharedEditing?
    /// Reaches the live room of a shared file (#5721); without it nothing is edited together.
    @ObservationIgnored public var live: (any WsTransport)?
    @ObservationIgnored var liveTimes = LiveFile.Times()
    /// The last sync asked for: each waits for the one before, so two never send the same change.
    @ObservationIgnored private var last: Task<CopyCheck, Never>?
    @ObservationIgnored private var timers: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var checkedAt: [String: ContinuousClock.Instant] = [:]
    /// Files being edited together right now: their room saves for everyone, so nothing is sent from here meanwhile.
    @ObservationIgnored private var held: Set<String> = []

    public init(cloud: CloudSync, copies: SharedWithYou) {
        self.cloud = cloud
        self.copies = copies
        cloud.sharedEdits = self
    }

    // MARK: Who may edit what

    /// Text you were given Can edit on. A design changes by a new version beside it, so it stays view-only.
    public static func canEdit(_ c: SharedCopy) -> Bool { c.role == editor && editable(c.name, kind: c.kind) }

    /// Whether people a file is shared with can change it: text, never a picture (replaced whole) or a design.
    public static func editable(_ name: String, kind: String) -> Bool {
        ShareableFile.isText(name) && kind != LibraryKind.design.rawValue && !isDesignName(name)
    }

    /// A page whose own name says it is a design (the desktop's `DESIGN_NAME`, artifactsIndex.ts).
    static func isDesignName(_ name: String) -> Bool {
        guard ShareableFile.type(name) == "text/html", let dot = name.lastIndex(of: ".") else { return false }
        return name[..<dot].range(of: #"(?:^|[-_. ])(?:designs?|mock-?ups?|mocks?|prototypes?|wireframes?|concepts?|canvas(?:es)?|artboards?)(?=[-_. ]|$)"#,
                                  options: [.regularExpression, .caseInsensitive]) != nil
    }

    nonisolated static func digest(_ bytes: Data) -> String { SyncCrypto.base64url(Data(SHA256.hash(data: bytes))) }

    public func isUnsent(_ id: String) -> Bool { copies.read(id).map(Self.isUnsent) ?? false }
    private static func isUnsent(_ k: KeptCopy) -> Bool { !k.copy.sent.isEmpty && digest(k.bytes) != k.copy.sent }

    /// Whether an edit made here is waiting on something the last look found.
    public func isHeld(_ id: String) -> Bool {
        switch results[id] {
        case .conflict, .refused, .gone, .unchecked: return isUnsent(id)
        default: return false
        }
    }

    /// What a link opens instead of fetching: this iPhone's own shared file, or a copy with an edit not sent yet.
    public func here(_ link: SharedLink) -> LibraryEntry? {
        if let own = cloud.libraryEntries.first(where: { cloud.shareRecords[$0.id]?.id == link.id }) { return own }
        guard isUnsent(link.id), let copy = copies.copies.first(where: { $0.id == link.id }) else { return nil }
        return copy.entry
    }

    // MARK: Keeping and sending

    func note(_ id: String, _ result: CopyCheck) {
        checkedAt[id] = .now
        if results[id] != result { results[id] = result }
    }

    /// Holds (or lets go of) a file's ordinary sending while it is edited together (#5721).
    func hold(_ id: String, _ on: Bool) {
        if on {
            held.insert(id)
            timers.removeValue(forKey: id)?.cancel()
        } else { held.remove(id) }
    }

    /// The copy was fetched just now, so opening it need not look again.
    public func fetched(_ id: String) { note(id, .current) }

    /// Keeps what was typed on this iPhone. `sync` or `sendSoon` sends it.
    @discardableResult
    func keep(_ id: String, _ text: String) -> Bool {
        copies.change(id) { k in
            let bytes = Data(TextMerge.endingsLike(text, k.text).utf8)
            return bytes == k.bytes ? nil : k.with(bytes, at: copies.stamp)
        }
    }

    /// What a copy holds now.
    public func text(_ id: String) -> String? { copies.read(id)?.text }

    /// Puts `text` in the copy as an edit made here, showing it in an open file, and sends it.
    public func replace(_ id: String, _ text: String) {
        guard let before = copies.read(id), keep(id, text), let now = copies.read(id) else { return }
        arrived(before.copy, before.text, now.text, theirs: false)
        sendSoon(id, after: .zero)
    }

    /// Takes an arrival back out, keeping whatever changed elsewhere in the file since.
    public func undo(_ a: Arrival) {
        guard let now = copies.read(a.copy.id)?.text else { return }
        replace(a.copy.id, TextMerge.merge(base: TextMerge.lf(a.written), mine: TextMerge.lf(a.read), theirs: TextMerge.lf(now)).text)
    }

    private func arrived(_ copy: SharedCopy, _ read: String, _ written: String, theirs: Bool = true) {
        let a = Arrival(copy: copy, read: read, written: written, theirs: theirs, number: (arrival?.number ?? 0) + 1)
        arrival = a
        if open?.id == copy.id { open?.take(a) }
    }

    /// Sends once typing has paused for `wait`: each version sent is kept for 30 days, so not one per pause.
    public func sendSoon(_ id: String, after wait: Duration) {
        if held.contains(id) { return }
        timers[id]?.cancel()
        // What has to be settled stays on screen while more is typed.
        if results[id] != .conflict, results[id] != .refused { results[id] = .sending }
        timers[id] = Task { [weak self] in
            do { try await Task.sleep(for: wait) } catch { return }
            guard !Task.isCancelled, let self else { return }
            timers[id] = nil
            await sync(id)
        }
    }

    /// Sends every edit an earlier run could not: made offline, or cut short.
    public func sendUnsent() async {
        for c in copies.copies where Self.canEdit(c) && timers[c.id] == nil && !held.contains(c.id) && results[c.id] != .conflict && isUnsent(c.id) { await sync(c.id) }
    }

    /// Looks for a newer version, at most once in `every`, so moving between files stays quiet.
    public func look(_ id: String, every: Duration = checkEvery) async {
        if timers[id] != nil || held.contains(id) { return }
        if let at = checkedAt[id], at.duration(to: .now) < every { return }
        await sync(id)
    }

    /// Sends an unsent edit, or looks for a newer version when there is none. `choose` settles a conflict.
    @discardableResult
    public func sync(_ id: String, choose: KeepVersion? = nil) async -> CopyCheck {
        let before = last
        let task = Task { () -> CopyCheck in
            _ = await before?.value
            do { return try await run(id, choose, tries: 3) } catch { return .unchecked(SharedProblem.of(error).0) }
        }
        last = task
        let result = await task.value
        // Typed again meanwhile: that send is still to come.
        if timers[id] != nil, result != .conflict, result != .refused { return result }
        note(id, result)
        return result
    }

    // MARK: Over the wire

    static func seal(_ file: SharedFile, key: String) async throws -> String {
        let raw = try SyncCrypto.fromBase64url(key)
        return try await Task.detached { try SharedSeal.seal(file, key: raw) }.value
    }

    static func unseal(_ blob: String, key: String) async -> SharedFile? {
        await Task.detached { try? SharedSeal.open(blob: blob, key: key) }.value
    }

    static func merge(base: String, mine: String, theirs: String) async -> TextMerge.Merged {
        await Task.detached { TextMerge.merge(base: base, mine: mine, theirs: theirs) }.value
    }

    private func send(_ kept: KeptCopy, _ bytes: Data, revision: Int64) async throws -> CopyCheck {
        let c = kept.copy
        let blob = try await Self.seal(SharedFile(name: c.name, type: ShareableFile.type(c.name) ?? c.type, bytes: bytes), key: c.key)
        let made = try await cloud.shareCall("PUT", "/v1/shares/\(c.id)", .object(["blob": .string(blob), "revision": .int(revision)]))
        copies.change(c.id) { k in
            var next = k
            next.copy.revision = made.long("revision") ?? revision + 1
            next.copy.sent = Self.digest(bytes)
            return next
        }
        return .saved
    }

    /// The newest version, unlocked.
    func newest(_ id: String, key: String) async throws -> (revision: Int64, text: String) {
        let b = try await cloud.fetchShare(id)
        guard let file = await Self.unseal(b.blob, key: key) else { throw CloudError(code: "damaged", message: "damaged") }
        return (b.revision, String(decoding: file.bytes, as: UTF8.self))
    }

    /// Stores `text` on top of `revision` for everyone in the live room `epoch`; the copy then says it is what Nekko Cloud has.
    func store(_ id: String, _ text: String, revision: Int64, epoch: String) async throws -> Int64 {
        guard let kept = copies.read(id) else { throw CloudError(code: "gone", message: "gone") }
        let c = kept.copy
        let bytes = Data(TextMerge.endingsLike(text, kept.text).utf8)
        let blob = try await Self.seal(SharedFile(name: c.name, type: ShareableFile.type(c.name) ?? c.type, bytes: bytes), key: c.key)
        let made = try await cloud.shareCall("PUT", "/v1/shares/\(id)", .object(["blob": .string(blob), "revision": .int(revision), "live": .string(epoch)]))
        let now = made.long("revision") ?? revision + 1
        stored(id, revision: now, bytes)
        return now
    }

    /// Remembers that Nekko Cloud holds `bytes` as `revision`.
    func stored(_ id: String, revision: Int64, _ bytes: Data) {
        copies.change(id) { k in
            var next = k
            next.copy.revision = revision
            next.copy.sent = Self.digest(bytes)
            return next
        }
    }

    /// The version `revision` of a share, unlocked, or nil when it is not kept any more.
    func version(_ id: String, key: String, revision: Int64) async throws -> SharedFile? {
        do {
            guard let blob = try await cloud.shareCall("GET", "/v1/shares/\(id)/versions/\(revision)").str("blob") else { return nil }
            return await Self.unseal(blob, key: key)
        } catch let e as CloudError where e.status == 404 { return nil }
    }

    private func setRole(_ id: String, _ role: String) {
        copies.change(id) { k in
            var next = k
            next.copy.role = role
            return next
        }
    }

    private func run(_ id: String, _ choose: KeepVersion?, tries: Int) async throws -> CopyCheck {
        guard let kept = copies.read(id) else { return .gone }
        guard Self.isUnsent(kept) else { return try await refresh(kept, tries: tries) }
        guard cloud.signedIn else { return .unchecked(.signIn) }
        let copy = kept.copy
        let mine = kept.text
        if choose == nil, copy.role == Self.editor {
            do { return try await send(kept, kept.bytes, revision: copy.revision) }
            // Only a newer version or a changed role is worth a second look; the rest waits for the next try.
            catch let e as CloudError where ["conflict", "not-found", "no-longer-shared"].contains(e.code) {}
        }
        do {
            let newest = try await cloud.fetchShare(id)
            if newest.role != Self.editor, choose != .theirs {
                setRole(id, Self.viewer)
                return .refused
            }
            guard let theirs = await Self.unseal(newest.blob, key: copy.key) else { return .unchecked(.damaged) }
            let theirText = String(decoding: theirs.bytes, as: UTF8.self)
            let other = TextMerge.endingsLike(theirText, mine)
            if choose == nil, newest.revision == copy.revision {
                if copy.role == Self.editor { return .unchecked(.unavailable) }
                // Can edit was given back.
                setRole(id, Self.editor)
                return try await send(kept, kept.bytes, revision: copy.revision)
            }
            var text = theirText
            if choose != .theirs {
                // An editor's own version goes on top whole; the owner keeps what the others changed elsewhere in the file.
                var merged = TextMerge.Merged(text: mine, conflict: true)
                if choose != .mine || copy.own != nil {
                    if let base = try await version(id, key: copy.key, revision: copy.revision) {
                        merged = await Self.merge(base: TextMerge.endingsLike(String(decoding: base.bytes, as: UTF8.self), mine), mine: mine, theirs: other)
                    } else {
                        merged.conflict = !TextMerge.same(other, mine)
                    }
                }
                if merged.conflict, choose == nil { return .conflict }
                text = merged.text
            }
            let bytes = Data(text.utf8)
            let has = Self.digest(theirs.bytes)
            let took = copies.change(id) { k in
                guard k.bytes == kept.bytes else { return nil }
                var next = k.with(bytes, at: copies.stamp)
                next.copy.revision = newest.revision
                next.copy.role = newest.role
                next.copy.sent = has
                return next
            }
            // Typed since: start over from what is there now.
            guard took else { return tries > 0 ? try await run(id, choose, tries: tries - 1) : .unchecked(.unavailable) }
            if !TextMerge.same(text, mine) { arrived(copy, mine, text) }
            if choose == .theirs { return .current }
            if Self.digest(bytes) == has { return .saved }
            guard let now = copies.read(id) else { return .gone }
            return try await send(now, bytes, revision: newest.revision)
        } catch let e as CloudError {
            // Someone saved again while this merged: the next try merges with that.
            if e.code == "conflict", tries > 0 { return try await run(id, choose, tries: tries - 1) }
            return Self.found(e)
        }
    }

    private static func found(_ e: Error) -> CopyCheck {
        let problem = SharedProblem.of(e).0
        return problem == .gone ? .gone : .unchecked(problem)
    }

    /// Fetches the share again and keeps the newer version, or the changed role, when there is one.
    private func refresh(_ kept: KeptCopy, tries: Int) async throws -> CopyCheck {
        let copy = kept.copy
        // An editor may ask which version is newest without fetching the file; anything unexpected takes the full look.
        if Self.canEdit(copy), cloud.signedIn,
           let v = try? await cloud.shareCall("GET", "/v1/shares/\(copy.id)/versions"), v["current"]?.long("revision") == copy.revision { return .current }
        let newest: SharedFetch
        do { newest = try await cloud.fetchShare(copy.id) } catch { return Self.found(error) }
        let role = newest.role == Self.editor ? Self.editor : Self.viewer
        if newest.revision <= copy.revision, role == (copy.role.isEmpty ? Self.viewer : copy.role), !copy.sent.isEmpty { return .current }
        guard let file = await Self.unseal(newest.blob, key: copy.key), file.bytes.count <= SharedWithYou.maxBytes else { return .unchecked(.damaged) }
        let changed = file.bytes != kept.bytes
        let took = copies.change(copy.id) { k in
            guard k.bytes == kept.bytes else { return nil }
            var next = changed ? k.with(file.bytes, at: copies.stamp) : k
            // This iPhone's own keeps the name its Library file has.
            if copy.own == nil {
                next.copy.name = LibraryRecord.safeName(file.name)
                next.copy.type = String(file.type.prefix(200))
                next.copy.kind = SharedCopy.kind(name: next.copy.name, type: file.type).rawValue
            }
            next.copy.revision = newest.revision
            next.copy.role = role
            next.copy.sent = Self.digest(file.bytes)
            return next
        }
        guard took else { return tries > 0 ? try await run(copy.id, nil, tries: tries - 1) : .unchecked(.unavailable) }
        if changed, ShareableFile.isText(copy.name) { arrived(copy, kept.text, String(decoding: file.bytes, as: UTF8.self)) }
        return newest.revision > copy.revision ? .updated : .current
    }
}

/// The text of a shared file while someone with Can edit changes it. A pause keeps it on this iPhone, ten quiet seconds
/// (or Done, or leaving) send it. What someone else saved meanwhile goes in under the caret, but never in the middle of
/// a word the keyboard is still composing.
@MainActor
@Observable
public final class SharedEditing {
    public let id: String
    public private(set) var text: String
    /// Where the caret (or selection) is, in UTF-16 units.
    public private(set) var selection = NSRange(location: 0, length: 0)
    private let edits: SharedEdits
    /// What the copy held when this text was last in step with it.
    @ObservationIgnored private var from: String
    @ObservationIgnored private var waiting: [SharedEdits.Arrival] = []
    @ObservationIgnored private var composing = false
    @ObservationIgnored private var pause: Task<Void, Never>?

    /// Nil when the copy is gone.
    public init?(id: String, edits: SharedEdits, selection: NSRange = NSRange(location: 0, length: 0)) {
        guard let kept = edits.copies.read(id) else { return nil }
        self.id = id
        self.edits = edits
        text = TextMerge.lf(kept.text)
        from = TextMerge.lf(kept.text)
        self.selection = selection
        edits.open = self
    }

    /// What the text view holds now. `composing` while the keyboard has a word it has not settled on.
    public func typed(_ next: String, selection: NSRange, composing: Bool) {
        let changed = !TextMerge.same(next, text)
        if changed { text = next }
        self.selection = selection
        self.composing = composing
        if !composing { takeIn() }
        guard changed else { return }
        pause?.cancel()
        pause = Task { [weak self] in
            do { try await Task.sleep(for: SharedEdits.keepAfter) } catch { return }
            guard !Task.isCancelled, let self else { return }
            keep()
            edits.sendSoon(id, after: SharedEdits.sendAfter)
        }
    }

    func take(_ a: SharedEdits.Arrival) {
        waiting.append(a)
        if !composing { takeIn() }
    }

    private func takeIn() {
        while !waiting.isEmpty {
            let a = waiting.removeFirst()
            let was = text
            let read = TextMerge.lf(a.read)
            let now = TextMerge.lf(a.written)
            let merged = TextMerge.same(was, read) ? now : TextMerge.merge(base: read, mine: was, theirs: now).text
            from = now
            guard !TextMerge.same(merged, was) else { continue }
            let start = TextMerge.follow(was, merged, at: selection.location)
            let end = TextMerge.follow(was, merged, at: selection.location + selection.length)
            text = merged
            selection = NSRange(location: start, length: max(0, end - start))
        }
    }

    private func keep() {
        takeIn()
        let typed = text
        let from = self.from
        let stamp = edits.copies.stamp
        edits.copies.change(id) { k in
            // Someone's edit that hasn't reached this text yet stays beside it.
            let here = TextMerge.lf(k.text)
            let held = TextMerge.same(here, from) ? typed : TextMerge.merge(base: from, mine: typed, theirs: here).text
            let bytes = Data(TextMerge.endingsLike(held, k.text).utf8)
            return bytes == k.bytes ? nil : k.with(bytes, at: stamp)
        }
        if let now = edits.copies.read(id), TextMerge.same(TextMerge.lf(now.text), typed) { self.from = typed }
    }

    /// Leaving the app: what is typed is kept and sent now.
    public func flush() {
        pause?.cancel()
        keep()
        if edits.isUnsent(id) { edits.sendSoon(id, after: .zero) }
    }

    /// The file goes live (#5721): lets go of it, answering what the copy held when the text here was last in step with it.
    func handOver() -> String {
        pause?.cancel()
        if edits.open === self { edits.open = nil }
        return from
    }

    /// Done, or leaving the page: keeps and sends, then lets go of the file.
    public func close() {
        composing = false
        flush()
        if edits.open === self { edits.open = nil }
    }
}
