import Foundation
import NekkoProtocol
import Observation

/// Sharing a Library file from the iPhone (#5711): the same shares the desktop makes (`shareService.ts`). The file is
/// sealed here with a fresh key, Nekko Cloud gets only the sealed bytes, and the key travels in the link after `#`.
/// `CloudSync` makes and changes the shares; `ShareSheetModel` is what the Share sheet draws; `SharedJoin` is the
/// other side, someone joining a file from its link.

/// Who can open a share besides the people on it.
public enum ShareAccess: String, Equatable, Sendable, CaseIterable {
    case people, org, link
}

/// Someone a share is addressed to.
public struct SharePerson: Equatable, Sendable, Identifiable {
    public var email: String
    public var name: String?
    /// `viewer` or `editor`.
    public var role: String
    public var opened: Bool

    public init(email: String, name: String? = nil, role: String = "viewer", opened: Bool = false) {
        self.email = email
        self.name = name
        self.role = role
        self.opened = opened
    }

    public var id: String { email }
    public var displayName: String { name.flatMap { $0.isEmpty ? nil : $0 } ?? email }
    /// The letter on their face.
    public var initial: String { String(displayName.prefix(1)).uppercased() }

    static func from(_ v: JSONValue) -> SharePerson? {
        guard let email = v.str("email"), !email.isEmpty else { return nil }
        return SharePerson(email: email, name: v.str("name"), role: v.str("role") ?? "viewer",
                           opened: v.isSet("openedAt") || v.flag("opened"))
    }
}

public struct ShareOrg: Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
}

/// Someone to offer while the owner types: from their organizations, or shared with before.
public struct ShareSuggestion: Equatable, Sendable, Identifiable {
    public let email: String
    public let name: String?
    public var id: String { email }
}

/// What Nekko Cloud says about one of the account's shares.
struct ShareDetail: Equatable {
    var revision: Int64
    var deleted: Bool
    var access: ShareAccess
    var linkRole: String
    var org: ShareOrg?
    var people: [SharePerson]
    /// How many of the newly added were emailed.
    var emailed: Int

    init(_ v: JSONValue) {
        revision = v.long("revision") ?? 0
        deleted = v.isSet("deletedAt")
        access = v.str("access").flatMap(ShareAccess.init) ?? .people
        linkRole = v.str("linkRole") ?? "viewer"
        org = Self.org(v["org"])
        people = (v["people"]?.array ?? []).compactMap(SharePerson.from)
        emailed = Int(v.long("emailed") ?? 0)
    }

    static func org(_ v: JSONValue?) -> ShareOrg? {
        guard let id = v?.str("id") else { return nil }
        return ShareOrg(id: id, name: v?.str("name") ?? "")
    }
}

/// What this iPhone remembers about a file it shared.
public struct ShareRecord: Equatable, Sendable {
    public var id: String
    public var key: String
    public var revision: Int64
    /// The shared bytes' digest: nothing is sent while the file is the same.
    public var digest: String
    /// Who is on it, as last heard, for the faces on its card.
    public var people: [SharePerson]

    public var link: SharedLink? { SharedLink(id: id, key: key) }

    static func encode(_ all: [String: ShareRecord]) -> String? {
        guard !all.isEmpty else { return nil }
        return JSONValue.object(all.mapValues { r in
            .object(["id": .string(r.id), "key": .string(r.key), "revision": .int(r.revision), "digest": .string(r.digest),
                     "people": .array(r.people.map { p in
                         .object(["email": .string(p.email), "name": p.name.map(JSONValue.string) ?? .null, "role": .string(p.role),
                                  "opened": .bool(p.opened)])
                     })])
        }).serialized()
    }

    static func decode(_ text: String?) -> [String: ShareRecord] {
        guard let text, let v = try? JSONValue.parse(Data(text.utf8)), let all = v.object else { return [:] }
        return all.compactMapValues { v in
            guard let id = v.str("id"), let key = v.str("key"), SharedLink(id: id, key: key) != nil else { return nil }
            return ShareRecord(id: id, key: key, revision: v.long("revision") ?? 0, digest: v.str("digest") ?? "",
                               people: (v["people"]?.array ?? []).compactMap(SharePerson.from))
        }
    }
}

/// Where sharing stands for the account (the desktop's `shareGate`).
public enum ShareGate: Equatable, Sendable {
    case signIn
    /// A plan without sharing. The app says so with no price and no offer.
    case plan
    /// The plan includes it, but Nekko Cloud has it switched off for this account.
    case unavailable
    case ready
}

/// Why a file can't be shared.
public enum ShareRefusal: Error, Equatable, Sendable {
    case kind, tooLarge, pictureTooLarge, missing
}

/// The file's type and size, by the desktop's rules: text up to 1 MB, pictures up to 8 MB, nothing else yet.
public enum ShareableFile {
    static let types = [
        "html": "text/html", "htm": "text/html", "md": "text/markdown", "markdown": "text/markdown", "txt": "text/plain", "csv": "text/csv",
        "json": "application/json", "svg": "image/svg+xml", "mmd": "text/plain", "mermaid": "text/plain", "css": "text/css",
        "js": "text/javascript", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
    ]
    static let maxText = 1_000_000
    static let maxPicture = 8_000_000

    public static func type(_ name: String) -> String? {
        name.lastIndex(of: ".").flatMap { types[name[name.index(after: $0)...].lowercased()] }
    }

    /// Whether a file with this name is text, so people it is shared with can change it. Pictures are replaced whole, by their owner.
    public static func isText(_ name: String) -> Bool {
        type(name).map { $0 == "image/svg+xml" || !$0.hasPrefix("image/") } ?? false
    }

    static func make(name: String, bytes: Data) throws -> SharedFile {
        guard let type = type(name) else { throw ShareRefusal.kind }
        if type.hasPrefix("image/"), type != "image/svg+xml" {
            guard bytes.count <= maxPicture else { throw ShareRefusal.pictureTooLarge }
        } else {
            guard bytes.count <= maxText else { throw ShareRefusal.tooLarge }
            guard !bytes.contains(0) else { throw ShareRefusal.kind }
        }
        return SharedFile(name: name, type: type, bytes: bytes)
    }
}

/// The Terms and Privacy policy versions Create account shows, `<terms>_<privacy>`, as on the share page
/// (`TERMS_SHOWN` in `apps/website/share.js`; its test holds the two equal).
public enum ShareTerms {
    public static let shown = "2026-12-07_2026-12-10"
}

/// What opening an invite came to.
public enum ShareJoin: Equatable, Sendable {
    /// The address is known now: fetch the file again.
    case joined
    /// No account yet: make one, or just open the file.
    case choose(email: String)
    /// The sealed file itself.
    case file(SharedFetch)
}

extension CloudSync {
    /// Match the API's write check: Pro and Enterprise store shares, and the account's Library switch is on.
    public var shareGate: ShareGate {
        guard signedIn, let account else { return .signIn }
        guard account.plan == "pro" || account.plan == "team" else { return .plan }
        return libraryEnabled ? .ready : .unavailable
    }

    /// The bytes to share, read and checked off the main thread.
    private static func read(_ url: URL?, name: String) async throws -> (file: SharedFile, digest: String) {
        guard let url else { throw ShareRefusal.missing }
        return try await Task.detached {
            guard let bytes = try? Data(contentsOf: url) else { throw ShareRefusal.missing }
            let file = try ShareableFile.make(name: name, bytes: bytes)
            return (file, SharedEdits.digest(bytes))
        }.value
    }

    private func remember(_ entryId: String, _ record: ShareRecord?) {
        shareRecords[entryId] = record
        saveShareRecords()
    }

    /// Shares a file for the first time, with the access chosen, and remembers it.
    func createShare(_ entry: LibraryEntry, url: URL?, access: ShareAccess, orgId: String?, linkRole: String = SharedEdits.viewer) async throws -> ShareRecord {
        let (synced, digest) = try await Self.read(url, name: entry.fileName)
        // Edits people made before sharing was stopped are still what this iPhone shows, so they are what is shared.
        let edited = sharedEdits?.copies.own(entry.id)
        let file = try edited.map { try ShareableFile.make(name: synced.name, bytes: $0.bytes) } ?? synced
        let key = SyncCrypto.base64url(E2E.randomBytes(32))
        let blob = try await SharedEdits.seal(file, key: key)
        var body: [String: JSONValue] = ["blob": .string(blob), "access": .string(access.rawValue), "linkRole": .string(linkRole)]
        if access == .org, let orgId { body["orgId"] = .string(orgId) }
        let v = try await shareCall("POST", "/v1/shares", .object(body))
        guard let id = v.str("id"), SharedLink(id: id, key: key) != nil else {
            throw CloudError(message: "Nekko Cloud didn’t say where the file is.")
        }
        let record = ShareRecord(id: id, key: key, revision: v.long("revision") ?? 1, digest: digest, people: [])
        if var kept = edited, let copies = sharedEdits?.copies {
            copies.remove(id: kept.copy.id)
            kept.copy.id = id
            kept.copy.key = key
            kept.copy.revision = record.revision
            kept.copy.sent = SharedEdits.digest(kept.bytes)
            copies.put(kept)
        }
        remember(entry.id, record)
        return record
    }

    /// Brings a shared file and what people changed in it together (#5733); `latest` is the newest version when the
    /// caller already knows it. Nothing is sent when nothing changed.
    ///
    /// The iPhone can't write to the computer a file came from. So while only that file changes, it goes up as the next
    /// version; once someone with Can edit saved one, this iPhone keeps the shared version as a copy of its own
    /// (`SharedCopy.own`), shows that, and merges what the computer changes into it. Neither goes on top of the other.
    @discardableResult
    func refreshShare(_ entry: LibraryEntry, url: URL?, latest: Int64 = 0) async throws -> ShareRecord? {
        if let running = shareRefreshes[entry.id] { return try await running.value }
        let task = Task { try await bringTogether(entry, url: url, latest: latest) }
        shareRefreshes[entry.id] = task
        defer { shareRefreshes[entry.id] = nil }
        return try await task.value
    }

    private func bringTogether(_ entry: LibraryEntry, url: URL?, latest: Int64) async throws -> ShareRecord? {
        guard let record = shareRecords[entry.id] else { return nil }
        let (file, digest) = try await Self.read(url, name: entry.fileName)
        if sharedEdits?.copies.read(record.id)?.copy.own == nil {
            if latest <= record.revision || !ShareableFile.isText(file.name) || sharedEdits == nil {
                guard digest != record.digest else { return record }
                let blob = try await SharedEdits.seal(file, key: record.key)
                func put(_ revision: Int64) async throws -> Int64 {
                    let v = try await shareCall("PUT", "/v1/shares/\(record.id)", .object(["blob": .string(blob), "revision": .int(revision)]))
                    return v.long("revision") ?? revision + 1
                }
                var revision: Int64?
                do {
                    revision = try await put(record.revision)
                } catch let e as CloudError where e.code == "conflict" && sharedEdits != nil {
                    // A picture is replaced whole. Text someone changed is brought together below.
                    if !ShareableFile.isText(file.name) { revision = try await put(try await shareDetail(record.id).revision) }
                }
                if let revision { return settle(entry.id, record.id, revision: revision, digest: digest) }
            }
            try await keepShared(entry, record, file, unchanged: digest == record.digest)
        }
        guard let edits = sharedEdits, try await join(record.id, file) else { return shareRecords[entry.id] }
        await edits.sync(record.id)
        return settle(entry.id, record.id, revision: edits.copies.read(record.id)?.copy.revision ?? record.revision, digest: digest)
    }

    /// Starts this iPhone's own copy of the shared version, from what both sides started from.
    private func keepShared(_ entry: LibraryEntry, _ record: ShareRecord, _ file: SharedFile, unchanged: Bool) async throws {
        guard let edits = sharedEdits else { return }
        // This file if it hasn't changed since, else the version it was (kept 30 days).
        let base = unchanged ? file.bytes : try await edits.version(record.id, key: record.key, revision: record.revision)?.bytes
        var start = base
        var revision = record.revision
        if start == nil {
            // With nothing to start from, their version is what is kept, and any difference is asked about.
            let newest = try await fetchShare(record.id)
            revision = newest.revision
            start = await SharedEdits.unseal(newest.blob, key: record.key)?.bytes
        }
        guard let start else { throw CloudError(message: "The shared version could not be opened.") }
        // Sharing may have been stopped meanwhile.
        guard shareRecords[entry.id]?.id == record.id else { return }
        let copy = SharedCopy(id: record.id, key: record.key, name: file.name, type: file.type, kind: entry.kind, revision: revision,
                              keptAt: edits.copies.stamp, size: Int64(start.count), role: SharedEdits.editor, sent: SharedEdits.digest(start), own: entry.id)
        edits.copies.put(KeptCopy(copy: copy, bytes: start, base: base))
    }

    /// The people may have changed meanwhile, and the share may have been stopped.
    private func settle(_ entryId: String, _ id: String, revision: Int64, digest: String) -> ShareRecord? {
        guard var now = shareRecords[entryId], now.id == id else { return nil }
        now.revision = revision
        now.digest = digest
        if now != shareRecords[entryId] { remember(entryId, now) }
        return now
    }

    /// Merges what the computer changed into the shared version kept here. False when both changed the same lines: that
    /// is asked about first.
    private func join(_ id: String, _ file: SharedFile, choose: KeepVersion? = nil) async throws -> Bool {
        guard let edits = sharedEdits, let kept = edits.copies.read(id) else { return true }
        if let base = kept.base, base == file.bytes { return true }
        let mine = String(decoding: file.bytes, as: UTF8.self)
        let other = TextMerge.endingsLike(kept.text, mine)
        var merged = TextMerge.Merged(text: kept.text, conflict: false)
        if choose != .theirs, !TextMerge.same(mine, other) {
            if let base = kept.base {
                merged = await SharedEdits.merge(base: TextMerge.endingsLike(String(decoding: base, as: UTF8.self), mine), mine: mine, theirs: other)
            } else {
                merged = TextMerge.Merged(text: mine, conflict: true)
            }
        }
        if merged.conflict, choose == nil {
            edits.note(id, .conflict)
            return false
        }
        let bytes = Data(merged.text.utf8)
        let took = edits.copies.change(id) { k in
            guard k.bytes == kept.bytes else { return nil }
            var next = bytes == k.bytes ? k : k.with(bytes, at: edits.copies.stamp)
            next.base = file.bytes
            return next
        }
        // Changed meanwhile: start over from what is there now.
        return took ? true : try await join(id, file, choose: choose)
    }

    /// Settles both having changed the same lines: the computer's stay (`mine`), or what people wrote does.
    public func chooseShared(_ entry: LibraryEntry, url: URL?, _ which: KeepVersion) async {
        guard let edits = sharedEdits, let own = edits.copies.own(entry.id), let (file, _) = try? await Self.read(url, name: entry.fileName) else { return }
        let id = own.copy.id
        if own.base != file.bytes {
            _ = try? await join(id, file, choose: which)
        } else {
            await edits.sync(id, choose: which)
        }
        if shareRecords[entry.id] == nil { edits.note(id, .current) } else { _ = try? await refreshShare(entry, url: url) }
    }

    /// Goes back to the file as it is on the computer. The answer brings back what people wrote.
    public func useComputersFile(_ entry: LibraryEntry, url: URL?) async -> (@MainActor () -> Void)? {
        guard let edits = sharedEdits, let was = edits.copies.own(entry.id), let (file, _) = try? await Self.read(url, name: entry.fileName) else { return nil }
        let id = was.copy.id
        func set(_ text: String) {
            // While it is shared this is an edit like any other. Once it isn't, nothing is left to send it to.
            if shareRecords[entry.id]?.id == id { edits.replace(id, text) } else { edits.keep(id, text) }
        }
        set(String(decoding: file.bytes, as: UTF8.self))
        return { set(was.text) }
    }

    /// Brings every file this iPhone shared up to date: what it last synced, and what people changed.
    /// shortcut: reads every shared file each time Library opens, fine for dozens; compare dates if people share hundreds.
    public func refreshShares() async {
        guard shareGate == .ready else { return }
        var latest: [String: Int64] = [:]
        if !shareRecords.isEmpty, let v = try? await shareCall("GET", "/v1/shares") {
            for s in v["shares"]?.array ?? [] { if let id = s.str("id") { latest[id] = s.long("revision") } }
        }
        for entry in libraryEntries {
            // One that fails waits for the next time; Share says what is wrong.
            if let record = shareRecords[entry.id] {
                _ = try? await refreshShare(entry, url: libraryURL(entry), latest: latest[record.id] ?? 0)
            } else if let own = sharedEdits?.copies.own(entry.id), let (file, _) = try? await Self.read(libraryURL(entry), name: entry.fileName),
                      (try? await join(own.copy.id, file)) == true {
                sharedEdits?.note(own.copy.id, .current)
            }
        }
    }

    func shareDetail(_ id: String) async throws -> ShareDetail { ShareDetail(try await shareCall("GET", "/v1/shares/\(id)")) }

    func setShareAccess(_ id: String, access: ShareAccess, linkRole: String, orgId: String?) async throws -> ShareDetail {
        var body: [String: JSONValue] = ["access": .string(access.rawValue), "linkRole": .string(linkRole)]
        if access == .org, let orgId { body["orgId"] = .string(orgId) }
        return ShareDetail(try await shareCall("PUT", "/v1/shares/\(id)/access", .object(body)))
    }

    /// The whole people list. With `title`, each newly added person is emailed the link.
    func setSharePeople(_ record: ShareRecord, _ people: [SharePerson], title: String? = nil) async throws -> ShareDetail {
        var body: [String: JSONValue] = [
            "people": .array(people.map { .object(["email": .string($0.email), "role": .string($0.role)]) }),
        ]
        if let title, let link = record.link {
            body["notify"] = .object(["link": .string(link.web.absoluteString), "title": .string(Self.emailTitle(title))])
        }
        return ShareDetail(try await shareCall("PUT", "/v1/shares/\(record.id)/people", .object(body)))
    }

    /// Nekko Cloud takes a title of 120 UTF-16 units; whole characters only.
    static func emailTitle(_ title: String) -> String {
        var out = ""
        var n = 0
        for c in title {
            n += String(c).utf16.count
            if n > 120 { break }
            out.append(c)
        }
        return out
    }

    func shareSuggestions(_ query: String) async throws -> (people: [ShareSuggestion], orgs: [ShareOrg]) {
        let q = String(query.prefix(100)).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let v = try await shareCall("GET", "/v1/shares/suggest?q=\(q)")
        let people = (v["people"]?.array ?? []).compactMap { p in p.str("email").map { ShareSuggestion(email: $0, name: p.str("name")) } }
        return (people, (v["orgs"]?.array ?? []).compactMap { ShareDetail.org($0) })
    }

    /// Who is on the file, for its card and its Share button.
    func noteSharePeople(_ entryId: String, _ people: [SharePerson]) {
        guard var record = shareRecords[entryId], record.people != people else { return }
        record.people = people
        remember(entryId, record)
    }

    /// Drops what this iPhone knows about a share that is gone, so the file can be shared again.
    func forgetShare(_ entryId: String) { remember(entryId, nil) }

    /// Stops the link at once. The answer turns it back on (Nekko Cloud keeps it 30 days).
    func stopShare(_ entryId: String) async throws -> @MainActor () async throws -> Void {
        guard let record = shareRecords[entryId] else { return {} }
        _ = try await shareCall("DELETE", "/v1/shares/\(record.id)")
        forgetShare(entryId)
        return { [weak self] in
            guard let self else { return }
            _ = try await self.shareCall("POST", "/v1/shares/\(record.id)/restore")
            self.remember(entryId, record)
        }
    }
}

/// The Share sheet for one Library file: who is on it, who else can open it, and what went wrong.
@MainActor
@Observable
public final class ShareSheetModel {
    public enum Face: Equatable, Sendable {
        case loading, signIn, plan, unavailable
        /// This file can't be shared: another kind, or too large.
        case refused(ShareRefusal)
        case main, access, stop
    }

    /// Why the last thing didn't happen.
    public enum Trouble: Equatable, Sendable {
        /// Nekko Cloud was never reached, so nothing went.
        case offline
        /// It didn't answer in time, so what happened isn't known.
        case noAnswer
        case full
        /// The share was stopped somewhere else.
        case stopped
        /// Nekko Cloud's own words.
        case said(String)
    }

    /// What Send did.
    public enum Sent: Equatable, Sendable {
        case invited([SharePerson])
        /// They can open it, but this many emails did not go out.
        case unsent(Int)
        /// Everyone was already on it: the try before had got through after all.
        case shared([SharePerson])
    }

    public let entry: LibraryEntry
    private let url: URL?
    private let cloud: CloudSync

    public private(set) var face: Face = .loading
    public private(set) var people: [SharePerson] = []
    /// Added here, not sent yet. They get access and their email together.
    public private(set) var fresh: Set<String> = []
    public private(set) var access: ShareAccess = .people
    public private(set) var orgId: String?
    public private(set) var orgs: [ShareOrg] = []
    public private(set) var busy = false
    public private(set) var trouble: Trouble?
    /// Send failed: its button says Try again.
    public private(set) var sendFailed = false
    /// What anyone let in by the link or the organization may do.
    public private(set) var linkRole = SharedEdits.viewer
    /// The last Send got no answer, so it may have gone through.
    private var unsure = false

    public init(entry: LibraryEntry, url: URL?, cloud: CloudSync) {
        self.entry = entry
        self.url = url
        self.cloud = cloud
    }

    public var shared: Bool { cloud.shareRecords[entry.id] != nil }
    public var email: String? { cloud.account?.email }
    public var freshPeople: [SharePerson] { people.filter { fresh.contains($0.email) } }
    public var org: ShareOrg? { orgs.first { $0.id == orgId } }
    /// Pictures are replaced whole and designs change by a new version, so nobody else edits them in place.
    public var editable: Bool { SharedEdits.editable(entry.fileName, kind: entry.kind) }

    // MARK: Opening it

    /// Opens the sheet: what the account may do, then who is on the file. Signing in calls it again, so the sheet
    /// goes on with the same file.
    public func load() async {
        trouble = nil
        // A plan or a switch may have changed since the account was last read.
        if cloud.signedIn, cloud.shareGate != .ready { try? await cloud.refresh() }
        switch cloud.shareGate {
        case .signIn: face = .signIn; return
        case .plan: face = .plan; return
        case .unavailable: face = .unavailable; return
        case .ready: break
        }
        guard ShareableFile.type(entry.fileName) != nil else { face = .refused(.kind); return }
        if let record = cloud.shareRecords[entry.id], people.isEmpty { people = record.people }
        face = .main
        await run {
            orgs = try await cloud.shareSuggestions("").orgs
            guard let record = cloud.shareRecords[entry.id] else { return }
            let detail = try await cloud.shareDetail(record.id)
            if detail.deleted {
                cloud.forgetShare(entry.id)
                people = freshPeople
                return
            }
            take(detail)
            // Opening Share brings the shared copy up to the file as it is now.
            try await cloud.refreshShare(entry, url: url, latest: detail.revision)
        }
    }

    private func take(_ d: ShareDetail) {
        // The server's list, then the people still waiting for Send.
        let waiting = freshPeople.filter { p in !d.people.contains { $0.email == p.email } }
        people = d.people + waiting
        fresh = Set(waiting.map(\.email))
        access = d.access
        linkRole = d.linkRole
        orgId = d.org?.id
        if let org = d.org, !orgs.contains(where: { $0.id == org.id }) { orgs.append(org) }
        cloud.noteSharePeople(entry.id, d.people)
    }

    /// One thing at a time; false when it failed, with why in `trouble` (or on another face).
    @discardableResult
    private func run(_ work: () async throws -> Void) async -> Bool {
        guard !busy else { return false }
        busy = true
        trouble = nil
        defer { busy = false }
        do { try await work(); return true } catch { await failed(error); return false }
    }

    private func failed(_ error: Error) async {
        if let refusal = error as? ShareRefusal { face = .refused(refusal); return }
        if let e = error as? CloudError {
            switch (e.status, e.code) {
            case (402, _): face = .plan
            case (401, _): face = .signIn
            // A new share answers 404 while sharing is switched off; a share we made, when it is gone.
            case (404, _) where !shared: face = .unavailable
            case (404, _), (410, _):
                // The switch going off answers the same as a share that is gone. Only the share itself says which.
                if let id = cloud.shareRecords[entry.id]?.id {
                    do {
                        if try await !cloud.shareDetail(id).deleted { face = .unavailable; return }
                    } catch let again as CloudError where again.status == 404 {} catch { trouble = .offline; return }
                }
                cloud.forgetShare(entry.id)
                fresh = Set(people.map(\.email))
                access = .people
                orgId = nil
                linkRole = SharedEdits.viewer
                trouble = .stopped
            case (413, _): trouble = .full
            default: trouble = .said(e.message)
            }
            return
        }
        switch (error as? URLError)?.code {
        case .timedOut?, .networkConnectionLost?: trouble = .noAnswer
        default: trouble = .offline
        }
    }

    // MARK: People

    /// The whole of an address, as the desktop and Nekko Cloud check it.
    public static func isEmail(_ text: String) -> Bool {
        text.count <= 254 && text.range(of: #"^[^\s@<>"]{1,64}@[^\s@<>"]+\.[^\s@<>"]{2,}$"#, options: .regularExpression) != nil
    }

    /// People to offer for what is typed so far: known ones first, or the address itself once it is whole.
    public func suggestions(_ text: String) async -> [ShareSuggestion] {
        let q = text.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return [] }
        var found = ((try? await cloud.shareSuggestions(q).people) ?? []).filter(canAdd)
        let typed = ShareSuggestion(email: q, name: nil)
        if Self.isEmail(q), canAdd(typed), !found.contains(where: { $0.email == q }) { found.append(typed) }
        return found
    }

    private func canAdd(_ s: ShareSuggestion) -> Bool {
        s.email != email?.lowercased() && !people.contains { $0.email == s.email }
    }

    public func add(_ s: ShareSuggestion) {
        let address = s.email.trimmingCharacters(in: .whitespaces).lowercased()
        guard Self.isEmail(address), canAdd(ShareSuggestion(email: address, name: s.name)) else { return }
        people.append(SharePerson(email: address, name: s.name))
        fresh.insert(address)
    }

    /// Takes someone off. For someone already on it, the answer puts them back.
    public func remove(_ person: SharePerson) async -> (@MainActor () async -> Bool)? {
        guard let record = cloud.shareRecords[entry.id], !fresh.contains(person.email) else {
            people.removeAll { $0.email == person.email }
            fresh.remove(person.email)
            return nil
        }
        let gone = await run {
            take(try await cloud.setSharePeople(record, people.filter { $0.email != person.email && !fresh.contains($0.email) }))
        }
        guard gone else { return nil }
        return { [self] in
            await run {
                let now = try await cloud.shareDetail(record.id).people
                take(try await cloud.setSharePeople(record, now.filter { $0.email != person.email } + [person]))
            }
        }
    }

    /// What someone may do. Someone still waiting for Send gets it with their invite; anyone else has it at once.
    public func setRole(_ person: SharePerson, _ role: String) async {
        var list = people
        guard let at = list.firstIndex(where: { $0.email == person.email }), list[at].role != role else { return }
        list[at].role = role
        guard let record = cloud.shareRecords[entry.id], !fresh.contains(person.email) else {
            people = list
            return
        }
        await run { take(try await cloud.setSharePeople(record, list.filter { !fresh.contains($0.email) })) }
    }

    // MARK: Who else can open it

    public func show(_ face: Face) {
        trouble = nil
        self.face = face
    }

    /// Chooses who can open it. A file already shared changes at once; a new one is made with it.
    public func setAccess(_ access: ShareAccess, orgId: String?, linkRole: String = SharedEdits.viewer) async {
        guard let record = cloud.shareRecords[entry.id] else {
            self.access = access
            self.orgId = orgId
            self.linkRole = linkRole
            face = .main
            return
        }
        if await run({ take(try await cloud.setShareAccess(record.id, access: access, linkRole: linkRole, orgId: orgId)) }) { face = .main }
    }

    // MARK: Send, Copy link, Stop

    private func ensure() async throws -> ShareRecord {
        if let record = cloud.shareRecords[entry.id] { return record }
        return try await cloud.createShare(entry, url: url, access: access, orgId: orgId, linkRole: linkRole)
    }

    /// Gives the new people access and emails each the link. A failed Send keeps everyone where they are, and Try
    /// again sends the same invite.
    public func send() async -> Sent? {
        let who = freshPeople
        guard !who.isEmpty else { return nil }
        var sent: Sent?
        let went = await run {
            let record = try await ensure()
            if unsure {
                let on = Set(try await cloud.shareDetail(record.id).people.map(\.email))
                if who.allSatisfy({ on.contains($0.email) }) { sent = .shared(who) }
            }
            let detail = try await cloud.setSharePeople(record, people, title: sent == nil ? entry.displayTitle : nil)
            fresh = []
            take(detail)
            if sent == nil { sent = detail.emailed >= who.count ? .invited(who) : .unsent(who.count - detail.emailed) }
        }
        sendFailed = !went
        unsure = trouble == .noAnswer
        return went ? sent : nil
    }

    /// The file's one link, sharing it first if it isn't. People added but not sent get access, and no email.
    public func link() async -> URL? {
        var out: URL?
        await run {
            let had = shared
            let record: ShareRecord
            if had, let fresh = try await cloud.refreshShare(entry, url: url) { record = fresh } else { record = try await ensure() }
            if !people.isEmpty, !had || !fresh.isEmpty {
                let detail = try await cloud.setSharePeople(record, people)
                fresh = []
                take(detail)
            }
            out = record.link?.web
        }
        return out
    }

    /// Stops sharing. The answer turns it back on.
    public func stop() async -> (@MainActor () async -> Bool)? {
        var undo: (@MainActor () async throws -> Void)?
        guard await run({ undo = try await cloud.stopShare(entry.id) }), let undo else { return nil }
        people = []
        fresh = []
        access = .people
        orgId = nil
        linkRole = SharedEdits.viewer
        return {
            do { try await undo(); return true } catch { return false }
        }
    }
}

/// Joining a file from its link, inside the app: prove the invited address with an emailed code, then make an
/// account or just open the file (decision 0177).
@MainActor
@Observable
public final class SharedJoin {
    public enum Step: Equatable, Sendable {
        case email, code
        /// "You're invited": this address has no account yet.
        case choose
        /// The address isn't one the file was shared with.
        case wrong
        case gone
    }

    public private(set) var step: Step = .email
    public var email = ""
    public private(set) var busy = false
    public private(set) var error: String?
    /// Proves the address while they choose. Only ever in memory.
    private var proof = ""
    private let link: SharedLink
    private let cloud: CloudSync

    public init(link: SharedLink, cloud: CloudSync) {
        self.link = link
        self.cloud = cloud
    }

    private var address: String { email.trimmingCharacters(in: .whitespaces).lowercased() }
    public var canSend: Bool { ShareSheetModel.isEmail(address) && !busy }

    public func useAnother() {
        step = .email
        proof = ""
        error = nil
    }

    public func sendCode() async {
        guard canSend else { return }
        await run {
            try await cloud.sendCode(email: address)
            step = .code
        }
    }

    /// The code from the email. Answers what to do next, or nil while there is still something to say here.
    public func verify(_ code: String) async -> ShareJoin? {
        await run {
            proof = try await cloud.provenEmail(address, code: code)
            return try await cloud.joinShare(link.id, accessToken: proof)
        }.flatMap(settle)
    }

    /// Create account and open, or Just open the file.
    public func choose(account: Bool) async -> ShareJoin? {
        await run { try await cloud.joinShare(link.id, accessToken: proof, as: account ? "account" : "guest") }.flatMap(settle)
    }

    private func settle(_ join: ShareJoin) -> ShareJoin? {
        if case .choose = join { step = .choose; return nil }
        proof = ""
        return join
    }

    private func run<T>(_ work: () async throws -> T) async -> T? {
        guard !busy else { return nil }
        busy = true
        error = nil
        defer { busy = false }
        do { return try await work() } catch let e as CloudError {
            switch e.code {
            case "no-access": step = .wrong
            case "not-found", "no-longer-shared": step = .gone
            case "invalid-session":
                useAnother()
                error = e.message
            default: error = e.message
            }
        } catch {
            self.error = String(localized: "Couldn’t reach Nekko Cloud. Check the connection and try again.")
        }
        return nil
    }
}
