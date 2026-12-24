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
@MainActor
enum LibraryShareFixture {
    static func cloud(_ args: [String]) -> CloudSync {
        let secrets = Secrets()
        let plan = args.contains("-uiTestSharePlan") ? "free" : "pro"
        let link = args.contains("-uiTestSharedLinkSignIn")
        if !args.contains("-uiTestShareSignedOut"), !link {
            secrets.set("cloud.token", "fixture-token")
            secrets.set("cloud.state", """
            {"account":\(Server.account(plan)),"keysAccount":"fixture-account","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false,"zReady":null,"zCatchup":null,"machines":false,"library":\(plan == "pro"),"libraryBackfilled":true}
            """)
        }
        let server = Server(plan: plan, offline: args.contains("-uiTestShareOffline"))
        if args.contains("-uiTestShareInvited") {
            let id = "FixtureShare0000000002"
            let people = "[{\"email\":\"mika@acme.example\",\"name\":\"Mika Tanaka\",\"role\":\"viewer\",\"opened\":true},{\"email\":\"ren@acme.example\",\"name\":\"Ren Sato\",\"role\":\"viewer\",\"opened\":false}]"
            secrets.set("cloud.shares", "{\"fx-notes\":{\"id\":\"\(id)\",\"key\":\"\(LibraryFixture.vectorKey)\",\"revision\":1,\"digest\":\"\",\"people\":\(people)}}")
            server.seed(id)
        }
        return CloudSync(api: URL(string: "https://fixture.invalid")!, http: server, secrets: secrets, files: nil, deviceLabel: "Test iPhone",
                         key: { fatalError("The share fixture does not use sync keys") })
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
        }
        private static let known = [("mika@acme.example", "Mika Tanaka"), ("ren@acme.example", "Ren Sato")]

        private let lock = NSLock()
        private let plan: String
        private var offline: Bool
        private var shares: [String: Share] = [:]

        init(plan: String, offline: Bool) {
            self.plan = plan
            self.offline = offline
        }

        static func account(_ plan: String) -> String {
            "{\"id\":\"fixture-account\",\"email\":\"alex@example.com\",\"plan\":\"\(plan)\",\"canSync\":false,\"features\":{\"library-cloud\":\(plan == "pro")}}"
        }

        func seed(_ id: String) {
            shares[id] = Share(people: Self.known.map { Person(email: $0.0, name: $0.1, role: "viewer", opened: $0.0.hasPrefix("mika")) })
        }

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            let sent = body.flatMap { try? JSONValue.parse($0) } ?? .null
            let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value ?? ""
            let (status, answer) = try lock.withLock { try self.answer(method, url.path, sent, q, headers["Authorization"] ?? "") }
            return (status, Data(answer.utf8))
        }

        private func detail(_ id: String, _ s: Share, emailed: Int = 0) -> String {
            let people = s.people.map { p in
                "{\"email\":\"\(p.email)\",\"name\":\(p.name.map { "\"\($0)\"" } ?? "null"),\"role\":\"\(p.role)\",\"openedAt\":\(p.opened ? "\"2026-12-24T00:00:00Z\"" : "null")}"
            }
            let org = s.access == "org" ? "{\"id\":\"org-1\",\"name\":\"Acme\"}" : "null"
            return "{\"id\":\"\(id)\",\"revision\":\(s.revision),\"deletedAt\":\(s.stopped ? "\"2026-12-24T00:00:00Z\"" : "null"),\"access\":\"\(s.access)\",\"linkRole\":\"viewer\",\"org\":\(org),\"people\":[\(people.joined(separator: ","))],\"emailed\":\(emailed)}"
        }

        private func answer(_ method: String, _ path: String, _ body: JSONValue, _ q: String, _ auth: String) throws -> (Int, String) {
            switch path {
            case "/v1/auth/config": return (200, "{\"supabaseUrl\":\"https://auth.fixture.invalid\",\"supabaseAnonKey\":\"anon\"}")
            case "/auth/v1/otp": return (200, "{}")
            case "/auth/v1/verify":
                guard body.str("token") == "123456" else { return (403, "{\"error\":\"bad\"}") }
                return (200, "{\"access_token\":\"\(body.str("email") ?? "")\"}")
            case "/v1/auth/session": return (201, "{\"token\":\"fixture-token\",\"account\":\(Self.account(plan))}")
            case "/v1/auth/me": return (200, "{\"account\":\(Self.account(plan))}")
            case "/v1/auth/passkey/options": throw URLError(.notConnectedToInternet)
            default: break
            }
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
                case "account": return (200, "{\"token\":\"joined\",\"account\":\(Self.account(plan))}")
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
            case ("PUT", "access"): s.access = body.str("access") ?? s.access
            case ("PUT", "people"):
                let had = s.people
                s.people = (body["people"]?.array ?? []).compactMap { p in
                    guard let email = p.str("email") else { return nil }
                    return had.first { $0.email == email }
                        ?? Person(email: email, name: Self.known.first { $0.0 == email }?.1, role: p.str("role") ?? "viewer", opened: false)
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
