import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import NekkoProtocol
import Observation

/// Nekko Cloud on the iPhone: sign in (Supabase Auth proves who you are, the
/// device token comes from Nekko Cloud), join the account's end-to-end
/// encrypted sync with the recovery key or by being approved on a computer,
/// approve a new computer from here (with the join code it shows), and read
/// the synced chats without the computer online. The phone reads sync; it
/// doesn't write chats (they live on the computer that runs them) and never
/// starts a key epoch. It takes a new epoch only from a device its current
/// account record trusts, and only records under the epoch it holds.
///
/// The crypto is `SyncCrypto` (held to `crates/nekko-sync`'s vectors); the
/// flows match `crates/nekko-cloud`. Secrets go in the `SecureStore` (the
/// Keychain); the decrypted chats in `OfflineFiles` (encrypted until first
/// unlock, never backed up).
@MainActor
@Observable
public final class CloudSync {
    public enum Phase: String, Sendable {
        case signedOut = "signed-out"
        case needsPlan = "needs-plan"
        /// Signed in on Pro or Enterprise, but no computer has turned sync on yet.
        case notSetUp = "off"
        case needsJoin = "needs-join"
        case awaitingApproval = "awaiting-approval"
        case syncing
        case idle
        case error
    }

    public struct Account: Equatable, Sendable {
        public var id: String
        public var email: String
        public var plan: String
        public var canSync: Bool
        /// Non-nil when the account is in the 14-day grace period before hard deletion.
        public var closing: AccountClosing?
    }

    /// A pending account deletion: the date after which the account will be hard-deleted.
    public struct AccountClosing: Equatable, Sendable {
        public var deleteAt: Date
    }

    /// A signed-in session (api token) as returned by GET /v1/account/sessions.
    public struct AccountSession: Identifiable, Equatable, Sendable {
        public let id: String
        public let label: String?
        public let createdAt: Date
        public let lastUsedAt: Date?
        public let isCurrent: Bool
        public let hasSyncDevice: Bool
    }

    /// Email preference state from GET /v1/account/profile.
    public struct AccountProfile: Equatable, Sendable {
        public var displayName: String?
        public var marketing: Bool
        public var productUpdates: Bool
    }

    public struct Device: Identifiable, Equatable, Sendable {
        public let id: String
        public let label: String
        public let fingerprint: String
        public let revoked: Bool
        public let trusted: Bool
        public let thisDevice: Bool
        /// It asked to join: approve it with the code its screen shows.
        public let askedToJoin: Bool
    }

    public struct Chat: Identifiable, Equatable, Sendable {
        public let id: String
        public let title: String
        public let updatedAt: Double
        public let messages: [Message]
        public var chatGroup: String? = nil
        /// Whether this chat is pinned, merged from all devices' pins records (decision 0139).
        public let pinned: Bool
    }

    public struct Message: Equatable, Sendable {
        public let role: String
        public let text: String
    }

    public private(set) var account: Account?
    /// The profile's name, colour and icon while signed in, the same as on the person's computers.
    public private(set) var look: ProfileLook?
    public private(set) var devices: [Device] = []
    public private(set) var chats: [Chat] = []
    public func groupName(for chat: Chat) -> String? {
        guard let id = chat.chatGroup else { return nil }
        if id.range(of: "^g_[a-z0-9]{6,32}$", options: .regularExpression) != nil { return state.chatGroupNames?[id] }
        return id.isEmpty ? nil : id // Older chats stored the name directly.
    }
    public private(set) var syncing = false
    public private(set) var error: String?
    public private(set) var lastSyncAt: Date?
    /// How to reach the account's computers with no pairing (decision 0128), by the object id each is filed under.
    /// Kept in the Keychain (it holds each room's secret), and empty once signed out.
    private var reachByObject: [String: ReachRecord] = [:]
    /// Told, on the main actor, whenever the set of reach records changes.
    @ObservationIgnored public var onReachChange: (@MainActor ([ReachRecord]) -> Void)?
    /// The artifacts the account's computers synced (#4388), newest change first: metadata only. The bytes and
    /// thumbnails are files (`libraryFiles`), never held here. Empty unless the account's `library-cloud` feature is on.
    public private(set) var libraryEntries: [LibraryEntry] = []
    /// The account's `library-cloud` switch, as last read. Off: no Library record is read or kept.
    public private(set) var libraryEnabled = false
    /// `library-multiplayer`: files this account shares can be edited together (#5721). Off for everyone until it is switched on.
    public private(set) var writingTogether = false
    /// Whether the initial Library backfill has finished.
    public var libraryLoaded: Bool { state.libraryBackfilled == true }
    private let libraryFiles: LibraryFiles?
    private var libraryDirty = false
    /// The account already syncs (a key epoch exists on the server).
    public var accountSyncs: Bool { remoteKeyId != nil }
    /// The newest key epoch on the server.
    private var remoteKeyId: UInt32?
    /// This iPhone asked to join and is waiting for a computer to approve it.
    public private(set) var waitingForApproval = false
    /// While waiting: the one-time code to type on the computer that approves this iPhone.
    public private(set) var joinCode: String?
    /// The device the current token is bound to, per the server.
    private var boundDevice: String?
    /// The (token, key epoch) Nekko Cloud last accepted this iPhone's epoch proof for.
    private var proven: (token: String, keyId: UInt32)?

    public static let oauthProviders = ["apple", "github", "google"]
    /// Where the browser comes back to (Info.plist `nekko-agent` scheme; allowed in Supabase's redirect list).
    public static let oauthRedirect = "nekko-agent://cloud-callback"

    private let api: URL
    private let http: CloudHTTP
    private let secrets: SecureStore
    private let files: OfflineFiles?
    private let deviceLabel: String
    private let key: () throws -> SyncAgreementKey
    private var state: State
    private var supabase: (url: String, anon: String)?
    /// The files this iPhone shared (#5711), by Library entry id: each share's id and key, so Copy link gives the
    /// same link every time. In the Keychain, and gone with the account's keys.
    public internal(set) var shareRecords: [String: ShareRecord] = [:]
    /// The copies being brought up to date now, so two never send the same change.
    @ObservationIgnored var shareRefreshes: [String: Task<ShareRecord?, Error>] = [:]
    /// Changing shared files, and the shared versions of this iPhone's own (#5733).
    @ObservationIgnored weak var sharedEdits: SharedEdits?
    /// The clock, replaced by tests.
    var now: @Sendable () -> Date = Date.init
    /// The one sync running now: a second call (view task, pull to refresh, Check now) shares it.
    private var syncTask: Task<Void, Error>?
    /// When the refresh at the start of a sync last finished, and for which token.
    private var refreshed: (at: Date, token: String)?
    /// A refresh this recent is not repeated by `sync()`.
    static let freshFor: TimeInterval = 3
    /// The fleet list loaded this recently (for this session) is not fetched again.
    private var machinesLoadedAt: Date?
    static let machinesFreshFor: TimeInterval = 5

    /// What survives a relaunch, none of it secret.
    struct State: Codable, Equatable {
        var account: Account?
        /// The account this iPhone's keys and chats belong to; kept across sign-out,
        /// so signing in to another account forgets them.
        var keysAccount: String?
        var deviceId: String?
        var keyId: UInt32?
        var recoveryPublic: String?
        var accountRecord: String?
        var cursor: Int64 = 0
        var revisions: [String: Int64] = [:]
        var waiting = false
        /// This build can read deflated records (decision 0124) and has looked at the state it started from.
        /// Optional so a state saved before this decodes.
        var zReady: Bool?
        /// An iPhone that was already syncing before it could read them pulls once from the start if the
        /// account has compressed records, so the ones an older build skipped are read.
        var zCatchup: Bool?
        /// False/nil if this build still needs to backfill discarded or previously skipped reach records.
        var reachBackfilled: Bool?
        var chatGroupsBackfilled: Bool?
        /// False/nil until a pull has run from the start with Library on: older builds passed these records by.
        var libraryBackfilled: Bool?
        /// The account's `library-cloud` switch, as last read.
        var library: Bool?
        var chatGroupNames: [String: String]?
        /// The account's `cloud-machines` switch, as last read, so the machines screens show from launch.
        var machines: Bool?
        /// The account's `library-multiplayer` switch, as last read.
        var together: Bool?
        /// Other devices' pin decisions: deviceId → JSON string of { chatId: { pinned: Bool, at: Double } }.
        /// Applied after each pull to merge pins across devices (decision 0139). Optional so a state
        /// saved before this decodes: a missing key would otherwise throw, and the state would reset.
        var devicePins: [String: String]?
    }

    /// - Parameter key: this iPhone's agreement key, made on first use (a Secure Enclave key on a device).
    /// - Parameter retry: when a brief Nekko Cloud stall is tried again (tests pass `.instant` or their own sleep).
    public init(api: URL, http: CloudHTTP = URLSessionCloudHTTP(), secrets: SecureStore, files: OfflineFiles?,
                deviceLabel: String, retry: CloudRetry = CloudRetry(), libraryFiles: LibraryFiles? = nil,
                key: @escaping () throws -> SyncAgreementKey) {
        self.api = api
        self.retry = retry
        self.http = http
        self.secrets = secrets
        self.files = files
        self.libraryFiles = libraryFiles
        self.deviceLabel = deviceLabel
        self.key = key
        state = secrets.get("cloud.state").flatMap { try? JSONDecoder().decode(State.self, from: Data($0.utf8)) } ?? State()
        account = state.account
        fleetEnabled = state.machines ?? false
        waitingForApproval = state.waiting
        joinCode = state.waiting ? secrets.get("cloud.joinCode") : nil
        chats = Self.decodeChats(files?.load("cloud", "chats"))
        shareRecords = ShareRecord.decode(secrets.get("cloud.shares"))
        if state.account != nil, secrets.get("cloud.token") != nil { look = savedLook()?.look ?? .first }
        if state.account != nil, secrets.get("cloud.token") != nil {
            reachByObject = secrets.get("cloud.reach").flatMap { try? JSONValue.parse(Data($0.utf8)) }.map(Self.decodeReach) ?? [:]
            libraryEnabled = state.library ?? false
            writingTogether = state.together ?? false
            if libraryEnabled { libraryEntries = Self.decodeLibrary(files?.load("cloud", "library")) }
        }
    }

    // MARK: Library records (#4388)

    private func clearLibrary() {
        libraryFiles?.removeAll()
        libraryEntries = []
        libraryDirty = false
        // Whatever cleared the Library also forgets that it was on, so the next read starts a backfill once, not twice.
        libraryEnabled = false
        writingTogether = false
        files?.save("cloud", "library", .array([]))
    }

    private func saveLibrary() {
        guard libraryDirty else { return }
        libraryDirty = false
        files?.save("cloud", "library", Self.encodeLibrary(libraryEntries))
    }

    /// The kept file of a Library entry, or nil when its bytes are not on this iPhone.
    public func libraryURL(_ entry: LibraryEntry) -> URL? { libraryFiles?.url(entry.id, name: entry.fileName) }

    /// The entry's thumbnail image bytes (PNG or WebP), read from disk when asked.
    public func libraryThumbnail(_ entry: LibraryEntry) -> Data? { entry.hasThumb ? libraryFiles?.thumbnail(entry.id) : nil }

    /// Where the entry's thumbnail is kept, so a card can read and decode it off the main thread.
    public func libraryThumbnailURL(_ entry: LibraryEntry) -> URL? { entry.hasThumb ? libraryFiles?.thumbnailURL(entry.id) : nil }

    /// Keep one opened, verified record: its bytes go to disk now, and the index follows.
    private func applyLibrary(_ record: LibraryRecord, id: String) {
        switch record {
        case .deleted:
            libraryFiles?.remove(id)
            if libraryEntries.contains(where: { $0.id == id }) {
                libraryEntries.removeAll { $0.id == id }
                libraryDirty = true
            }
        case .file(let f):
            let name = LibraryRecord.safeName(f.path)
            libraryFiles?.remove(id)
            if let data = f.data, let libraryFiles, !libraryFiles.write(id, name: name, data: data) {
                // Not kept: no row for bytes that are not on the phone.
                if libraryEntries.contains(where: { $0.id == id }) {
                    libraryEntries.removeAll { $0.id == id }
                    libraryDirty = true
                }
                return
            }
            var hasThumb = false
            if let t = f.thumb, let libraryFiles { hasThumb = libraryFiles.writeThumbnail(id, data: t) }
            let entry = LibraryEntry(id: id, deviceId: f.deviceId, device: f.device, path: f.path, title: f.title, kind: f.kind,
                                     chat: f.chat, modifiedAt: f.modifiedAt, size: f.size, thumbOnly: f.data == nil,
                                     hasThumb: hasThumb, fileName: name)
            libraryEntries.removeAll { $0.id == id }
            libraryEntries.append(entry)
            libraryEntries.sort { ($0.modifiedAt, $0.id) > ($1.modifiedAt, $1.id) }
            libraryDirty = true
        }
    }

    static func encodeLibrary(_ entries: [LibraryEntry]) -> JSONValue {
        .array(entries.map { e in
            .object(["id": .string(e.id), "deviceId": .string(e.deviceId), "device": .string(e.device), "path": .string(e.path),
                     "title": .string(e.title), "kind": .string(e.kind), "chat": .string(e.chat), "modifiedAt": .double(e.modifiedAt),
                     "size": .int(e.size), "thumbOnly": .bool(e.thumbOnly), "hasThumb": .bool(e.hasThumb), "fileName": .string(e.fileName),
                     "previewRevision": .int(e.previewRevision)])
        })
    }

    static func decodeLibrary(_ v: JSONValue?) -> [LibraryEntry] {
        (v?.array ?? []).compactMap { e in
            guard let id = e.str("id"), let deviceId = e.str("deviceId"), let path = e.str("path"), let kind = e.str("kind"),
                  LibraryKind(rawValue: kind) != nil else { return nil }
            return LibraryEntry(id: id, deviceId: deviceId, device: e.str("device") ?? "", path: path, title: e.str("title") ?? "", kind: kind,
                                chat: e.str("chat") ?? "", modifiedAt: e.dbl("modifiedAt") ?? 0, size: e.long("size") ?? 0,
                                thumbOnly: e.flag("thumbOnly"), hasThumb: e.flag("hasThumb"),
                                fileName: e.str("fileName") ?? LibraryRecord.safeName(path), previewRevision: e.long("previewRevision") ?? 0)
        }
    }

    /// The days of free trial Nekko Cloud offers, for the United States storefront's line. Nil when billing is off
    /// (the call answers 404), the call fails, or no trial is on offer.
    public func trialDays() async -> Int? {
        guard let v = try? await request("GET", path("/v1/billing/plans")) else { return nil }
        return v.long("trialDays").flatMap { $0 > 0 ? Int(exactly: $0) : nil }
    }

    // MARK: Reach records (decision 0128)

    /// One computer of this account and how to reach it: the sealed `reach` record it publishes.
    /// Holds the room secret, so it prints nothing.
    public struct ReachRecord: Equatable, Sendable, CustomStringConvertible, CustomDebugStringConvertible {
        /// The computer's account device id.
        public let deviceId: String
        public let name: String
        /// Every relay the room is on, the main relay first, at most 4.
        public let routes: [String]
        public let room: String
        public let secret: String
        /// The computer's public key, pinned as for a pairing.
        public let hostKey: String
        public var description: String { "ReachRecord(\(name))" }
        public var debugDescription: String { description }
    }

    static let maxReachRoutes = 4

    /// A record's plaintext, refused unless it is in shape (the engine's `reach` wire format, version 1).
    static func reachRecord(_ v: JSONValue) -> ReachRecord? {
        func graphic(_ s: String?, _ max: Int) -> String? {
            s.flatMap { !$0.isEmpty && $0.utf8.count <= max && $0.utf8.allSatisfy { (0x21...0x7e).contains($0) } ? $0 : nil }
        }
        guard v.long("v") == 1, v["deleted"]?.bool != true, let id = graphic(v.str("deviceId"), 64),
              let room = graphic(v.str("room"), 64), let secret = graphic(v.str("secret"), 128),
              let hostKey = graphic(v.str("hostKey"), 200) else { return nil }
        let routes = (v["routes"]?.array ?? []).compactMap { r -> String? in
            guard case .string(let s) = r, let g = graphic(s, 200), g.hasPrefix("ws://") || g.hasPrefix("wss://") else { return nil }
            return g
        }
        var seen = Set<String>()
        let unique = routes.filter { seen.insert($0).inserted }.prefix(maxReachRoutes)
        guard !unique.isEmpty else { return nil }
        let name = v.str("name").map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40)) } ?? ""
        return ReachRecord(deviceId: id, name: name.isEmpty ? "Computer" : name, routes: Array(unique), room: room, secret: secret, hostKey: hostKey)
    }

    static func decodeReach(_ v: JSONValue) -> [String: ReachRecord] {
        guard let o = v.object else { return [:] }
        return o.compactMapValues { reachRecord($0) }
    }

    private func saveReach() {
        let o: [String: JSONValue] = reachByObject.mapValues { r in
            .object(["v": .int(1), "deviceId": .string(r.deviceId), "name": .string(r.name), "routes": .array(r.routes.map { .string($0) }),
                     "room": .string(r.room), "secret": .string(r.secret), "hostKey": .string(r.hostKey)])
        }
        secrets.set("cloud.reach", o.isEmpty ? nil : JSONValue.object(o).serialized())
        onReachChange?(reach)
    }

    /// The account's computers that can be reached with no pairing, by name. Empty unless signed in with sync keys.
    public var reach: [ReachRecord] {
        guard signedIn, hasKeys else { return [] }
        return reachByObject.values.sorted { ($0.name, $0.deviceId) < ($1.name, $1.deviceId) }
    }

    private func clearReach() {
        guard !reachByObject.isEmpty || secrets.get("cloud.reach") != nil else { return }
        reachByObject = [:]
        saveReach()
    }

    /// What dials a computer of this account with no pairing: this device's account id and a maker of the HELLO's `fleet`
    /// object, fixed to the current key epoch's keyring. Nil while signed out or without keys.
    public struct AccountLink: Sendable {
        public let deviceId: String
        public let hello: @Sendable (FleetLink.Binding) -> JSONValue?
    }

    public func accountLink() -> AccountLink? {
        guard signedIn, let accountId = account?.id, let deviceId = state.deviceId, let keyId = state.keyId, let ring = keyring(keyId) else { return nil }
        return AccountLink(deviceId: deviceId) { binding in
            FleetLink.hello(keyring: ring, accountId: accountId, keyId: keyId, deviceId: deviceId, binding: binding)
        }
    }

    /// How often the app syncs in the background of its own screens while open.
    public static let backgroundEvery: TimeInterval = 180

    /// A sync pass for the app to run on launch, on foreground and every few minutes while open, whenever this
    /// iPhone is signed in and joined. Never from a screen's task, never throws: the reach records it pulls
    /// reach the computers list through `onReachChange`.
    public func syncQuietly() async {
        guard signedIn, account?.canSync == true, hasKeys else { return }
        try? await sync()
    }

    public var signedIn: Bool { account != nil && secrets.get("cloud.token") != nil }

    public var phase: Phase {
        if !signedIn { return .signedOut }
        if account?.canSync != true { return .needsPlan }
        if syncing { return .syncing }
        if hasKeys { return error == nil ? .idle : .error }
        if waitingForApproval { return .awaitingApproval }
        return accountSyncs ? .needsJoin : .notSetUp
    }

    var hasKeys: Bool { state.keyId.flatMap { keyring($0) } != nil }

    /// A short code for this iPhone's key, to tell devices apart in the list.
    public var fingerprint: String? { (try? key()).map { SyncCrypto.fingerprint(publicKey: $0.publicKeyX963) } }

    // MARK: Sign-in

    public func sendCode(email: String) async throws {
        let s = try await supabaseConfig()
        _ = try await request("POST", URL(string: "\(s.url)/auth/v1/otp")!, json: .object(["email": .string(email), "create_user": .bool(true)]),
                              headers: ["apikey": s.anon, "Authorization": "Bearer \(s.anon)"])
    }

    public func verifyCode(email: String, code: String) async throws {
        try await finishSignIn(accessToken: provenEmail(email, code: code))
    }

    /// Checks an emailed code and answers the short-lived access token that proves the address. It signs nobody in:
    /// `verifyCode` trades it for a session, and joining a shared file sends it with the share (`joinShare`).
    func provenEmail(_ email: String, code: String) async throws -> String {
        let s = try await supabaseConfig()
        let body: JSONValue = .object(["type": .string("email"), "email": .string(email), "token": .string(code)])
        let v: JSONValue
        do {
            v = try await request("POST", URL(string: "\(s.url)/auth/v1/verify")!, json: body, headers: ["apikey": s.anon, "Authorization": "Bearer \(s.anon)"])
        } catch let e as CloudError where e.status == 403 || e.status == 400 {
            throw CloudError(status: e.status, message: "That code didn't work. Check it, or send a new one.")
        }
        guard let token = v.str("access_token"), !token.isEmpty else { throw CloudError(message: "Supabase didn't return a session.") }
        return token
    }

    /// The browser sign-in: open `url` in ASWebAuthenticationSession, then pass the returned `code` with `verifier` to `finishOAuth`.
    public func oauthStart(provider: String) async throws -> (url: URL, verifier: String) {
        guard Self.oauthProviders.contains(provider) else { throw CloudError(message: "That sign-in isn't offered.") }
        let s = try await supabaseConfig()
        let verifier = SyncCrypto.base64url(E2E.randomBytes(32))
        let challenge = SyncCrypto.pkceChallenge(verifier)
        var c = URLComponents(string: "\(s.url)/auth/v1/authorize")!
        c.queryItems = [URLQueryItem(name: "provider", value: provider), URLQueryItem(name: "redirect_to", value: Self.oauthRedirect),
                        URLQueryItem(name: "code_challenge", value: challenge), URLQueryItem(name: "code_challenge_method", value: "s256")]
        return (c.url!, verifier)
    }

    public func finishOAuth(callback: URL, verifier: String) async throws {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard let code = items.first(where: { $0.name == "code" })?.value else {
            // Not the callback's own text: only fixed wording is shown.
            throw CloudError(message: "Sign-in didn't finish. Try again.")
        }
        let s = try await supabaseConfig()
        let v = try await request("POST", URL(string: "\(s.url)/auth/v1/token?grant_type=pkce")!,
                                  json: .object(["auth_code": .string(code), "code_verifier": .string(verifier)]),
                                  headers: ["apikey": s.anon, "Authorization": "Bearer \(s.anon)"])
        try await finishSignIn(accessToken: v.str("access_token") ?? "")
    }

    func finishSignIn(accessToken: String) async throws {
        guard !accessToken.isEmpty else { throw CloudError(message: "Supabase didn't return a session.") }
        let v = try await request("POST", path("/v1/auth/session"), json: .object(["accessToken": .string(accessToken), "label": .string(deviceLabel)]))
        try await finishSession(v)
    }

    /// A session answer ({token, account}): what a completed email code and a passkey sign-in both end in.
    /// It never grants keyring access; sync still needs the join step.
    func finishSession(_ v: JSONValue) async throws {
        guard let token = v.str("token") else { throw CloudError(message: "Nekko Cloud sent no token.") }
        let a = Self.account(v["account"])
        resetFleet()
        if let old = state.keysAccount ?? state.account?.id, old != a.id {
            // Another account's keys and chats never mix with this one's.
            forgetKeys()
            state = State()
        }
        secrets.set("cloud.token", token)
        if let had = savedLook(), had.account != a.id { secrets.set("cloud.look", nil) }
        state.account = a
        state.keysAccount = a.id
        account = a
        look = savedLook()?.look ?? .first
        save()
        try? await refresh()
    }

    public func signOut() async {
        resetFleet()
        let t = secrets.get("cloud.token")
        secrets.set("cloud.token", nil)
        state.keysAccount = state.keysAccount ?? state.account?.id
        state.account = nil
        account = nil
        look = nil
        secrets.set("cloud.look", nil)
        clearReach()
        clearLibrary()
        libraryEnabled = false
        writingTogether = false
        state.library = false
        state.libraryBackfilled = false
        state.reachBackfilled = false
        devices = []
        boundDevice = nil
        save()
        if let t {
            _ = try? await request("DELETE", path("/v1/auth/session"), token: t)
        }
    }

    // MARK: State from the server

    public func refresh() async throws {
        let t = try token()
        let me = try await request("GET", path("/v1/auth/me"), token: t)
        let a = Self.account(me["account"])
        if account?.id != a.id { resetFleet() }
        state.account = a
        account = a
        state.machines = me["account"]?["features"]?["cloud-machines"]?.bool ?? false
        fleetEnabled = state.machines ?? false
        let library = me["account"]?["features"]?["library-cloud"]?.bool ?? false
        if library != libraryEnabled {
            libraryEnabled = library
            state.library = library
            // Records read while it was off were not kept; read them again from the start.
            state.libraryBackfilled = false
            if !library { clearLibrary() }
        }
        writingTogether = me["account"]?["features"]?["library-multiplayer"]?.bool ?? false
        state.together = writingTogether
        await readLook(me["account"]?.long("lookRev"), account: a.id, token: t)
        let remote = try await request("GET", path("/v1/sync/state"), token: t)
        // A number the server sends that doesn't fit is treated as missing, never trapped on.
        remoteKeyId = remote.long("currentKeyId").flatMap { UInt32(exactly: $0) }.flatMap { $0 >= 1 ? $0 : nil }
        boundDevice = remote.str("device")
        let trusted = Set(Self.accountRecord(state.accountRecord)?.devices.map(\.id) ?? [])
        devices = (remote["devices"]?.array ?? []).compactMap { d in
            guard let id = d.str("id") else { return nil }
            let pk = d.str("publicKey").flatMap { try? SyncCrypto.fromBase64url($0) } ?? Data()
            return Device(id: id, label: d.str("label") ?? "Device", fingerprint: SyncCrypto.fingerprint(publicKey: pk),
                          revoked: !(d["revokedAt"]?.isNull ?? true), trusted: trusted.contains(id), thisDevice: id == state.deviceId,
                          askedToJoin: !(d["joinTag"]?.isNull ?? true))
        }
        save()
    }

    /// The look as it was last read, for launch and to know when it moved.
    private func savedLook() -> (account: String, rev: Int64, look: ProfileLook?)? {
        guard let v = secrets.get("cloud.look").flatMap({ try? JSONValue.parse(Data($0.utf8)) }),
              let id = v.str("account"), let rev = v.long("rev") else { return nil }
        return (id, rev, ProfileLook(v["look"]))
    }

    /// Reads the profile's look when the account says it moved. A failure keeps the one shown; the
    /// next refresh tries again. An older Nekko Cloud sends no `rev`.
    private func readLook(_ rev: Int64?, account id: String, token t: String) async {
        guard let rev, rev > 0, savedLook().map({ $0.account != id || $0.rev != rev }) ?? true,
              let v = try? await request("GET", path("/v1/account/profile"), token: t),
              let got = v.long("lookRev"), let read = ProfileLook(v["look"]),
              account?.id == id, secrets.get("cloud.token") == t else { return }
        look = read
        let kept: JSONValue = .object(["account": .string(id), "rev": .int(got), "look": v["look"] ?? .null])
        secrets.set("cloud.look", kept.serialized())
    }

    // MARK: Joining

    /// Register this iPhone with a join code and wait for a computer to approve it.
    /// The code (`joinCode`) is typed on that computer.
    public func requestJoin() async throws {
        let t = try token()
        try await refresh()
        guard let accountId = account?.id else { throw CloudError(message: "Sign in first.") }
        let code = secrets.get("cloud.joinCode").flatMap { try? SyncCrypto.JoinCode(text: $0) } ?? {
            let c = SyncCrypto.JoinCode.generate()
            secrets.set("cloud.joinCode", c.text)
            return c
        }()
        joinCode = code.text
        let device = try key()
        _ = try await ensureDevice(token: t, joinTag: code.tag(account: accountId, publicKey: device.publicKeyX963))
        state.waiting = true
        waitingForApproval = true
        save()
        try await refresh()
    }

    /// Join with the recovery key: open the current epoch's recovery wrap, check
    /// that epoch's account record names this recovery key, then add this iPhone.
    public func restore(recoveryKey text: String) async throws {
        let t = try token()
        let rk: SyncCrypto.RecoveryKey
        do { rk = try SyncCrypto.RecoveryKey(text: text) } catch { throw CloudError(message: "That isn't a valid recovery key. Check it for typos.") }
        try await refresh()
        guard let accountId = account?.id else { throw CloudError(message: "Sign in first.") }
        guard let current = remoteKeyId else {
            throw CloudError(message: "This account doesn't sync yet. Turn sync on on your computer first.")
        }
        let (device, deviceId) = try await ensureDevice(token: t, joinTag: nil)
        let ring = try await request("GET", path("/v1/sync/keyrings/\(current)"), token: t)
        let keyring: SyncCrypto.Keyring
        do {
            keyring = try SyncCrypto.openRecovery(rk, account: accountId, keyId: current, blob: ring.str("recoveryWrap") ?? "")
        } catch {
            throw CloudError(message: "That recovery key doesn't belong to this account.")
        }
        state.recoveryPublic = SyncCrypto.base64url(SyncCrypto.recoveryAgreementKey(rk).publicKeyX963)
        // Never invent a record: without the account's own, the other devices would be dropped.
        guard let (record, oid, rev) = try await fetchAccount(token: t, keyring: keyring, accountId: accountId, epoch: current) else {
            throw CloudError(message: "Nekko Cloud didn't send this account's record. Try again in a moment.")
        }
        let wrap = try SyncCrypto.wrapKeyring(keyring, account: accountId, keyId: current, recipientId: deviceId,
                                              recipientPublic: device.publicKeyX963, senderId: deviceId, sender: device)
        let proof = SyncCrypto.base64url(SyncCrypto.epochProof(keyring: keyring, keyId: current))
        do {
            _ = try await request("PUT", path("/v1/sync/keyrings/\(current)/wraps/\(deviceId)"),
                                  json: .object(["wrap": .string(wrap), "proof": .string(proof)]), token: t)
            proven = (token: t, keyId: current)
        } catch let e as CloudError where e.code == "wrap-exists" {}
        holdEpoch(current, keyring, record: record, oid: oid, revision: rev)
        try await prove(token: t, keyId: current)
        state.waiting = false
        waitingForApproval = false
        save()
        let me = TrustedDevice(id: deviceId, publicKey: SyncCrypto.base64url(device.publicKeyX963), label: deviceLabel,
                               caps: [SyncCrypto.capDeflate])
        try await updateAccount(token: t) { $0.add(me) }
        try await sync()
    }

    /// On this iPhone, approve a computer that asked to join, with the join code its screen shows.
    public func approve(deviceId: String, code text: String) async throws {
        let t = try token()
        let code: SyncCrypto.JoinCode
        do { code = try SyncCrypto.JoinCode(text: text) } catch { throw CloudError(message: "Type the 16-character code the computer shows.") }
        try await sync()
        guard let accountId = account?.id, let current = state.keyId, let kr = keyring(current) else {
            throw CloudError(message: "This iPhone doesn't sync yet.")
        }
        let remote = try await request("GET", path("/v1/sync/state"), token: t)
        guard let d = remote["devices"]?.array?.first(where: { $0.str("id") == deviceId }),
              let pk = d.str("publicKey").flatMap({ try? SyncCrypto.fromBase64url($0) }) else {
            throw CloudError(message: "That device isn't on this account.")
        }
        guard d["revokedAt"]?.isNull ?? true else { throw CloudError(message: "That device was removed.") }
        let label = d.str("label") ?? "the computer"
        // The key Nekko Cloud shows must be the one the code was made for; a swapped key fails here.
        let tag = d.str("joinTag").flatMap { try? SyncCrypto.fromBase64url($0) } ?? Data()
        guard code.verifies(account: accountId, publicKey: pk, tag: tag) else {
            throw CloudError(message: "That code doesn't match \(label). Check the code on that computer and type it again.")
        }
        let joining = TrustedDevice(id: deviceId, publicKey: SyncCrypto.base64url(pk), label: d.str("label") ?? "")
        try await updateAccount(token: t) { $0.add(joining) }
        let wrap = try SyncCrypto.wrapForJoin(kr, account: accountId, keyId: current, recipientId: deviceId, recipientPublic: pk, code: code)
        try await prove(token: t, keyId: current)
        _ = try await request("PUT", path("/v1/sync/keyrings/\(current)/wraps/\(deviceId)"), json: .object(["wrap": .string(wrap)]), token: t)
        try await refresh()
    }

    // MARK: Sync (read)

    /// Pull what is new. Callers that arrive while a sync runs share it instead of starting another
    /// that would pull from the same cursor and race it.
    public func sync() async throws {
        if let running = syncTask { return try await running.value }
        let task = Task { [self] in
            defer { syncTask = nil }
            try await runSync()
        }
        syncTask = task
        try await task.value
    }

    private func runSync() async throws {
        let t = try token()
        syncing = true
        defer { syncing = false }
        do {
            // The account and sync state a sync just read are not read again a moment later.
            // Only one an earlier sync did counts: after approving a device, restoring, and so on, the next sync asks.
            if let r = refreshed, r.token == t, now().timeIntervalSince(r.at) < Self.freshFor, account != nil {
                // fresh enough
            } else {
                refreshed = nil
                try await refresh()
                refreshed = (now(), t)
            }
            if state.keyId != nil && remoteKeyId == nil {
                // Everything synced was deleted (on a computer, or by the server).
                forgetKeys()
                resetSync()
                throw CloudError(message: "Everything synced was deleted from Nekko Cloud.")
            }
            if !hasKeys {
                guard try await finishJoin(token: t) else { return } // still waiting to be approved
            } else {
                // Signed in again since this iPhone registered: bind the new token to it.
                _ = try await ensureDevice(token: t, joinTag: nil)
            }
            let remote = remoteKeyId ?? 0
            let mine = state.keyId ?? 0
            if remote < mine { throw CloudError(message: "Nekko Cloud reports an older sync key than this iPhone holds. Nothing was synced.") }
            if remote > mine { guard try await adopt(token: t, target: remote) else { return } }
            if state.zReady != true {
                state.zReady = true
                state.zCatchup = state.cursor > 0
                save()
            }
            // Older builds advanced the shared cursor without reach support, or cleared reach on sign-out.
            // Keep revision watermarks: a backfill must not accept rolled-back records.
            let backfillReach = state.reachBackfilled != true
            let backfillChatGroups = state.chatGroupsBackfilled != true
            let backfillLibrary = libraryEnabled && state.libraryBackfilled != true
            if backfillReach || backfillChatGroups || backfillLibrary { state.cursor = 0 }
            for _ in 0..<3 {
                if try await pull(token: t, backfillReach: backfillReach) {
                    state.reachBackfilled = true
                    state.chatGroupsBackfilled = true
                    if libraryEnabled { state.libraryBackfilled = true }
                    save()
                    break
                }
                try await refresh()
                guard try await adopt(token: t, target: remoteKeyId ?? 0) else { return }
            }
            if try await compressionStep(token: t) { _ = try await pull(token: t) }
            error = nil
            lastSyncAt = Date()
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
            throw error
        }
    }

    /// After a pull has read the account record: pull again from the start once if this iPhone predates
    /// deflated records and the account has used them (true then), and tell the other devices this
    /// iPhone can read them. Telling them is a one-time write that never fails a sync.
    private func compressionStep(token t: String) async throws -> Bool {
        guard let k = state.keyId, let record = Self.accountRecord(state.accountRecord), record.epoch == k else { return false }
        var again = false
        if state.zCatchup == true {
            // The saved copy may come from a build that dropped the mark: ask for the newest.
            var used = record.compressed
            if !used, let accountId = account?.id, let kr = keyring(k),
               let (fresh, _, _) = try? await fetchAccount(token: t, keyring: kr, accountId: accountId, epoch: k) {
                used = fresh.compressed
            }
            state.zCatchup = false
            if used { state.cursor = 0; again = true }
            save()
        }
        if let me = state.deviceId, let mine = record.devices.first(where: { $0.id == me }), !mine.caps.contains(SyncCrypto.capDeflate) {
            try? await updateAccount(token: t) { r in
                if let i = r.devices.firstIndex(where: { $0.id == me }), !r.devices[i].caps.contains(SyncCrypto.capDeflate) {
                    r.devices[i].caps.append(SyncCrypto.capDeflate)
                }
            }
        }
        return again
    }

    /// The keyring a computer wrapped to this iPhone with its join code, once approved.
    private func finishJoin(token t: String) async throws -> Bool {
        guard let accountId = account?.id, let deviceId = state.deviceId,
              let code = secrets.get("cloud.joinCode").flatMap({ try? SyncCrypto.JoinCode(text: $0) }),
              let current = remoteKeyId else { return false }
        let device = try key()
        let me = SyncCrypto.base64url(device.publicKeyX963)
        // The approval may predate a rotation: look back a few epochs, then catch up through the chain.
        for k in stride(from: current, through: max(1, current > 4 ? current - 4 : 1), by: -1) {
            let ring = try await request("GET", path("/v1/sync/keyrings/\(k)"), token: t)
            guard let w = ring.str("wrap"),
                  let kr = try? SyncCrypto.unwrapJoin(key: device, account: accountId, keyId: k, deviceId: deviceId, code: code, wrap: w) else { continue }
            guard let (record, oid, rev) = try await fetchAccount(token: t, keyring: kr, accountId: accountId, epoch: k),
                  record.lists(id: deviceId, publicKey: me) else { return false }
            holdEpoch(k, kr, record: record, oid: oid, revision: rev)
            secrets.set("cloud.joinCode", nil)
            joinCode = nil
            state.waiting = false
            waitingForApproval = false
            save()
            if k < current { return try await adopt(token: t, target: current) }
            return true
        }
        return false
    }

    /// Move to a newer key epoch, one at a time: each keyring only from a wrap
    /// made by a device the record of the epoch this iPhone holds trusts, and
    /// only once that epoch's own record lists this iPhone. False while the
    /// new epoch's record isn't written yet.
    private func adopt(token t: String, target: UInt32) async throws -> Bool {
        guard let accountId = account?.id, let deviceId = state.deviceId else { throw CloudError(message: "This iPhone has no sync keys.") }
        let device = try key()
        let me = SyncCrypto.base64url(device.publicKeyX963)
        while let mine = state.keyId, mine < target {
            let next = mine + 1
            guard let trusted = Self.accountRecord(state.accountRecord), trusted.epoch == mine else {
                throw CloudError(message: "This iPhone hasn't read the account record yet.")
            }
            let ring = try await request("GET", path("/v1/sync/keyrings/\(next)"), token: t)
            guard let w = ring.str("wrap") else { throw CloudError(message: Self.removed) }
            let found = trusted.devices.lazy.compactMap { d -> SyncCrypto.Keyring? in
                guard let pk = try? SyncCrypto.fromBase64url(d.publicKey) else { return nil }
                return try? SyncCrypto.unwrapKeyring(key: device, account: accountId, keyId: next, deviceId: deviceId, senderId: d.id,
                                                     senderPublic: pk, wrap: w)
            }.first
            guard let kr = found else { throw CloudError(message: "A new sync key came from a device this iPhone doesn't trust. It was refused.") }
            guard let (record, oid, rev) = try await fetchAccount(token: t, keyring: kr, accountId: accountId, epoch: next) else { return false }
            guard record.lists(id: deviceId, publicKey: me) else { throw CloudError(message: Self.removed) }
            holdEpoch(next, kr, record: record, oid: oid, revision: rev)
        }
        return true
    }

    /// Keep normal deltas and cold restores to one request. Resolve a warm replay's
    /// missing pictures before advancing the cursor or applying any part of this page.
    private func pullPage(token t: String, replay: Bool) async throws -> JSONValue {
        let url = "/v1/sync/pull?since=\(state.cursor)&limit=200"
        let skip = !libraryEnabled || libraryFiles == nil
        let deferred = skip || replay
        let page = try await request("GET", path(deferred ? url + "&previews=defer" : url), token: t)
        guard deferred, !skip, page["previewBatches"]?.bool == true, case .object(var fields) = page,
              var rows = page["objects"]?.array else { return page }
        var missing: [Int] = []
        for (index, row) in rows.enumerated() {
            guard row.str("collection") == "library-preview", row.str("blob") == nil,
                  let id = row.str("objectId") else { continue }
            let replaced = rows.contains { $0.str("collection") == "library" && $0.str("objectId") == id && $0.long("revision") != state.revisions[id] }
            if replaced || !libraryEntries.contains(where: { $0.id == id && $0.hasThumb && $0.previewRevision == row.long("revision") }) {
                missing.append(index)
            }
        }
        for start in stride(from: 0, to: missing.count, by: 32) {
            let chunk = missing.dropFirst(start).prefix(32)
            let ids = chunk.compactMap { rows[$0]["objectId"] }
            let batch = try await request("POST", path("/v1/sync/previews"), json: .object(["objectIds": .array(ids)]), token: t)
            for index in chunk {
                let marker = rows[index]
                guard let match = batch["objects"]?.array?.first(where: { row in
                    row.str("blob") != nil && row.str("collection") == "library-preview" && row.str("objectId") == marker.str("objectId") &&
                    row.long("keyId") == marker.long("keyId") && row.long("seq") == marker.long("seq") && row.long("revision") == marker.long("revision")
                }) else {
                    // The file changed or disappeared between the two requests. Retry from the same position.
                    return try await request("GET", path(url), token: t)
                }
                rows[index] = match
            }
        }
        fields["objects"] = .array(rows)
        return .object(fields)
    }

    /// Pull and apply everything new. False when it stopped at a record under a
    /// newer key epoch than this iPhone holds (it stays unread until then).
    private func pull(token t: String, backfillReach: Bool = false) async throws -> Bool {
        guard let accountId = account?.id else { return true }
        var byId = Dictionary(uniqueKeysWithValues: chats.map { ($0.id, $0) })
        defer {
            applyMergedPins(into: &byId)
            chats = byId.values.sorted { $0.updatedAt > $1.updatedAt }
            files?.save("cloud", "chats", Self.encodeChats(chats))
            saveLibrary()
            save()
        }
        let replay = state.cursor == 0 && libraryEntries.contains { $0.hasThumb && $0.previewRevision > 0 }
        while true {
            let since = state.cursor
            let page = try await pullPage(token: t, replay: replay)
            guard account?.id == accountId else { throw CloudError(message: "Account changed while syncing.") }
            let objects = page["objects"]?.array ?? []
            for o in objects {
                if let kid = o.long("keyId"), kid > Int64(state.keyId ?? 0) { return false }
                try apply(o, accountId: accountId, into: &byId, backfillReach: backfillReach)
                if let seq = o.long("seq") { state.cursor = max(state.cursor, seq) }
            }
            state.cursor = max(state.cursor, page.long("next") ?? state.cursor)
            if page["more"]?.bool != true { return true }
            guard state.cursor > since else {
                throw CloudError(message: "Nekko Cloud sync did not advance. Try again.")
            }
        }
    }

    /// Open one pulled object. Only records under the epoch this iPhone holds
    /// count; anything that doesn't open, or isn't newer than a revision seen
    /// (a rollback), is ignored.
    func apply(_ o: JSONValue, accountId: String, into byId: inout [String: Chat], backfillReach: Bool = false) throws {
        guard let collection = o.str("collection"), let oid = o.str("objectId"), let rev = o.long("revision"), rev >= 1,
              let kid = o.long("keyId").flatMap({ UInt32(exactly: $0) }), kid == state.keyId, o.str("blob") != nil else { return }
        // Preview updates use the same opaque id but a separate counter. Never
        // write the file or advance its revision for an independently sealed still.
        if collection == "library-preview" {
            guard libraryEnabled, let libraryFiles, let parent = state.revisions[oid],
                  let index = libraryEntries.firstIndex(where: { $0.id == oid }),
                  !libraryEntries[index].thumbOnly, libraryEntries[index].previewRevision < rev,
                  let blob = o.str("blob"), blob.utf8.count <= 22_000, let kr = keyring(kid),
                  let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                         objectId: oid, revision: UInt64(rev), blob: blob),
                  let v = try? JSONValue.parse(plain), v.long("v") == 1, v.long("fileRevision") == parent,
                  let url = v.str("thumb"), url.utf8.count <= 12_000, let image = LibraryRecord.thumbnail(url),
                  libraryFiles.writeThumbnail(oid, data: image) else { return }
            libraryEntries[index].hasThumb = true
            libraryEntries[index].previewRevision = rev
            libraryDirty = true
            return
        }
        if let seen = state.revisions[oid] {
            if seen > rev { return }
            let backfillChat = state.chatGroupsBackfilled != true && collection == "chat"
            // A Library record already applied is read again only when its file is not kept (after a sign-out or a switch).
            let backfillLibrary = collection == "library" && libraryEnabled && !libraryEntries.contains { $0.id == oid }
            if seen == rev, !backfillChat, !backfillLibrary, !(backfillReach && collection == "reach" && reachByObject[oid] == nil) { return }
        }
        guard let kr = keyring(kid) else { return }
        switch collection {
        case "account":
            guard let (record, _, _) = try? openAccount(o, keyring: kr, accountId: accountId, epoch: kid) else { return }
            keepAccount(record, oid: oid, revision: rev)
            if let me = state.deviceId, !record.trusts(me) { throw CloudError(message: Self.removed) }
            return
        case "chat":
            guard let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                         objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
                  let v = try? JSONValue.parse(plain) else { return }
            if v["deleted"]?.bool == true {
                if let id = byId.keys.first(where: { (try? SyncCrypto.objectId(keyring: kr, collection: "chat", localId: $0)) == oid }) {
                    byId[id] = nil
                }
            } else if let c = v["chat"], let id = c.str("id"),
                      // The record must be the one filed under this chat's id: the server can't swap chats.
                      (try? SyncCrypto.objectId(keyring: kr, collection: "chat", localId: id)) == oid {
                let chat = Self.chat(c)
                if byId[id].map({ chat.updatedAt >= $0.updatedAt }) ?? true { byId[id] = chat }
            } else {
                return
            }
        case "chat-group":
            guard let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                          objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
                  let v = try? JSONValue.parse(plain), v.long("v") == 1, let id = v.str("id"),
                  id.range(of: "^g_[a-z0-9]{6,32}$", options: .regularExpression) != nil,
                  (try? SyncCrypto.objectId(keyring: kr, collection: collection, localId: id)) == oid else { return }
            var names = state.chatGroupNames ?? [:]
            let name = v.str("name")?.trimmingCharacters(in: .whitespacesAndNewlines)
            names[id] = v["deleted"]?.bool != true ? name.flatMap { (1...40).contains($0.unicodeScalars.count) ? $0 : nil } : nil
            state.chatGroupNames = names
        case "reach":
            guard let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                         objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
                  let v = try? JSONValue.parse(plain), v.long("v") == 1, let deviceId = v.str("deviceId"),
                  // The record must be the one filed under this computer's id: the server can't swap computers.
                  (try? SyncCrypto.objectId(keyring: kr, collection: "reach", localId: deviceId)) == oid else { return }
            // This iPhone's own device id is never a computer to dial.
            if deviceId == state.deviceId { break }
            if v["deleted"]?.bool == true {
                if reachByObject.removeValue(forKey: oid) != nil { saveReach() }
            } else if let r = Self.reachRecord(v) {
                if reachByObject[oid] != r {
                    reachByObject[oid] = r
                    saveReach()
                }
            } else {
                return
            }
        case "library":
            // With the account's feature off, nothing is read or kept.
            guard libraryEnabled,
                  let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                         objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
                  let v = try? JSONValue.parse(plain), let record = LibraryRecord.parse(v),
                  // The record must be the one filed under this computer's file: the server can't swap files.
                  (try? SyncCrypto.objectId(keyring: kr, collection: collection, localId: record.localId)) == oid else { return }
            applyLibrary(record, id: oid)
        case "pins":
            // Per-device pins record (decision 0139): store other devices' pin decisions for LWW merge in pull.
            guard let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: kid, collection: collection,
                                                         objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
                  let v = try? JSONValue.parse(plain), v.long("v") == 1,
                  let deviceId = v.str("deviceId"), !deviceId.isEmpty,
                  (try? SyncCrypto.objectId(keyring: kr, collection: "pins", localId: "pins-\(deviceId)")) == oid else { return }
            // Skip own device's pins record — built from summaries on the computer side.
            if deviceId == state.deviceId { break }
            if let pinsVal = v["pins"] { state.devicePins = (state.devicePins ?? [:]).merging([deviceId: pinsVal.serialized()]) { $1 } }
        default:
            return
        }
        state.revisions[oid] = rev
    }

    /// Merge every device's pins record last-writer-wins (newest `at`; larger deviceId on a tie)
    /// and apply the winning `pinned` value to chats that exist in `byId` (decision 0139).
    private func applyMergedPins(into byId: inout [String: Chat]) {
        guard let devicePins = state.devicePins, !devicePins.isEmpty else { return }
        // chatId -> (pinned, at, deviceId)
        var merged: [String: (pinned: Bool, at: Double, deviceId: String)] = [:]
        for (deviceId, json) in devicePins {
            guard let v = try? JSONValue.parse(json), let entries = v.object else { continue }
            for (chatId, entry) in entries {
                guard let pinned = entry["pinned"]?.bool, let at = entry.dbl("at") else { continue }
                if let cur = merged[chatId] {
                    if at > cur.at || (at == cur.at && deviceId > cur.deviceId) {
                        merged[chatId] = (pinned, at, deviceId)
                    }
                } else {
                    merged[chatId] = (pinned, at, deviceId)
                }
            }
        }
        for (chatId, m) in merged {
            guard let c = byId[chatId], c.pinned != m.pinned else { continue }
            byId[chatId] = Chat(id: c.id, title: c.title, updatedAt: c.updatedAt, messages: c.messages, pinned: m.pinned)
        }
    }

    // MARK: The account record

    struct TrustedDevice: Equatable {
        var id: String
        var publicKey: String
        var label: String
        /// What this device can do beyond the base format (`SyncCrypto.capDeflate`); unknown names are kept.
        var caps: [String] = []
    }

    /// The sealed account record of one key epoch: the recovery key's public half and the trusted devices.
    struct AccountRecord: Equatable {
        var epoch: UInt32
        var recoveryPublic: String
        var devices: [TrustedDevice]
        /// A device has sealed a deflated record for this account (decision 0124).
        var compressed = false

        func trusts(_ id: String) -> Bool { devices.contains { $0.id == id } }
        func lists(id: String, publicKey: String) -> Bool { devices.contains { $0.id == id && $0.publicKey == publicKey } }
        mutating func add(_ d: TrustedDevice) {
            devices.removeAll { $0.id == d.id }
            devices.append(d)
        }
    }

    static func accountLocalId(_ epoch: UInt32) -> String { "epoch-\(epoch)" }

    static func accountRecord(_ text: String?) -> AccountRecord? {
        guard let text else { return nil }
        return accountRecord(Data(text.utf8))
    }

    static func accountRecord(_ data: Data) -> AccountRecord? {
        guard let v = try? JSONValue.parse(data), v.long("v") == 2, let e = v.long("epoch").flatMap({ UInt32(exactly: $0) }), e >= 1,
              let rp = v.str("recoveryPublic") else { return nil }
        let devices = (v["devices"]?.array ?? []).compactMap { d -> TrustedDevice? in
            guard let id = d.str("id"), let pk = d.str("publicKey") else { return nil }
            return TrustedDevice(id: id, publicKey: pk, label: d.str("label") ?? "",
                                 caps: (d["caps"]?.array ?? []).compactMap { if case .string(let c) = $0 { return c } else { return nil } })
        }
        return AccountRecord(epoch: e, recoveryPublic: rp, devices: devices, compressed: v["compressed"]?.bool == true)
    }

    static func accountRecordJSON(_ r: AccountRecord) -> String {
        let devices: [JSONValue] = r.devices.map { d in
            var o: [String: JSONValue] = ["id": .string(d.id), "publicKey": .string(d.publicKey), "label": .string(d.label)]
            if !d.caps.isEmpty { o["caps"] = .array(d.caps.map { .string($0) }) }
            return .object(o)
        }
        var o: [String: JSONValue] = ["v": .int(2), "epoch": .int(Int64(r.epoch)), "recoveryPublic": .string(r.recoveryPublic),
                                      "devices": .array(devices)]
        if r.compressed { o["compressed"] = .bool(true) }
        return JSONValue.object(o).serialized()
    }

    /// Open an epoch's account record and check it: the right object, the
    /// epoch it claims, the pinned recovery key, and not older than one seen.
    private func openAccount(_ o: JSONValue, keyring kr: SyncCrypto.Keyring, accountId: String,
                             epoch: UInt32) throws -> (AccountRecord, String, Int64) {
        let bad = CloudError(message: "Nekko Cloud sent an account record that doesn't check out.")
        let oid = try SyncCrypto.objectId(keyring: kr, collection: "account", localId: Self.accountLocalId(epoch))
        guard o.str("collection") == "account", o.str("objectId") == oid, o.long("keyId") == Int64(epoch),
              let rev = o.long("revision"), rev >= 1,
              let plain = try? SyncCrypto.openRecord(keyring: kr, account: accountId, keyId: epoch, collection: "account",
                                                     objectId: oid, revision: UInt64(rev), blob: o.str("blob") ?? ""),
              let record = Self.accountRecord(plain), record.epoch == epoch else { throw bad }
        // The recovery key's public half never changes; a record naming another one is refused.
        if let pinned = state.recoveryPublic, pinned != record.recoveryPublic { throw bad }
        if let seen = state.revisions[oid], seen > rev {
            throw CloudError(message: "Nekko Cloud sent an older account record than this iPhone has seen.")
        }
        return (record, oid, rev)
    }

    /// An epoch's account record, out of feed order. Nil while it isn't written yet.
    private func fetchAccount(token t: String, keyring kr: SyncCrypto.Keyring, accountId: String,
                              epoch: UInt32) async throws -> (AccountRecord, String, Int64)? {
        let oid = try SyncCrypto.objectId(keyring: kr, collection: "account", localId: Self.accountLocalId(epoch))
        do {
            let o = try await request("GET", path("/v1/sync/objects/account/\(oid)"), token: t)
            return try openAccount(o, keyring: kr, accountId: accountId, epoch: epoch)
        } catch let e as CloudError where e.status == 404 {
            return nil
        }
    }

    private func keepAccount(_ record: AccountRecord, oid: String, revision: Int64) {
        state.recoveryPublic = record.recoveryPublic
        state.accountRecord = Self.accountRecordJSON(record)
        state.revisions[oid] = max(state.revisions[oid] ?? 0, revision)
        save()
    }

    /// Hold a keyring as the current epoch and forget older ones: records under
    /// an older epoch are never accepted again.
    private func holdEpoch(_ epoch: UInt32, _ kr: SyncCrypto.Keyring, record: AccountRecord, oid: String, revision: Int64) {
        let old = state.keyId
        storeKeyring(epoch, kr)
        state.keyId = epoch
        keepAccount(record, oid: oid, revision: revision)
        if let old, old < epoch {
            for k in 1...old { secrets.set("cloud.keyring.\(k)", nil) }
        }
    }

    /// Change the current epoch's account record: apply `change` to the newest
    /// one and push it. Never builds one from nothing (that would drop every
    /// other device), and never takes the server's word for an older revision.
    private func updateAccount(token t: String, _ change: (inout AccountRecord) -> Void) async throws {
        guard let accountId = account?.id, let k = state.keyId, let kr = keyring(k) else {
            throw CloudError(message: "This iPhone doesn't sync yet.")
        }
        let oid = try SyncCrypto.objectId(keyring: kr, collection: "account", localId: Self.accountLocalId(k))
        for _ in 0..<3 {
            guard var record = Self.accountRecord(state.accountRecord), record.epoch == k else {
                throw CloudError(message: "This iPhone hasn't read the account record yet. Sync, then try again.")
            }
            change(&record)
            let seen = state.revisions[oid] ?? 0
            let revision = seen + 1
            let body = Self.accountRecordJSON(record)
            let blob = try SyncCrypto.sealRecord(keyring: kr, account: accountId, keyId: k, collection: "account", objectId: oid,
                                                 revision: UInt64(revision), plaintext: Data(body.utf8))
            let obj: JSONValue = .object(["collection": .string("account"), "objectId": .string(oid), "revision": .int(revision),
                                          "keyId": .int(Int64(k)), "blob": .string(blob)])
            try await prove(token: t, keyId: k)
            let res = try await request("POST", path("/v1/sync/push"), json: .object(["objects": .array([obj])]), token: t)
            let r = res["results"]?.array?.first
            switch r?.str("status") {
            case "ok":
                keepAccount(record, oid: oid, revision: revision)
                return
            case "conflict":
                if (r?.long("revision") ?? 0) < seen {
                    throw CloudError(message: "Nekko Cloud sent an older account record than this iPhone has seen.")
                }
                if let (rec, o, rev) = try await fetchAccount(token: t, keyring: kr, accountId: accountId, epoch: k) {
                    keepAccount(rec, oid: o, revision: rev)
                }
            default:
                throw CloudError(message: "Couldn't save the account's device list.")
            }
        }
        throw CloudError(message: "Couldn't save the account's device list.")
    }

    // MARK: Helpers

    static let removed = "This iPhone was removed from sync on another device."

    /// This iPhone's key and registered id. Registers (again) when this
    /// sign-in's token isn't bound to it yet, so removing the iPhone always
    /// ends the token it uses.
    private func ensureDevice(token t: String, joinTag: Data?) async throws -> (SyncAgreementKey, String) {
        let device = try key()
        if let id = state.deviceId, boundDevice == id, joinTag == nil { return (device, id) }
        var body: [String: JSONValue] = ["publicKey": .string(SyncCrypto.base64url(device.publicKeyX963)), "label": .string(deviceLabel)]
        if let joinTag { body["joinTag"] = .string(SyncCrypto.base64url(joinTag)) }
        let v: JSONValue
        do {
            v = try await request("POST", path("/v1/sync/devices"), json: .object(body), token: t)
        } catch let e as CloudError where e.code == "token-has-device" {
            throw CloudError(message: "This sign-in already belongs to another device. Sign out and in again.")
        } catch let e as CloudError where e.code == "device-revoked" {
            forgetKeys()
            resetSync()
            throw CloudError(message: "This iPhone was removed from sync. Set sync up again to add it back.")
        }
        guard let id = v.str("deviceId") else { throw CloudError(message: "Nekko Cloud didn't register this iPhone.") }
        if let known = state.deviceId, known != id {
            throw CloudError(message: "Nekko Cloud gave this iPhone a different id. Sign out and in again.")
        }
        state.deviceId = id
        boundDevice = id
        save()
        return (device, id)
    }

    static func account(_ v: JSONValue?) -> Account {
        let closingDeleteAt: Date? = v?["closing"]?.str("deleteAt").flatMap {
            ISO8601DateFormatter().date(from: $0)
        }
        let closing: AccountClosing? = closingDeleteAt.map { AccountClosing(deleteAt: $0) }
        return Account(id: v?.str("id") ?? "", email: v?.str("email") ?? "", plan: v?.str("plan") ?? "free",
                       canSync: v?["canSync"]?.bool ?? false, closing: closing)
    }

    static func chat(_ c: JSONValue) -> Chat {
        let messages: [Message] = (c["messages"]?.array ?? []).compactMap { m in
            let text = m.str("content") ?? m.str("text") ?? ""
            guard !text.isEmpty else { return nil }
            return Message(role: m.str("role") ?? "assistant", text: text)
        }
        return Chat(id: c.str("id") ?? "", title: c.str("title") ?? "Chat", updatedAt: c.dbl("updatedAt") ?? 0,
                    messages: messages, chatGroup: c.str("chatGroup"), pinned: c["pinned"]?.bool ?? false)
    }

    static func encodeChats(_ chats: [Chat]) -> JSONValue {
        .array(chats.map { c in
            .object(["id": .string(c.id), "title": .string(c.title), "updatedAt": .double(c.updatedAt), "chatGroup": c.chatGroup.map(JSONValue.string) ?? .null,
                     "pinned": .bool(c.pinned),
                     "messages": .array(c.messages.map { .object(["role": .string($0.role), "content": .string($0.text)]) })])
        })
    }

    static func decodeChats(_ v: JSONValue?) -> [Chat] { (v?.array ?? []).map(chat) }

    private func keyring(_ id: UInt32) -> SyncCrypto.Keyring? {
        secrets.get("cloud.keyring.\(id)").flatMap { try? SyncCrypto.fromBase64url($0) }.flatMap { try? SyncCrypto.Keyring(bytes: $0) }
    }

    private func storeKeyring(_ id: UInt32, _ k: SyncCrypto.Keyring) {
        secrets.set("cloud.keyring.\(id)", SyncCrypto.base64url(k.bytes))
    }

    /// Show Nekko Cloud this sign-in holds the epoch's keyring, once per (token, epoch).
    /// Changing keys, devices or data needs it.
    private func prove(token t: String, keyId: UInt32) async throws {
        if let p = proven, p.token == t, p.keyId == keyId { return }
        guard let kr = keyring(keyId) else { throw CloudError(message: "This iPhone has no sync keys.") }
        let proof = SyncCrypto.base64url(SyncCrypto.epochProof(keyring: kr, keyId: keyId))
        _ = try await request("POST", path("/v1/sync/keyrings/\(keyId)/proof"), json: .object(["proof": .string(proof)]), token: t)
        proven = (token: t, keyId: keyId)
    }

    private func forgetKeys() {
        proven = nil
        for k in 1...max(1, state.keyId ?? 1) { secrets.set("cloud.keyring.\(k)", nil) }
        secrets.set("cloud.joinCode", nil)
        joinCode = nil
        shareRecords = [:]
        secrets.set("cloud.shares", nil)
        sharedEdits?.copies.removeOwn()
        chats = []
        clearLibrary()
        files?.remove("cloud")
        clearReach()
    }

    /// Forget sync (keys already gone), keeping the sign-in.
    private func resetSync() {
        state = State(account: state.account, keysAccount: state.account?.id)
        clearReach()
        clearLibrary()
        libraryEnabled = false
        writingTogether = false
        waitingForApproval = false
        save()
    }

    /// Forget this iPhone's sync: keys, synced chats and sign-in (Settings → Forget everything).
    public func forgetAll() {
        resetFleet()
        secrets.set("cloud.machines", nil)
        secrets.set("cloud.machines.account", nil)
        secrets.set("cloud.visitor", nil)
        forgetKeys()
        secrets.set("cloud.token", nil)
        state = State()
        account = nil
        look = nil
        secrets.set("cloud.look", nil)
        devices = []
        waitingForApproval = false
        save()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(state) { secrets.set("cloud.state", String(decoding: data, as: UTF8.self)) }
    }

    // MARK: Nekko Cloud machines (decision 0017)

    /// A sandboxed machine on the account, as Nekko Cloud lists it.
    public struct Machine: Identifiable, Equatable, Sendable {
        public let id: String
        public var name: String
        public let region: String
        public var state: String
        public let room: String
        public var scope: MachineScope
        public var hoursUsed: Double
        public var hoursIncluded: Double

        public static func from(_ v: JSONValue?) -> Machine? {
            guard let v, let id = v.str("id") else { return nil }
            return Machine(id: id, name: v.str("name") ?? "Nekko Cloud", region: v.str("region") ?? "", state: v.str("state") ?? "",
                           room: v.str("room") ?? "", scope: MachineScope.from(v["scope"]), hoursUsed: v.dbl("hoursUsed") ?? 0,
                           hoursIncluded: v.dbl("hoursIncluded") ?? 0)
        }
    }

    /// What the phone lets the cloud see: minimal by default.
    public struct MachineScope: Equatable, Sendable {
        public var repos: [String] = []
        public var privacyShield = true
        public var memory = false
        public var syncBack = true

        public init(repos: [String] = [], privacyShield: Bool = true, memory: Bool = false, syncBack: Bool = true) {
            self.repos = repos
            self.privacyShield = privacyShield
            self.memory = memory
            self.syncBack = syncBack
        }

        public static func from(_ v: JSONValue?) -> MachineScope {
            MachineScope(repos: (v?["repos"]?.array ?? []).compactMap(\.string),
                         privacyShield: v?["privacyShield"]?.bool ?? true, memory: v?.flag("memory") ?? false, syncBack: v?["syncBack"]?.bool ?? true)
        }

        public var json: JSONValue {
            .object(["repos": .array(repos.map(JSONValue.string)), "privacyShield": .bool(privacyShield), "memory": .bool(memory), "syncBack": .bool(syncBack)])
        }
    }

    /// Hosted computers are not released yet. Sync and third-party providers do not use this flag.
    public var fleetEnabled = false {
        didSet { if oldValue != fleetEnabled { resetFleet() } }
    }
    private var fleetSession: (account: String, token: String)?
    private var fleetGeneration = UUID()
    private var fleetLoading = false

    /// Only a successful authenticated fleet fetch for this session opens the gate.
    public var fleetConnected: Bool {
        fleetEnabled && signedIn && fleetSession?.account == account?.id
            && fleetSession?.token == secrets.get("cloud.token") && fleetSession != nil
    }

    private func resetFleet() {
        fleetGeneration = UUID()
        fleetLoading = false
        fleetSession = nil
        machinesLoadedAt = nil
        machines = []
        machinesRelay = nil
        machineLinks = [:]
    }

    public private(set) var machines: [Machine] = []
    /// The relay Nekko Cloud's machines meet the phone on.
    public private(set) var machinesRelay: String?
    /// Machine id → the paired computer's id on this iPhone (kept in the Keychain beside the token).
    public private(set) var machineLinks: [String: String] = [:]

    private static func decodeLinks(_ raw: String?) -> [String: String] {
        guard let raw, let v = try? JSONValue.parse(raw), let o = v.object else { return [:] }
        return o.compactMapValues(\.string)
    }

    private func loadLinks() {
        // Legacy links have no account owner, so they cannot safely classify a computer.
        machineLinks = secrets.get("cloud.machines.account") == account?.id
            ? Self.decodeLinks(secrets.get("cloud.machines")) : [:]
    }

    private func saveLinks() {
        secrets.set("cloud.machines.account", account?.id)
        secrets.set("cloud.machines", JSONValue.object(machineLinks.mapValues(JSONValue.string)).serialized())
    }

    /// The machine a paired computer on this iPhone is, if it is one.
    public func machine(forComputer computerId: String) -> Machine? {
        guard fleetConnected else { return nil }
        guard let id = machineLinks.first(where: { $0.value == computerId })?.key else { return nil }
        return machines.first { $0.id == id }
    }

    /// The computer id a machine was paired as on this iPhone.
    public func computerId(for machine: Machine) -> String? { fleetConnected ? machineLinks[machine.id] : nil }

    public func loadMachines(force: Bool = false) async throws {
        // Also enforce this below the UI, so an accidental task cannot contact the fleet.
        guard fleetEnabled else { return }
        guard signedIn, let accountId = account?.id, !accountId.isEmpty else {
            resetFleet()
            throw CloudError(message: "Sign in to Nekko Cloud first.")
        }
        guard !fleetLoading else { return }
        let t = try token()
        // Two screens asking in a row share one fetch.
        if !force, fleetConnected, let at = machinesLoadedAt, now().timeIntervalSince(at) < Self.machinesFreshFor { return }
        let generation = fleetGeneration
        fleetLoading = true
        defer { if generation == fleetGeneration { fleetLoading = false } }
        do {
            let me = try await request("GET", path("/v1/auth/me"), token: t)
            guard Self.account(me["account"]).id == accountId else {
                throw CloudError(message: "Your Nekko Cloud account changed. Sign in again.")
            }
            guard generation == fleetGeneration, fleetEnabled, account?.id == accountId,
                  secrets.get("cloud.token") == t else { return }
            let v = try await request("GET", path("/v1/machines"), token: t)
            guard generation == fleetGeneration, fleetEnabled, account?.id == accountId,
                  secrets.get("cloud.token") == t else { return }
            guard let list = v["machines"]?.array else {
                throw CloudError(message: "Nekko Cloud sent no fleet list.")
            }
            machines = list.compactMap(Machine.from)
            machinesRelay = v.str("relayUrl")
            loadLinks()
            fleetSession = (accountId, t)
            machinesLoadedAt = now()
        } catch {
            if generation == fleetGeneration, account?.id == accountId, secrets.get("cloud.token") == t { resetFleet() }
            throw error
        }
    }

    /// Make a machine. Nekko Cloud answers the pairing link once; the caller
    /// pairs it like any computer and records the link with `link(_:computer:)`.
    public func createMachine(name: String, region: String, scope: MachineScope) async throws -> (machine: Machine, link: PairingLink) {
        try requireFleetConnection()
        let body: JSONValue = .object(["name": .string(name), "region": .string(region), "scope": scope.json])
        let v = try await request("POST", path("/v1/machines"), json: body, token: token())
        guard let m = Machine.from(v["machine"]), let raw = v.str("pairingLink"), let link = Pairing.parse(raw) else {
            throw CloudError(message: "Nekko Cloud didn’t answer with a machine to pair.")
        }
        machines.append(m)
        return (m, link)
    }

    public func link(_ machine: Machine, computer computerId: String) {
        guard fleetConnected, machines.contains(where: { $0.id == machine.id }) else { return }
        machineLinks[machine.id] = computerId
        saveLinks()
    }

    public func setScope(_ machine: Machine, _ scope: MachineScope) async throws {
        try requireFleetConnection()
        let v = try await request("PUT", path("/v1/machines/\(machine.id)/scope"), json: scope.json, token: token())
        if let m = Machine.from(v["machine"]), let i = machines.firstIndex(where: { $0.id == m.id }) { machines[i] = m }
    }

    public func stopMachine(_ machine: Machine) async throws {
        try requireFleetConnection()
        let v = try await request("POST", path("/v1/machines/\(machine.id)/stop"), token: token())
        if let m = Machine.from(v["machine"]), let i = machines.firstIndex(where: { $0.id == m.id }) { machines[i] = m }
    }

    public func startMachine(_ machine: Machine) async throws {
        try requireFleetConnection()
        let v = try await request("POST", path("/v1/machines/\(machine.id)/start"), token: token())
        if let m = Machine.from(v["machine"]), let i = machines.firstIndex(where: { $0.id == m.id }) { machines[i] = m }
    }

    /// Delete the machine, its disk and its pairing on Nekko Cloud; the caller forgets the computer here.
    public func deleteMachine(_ machine: Machine) async throws {
        try requireFleetConnection()
        try await request("DELETE", path("/v1/machines/\(machine.id)"), token: token())
        machines.removeAll { $0.id == machine.id }
        machineLinks[machine.id] = nil
        saveLinks()
    }

    private func requireFleetConnection() throws {
        guard fleetConnected else { throw CloudError(message: "Connect to Nekko Cloud fleet first.") }
    }

    private func token() throws -> String {
        guard let t = secrets.get("cloud.token") else { throw CloudError(message: "Sign in to Nekko Cloud first.") }
        return t
    }

    private func path(_ p: String) -> URL { URL(string: api.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + p)! }

    /// `GET /v1/s/<id>` for a share link (#4729): as the account when signed in, with no Authorization header when
    /// not. The token goes in `headers`, not `token:`, so a share that refuses this account (403, 401, 410) is only
    /// that share's answer and never resets the fleet session.
    ///
    /// An address that was proven without an account (`joinShare`, "Just open the file") left a visitor token. It is
    /// asked when signed out, or when the account isn't one the share admits. One that has run out is forgotten.
    func shareRequest(_ id: String) async throws -> JSONValue {
        let url = path("/v1/s/\(id)")
        let visitor = secrets.get("cloud.visitor")
        if signedIn, let t = secrets.get("cloud.token") {
            do { return try await request("GET", url, headers: ["Authorization": "Bearer \(t)"]) }
            catch let refused as CloudError where visitor != nil && ["no-access", "sign-in"].contains(refused.code) {
                if let v = try await asVisitor(url, visitor!) { return v }
                throw refused
            }
        }
        if let visitor {
            do { return try await request("GET", url, headers: ["Authorization": "Bearer \(visitor)"]) }
            catch let e as CloudError where e.status == 401 { secrets.set("cloud.visitor", nil) }
        }
        return try await request("GET", url)
    }

    /// The share as the visitor, or nil when it doesn't admit them either.
    private func asVisitor(_ url: URL, _ visitor: String) async throws -> JSONValue? {
        do { return try await request("GET", url, headers: ["Authorization": "Bearer \(visitor)"]) }
        catch let e as CloudError where e.status == 401 || e.status == 403 {
            if e.status == 401 { secrets.set("cloud.visitor", nil) }
            return nil
        }
    }

    /// Trades the share page's single-use ticket for the sealed bytes, so a file already opened in the browser needs
    /// no second code here.
    func redeemShare(_ id: String, ticket: String) async throws -> JSONValue {
        try await request("POST", path("/v1/s/\(id)/redeem"), json: .object(["ticket": .string(ticket)]))
    }

    /// Opens an invite with a proven address (`POST /v1/s/<id>/open`, decision 0177). An address with an account signs
    /// this iPhone in to it. One without chooses an account (`as: "account"`, with the Terms shown) or just the file
    /// (`"guest"`). An iPhone already signed in stays signed in to the account it has: the join then only leaves a
    /// visitor token, since another account's sign-in would forget this one's keys and chats.
    public func joinShare(_ id: String, accessToken: String, as choice: String? = nil) async throws -> ShareJoin {
        var body: [String: JSONValue] = ["accessToken": .string(accessToken), "label": .string(deviceLabel)]
        if signedIn { body["remember"] = .bool(true) }
        if let choice { body["as"] = .string(choice) }
        if choice == "account" { body["terms"] = .string(ShareTerms.shown) }
        var v = try await request("POST", path("/v1/s/\(id)/open"), json: .object(body))
        if v["profile"]?.bool == true {
            // Asked only of a page that remembers its visitor: this app has no use for the name, so it asks without.
            body["remember"] = nil
            v = try await request("POST", path("/v1/s/\(id)/open"), json: .object(body))
        }
        if v["choose"]?.bool == true { return .choose(email: v.str("email") ?? "") }
        if let blob = v.str("blob") {
            return .file(SharedFetch(blob: blob, revision: v.long("revision") ?? 0, role: v.str("role") == SharedEdits.editor ? SharedEdits.editor : SharedEdits.viewer))
        }
        guard let token = v.str("token") else { throw CloudError(message: "Nekko Cloud sent no file.") }
        if token.hasPrefix("visitor_") { secrets.set("cloud.visitor", token) } else { try await finishSession(v) }
        return .joined
    }

    /// A call to the account's own shares (#5711). As above the token goes in `headers`: a refused share is only that
    /// share's answer, never the end of the fleet session.
    func shareCall(_ method: String, _ p: String, _ json: JSONValue? = nil) async throws -> JSONValue {
        try await request(method, path(p), json: json, headers: ["Authorization": "Bearer \(token())"])
    }

    /// A ticket for a file's live room (`POST /v1/s/:id/live`, #5721). Nekko Cloud hands one out only while editing
    /// together is on for the file's owner; `view` asks to watch. Someone let in without an account asks as they opened it.
    func liveTicket(_ id: String, view: Bool, resume: LiveResume?) async throws -> LiveTicket {
        guard let t = (signedIn ? secrets.get("cloud.token") : nil) ?? secrets.get("cloud.visitor") else { throw LiveRefused(status: 401) }
        var body: [String: JSONValue] = [:]
        if view { body["view"] = true }
        if let resume { body["resume"] = ["epoch": .string(resume.epoch), "seq": .int(resume.seq)] }
        let v: JSONValue
        do { v = try await request("POST", path("/v1/s/\(id)/live"), json: .object(body), headers: ["Authorization": "Bearer \(t)"]) } catch let e as CloudError where (400..<500).contains(e.status) && e.status != 429 {
            throw LiveRefused(status: e.status)
        }
        guard let ticket = v.str("ticket"), let url = v.str("url"), let protocolName = v.str("protocol") else { throw LiveRefused(status: 404) }
        return LiveTicket(ticket: ticket, url: url, protocol: protocolName)
    }

    func saveShareRecords() { secrets.set("cloud.shares", ShareRecord.encode(shareRecords)) }

    private func supabaseConfig() async throws -> (url: String, anon: String) {
        if let s = supabase { return s }
        let v: JSONValue
        do { v = try await request("GET", path("/v1/auth/config")) } catch let e as CloudError where e.code == "sign-in-not-configured" {
            throw CloudError(message: "Nekko Cloud sign-in isn't switched on yet.")
        }
        guard let url = v.str("supabaseUrl"), let anon = v.str("supabaseAnonKey") else { throw CloudError(message: "Nekko Cloud sent no sign-in settings.") }
        supabase = (url.trimmingCharacters(in: CharacterSet(charactersIn: "/")), anon)
        return supabase!
    }

    private let retry: CloudRetry

    @discardableResult
    private func request(_ method: String, _ url: URL, json: JSONValue? = nil, token: String? = nil, headers: [String: String] = [:]) async throws -> JSONValue {
        var h = headers
        if let token { h["Authorization"] = "Bearer \(token)" }
        if json != nil { h["Content-Type"] = "application/json" }
        let generation = fleetGeneration
        let accountId = account?.id
        // An obsolete request must not disconnect a newer fleet session.
        func invalidateFleet() {
            guard let token, let accountId, generation == fleetGeneration,
                  account?.id == accountId, secrets.get("cloud.token") == token else { return }
            resetFleet()
        }
        // Only Nekko Cloud's own API is retried; a sign-in code sent twice would send two emails.
        let retries = url.host == api.host
        var connectTries = 0
        var busyTries = 0
        var status = 0
        var data = Data()
        while true {
            var back: [String: String] = [:]
            var failure: Error?
            do { (status, data, back) = try await http.exchange(method, url, headers: h, body: json.map { Data($0.serialized().utf8) }) }
            catch { failure = error }
            let stall = failure.map { CloudRetry.stall(status: nil, error: $0) }
                ?? CloudRetry.stall(status: status, code: ((try? JSONValue.parse(data)) ?? .null).str("error") ?? "")
            if retries, let stall,
               let wait = retry.wait(for: stall, path: url.path, connectTries: connectTries, busyTries: busyTries,
                                     retryAfter: CloudRetry.retryAfter(back)) {
                if stall == .connect { connectTries += 1 } else { busyTries += 1 }
                try await retry.sleep(wait)
                continue
            }
            if let failure { invalidateFleet(); throw failure }
            break
        }
        let v = (try? JSONValue.parse(data)) ?? .null
        guard (200..<300).contains(status) else {
            invalidateFleet()
            let code = v.str("error") ?? v.str("error_code") ?? ""
            // A 5xx never shows the server's own text, only ours (as on the desktop).
            let busy = (502...504).contains(status) || (status >= 500 && ["unavailable", "database-unavailable", "busy"].contains(code))
            let message = code == "account-not-available" ? "Nekko Cloud is invite-only for now. This account isn't on the list yet."
                : busy ? "Nekko Cloud is busy right now. Try again in a moment."
                : status >= 500 ? "Nekko Cloud ran into a problem. Try again in a moment."
                : v.str("message") ?? v.str("msg") ?? (status == 402 ? "Sync needs a Pro or Enterprise plan." : status == 401 ? "You're signed out of Nekko Cloud." : "Nekko Cloud answered \(status).")
            var refused = CloudError(status: status, code: code, message: message)
            refused.access = v.str("access")
            throw refused
        }
        return v
    }

    // MARK: Account management (Floop #4590)

    /// GET /v1/account/profile -- display name and email consent state.
    public func fetchProfile() async throws -> AccountProfile {
        let t = try token()
        let v = try await request("GET", path("/v1/account/profile"), token: t)
        return AccountProfile(displayName: v.str("displayName"),
                              marketing: v["marketing"]?.bool ?? false,
                              productUpdates: v["productUpdates"]?.bool ?? false)
    }

    /// Optional display-only greeting name. Never infer it from an email or accept
    /// a profile response that arrives after the authenticated session changes.
    public func fetchGreetingName() async throws -> String? {
        guard let id = account?.id else { return nil }
        let t = try token()
        let profile = try await fetchProfile()
        guard !Task.isCancelled, account?.id == id, secrets.get("cloud.token") == t else { return nil }
        return profile.displayName?.split(whereSeparator: \.isWhitespace).first.map(String.init)
    }

    /// PUT /v1/account/profile -- update email consent toggles (and optionally display name).
    public func updateProfile(marketing: Bool, productUpdates: Bool) async throws -> AccountProfile {
        let t = try token()
        let body: JSONValue = .object(["marketing": .bool(marketing), "productUpdates": .bool(productUpdates)])
        let v = try await request("PUT", path("/v1/account/profile"), json: body, token: t)
        return AccountProfile(displayName: v.str("displayName"),
                              marketing: v["marketing"]?.bool ?? false,
                              productUpdates: v["productUpdates"]?.bool ?? false)
    }

    /// GET /v1/account/sessions -- signed-in devices (api tokens).
    public func fetchSessions() async throws -> [AccountSession] {
        let t = try token()
        let v = try await request("GET", path("/v1/account/sessions"), token: t)
        let iso = ISO8601DateFormatter()
        return (v["sessions"]?.array ?? []).compactMap { s in
            guard let id = s.str("id") else { return nil }
            let created = s.str("createdAt").flatMap { iso.date(from: $0) } ?? Date.distantPast
            let lastUsed = s.str("lastUsedAt").flatMap { iso.date(from: $0) }
            return AccountSession(id: id, label: s.str("label"), createdAt: created,
                                  lastUsedAt: lastUsed, isCurrent: s["isCurrent"]?.bool ?? false,
                                  hasSyncDevice: s["hasSyncDevice"]?.bool ?? false)
        }
    }

    /// DELETE /v1/account/sessions/:id -- revoke one session by its token id.
    public func revokeSession(id: String) async throws {
        let t = try token()
        _ = try await request("DELETE", path("/v1/account/sessions/\(id)"), token: t)
    }

    /// POST /v1/account/sessions/revoke-others -- revoke every session except this one.
    public func revokeOtherSessions() async throws {
        let t = try token()
        _ = try await request("POST", path("/v1/account/sessions/revoke-others"), token: t)
    }

    /// GET /v1/account/export -- download the full GDPR data export as JSON Data.
    public func exportData() async throws -> Data {
        let t = try token()
        // The export route returns a JSON attachment (Content-Disposition: attachment).
        // Exchange directly to get the raw body bytes.
        let (status, data, _) = try await http.exchange("GET", path("/v1/account/export"),
                                                         headers: ["Authorization": "Bearer \(t)"], body: nil)
        guard (200..<300).contains(status) else {
            let v = (try? JSONValue.parse(data)) ?? .null
            let code = v.str("error") ?? ""
            let msg = code == "rate-limited" ? "You can download your data at most 3 times per hour." : "Export failed. Try again in a moment."
            throw CloudError(status: status, code: code, message: msg)
        }
        return data
    }

    /// POST /v1/account/closure -- start the 14-day grace period.
    /// Signs out locally after the server revokes all tokens.
    public func closeAccount() async throws -> Date {
        let t = try token()
        let v = try await request("POST", path("/v1/account/closure"), token: t)
        let iso = ISO8601DateFormatter()
        let deleteAt = v.str("deleteAt").flatMap { iso.date(from: $0) } ?? Date()
        await signOut()
        return deleteAt
    }

    /// POST /v1/account/closure/cancel -- reopen the account during the grace period.
    public func cancelClosure() async throws {
        let t = try token()
        _ = try await request("POST", path("/v1/account/closure/cancel"), token: t)
        // Refresh account state so closing is cleared.
        try await refresh()
    }

    /// DELETE /v1/account -- immediate hard deletion; signs out locally.
    public func deleteAccount() async throws {
        let t = try token()
        _ = try await request("DELETE", path("/v1/account"), token: t)
        await signOut()
    }

    // MARK: Passkeys (#4648, decision 0176)

    /// GET /v1/account/passkeys -- the account's passkeys, and whether to offer or remind.
    public func passkeys() async throws -> PasskeyState {
        Self.passkeyState(try await request("GET", path("/v1/account/passkeys"), token: try token()))
    }

    /// Makes a passkey for the signed-in account through the system, then stores its public key.
    /// A closed sheet throws `PasskeyCancelled`.
    @discardableResult
    public func addPasskey(name: String, using authorizer: PasskeyAuthorizer) async throws -> Passkey {
        let t = try token()
        let opt = try await request("POST", path("/v1/account/passkeys/options"), json: .object([:]), token: t)
        guard let challengeId = opt.str("challengeId"), let options = opt["options"], let req = PasskeyMapping.registrationRequest(options) else {
            throw CloudError(message: "Nekko Cloud sent no passkey settings. Try again.")
        }
        let result = try await authorizer.register(req)
        let body: JSONValue = .object(["challengeId": .string(challengeId), "response": PasskeyMapping.registrationResponse(result), "name": .string(name)])
        let v = try await request("POST", path("/v1/account/passkeys"), json: body, token: t)
        return Self.passkeyState(.object(["passkeys": .array(v["passkey"].map { [$0] } ?? [])])).passkeys.first
            ?? Passkey(id: "", name: name, createdAt: nil, lastUsedAt: nil, synced: false)
    }

    /// DELETE /v1/account/passkeys/:id. The email code still works, so nothing else changes.
    public func removePasskey(id: String) async throws {
        _ = try await request("DELETE", path("/v1/account/passkeys/\(id)"), token: try token())
    }

    /// PATCH /v1/account/passkeys/:id
    public func renamePasskey(id: String, name: String) async throws {
        _ = try await request("PATCH", path("/v1/account/passkeys/\(id)"), json: .object(["name": .string(name)]), token: try token())
    }

    public enum PasskeyPrompt: String, Sendable { case offered, later }

    /// POST /v1/account/passkeys/prompt -- "offered": the step was shown; "later": the reminder was put off (30 days, and for good the second time).
    public func markPasskeyPrompt(_ action: PasskeyPrompt) async throws {
        _ = try await request("POST", path("/v1/account/passkeys/prompt"), json: .object(["action": .string(action.rawValue)]), token: try token())
    }

    /// Signs in with a passkey: the person's own device picks the account. `autofill` waits for the email field's suggestion.
    /// Ends where a completed email code does. A closed sheet throws `PasskeyCancelled`.
    public func signInWithPasskey(using authorizer: PasskeyAuthorizer, autofill: Bool = false) async throws {
        let opt = try await request("POST", path("/v1/auth/passkey/options"), json: .object([:]))
        guard let challengeId = opt.str("challengeId"), let options = opt["options"], let req = PasskeyMapping.assertionRequest(options) else {
            throw CloudError(message: "Nekko Cloud sent no passkey settings. Try again.")
        }
        let result = try await authorizer.assert(req, autofill: autofill)
        let body: JSONValue = .object(["challengeId": .string(challengeId), "response": PasskeyMapping.assertionResponse(result), "label": .string(deviceLabel)])
        try await finishSession(try await request("POST", path("/v1/auth/passkey/verify"), json: body))
    }
}

public struct CloudError: Error, Equatable, LocalizedError {
    public var status = 0
    public var code = ""
    public var message: String
    /// Who a refused share is for (`people`, `org` or `link`), when the answer says.
    public var access: String?
    public var errorDescription: String? { message }
    public init(status: Int = 0, code: String = "", message: String) { self.status = status; self.code = code; self.message = message }
}

/// HTTP for the cloud model, so tests can answer without a network.
public protocol CloudHTTP: Sendable {
    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data)
    /// `send` with the answer's headers (names lowercased), for `Retry-After`. Defaults to `send` and no headers.
    func exchange(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data, [String: String])
}

public extension CloudHTTP {
    func exchange(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data, [String: String]) {
        let (status, data) = try await send(method, url, headers: headers, body: body)
        return (status, data, [:])
    }
}

public struct URLSessionCloudHTTP: CloudHTTP {
    public init() {}

    public func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        let (status, data, _) = try await exchange(method, url, headers: headers, body: body)
        return (status, data)
    }

    public func exchange(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data, [String: String]) {
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = method
        req.httpBody = body
        headers.forEach { req.setValue($1, forHTTPHeaderField: $0) }
        let (data, res) = try await URLSession.shared.data(for: req)
        let http = res as? HTTPURLResponse
        var back: [String: String] = [:]
        if let ra = http?.value(forHTTPHeaderField: "Retry-After") { back["retry-after"] = ra }
        return (http?.statusCode ?? 0, data, back)
    }
}

extension CloudSync.Account: Codable {}
extension CloudSync.AccountClosing: Codable {}
