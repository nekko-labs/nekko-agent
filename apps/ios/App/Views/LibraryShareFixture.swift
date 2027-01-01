#if DEBUG
import Foundation
import NekkoKit
import NekkoProtocol

/// A stand-in Nekko Cloud for sharing and joining (#5711) on the Library fixture. It answers from memory as
/// `apps/nekko-agent-api/src/shares.ts` does: no network, no email, no Keychain.
///
/// `-uiTestShareSignedOut` starts signed out, `-uiTestSharePlan` on a plan without sharing, `-uiTestShareOffline` fails
/// the first Send, and `-uiTestShareInvited` has Launch notes shared already. For a share link, the address decides:
/// mika@acme.example is new and invited, gone@acme.example was invited before it stopped, and any other is not on it.
///
/// Can edit (#5733): `-uiTestCanEdit` has osaka-weekend.md shared with this iPhone to change. What happens on the first
/// send is `-uiTestCanEditMerged` (someone saved another line meanwhile), `Conflict` (the same line), `Refused` (Can edit
/// was taken away) or `Offline`. `-uiTestCanEditOwner` is the other side: someone changed Launch notes, which this iPhone
/// shared, and `OwnerConflict` changed the line the computer did.
///
/// Writing together (#5721): any `-uiTestLive` flag switches it on for this account. `-uiTestLive` has Mika writing and Ren
/// viewing in osaka-weekend.md; once this iPhone types, Mika does too. `Offline` then cuts the connection, and `Refused`
/// takes Can edit away. `-uiTestLiveOwner` is the iPhone that shared Launch notes, watching Mika. `-uiTestLiveTour` is only
/// the tour's own steps.
@MainActor
enum LibraryShareFixture {
    private static var made: CloudSync?

    /// One stand-in service per launch. SwiftUI builds the fixture view again and again, and a second service would
    /// leave `server`, and what a test does to it, pointing at one the page never talks to.
    static func cloud(_ args: [String]) -> CloudSync {
        if let made { return made }
        let cloud = build(args)
        made = cloud
        return cloud
    }

    private static func build(_ args: [String]) -> CloudSync {
        let secrets = Secrets()
        let plan = args.contains("-uiTestSharePlan") ? "free" : "pro"
        let link = args.contains("-uiTestSharedLinkSignIn")
        if !args.contains("-uiTestShareSignedOut"), !link {
            secrets.set("cloud.token", "fixture-token")
            secrets.set("cloud.state", """
            {"account":\(Server.account(plan)),"keysAccount":"fixture-account","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false,"zReady":null,"zCatchup":null,"machines":false,"library":\(plan == "pro"),"libraryBackfilled":true,"together":\(together(args))}
            """)
        }
        let server = Server(plan: plan, offline: args.contains("-uiTestShareOffline"))
        server.together = together(args)
        self.server = server
        if args.contains("-uiTestShareInvited") {
            let id = "FixtureShare0000000002"
            let people = "[{\"email\":\"mika@acme.example\",\"name\":\"Mika Tanaka\",\"role\":\"viewer\",\"opened\":true},{\"email\":\"ren@acme.example\",\"name\":\"Ren Sato\",\"role\":\"viewer\",\"opened\":false}]"
            secrets.set("cloud.shares", "{\"fx-notes\":{\"id\":\"\(id)\",\"key\":\"\(LibraryFixture.vectorKey)\",\"revision\":1,\"digest\":\"\",\"people\":\(people)}}")
            server.seed(id)
        }
        if args.contains(where: { $0.hasPrefix("-uiTestCanEditOwner") }) {
            let id = "FixtureShare0000000002"
            secrets.set("cloud.shares", "{\"fx-notes\":{\"id\":\"\(id)\",\"key\":\"\(LibraryFixture.vectorKey)\",\"revision\":1,\"digest\":\"\",\"people\":[]}}")
            server.seed(id, texts: args.contains("-uiTestCanEditOwnerConflict") ? [notes.replacingOccurrences(of: "Tuesday", with: "Monday"), notes.replacingOccurrences(of: "Tuesday", with: "Thursday")]
                : [notes, notes.replacingOccurrences(of: "- Tell the team", with: "- Tell the team, and Ren")])
        } else if let on = args.first(where: { $0.hasPrefix("-uiTestCanEdit") }) {
            server.seed(sharedId, texts: [weekend])
            server.onSend = String(on.dropFirst("-uiTestCanEdit".count))
        }
        if args.contains("-uiTestLiveOwner") {
            let id = "FixtureShare0000000002"
            secrets.set("cloud.shares", "{\"fx-notes\":{\"id\":\"\(id)\",\"key\":\"\(LibraryFixture.vectorKey)\",\"revision\":1,\"digest\":\"\",\"people\":[]}}")
            server.seed(id, texts: [notes])
            server.room = room(id, notes, args)
        } else if args.contains(where: { $0.hasPrefix("-uiTestLive") }), !args.contains("-uiTestLiveTour") {
            server.seed(sharedId, texts: [weekend])
            server.room = room(sharedId, weekend, args)
        }
        return CloudSync(api: URL(string: "https://fixture.invalid")!, http: server, secrets: secrets, files: nil, deviceLabel: "Test iPhone",
                         key: { fatalError("The share fixture does not use sync keys") })
    }

    private static func together(_ args: [String]) -> Bool { args.contains { $0.hasPrefix("-uiTestLive") } }

    // MARK: Writing together

    private static var liveRoom: StandInRoom?
    private static var guests: [StandInGuest] = []

    /// The file's room with Mika writing and Ren viewing in it. What the others do waits for this iPhone.
    private static func room(_ id: String, _ text: String, _ args: [String]) -> StandInRoom {
        // SwiftUI builds the fixture view again and again, and each build comes here: one room, or the tickets this
        // iPhone is given belong to a room it does not talk to.
        if let liveRoom { return liveRoom }
        let room = StandInRoom()
        liveRoom = room
        guests = [("Mika", "editor"), ("Ren", "viewer")].compactMap {
            try? StandInGuest(room, $0.0, role: $0.1, share: id, key: LibraryFixture.vectorKey, text: text)
        }
        let owner = args.contains("-uiTestLiveOwner")
        var acted = false
        room.said = { who, what in
            guard who == me, what == "update", !acted else { return }
            acted = true
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1))
                if args.contains("-uiTestLiveOffline") {
                    room.up = false
                    room.cut(me)
                } else if args.contains("-uiTestLiveRefused") {
                    server?.refuse()
                    room.role(me, "viewer")
                } else { guests.first?.write(", then the castle", after: "Okonomiyaki on Friday") }
            }
        }
        Task { @MainActor in
            // Once this iPhone has opened the file.
            while !seated { try? await Task.sleep(for: .milliseconds(200)) }
            try? await Task.sleep(for: .seconds(2))
            if owner { guests.first?.write(", and Ren", after: "Tell the team") } else { guests.first?.point("Okonomiyaki", select: true) }
        }
        return room
    }

    nonisolated static let me = "Alex"
    private static var seated = false
    private static weak var server: Server?

    fileprivate static func admit(_ role: String, _ body: JSONValue) -> JSONValue? {
        guard let liveRoom else { return nil }
        seated = true
        return liveRoom.admit(me, me, role: role, body)
    }

    nonisolated static let sharedId = "FixtureShare0000000003"
    nonisolated static let notes = "# Launch notes\n\nShip on Tuesday.\n\n- Write the post\n- Tell the team\n"
    nonisolated static let weekend = "# Osaka weekend\n\nTrains leave at 9:40.\n\n- Okonomiyaki on Friday\n- Aquarium on Saturday\n"

    /// The copies and their editor, for the flags above.
    static func edits(_ cloud: CloudSync) async -> SharedEdits {
        let files = LibraryFileStore(folder: "SharedWithYou-fixture")
        files.removeAll()
        let copies = SharedWithYou(files: files, index: nil, pace: {})
        let edits = SharedEdits(cloud: cloud, copies: copies)
        edits.live = liveRoom
        if let link = SharedLink(id: sharedId, key: LibraryFixture.vectorKey) {
            await copies.open(link) { try await cloud.fetchShare($0) }
            // Only listed: the test opens it.
            copies.opened = nil
            copies.dismiss()
        }
        return edits
    }

    private final class Secrets: SecureStore, @unchecked Sendable {
        private let lock = NSLock()
        private var values: [String: String] = [:]
        func get(_ key: String) -> String? { lock.withLock { values[key] } }
        func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
    }

    private final class Server: CloudHTTP, @unchecked Sendable {
        private struct Person {
            let email: String
            let name: String?
            let role: String
            let opened: Bool
        }
        private struct Share {
            var access = "people"
            var revision: Int64 = 1
            var people: [Person] = []
            var stopped = false
            var linkRole = "viewer"
            /// Each version, sealed, when the scenario needs what is in them.
            var blobs: [String] = []
        }
        private static let known = [("mika@acme.example", "Mika Tanaka"), ("ren@acme.example", "Ren Sato")]

        private let lock = NSLock()
        private let plan: String
        private var offline: Bool
        private var shares: [String: Share] = [:]
        /// What the first send of an edit runs into.
        var onSend = ""
        private var mayEdit = true
        /// The account has writing together.
        var together = false
        /// The room `POST /v1/s/:id/live` lets this iPhone into.
        var room: StandInRoom?

        init(plan: String, offline: Bool) {
            self.plan = plan
            self.offline = offline
        }

        func refuse() { lock.withLock { mayEdit = false } }

        static func account(_ plan: String, together: Bool = false) -> String {
            "{\"id\":\"fixture-account\",\"email\":\"alex@example.com\",\"plan\":\"\(plan)\",\"canSync\":false,\"features\":{\"library-cloud\":\(plan == "pro"),\"library-multiplayer\":\(together)}}"
        }

        func seed(_ id: String) {
            shares[id] = Share(people: Self.known.map { Person(email: $0.0, name: $0.1, role: "viewer", opened: $0.0.hasPrefix("mika")) })
        }

        private static func seal(_ text: String, _ name: String) -> String {
            let key = Data((0..<32).map { UInt8($0) }) // LibraryFixture.vectorKey
            return (try? SharedSeal.seal(SharedFile(name: name, type: "text/markdown", bytes: Data(text.utf8)), key: key)) ?? ""
        }

        func seed(_ id: String, texts: [String]) {
            seed(id)
            shares[id]?.blobs = texts.map { Self.seal($0, id == LibraryShareFixture.sharedId ? "osaka-weekend.md" : "launch-notes.md") }
            shares[id]?.revision = Int64(texts.count)
        }

        /// A share whose versions matter: read, saved over the version it came from, and its older versions.
        private func edited(_ method: String, _ path: String, _ body: JSONValue) throws -> (Int, String)? {
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count > 2, var s = shares[parts[2]], !s.blobs.isEmpty else { return nil }
            let id = parts[2]
            func blob(_ n: Int) -> (Int, String) {
                (200, "{\"blob\":\"\(s.blobs[n - 1])\",\"revision\":\(n),\"role\":\"\(mayEdit ? "editor" : "viewer")\"}")
            }
            if parts[1] == "s" { return blob(s.blobs.count) }
            if parts.count > 3, parts[3] == "versions" {
                // As the service does: only an editor lists versions, so a taken-away Can edit shows up as a refusal.
                guard parts.count > 4 else { return mayEdit ? (200, "{\"current\":{\"revision\":\(s.blobs.count)},\"versions\":[]}") : (404, "{\"error\":\"not-found\"}") }
                let n = Int(parts[4]) ?? 0
                return n > 0 && n < s.blobs.count ? blob(n) : (404, "{\"error\":\"not-found\"}")
            }
            guard method == "PUT", parts.count == 3 else { return nil }
            let weekend = LibraryShareFixture.weekend
            switch onSend {
            case "Offline": throw URLError(.notConnectedToInternet)
            case "Refused": mayEdit = false
            case "Merged": s.blobs.append(Self.seal(weekend.replacingOccurrences(of: "Saturday", with: "Sunday"), "osaka-weekend.md"))
            case "Conflict": s.blobs.append(Self.seal(weekend.replacingOccurrences(of: "# Osaka weekend", with: "# Osaka, 9 to 11 May"), "osaka-weekend.md"))
            default: break
            }
            onSend = ""
            defer { shares[id] = s }
            s.revision = Int64(s.blobs.count)
            guard mayEdit else { return (404, "{\"error\":\"not-found\"}") }
            guard body.long("revision") == s.revision else { return (409, "{\"error\":\"conflict\"}") }
            s.blobs.append(body.str("blob") ?? "")
            s.revision += 1
            return (200, "{\"id\":\"\(id)\",\"revision\":\(s.revision)}")
        }

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            let sent = body.flatMap { try? JSONValue.parse($0) } ?? .null
            if url.path.hasPrefix("/v1/s/"), url.path.hasSuffix("/live") {
                let role = lock.withLock { mayEdit } ? "editor" : "viewer"
                guard room != nil, let ticket = await LibraryShareFixture.admit(role, sent) else { return (404, Data("{\"error\":\"not-found\"}".utf8)) }
                return (200, Data(ticket.serialized().utf8))
            }
            let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value ?? ""
            let (status, answer) = try lock.withLock { try self.answer(method, url.path, sent, q, headers["Authorization"] ?? "") }
            return (status, Data(answer.utf8))
        }

        private func detail(_ id: String, _ s: Share, emailed: Int = 0) -> String {
            let people = s.people.map { p in
                "{\"email\":\"\(p.email)\",\"name\":\(p.name.map { "\"\($0)\"" } ?? "null"),\"role\":\"\(p.role)\",\"openedAt\":\(p.opened ? "\"2026-12-24T00:00:00Z\"" : "null")}"
            }
            let org = s.access == "org" ? "{\"id\":\"org-1\",\"name\":\"Acme\"}" : "null"
            return "{\"id\":\"\(id)\",\"revision\":\(s.revision),\"deletedAt\":\(s.stopped ? "\"2026-12-24T00:00:00Z\"" : "null"),\"access\":\"\(s.access)\",\"linkRole\":\"\(s.linkRole)\",\"org\":\(org),\"people\":[\(people.joined(separator: ","))],\"emailed\":\(emailed)}"
        }

        private func answer(_ method: String, _ path: String, _ body: JSONValue, _ q: String, _ auth: String) throws -> (Int, String) {
            switch path {
            case "/v1/auth/config": return (200, "{\"supabaseUrl\":\"https://auth.fixture.invalid\",\"supabaseAnonKey\":\"anon\"}")
            case "/auth/v1/otp": return (200, "{}")
            case "/auth/v1/verify":
                guard body.str("token") == "123456" else { return (403, "{\"error\":\"bad\"}") }
                return (200, "{\"access_token\":\"\(body.str("email") ?? "")\"}")
            case "/v1/auth/session": return (201, "{\"token\":\"fixture-token\",\"account\":\(Self.account(plan, together: together))}")
            case "/v1/auth/me": return (200, "{\"account\":\(Self.account(plan, together: together))}")
            case "/v1/auth/passkey/options": throw URLError(.notConnectedToInternet)
            default: break
            }
            if let answer = try edited(method, path, body) { return answer }
            if path.hasPrefix("/v1/s/") { return join(path, body, auth) }
            if path.hasPrefix("/v1/shares") { return try share(method, path, body, q) }
            return (200, "{\"currentKeyId\":null,\"devices\":[]}")
        }

        private func join(_ path: String, _ body: JSONValue, _ auth: String) -> (Int, String) {
            guard path.hasSuffix("/open") else {
                if auth.contains("visitor_") || auth.contains("joined") {
                    return (200, "{\"blob\":\"\(LibraryFixture.vectorBlob)\",\"revision\":1}")
                }
                return auth.isEmpty ? (401, "{\"error\":\"sign-in\",\"access\":\"people\"}") : (403, "{\"error\":\"no-access\"}")
            }
            switch body.str("accessToken") {
            case "gone@acme.example": return (410, "{\"error\":\"no-longer-shared\"}")
            case "mika@acme.example":
                switch body.str("as") {
                case "account": return (200, "{\"token\":\"joined\",\"account\":\(Self.account(plan, together: together))}")
                case "guest": return (200, "{\"token\":\"visitor_\(String(repeating: "v", count: 43))\"}")
                default: return (200, "{\"choose\":true,\"email\":\"mika@acme.example\"}")
                }
            default: return (403, "{\"error\":\"no-access\"}")
            }
        }

        private func share(_ method: String, _ path: String, _ body: JSONValue, _ q: String) throws -> (Int, String) {
            if path == "/v1/shares/suggest" {
                let people = Self.known.filter { !q.isEmpty && ($0.0.hasPrefix(q) || $0.1.lowercased().contains(q)) }
                    .map { "{\"email\":\"\($0.0)\",\"name\":\"\($0.1)\",\"org\":\"Acme\"}" }
                return (200, "{\"people\":[\(people.joined(separator: ","))],\"orgs\":[{\"id\":\"org-1\",\"name\":\"Acme\"}]}")
            }
            if path == "/v1/shares" {
                if offline {
                    offline = false
                    throw URLError(.notConnectedToInternet)
                }
                let id = "FixtureShare000000001\(shares.count)"
                shares[id] = Share(access: body.str("access") ?? "people")
                return (201, "{\"id\":\"\(id)\",\"revision\":1}")
            }
            let parts = path.split(separator: "/").map(String.init)
            guard parts.count > 2, var s = shares[parts[2]] else { return (404, "{\"error\":\"not-found\"}") }
            let id = parts[2]
            var emailed = 0
            switch (method, parts.count > 3 ? parts[3] : "") {
            case ("PUT", ""): s.revision += 1
            case ("PUT", "access"):
                s.access = body.str("access") ?? s.access
                s.linkRole = body.str("linkRole") ?? s.linkRole
            case ("PUT", "people"):
                let had = s.people
                s.people = (body["people"]?.array ?? []).compactMap { p in
                    guard let email = p.str("email") else { return nil }
                    let old = had.first { $0.email == email }
                    return Person(email: email, name: old?.name ?? Self.known.first { $0.0 == email }?.1, role: p.str("role") ?? "viewer", opened: old?.opened ?? false)
                }
                if body["notify"] != nil { emailed = s.people.filter { p in !had.contains { $0.email == p.email } }.count }
            case ("DELETE", ""): s.stopped = true
            case ("POST", "restore"): s.stopped = false
            default: break
            }
            shares[id] = s
            return (200, detail(id, s, emailed: emailed))
        }
    }
}
#endif
