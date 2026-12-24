import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import NekkoProtocol
import Observation

/// Opening a Nekko Cloud share link on the iPhone (#4729), as the desktop does (#4720, `sharedLinkOpen.ts`).
///
/// The share page (nekkoagent.com/s/<id>#k=<key>) hands over `nekko-agent://library/shared?id=<id>&k=<key>`.
/// The phone fetches the sealed bytes from Nekko Cloud (as the signed-in account, or with no account when signed
/// out), unlocks them here with the key from the link, keeps one copy per share in app-private storage, and
/// Library opens it and lists it as Shared with you: to read, or to change with Can edit (`SharedEdits`, #5733). Nekko Cloud never sees the key or the contents.

/// The share a link names. Anything but a 22-character id and a 43-character key is refused, as the page and the
/// desktop refuse it.
public struct SharedLink: Equatable, Hashable, Sendable {
    public let id: String
    public let key: String
    /// The page's single-use ticket (`&ticket=`), when the file was already opened in the browser.
    public let ticket: String?

    public init?(id: String, key: String, ticket: String? = nil) {
        guard Self.isToken(id, length: 22), Self.isToken(key, length: 43) else { return nil }
        self.id = id
        self.key = key
        self.ticket = ticket.flatMap { Self.isToken($0, length: 43) ? $0 : nil }
    }

    /// `nekko-agent://library/shared?id=<id>&k=<key>` (and maybe `&ticket=`), or nil.
    public static func parse(_ url: URL) -> SharedLink? {
        guard url.scheme == "nekko-agent", url.host == "library",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var path = parts.path
        while path.hasSuffix("/") { path.removeLast() }
        guard path == "/shared" else { return nil }
        let items = parts.queryItems ?? []
        guard let id = items.first(where: { $0.name == "id" })?.value, let key = items.first(where: { $0.name == "k" })?.value
        else { return nil }
        return SharedLink(id: id, key: key, ticket: items.first { $0.name == "ticket" }?.value)
    }

    /// The share's page on the web, with the key in the fragment no browser sends anywhere.
    public var web: URL { URL(string: "https://nekkoagent.com/s/\(id)#k=\(key)")! }

    static func isToken(_ s: String, length: Int) -> Bool {
        s.utf8.count == length && s.utf8.allSatisfy { b in
            (0x41...0x5a).contains(b) || (0x61...0x7a).contains(b) || (0x30...0x39).contains(b) || b == 0x2d || b == 0x5f
        }
    }
}

/// A shared file once unlocked.
public struct SharedFile: Equatable, Sendable {
    public let name: String
    public let type: String
    public let bytes: Data

    public init(name: String, type: String, bytes: Data) {
        self.name = name
        self.type = type
        self.bytes = bytes
    }
}

/// Share format v1 (#4485, decision 0100), pinned by `scripts/fixtures/share-v1-vector.json` for every app:
///
///     0x01 | nonce (12) | AES-256-GCM(plaintext) with its 16-byte tag
///     plaintext: header length (4, big-endian) | header JSON {"n": name, "t": type} | file bytes
public enum SharedSeal {
    public enum Failure: Error, Equatable { case malformed, version, unlock, header }

    static let version: UInt8 = 1
    static let nonce = 12
    static let tag = 16

    /// Opens a sealed share with the key from its link. Throws on a wrong key, a changed byte or another version.
    public static func open(blob: String, key: String) throws -> SharedFile {
        let raw: Data
        let keyBytes: Data
        do {
            raw = try SyncCrypto.fromBase64url(blob)
            keyBytes = try SyncCrypto.fromBase64url(key)
        } catch { throw Failure.malformed }
        let bytes = [UInt8](raw)
        guard keyBytes.count == 32 else { throw Failure.malformed }
        guard bytes.count >= 1 + nonce + tag, bytes[0] == version else { throw Failure.version }
        let plain: Data
        do {
            let box = try AES.GCM.SealedBox(combined: Data(bytes[1...]))
            plain = try AES.GCM.open(box, using: SymmetricKey(data: keyBytes))
        } catch { throw Failure.unlock }
        let p = [UInt8](plain)
        guard p.count >= 4 else { throw Failure.header }
        let length = Int(p[0]) << 24 | Int(p[1]) << 16 | Int(p[2]) << 8 | Int(p[3])
        guard length <= p.count - 4, let header = try? JSONValue.parse(Data(p[4..<(4 + length)])),
              let name = header.str("n"), let type = header.str("t") else { throw Failure.header }
        return SharedFile(name: name, type: type, bytes: Data(p[(4 + length)...]))
    }

    /// Seals `file` the way the desktop does. A new share gets a new key; a new version of one keeps its key. The
    /// nonce is fresh every time (only the pinned vector's test gives one).
    public static func seal(_ file: SharedFile, key: Data, nonce: Data = E2E.randomBytes(12)) throws -> String {
        let header = Data(JSONValue.object(["n": .string(file.name), "t": .string(file.type)]).serialized().utf8)
        var plain = Data()
        let n = UInt32(header.count)
        plain.append(contentsOf: [UInt8(n >> 24 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 8 & 0xff), UInt8(n & 0xff)])
        plain.append(header)
        plain.append(file.bytes)
        let box = try AES.GCM.seal(plain, using: SymmetricKey(data: key), nonce: AES.GCM.Nonce(data: nonce))
        guard let combined = box.combined else { throw Failure.malformed }
        return SyncCrypto.base64url(Data([version]) + combined)
    }
}

/// What Nekko Cloud answers for `GET /v1/s/<id>`.
public struct SharedFetch: Equatable, Sendable {
    public var blob: String
    public var revision: Int64
    /// What whoever asked may do: `viewer` or `editor`.
    public var role: String
    public init(blob: String, revision: Int64, role: String = SharedEdits.viewer) {
        self.blob = blob
        self.revision = revision
        self.role = role
    }
}

/// The loader's steps, in order.
public enum SharedStage: String, Equatable, Sendable, CaseIterable {
    case download, unlock, open
}

/// Why a shared file did not open, in the loader's words (the desktop's `SharedProblem`, less its own-share and
/// Local Web UI cases, which a phone never has).
public enum SharedProblem: String, Equatable, Sendable {
    /// A share for certain people, and no account (or not one it admits by sign-in): Nekko Cloud answered `sign-in`.
    case signIn = "sign-in"
    /// Signed in as an account the share does not admit: `no-access`.
    case denied
    /// `not-found` or `no-longer-shared`.
    case gone
    /// The key does not open the bytes: a changed byte, the wrong key or another version.
    case damaged
    /// Nekko Cloud could not be reached or answered something else; its own words go in `detail`.
    case unavailable

    /// What Nekko Cloud's answer means for the person opening the link.
    public static func of(_ error: Error) -> (SharedProblem, String?) {
        if let e = error as? CloudError {
            switch e.code {
            case "sign-in": return (.signIn, nil)
            case "no-access": return (.denied, nil)
            case "not-found", "no-longer-shared": return (.gone, nil)
            default: return (.unavailable, e.message)
            }
        }
        return (.unavailable, nil)
    }

    /// The card offers View on the web where the web can still help.
    public var offersWeb: Bool { self == .signIn || self == .denied || self == .unavailable }
}

/// A shared file kept on this iPhone: one per share, the newest replacing the last.
public struct SharedCopy: Equatable, Sendable {
    public var id: String
    /// The link's key, so View on the web can open the same share again. It opens only this share, whose unlocked
    /// bytes already sit beside it (the desktop keeps it the same way, in `.share.json`).
    public var key: String
    public var name: String
    public var type: String
    public var kind: String
    public var revision: Int64
    /// Milliseconds since 1970, when it was kept.
    public var keptAt: Double
    public var size: Int64
    /// What the account that opened it may do (#5733); empty on a copy kept before Can edit, which is read-only.
    public var role = ""
    /// Digest of the bytes Nekko Cloud has at `revision`. A copy whose bytes differ holds an edit not sent yet.
    public var sent = ""
    /// The Library entry this is the shared version of, when this iPhone shared the file; nil for a file someone shared with you.
    public var own: String?

    /// The id a Library row for it has: never a synced record's (those are base64url, with no colon).
    public var entryId: String { SharedCopy.entryPrefix + id }
    public static let entryPrefix = "shared:"

    /// The row Library draws for it: the same viewer as a synced file of its kind, never a thumbnail.
    public var entry: LibraryEntry {
        LibraryEntry(id: entryId, deviceId: "", device: "", path: name, title: name, kind: kind, chat: "", modifiedAt: keptAt,
                     size: size, thumbOnly: false, hasThumb: false, fileName: name)
    }

    /// Library's kind for a shared file, from its name and type, so it files under the filter like any other.
    public static func kind(name: String, type: String) -> LibraryKind {
        let ext = name.lastIndex(of: ".").map { name[name.index(after: $0)...].lowercased() } ?? ""
        if type.hasPrefix("image/") || ["png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "tiff", "svg"].contains(ext) { return .image }
        if ["html", "htm"].contains(ext) || type == "text/html" { return .web }
        if ["mmd", "mermaid"].contains(ext) { return .diagram }
        if ["csv", "tsv", "json", "jsonl", "yaml", "yml", "xml"].contains(ext) { return .data }
        if ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "key", "pages", "numbers", "odt", "ods", "odp", "rtf"].contains(ext) { return .office }
        return .doc
    }

    func json() -> JSONValue {
        var o: [String: JSONValue] = [
            "id": .string(id), "key": .string(key), "name": .string(name), "type": .string(type), "kind": .string(kind),
            "revision": .int(revision), "keptAt": .double(keptAt), "size": .int(size),
        ]
        if !role.isEmpty { o["role"] = .string(role) }
        if !sent.isEmpty { o["sent"] = .string(sent) }
        if let own { o["own"] = .string(own) }
        return .object(o)
    }

    static func from(_ v: JSONValue) -> SharedCopy? {
        guard let id = v.str("id"), let key = v.str("key"), SharedLink(id: id, key: key) != nil, let name = v.str("name"),
              !name.isEmpty, let kind = v.str("kind"), LibraryKind(rawValue: kind) != nil else { return nil }
        return SharedCopy(id: id, key: key, name: name, type: v.str("type") ?? "", kind: kind, revision: v.long("revision") ?? 0,
                          keptAt: v.dbl("keptAt") ?? 0, size: v.long("size") ?? 0, role: v.str("role") ?? "", sent: v.str("sent") ?? "",
                          own: v.str("own"))
    }
}

extension LibraryEntry {
    /// A copy kept from a share link (#4729), not a file synced from one of the account's computers.
    public var isShared: Bool { id.hasPrefix(SharedCopy.entryPrefix) }
    /// The share it was kept from, for a shared copy.
    public var shareId: String? { isShared ? String(id.dropFirst(SharedCopy.entryPrefix.count)) : nil }
}

/// One kept copy with what is on the iPhone for it.
public struct KeptCopy: Equatable, Sendable {
    public var copy: SharedCopy
    public var bytes: Data
    /// For a copy of a file this iPhone shared: the synced file it was last brought together with.
    public var base: Data?

    public init(copy: SharedCopy, bytes: Data, base: Data? = nil) {
        self.copy = copy
        self.bytes = bytes
        self.base = base
    }

    public var text: String { String(decoding: bytes, as: UTF8.self) }

    /// The same copy holding `bytes`, changed at `now`.
    func with(_ bytes: Data, at now: Double) -> KeptCopy {
        var next = self
        next.bytes = bytes
        next.copy.size = Int64(bytes.count)
        next.copy.keptAt = now
        return next
    }
}

/// The shared files kept on this iPhone, and the one link opening now. Library lists `entries`, draws `opening` as
/// its loader card, and opens `opened` once it is set.
@MainActor
@Observable
public final class SharedWithYou {
    /// A link on its way to Library.
    public struct Opening: Equatable, Sendable {
        public var link: SharedLink
        /// The file's name once it is unlocked.
        public var name: String?
        public var stage: SharedStage
        public var problem: SharedProblem?
        /// Nekko Cloud's own words, for a problem that has none of ours.
        public var detail: String?
        /// Who a refused share is for: `people`, `org` or `link`.
        public var access: String?
    }

    /// Newest kept first: files shared with you, and the shared versions of this iPhone's own files (`own`).
    public private(set) var copies: [SharedCopy] = []
    public private(set) var opening: Opening?
    /// The copy that just opened; Library shows it full screen and clears this.
    public var opened: LibraryEntry?

    /// Each stage shows at least this long, so the card reads instead of flashing (the desktop's `STAGE_MS`).
    nonisolated public static let stageNanos: UInt64 = 300_000_000
    /// The largest file a share holds once unlocked (Nekko Cloud keeps a sealed share up to 10 MB).
    public static let maxBytes = 10_500_000

    private let files: LibraryFiles?
    private let index: OfflineFiles?
    private let pace: @Sendable () async -> Void
    /// The clock, replaced by tests.
    var now: @Sendable () -> Date = Date.init
    var stamp: Double { (now().timeIntervalSince1970 * 1000).rounded() }
    /// Only the newest link counts: a second one replaces the first.
    private var run = 0

    static let indexFolder = "shared-with-you"
    static let indexName = "index"

    /// - Parameter files: where each copy's bytes go, one folder per share id.
    /// - Parameter index: the list of copies (no bytes).
    /// - Parameter pace: waits between the card's steps; tests pass one that returns at once.
    public init(files: LibraryFiles?, index: OfflineFiles?,
                pace: @escaping @Sendable () async -> Void = { try? await Task.sleep(nanoseconds: SharedWithYou.stageNanos) }) {
        self.files = files
        self.index = index
        self.pace = pace
        copies = (index?.load(Self.indexFolder, Self.indexName)?.array ?? []).compactMap(SharedCopy.from)
            .filter { files?.url($0.id, name: $0.name) != nil }
    }

    /// The rows Library lists, newest kept first.
    public var entries: [LibraryEntry] { copies.filter { $0.own == nil }.map(\.entry) }

    /// The copy a row draws from: a file shared with you, or the shared version of one this iPhone shared.
    public func copy(_ entry: LibraryEntry) -> SharedCopy? {
        if let id = entry.shareId { return copies.first { $0.id == id } }
        return copies.first { $0.own == entry.id }
    }

    /// The kept file of a row that has a copy, or nil when its bytes are not on this iPhone.
    public func url(_ entry: LibraryEntry) -> URL? {
        copy(entry).flatMap { files?.url($0.id, name: $0.name) }
    }

    /// The share page a shared row came from.
    public func web(_ entry: LibraryEntry) -> URL? {
        guard let copy = copy(entry) else { return nil }
        return SharedLink(id: copy.id, key: copy.key)?.web
    }

    // MARK: Changing a copy (`SharedEdits`)

    /// The synced file a copy of this iPhone's own was last brought together with sits in a folder beside it.
    private static func baseFolder(_ id: String) -> String { id + "_base" }

    func read(_ id: String) -> KeptCopy? {
        guard let copy = copies.first(where: { $0.id == id }), let bytes = files?.data(id, name: copy.name) else { return nil }
        return KeptCopy(copy: copy, bytes: bytes, base: copy.own == nil ? nil : files?.data(Self.baseFolder(id), name: "base"))
    }

    /// Changes a copy from what it holds now. Nil from `step` leaves it, and answers false.
    @discardableResult
    func change(_ id: String, _ step: (KeptCopy) -> KeptCopy?) -> Bool {
        guard let was = read(id), let now = step(was) else { return false }
        return put(now, was: was)
    }

    /// The bytes first: cut short after them, a copy reads as an edit not sent yet, and nothing is lost.
    @discardableResult
    func put(_ kept: KeptCopy, was: KeptCopy? = nil) -> Bool {
        guard let files else { return false }
        let id = kept.copy.id
        if was?.bytes != kept.bytes || was?.copy.name != kept.copy.name {
            guard files.write(id, name: kept.copy.name, data: kept.bytes) else { return false }
        }
        if let base = kept.base, base != was?.base { files.write(Self.baseFolder(id), name: "base", data: base) }
        if let at = copies.firstIndex(where: { $0.id == id }) { copies[at] = kept.copy } else { copies.insert(kept.copy, at: 0) }
        copies.sort { $0.keptAt > $1.keptAt }
        save()
        return true
    }

    /// The shared version of a file this iPhone shared, once someone changed it.
    func own(_ entryId: String) -> KeptCopy? { copies.first { $0.own == entryId }.flatMap { read($0.id) } }

    func remove(id: String) {
        files?.remove(id)
        files?.remove(Self.baseFolder(id))
        copies.removeAll { $0.id == id }
        save()
    }

    /// The account's keys left this iPhone: the shared versions of its own files leave too. Files people shared with
    /// you stay, as they may hold the only copy of what someone wrote.
    func removeOwn() {
        for c in copies where c.own != nil { remove(id: c.id) }
    }

    /// Forgets one copy and its bytes. Opening the link again brings it back.
    public func remove(_ entry: LibraryEntry) {
        guard let id = entry.shareId else { return }
        remove(id: id)
    }

    /// Closes the card (a problem's Close, or leaving Library).
    public func dismiss() {
        run += 1
        opening = nil
    }

    /// Downloads, unlocks and keeps the share, stepping the card, then sets `opened`. A problem stays on the card.
    /// `here` is a row that opens instead: this iPhone's own shared file, or a copy with an edit not sent yet, which a
    /// fetch would write over.
    public func open(_ link: SharedLink, here: LibraryEntry? = nil, fetch: @MainActor (String) async throws -> SharedFetch) async {
        run += 1
        if let here {
            opening = nil
            opened = here
            return
        }
        let mine = run
        var state = Opening(link: link, name: nil, stage: .download, problem: nil, detail: nil)
        func show(_ s: Opening) { if mine == run { opening = s } }
        show(state)
        await pace()
        let fetched: SharedFetch
        do {
            fetched = try await fetch(link.id)
        } catch {
            let (problem, detail) = SharedProblem.of(error)
            state.problem = problem
            state.detail = detail
            state.access = (error as? CloudError)?.access
            show(state)
            return
        }
        guard mine == run else { return }
        state.stage = .unlock
        show(state)
        await pace()
        // AES-GCM refuses a changed byte or the wrong key, so a file that opens is the one that was shared.
        let blob = fetched.blob
        let key = link.key
        let file = await Task.detached { try? SharedSeal.open(blob: blob, key: key) }.value
        guard mine == run else { return }
        guard let file, file.bytes.count <= Self.maxBytes else {
            state.problem = .damaged
            show(state)
            return
        }
        let name = LibraryRecord.safeName(file.name)
        state.stage = .open
        state.name = name
        show(state)
        await pace()
        guard mine == run else { return }
        guard let copy = keep(link, file: file, name: name, fetched: fetched) else {
            state.problem = .unavailable
            show(state)
            return
        }
        opening = nil
        opened = copy.entry
    }

    /// Keeps the unlocked bytes, one copy per share, replacing an older one.
    private func keep(_ link: SharedLink, file: SharedFile, name: String, fetched: SharedFetch) -> SharedCopy? {
        let copy = SharedCopy(id: link.id, key: link.key, name: name, type: String(file.type.prefix(200)),
                              kind: SharedCopy.kind(name: name, type: file.type).rawValue, revision: fetched.revision,
                              keptAt: stamp, size: Int64(file.bytes.count), role: fetched.role, sent: SharedEdits.digest(file.bytes))
        files?.remove(link.id)
        return put(KeptCopy(copy: copy, bytes: file.bytes)) ? copy : nil
    }

    private func save() {
        index?.save(Self.indexFolder, Self.indexName, .array(copies.map { $0.json() }))
    }
}

extension CloudSync {
    /// `GET /v1/s/<id>`: a share's sealed bytes. Signed in, it asks as the account, so a share for certain people
    /// opens for someone it admits; signed out it sends no Authorization header, and a share anyone with the link
    /// may open still opens (#4727).
    public func fetchShare(_ id: String) async throws -> SharedFetch { try await fetchShare(id, ticket: nil) }

    /// With the page's ticket, the file it already opened; a ticket that is spent or run out falls back to asking.
    public func fetchShare(_ id: String, ticket: String?) async throws -> SharedFetch {
        var redeemed: JSONValue?
        if let ticket { redeemed = try? await redeemShare(id, ticket: ticket) }
        let v: JSONValue
        if let redeemed { v = redeemed } else { v = try await shareRequest(id) }
        guard let blob = v.str("blob") else { throw CloudError(message: "Nekko Cloud sent no file.") }
        return SharedFetch(blob: blob, revision: v.long("revision") ?? 0, role: v.str("role") == SharedEdits.editor ? SharedEdits.editor : SharedEdits.viewer)
    }
}
