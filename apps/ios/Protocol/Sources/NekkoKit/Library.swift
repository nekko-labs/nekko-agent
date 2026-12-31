import Foundation
import NekkoProtocol

/// What the phone's Library page lists (#4388): the artifacts the account's computers sync through Nekko Cloud
/// as sealed `library` records. `crates/nekko-cloud/src/library.rs` is the source of truth for the record.
///
/// This file holds the pure parts: reading and refusing a record, the kinds, the index a row is made from, and
/// the rules for when the page shows its list or what it needs (`LibraryGate`). `CloudSync` applies the records.

/// The kinds Library lists, in the order the filter offers them.
public enum LibraryKind: String, CaseIterable, Sendable {
    case doc, web, design, diagram, data, office, image
}

/// One synced file as the list shows it. The file's bytes and its thumbnail are on disk (`LibraryFiles`), never here.
public struct LibraryEntry: Identifiable, Equatable, Sendable {
    /// The object id the record is filed under: stable for one file on one computer.
    public let id: String
    public let deviceId: String
    /// The computer's name.
    public let device: String
    /// Where the file is on that computer.
    public let path: String
    public let title: String
    public let kind: String
    /// The chat it came from, or empty.
    public let chat: String
    /// Milliseconds since 1970, as the computer wrote it.
    public let modifiedAt: Double
    public let size: Int64
    /// Over the sync limit on its computer: only the row and thumbnail came.
    public let thumbOnly: Bool
    public internal(set) var hasThumb: Bool
    public internal(set) var previewRevision: Int64 = 0
    /// The name the file is kept under on the phone (its extension tells Quick Look what it is).
    public let fileName: String

    public init(id: String, deviceId: String, device: String, path: String, title: String, kind: String, chat: String,
                modifiedAt: Double, size: Int64, thumbOnly: Bool, hasThumb: Bool, fileName: String, previewRevision: Int64 = 0) {
        self.id = id
        self.deviceId = deviceId
        self.device = device
        self.path = path
        self.title = title
        self.kind = kind
        self.chat = chat
        self.modifiedAt = modifiedAt
        self.size = size
        self.thumbOnly = thumbOnly
        self.hasThumb = hasThumb
        self.previewRevision = previewRevision
        self.fileName = fileName
    }

    public var displayTitle: String { title.isEmpty ? fileName : title }
    public var modified: Date { Date(timeIntervalSince1970: modifiedAt / 1000) }
    public var libraryKind: LibraryKind? { LibraryKind(rawValue: kind) }
}

/// An opened `library` record, refused unless it is in shape.
public enum LibraryRecord: Equatable, Sendable {
    case file(File)
    case deleted(deviceId: String, path: String)

    public struct File: Equatable, Sendable {
        public var deviceId: String
        public var device: String
        public var path: String
        public var title: String
        public var kind: String
        public var chat: String
        public var modifiedAt: Double
        public var size: Int64
        /// The file's bytes; nil for a thumbnail-only record.
        public var data: Data?
        /// The thumbnail's image bytes (PNG or WebP), if there is one.
        public var thumb: Data?
    }

    /// The record's local id, to check against the object id it was filed under.
    public var localId: String {
        switch self {
        case .file(let f): return Self.localId(deviceId: f.deviceId, path: f.path)
        case .deleted(let d, let p): return Self.localId(deviceId: d, path: p)
        }
    }

    /// The computer's device id and the file's path there, as the engine derives the object id's input.
    public static func localId(deviceId: String, path: String) -> String { "\(deviceId)\n\(path)" }

    /// The largest file a record carries (the engine's `MAX_FILE_BYTES`).
    public static let maxFileBytes = 8_000_000
    /// The longest thumbnail data URL, in characters (the engine's `MAX_THUMB`).
    static let maxThumb = 300_000
    static let maxPath = 4096
    static let maxText = 300

    /// A record's plaintext, or nil when it is of another version, an unknown kind, a relative path, a
    /// thumbnail that is not a bounded PNG or WebP data URL, or too large.
    public static func parse(_ v: JSONValue) -> LibraryRecord? {
        guard v.long("v") == 1 else { return nil }
        if v["deleted"]?.bool == true {
            guard let d = v.str("deviceId"), let p = v.str("path"), !d.isEmpty, absolute(p) else { return nil }
            return .deleted(deviceId: d, path: p)
        }
        guard let f = v["file"], let kind = f.str("kind"), LibraryKind(rawValue: kind) != nil,
              let deviceId = f.str("deviceId"), !deviceId.isEmpty, let path = f.str("path"), absolute(path) else { return nil }
        // A thumbnail that is not valid is dropped, as the engine does, never shown cut short.
        var thumb: Data?
        if let t = v.str("thumb") { thumb = thumbnail(t) }
        func text(_ k: String) -> String { String((f.str(k) ?? "").prefix(maxText)) }
        var file = File(deviceId: deviceId, device: text("device"), path: path, title: text("title"), kind: kind, chat: text("chat"),
                        modifiedAt: f.dbl("modifiedAt") ?? 0, size: f.long("size") ?? 0, data: nil, thumb: thumb)
        if v["data"] == nil {
            // Over the sync limit on its computer: a thumbnail is the only content, so one is required.
            guard thumb != nil else { return nil }
            return .file(file)
        }
        guard let encoded = v.str("data"), let data = try? SyncCrypto.fromBase64url(encoded), data.count <= maxFileBytes else { return nil }
        file.data = data
        file.size = Int64(data.count)
        return .file(file)
    }

    static func absolute(_ p: String) -> Bool {
        guard !p.isEmpty, p.utf8.count <= maxPath, !p.contains("\0") else { return false }
        if p.hasPrefix("/") { return true }
        let u = Array(p.unicodeScalars)
        return u.count >= 3 && u[1] == ":" && (u[2] == "\\" || u[2] == "/")
    }

    /// The image bytes of a `data:image/png;base64,` or `data:image/webp;base64,` URL within the limit, else nil.
    static func thumbnail(_ text: String) -> Data? {
        guard text.utf8.count <= maxThumb else { return nil }
        for prefix in ["data:image/png;base64,", "data:image/webp;base64,"] where text.hasPrefix(prefix) {
            let body = String(text.dropFirst(prefix.count))
            guard !body.isEmpty, body.utf8.allSatisfy({ b in
                (0x41...0x5a).contains(b) || (0x61...0x7a).contains(b) || (0x30...0x39).contains(b) || b == 0x2b || b == 0x2f || b == 0x3d
            }) else { return nil }
            return Data(base64Encoded: body)
        }
        return nil
    }

    /// A file name that is safe on any OS: the last part of the path, with separators and control characters
    /// replaced, and never empty, `.` or `..`.
    public static func safeName(_ path: String) -> String {
        let last = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        var scalars = String.UnicodeScalarView()
        for c in last.unicodeScalars.prefix(120) {
            scalars.append(c.properties.generalCategory == .control || "<>:\"/\\|?*".unicodeScalars.contains(c) ? "_" : c)
        }
        var name = String(scalars)
        while name.hasSuffix(".") || name.hasSuffix(" ") { name.removeLast() }
        if name.isEmpty || name == "." || name == ".." { name = "file" }
        return name
    }
}

/// Where the phone keeps each file's bytes and thumbnail: app-private storage the system does not back up.
/// Bytes go to disk as each record is applied and are never held for the list. Tests use memory.
@MainActor
public protocol LibraryFiles: AnyObject {
    /// Keep a file under its object id, replacing what was there. False when it could not be written.
    @discardableResult func write(_ id: String, name: String, data: Data) -> Bool
    @discardableResult func writeThumbnail(_ id: String, data: Data) -> Bool
    /// The kept file, or nil when its bytes are not on the phone.
    func url(_ id: String, name: String) -> URL?
    /// The kept file's bytes.
    func data(_ id: String, name: String) -> Data?
    func thumbnail(_ id: String) -> Data?
    /// Where the thumbnail is kept, for reading it off the main thread; nil when it is not kept as a file.
    func thumbnailURL(_ id: String) -> URL?
    /// One file's bytes and thumbnail.
    func remove(_ id: String)
    /// Everything: signing out, forgetting, removal from sync.
    func removeAll()
}

extension LibraryFiles {
    public func thumbnailURL(_ id: String) -> URL? { nil }
    public func data(_ id: String, name: String) -> Data? { url(id, name: name).flatMap { try? Data(contentsOf: $0) } }
}

/// When the Library page lists, and what it needs when it cannot. Pure: the page reads the inputs from
/// `CloudSync`, the storefront and the Cloud API, and draws the answer.
public enum LibraryGate {
    public enum State: Equatable, Sendable {
        /// Not signed in to Nekko Cloud.
        case signedOut
        /// Signed in, this iPhone not yet added to sync.
        case needsJoin
        case awaitingApproval
        /// No computer has turned sync on.
        case notSetUp
        /// The account's plan does not sync, or Library sync is not switched on for it.
        case needsPlan
        /// Library has what to read: the list, empty or not.
        case list
    }

    /// What the page may say about getting a plan. The phone sells nothing and shows no price, ever.
    public enum Offer: Equatable, Sendable {
        /// United States storefront and the API answered a trial: "Try Nekko Cloud free for N days". N is the API's.
        case trial(days: Int)
        /// United States storefront, no trial answered.
        case seePlans
        /// Every other storefront, or unknown: no offer, no call to buy.
        case neutral
    }

    public enum Action: Equatable, Sendable {
        /// Open the app's Nekko Cloud sign-in.
        case signIn
        /// Open the app's Nekko Cloud sync page, which says what to do.
        case openSync
        /// Open nekkoagent.com/account in the browser (the United States offer).
        case startAtWebsite
        /// The Account screen's neutral link to nekkoagent.com.
        case manageAccount
        case none
    }

    public struct Page: Equatable, Sendable {
        public var state: State
        /// Only for `.needsPlan`.
        public var offer: Offer
        public var action: Action
        /// The first sync is running and nothing is listed yet: show the skeleton.
        public var loading: Bool
        public var failed = false
    }

    /// App Store storefronts name the United States `USA` (StoreKit's three-letter code).
    public static func isUnitedStates(_ storefront: String?) -> Bool {
        guard let s = storefront?.uppercased() else { return false }
        return s == "USA" || s == "US"
    }

    public static func offer(storefront: String?, trialDays: Int?) -> Offer {
        guard isUnitedStates(storefront) else { return .neutral }
        if let d = trialDays, d > 0 { return .trial(days: d) }
        return .seePlans
    }

    public static func page(signedIn: Bool, phase: CloudSync.Phase, canSync: Bool, featureOn: Bool, storefront: String?,
                            trialDays: Int?, entries: Int, libraryLoaded: Bool = false) -> Page {
        func make(_ s: State, _ a: Action, offer: Offer = .neutral, loading: Bool = false) -> Page {
            Page(state: s, offer: offer, action: a, loading: loading)
        }
        guard signedIn, phase != .signedOut else { return make(.signedOut, .signIn) }
        switch phase {
        case .needsJoin: return make(.needsJoin, .openSync)
        case .awaitingApproval: return make(.awaitingApproval, .openSync)
        case .notSetUp: return make(.notSetUp, .openSync)
        default: break
        }
        if phase == .needsPlan || !canSync || !featureOn {
            let o = offer(storefront: storefront, trialDays: trialDays)
            return make(.needsPlan, o == .neutral ? .manageAccount : .startAtWebsite, offer: o)
        }
        var page = make(.list, .none, loading: phase == .syncing && !libraryLoaded && entries == 0)
        page.failed = phase == .error && entries == 0
        return page
    }
}

/// How an opened Library file is shown, from its kind and the file's name. The page reads the file and draws it.
public enum LibraryViewer: Equatable, Sendable {
    /// The chat's image viewer.
    case image
    /// The chat's Markdown renderer.
    case markdown
    /// Monospaced text (data, and documents without markup).
    case text
    /// The sandboxed web preview: the file only, no network.
    case web
    /// The Mermaid viewer.
    case diagram
    /// The system's own preview (Quick Look): office files, PDFs and anything else.
    case quickLook
    /// Listed with its thumbnail, but its contents were not synced.
    case thumbnailOnly
    /// The contents should be here but are not on this iPhone.
    case missing

    public static func choose(kind: String, fileName: String, thumbOnly: Bool, kept: Bool) -> LibraryViewer {
        if thumbOnly { return .thumbnailOnly }
        if !kept { return .missing }
        let ext = fileName.lastIndex(of: ".").map { fileName[fileName.index(after: $0)...].lowercased() } ?? ""
        switch kind {
        case "image":
            return ["png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "tiff"].contains(ext) ? .image : .quickLook
        case "doc":
            return ["md", "markdown", "mdx", "txt"].contains(ext) ? .markdown : .quickLook
        case "web", "design":
            return ["html", "htm"].contains(ext) ? .web : .quickLook
        case "diagram":
            if ["mmd", "mermaid", "md", "txt"].contains(ext) { return .diagram }
            return ["png", "jpg", "jpeg", "gif", "webp"].contains(ext) ? .image : .quickLook
        case "data":
            return ["csv", "tsv", "json", "jsonl", "txt", "yaml", "yml", "xml"].contains(ext) ? .text : .quickLook
        default:
            return .quickLook
        }
    }
}

/// Whether a file a chat names is already in the phone's Library (#5181): the card then offers Open in Library,
/// uses the synced thumbnail, and needs no read over the relay.
public enum LibraryMatch {
    /// The synced record for `path`, compared case-insensitively and with `\` read as `/`. When several
    /// computers hold the same path, the one the chat runs on wins (its device id, an account computer's
    /// `account:<id>`, or its name), then the most recently changed.
    public static func entry(for path: String, in entries: [LibraryEntry], computerId: String? = nil, computerName: String? = nil) -> LibraryEntry? {
        let wanted = key(path)
        let name = computerName?.lowercased()
        func rank(_ e: LibraryEntry) -> Int {
            if let computerId, computerId == e.deviceId || computerId == Computer.accountPrefix + e.deviceId { return 2 }
            if let name, !name.isEmpty, e.device.lowercased() == name { return 1 }
            return 0
        }
        return entries.filter { key($0.path) == wanted }
            .max { (rank($0), $0.modifiedAt) < (rank($1), $1.modifiedAt) }
    }

    /// The synced copy to show in place of the computer's own file: only one that computer made. Another
    /// computer's file at the same path can be a different file.
    public static func ownCopy(for path: String, in entries: [LibraryEntry], computerId: String, computerName: String) -> LibraryEntry? {
        let own = entries.filter {
            !$0.thumbOnly && (computerId == $0.deviceId || computerId == Computer.accountPrefix + $0.deviceId
                || (!computerName.isEmpty && $0.device.lowercased() == computerName.lowercased()))
        }
        return entry(for: path, in: own, computerId: computerId, computerName: computerName)
    }

    static func key(_ path: String) -> String { path.replacingOccurrences(of: "\\", with: "/").lowercased() }
}
