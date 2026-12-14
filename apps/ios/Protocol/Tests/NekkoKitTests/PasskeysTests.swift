import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Passkeys on the iPhone (#4648): the server's options read into requests, the system's credential
/// turned back into the server's JSON, and the account calls. The system sheet itself is a canned
/// authorizer; a real-device ceremony is not covered here.
@MainActor
final class PasskeysTests: XCTestCase {
    private func b64(_ bytes: [UInt8]) -> String { SyncCrypto.base64url(Data(bytes)) }

    // MARK: Mapping

    func testRegistrationOptionsBecomeARequest() throws {
        let options = try JSONValue.parse(Data("""
        {"rp":{"id":"nekkoagent.com","name":"Nekko Agent"},"challenge":"\(b64([1, 2, 250]))",
         "user":{"id":"\(b64([9, 8, 7]))","name":"mika@example.com","displayName":"mika@example.com"},
         "excludeCredentials":[{"id":"\(b64([4, 4]))","type":"public-key"}],"pubKeyCredParams":[{"alg":-7,"type":"public-key"}]}
        """.utf8))
        let r = try XCTUnwrap(PasskeyMapping.registrationRequest(options))
        XCTAssertEqual(r.rpId, "nekkoagent.com")
        XCTAssertEqual(r.challenge, Data([1, 2, 250]))
        XCTAssertEqual(r.userId, Data([9, 8, 7]))
        XCTAssertEqual(r.userName, "mika@example.com")
        XCTAssertEqual(r.excluded, [Data([4, 4])])
    }

    func testRegistrationOptionsMissingPiecesAreRefused() throws {
        for json in ["{}", "{\"rp\":{\"id\":\"nekkoagent.com\"},\"challenge\":\"AQ\"}", "{\"rp\":{\"id\":\"\"},\"challenge\":\"AQ\",\"user\":{\"id\":\"AQ\"}}",
                     "{\"rp\":{\"id\":\"nekkoagent.com\"},\"challenge\":\"not base64!\",\"user\":{\"id\":\"AQ\"}}"] {
            XCTAssertNil(PasskeyMapping.registrationRequest(try JSONValue.parse(Data(json.utf8))), json)
        }
    }

    func testSignInOptionsBecomeARequestWithNoAllowedList() throws {
        let options = try JSONValue.parse(Data("{\"rpId\":\"nekkoagent.com\",\"challenge\":\"\(b64([5, 6]))\",\"userVerification\":\"required\",\"timeout\":60000}".utf8))
        let r = try XCTUnwrap(PasskeyMapping.assertionRequest(options))
        XCTAssertEqual(r, PasskeyAssertionRequest(rpId: "nekkoagent.com", challenge: Data([5, 6]), allowed: []))
        XCTAssertNil(PasskeyMapping.assertionRequest(.object(["challenge": .string("AQ")])))
    }

    func testRegistrationResultIsTheServersResponseShape() {
        let v = PasskeyMapping.registrationResponse(PasskeyRegistrationResult(credentialId: Data([0xfb, 0xff]), clientDataJSON: Data("{}".utf8), attestationObject: Data([1, 2, 3])))
        XCTAssertEqual(v.str("id"), "-_8")
        XCTAssertEqual(v.str("rawId"), "-_8")
        XCTAssertEqual(v.str("type"), "public-key")
        XCTAssertEqual(v["response"]?.str("clientDataJSON"), SyncCrypto.base64url(Data("{}".utf8)))
        XCTAssertEqual(v["response"]?.str("attestationObject"), "AQID")
        XCTAssertEqual(v["response"]?["transports"]?.array?.compactMap(\.string), ["internal", "hybrid"])
        XCTAssertFalse(v.serialized().contains("="), "base64url carries no padding")
    }

    func testAssertionResultIsTheServersResponseShape() {
        let v = PasskeyMapping.assertionResponse(PasskeyAssertionResult(credentialId: Data([1]), clientDataJSON: Data([2]), authenticatorData: Data([3]), signature: Data([4]), userId: Data([5])))
        XCTAssertEqual(v["response"]?.str("authenticatorData"), "Aw")
        XCTAssertEqual(v["response"]?.str("signature"), "BA")
        XCTAssertEqual(v["response"]?.str("userHandle"), "BQ")
        let none = PasskeyMapping.assertionResponse(PasskeyAssertionResult(credentialId: Data([1]), clientDataJSON: Data([2]), authenticatorData: Data([3]), signature: Data([4]), userId: nil))
        XCTAssertNil(none["response"]?["userHandle"])
    }

    func testCopyNamesWhatUnlocksThePhone() {
        XCTAssertEqual(PasskeyCopy.offer(.faceID), "We strongly recommend using a passkey to protect your data against quickly evolving hackers. It's as easy as one button to add, and you can use your Face ID.")
        XCTAssertTrue(PasskeyCopy.offer(.touchID).hasSuffix("your Touch ID."))
        XCTAssertTrue(PasskeyCopy.offer(.screenLock).hasSuffix("your screen lock."))
        XCTAssertFalse((PasskeyCopy.offer(.faceID) + PasskeyCopy.title + PasskeyCopy.cancelled).contains("\u{2014}"))
    }

    func testTheStateReadsTheServersList() throws {
        let s = CloudSync.passkeyState(try JSONValue.parse(Data("""
        {"passkeys":[{"id":"p1","name":"Passkey on iPhone","createdAt":"2026-12-10T09:00:00.000Z","lastUsedAt":null,"synced":true}],"max":10,"offer":false,"reminder":true}
        """.utf8)))
        XCTAssertEqual(s.passkeys.map(\.name), ["Passkey on iPhone"])
        XCTAssertNotNil(s.passkeys[0].createdAt)
        XCTAssertNil(s.passkeys[0].lastUsedAt)
        XCTAssertTrue(s.passkeys[0].synced)
        XCTAssertTrue(s.reminder)
        XCTAssertFalse(s.offer)
    }

    // MARK: Account calls

    private func cloud(signedIn: Bool = true, _ http: PasskeyHTTP) -> (CloudSync, PasskeySecrets) {
        let secrets = PasskeySecrets()
        if signedIn { secrets.set("cloud.token", "nk_test") }
        let c = CloudSync(api: URL(string: "https://api.test")!, http: http, secrets: secrets, files: nil, deviceLabel: "Test iPhone", key: { fatalError("no keys here") })
        return (c, secrets)
    }

    func testListRemoveAndPromptUseTheRoutesWithTheDeviceToken() async throws {
        let http = PasskeyHTTP { method, url, headers, body in
            XCTAssertEqual(headers["Authorization"], "Bearer nk_test")
            switch (method, url.path) {
            case ("GET", "/v1/account/passkeys"): return (200, Data("{\"passkeys\":[],\"max\":10,\"offer\":true,\"reminder\":false}".utf8))
            case ("DELETE", "/v1/account/passkeys/p1"): return (204, Data())
            case ("PATCH", "/v1/account/passkeys/p1"): XCTAssertEqual(String(data: body ?? Data(), encoding: .utf8), "{\"name\":\"Work\"}"); return (204, Data())
            case ("POST", "/v1/account/passkeys/prompt"): return (204, Data())
            default: XCTFail("\(method) \(url.path)"); return (404, Data())
            }
        }
        let (c, _) = cloud(http)
        let state = try await c.passkeys()
        XCTAssertTrue(state.offer)
        try await c.removePasskey(id: "p1")
        try await c.renamePasskey(id: "p1", name: "Work")
        try await c.markPasskeyPrompt(.later)
        try await c.markPasskeyPrompt(.offered)
        let prompts = http.calls.filter { $0.1 == "/v1/account/passkeys/prompt" }.compactMap { $0.2 }
        XCTAssertEqual(prompts, ["{\"action\":\"later\"}", "{\"action\":\"offered\"}"])
    }

    func testAddingAPasskeyAsksTheSystemThenStoresTheAnswer() async throws {
        let http = PasskeyHTTP { method, url, _, body in
            if url.path == "/v1/account/passkeys/options" {
                return (200, Data("{\"challengeId\":\"c1\",\"options\":{\"rp\":{\"id\":\"nekkoagent.com\"},\"challenge\":\"AQI\",\"user\":{\"id\":\"AQ\",\"name\":\"mika@example.com\"}}}".utf8))
            }
            XCTAssertEqual(url.path, "/v1/account/passkeys")
            let sent = try! JSONValue.parse(body ?? Data())
            XCTAssertEqual(sent.str("challengeId"), "c1")
            XCTAssertEqual(sent.str("name"), "Passkey on iPhone")
            XCTAssertEqual(sent["response"]?["response"]?.str("attestationObject"), "Bw")
            return (201, Data("{\"passkey\":{\"id\":\"p9\",\"name\":\"Passkey on iPhone\",\"createdAt\":\"2026-12-10T09:00:00Z\",\"lastUsedAt\":null,\"synced\":true}}".utf8))
        }
        let (c, _) = cloud(http)
        let auth = CannedAuthorizer()
        let made = try await c.addPasskey(name: "Passkey on iPhone", using: auth)
        XCTAssertEqual(made.id, "p9")
        XCTAssertEqual(auth.registered, [PasskeyRegistrationRequest(rpId: "nekkoagent.com", challenge: Data([1, 2]), userName: "mika@example.com", userId: Data([1]), excluded: [])])
    }

    func testACancelledSheetStoresNothing() async throws {
        let http = PasskeyHTTP { _, url, _, _ in
            XCTAssertEqual(url.path, "/v1/account/passkeys/options", "nothing is sent after a cancel")
            return (200, Data("{\"challengeId\":\"c1\",\"options\":{\"rp\":{\"id\":\"nekkoagent.com\"},\"challenge\":\"AQI\",\"user\":{\"id\":\"AQ\",\"name\":\"a\"}}}".utf8))
        }
        let (c, _) = cloud(http)
        let auth = CannedAuthorizer()
        auth.cancel = true
        do { _ = try await c.addPasskey(name: "x", using: auth); XCTFail("should throw") } catch is PasskeyCancelled {}
        XCTAssertEqual(http.calls.count, 1)
    }

    // MARK: Sign-in

    func testSigningInWithAPasskeyEndsLikeACompletedEmailCode() async throws {
        let http = PasskeyHTTP { _, url, _, body in
            switch url.path {
            case "/v1/auth/passkey/options":
                return (200, Data("{\"challengeId\":\"c2\",\"options\":{\"rpId\":\"nekkoagent.com\",\"challenge\":\"BQY\",\"userVerification\":\"required\"}}".utf8))
            case "/v1/auth/passkey/verify":
                let sent = try! JSONValue.parse(body ?? Data())
                XCTAssertEqual(sent.str("challengeId"), "c2")
                XCTAssertEqual(sent.str("label"), "Test iPhone")
                XCTAssertEqual(sent["response"]?["response"]?.str("signature"), "BA")
                return (201, Data("{\"token\":\"nk_new\",\"account\":{\"id\":\"u1\",\"email\":\"mika@example.com\",\"plan\":\"free\",\"canSync\":false}}".utf8))
            case "/v1/auth/me":
                return (200, Data("{\"account\":{\"id\":\"u1\",\"email\":\"mika@example.com\",\"plan\":\"free\",\"canSync\":false}}".utf8))
            case "/v1/sync/state":
                return (200, Data("{}".utf8))
            default: return (404, Data())
            }
        }
        let (c, secrets) = cloud(signedIn: false, http)
        XCTAssertFalse(c.signedIn)
        let auth = CannedAuthorizer()
        try await c.signInWithPasskey(using: auth, autofill: true)
        XCTAssertEqual(auth.asserted.count, 1)
        XCTAssertEqual(auth.autofill, [true])
        XCTAssertEqual(secrets.get("cloud.token"), "nk_new")
        XCTAssertTrue(c.signedIn)
        XCTAssertEqual(c.account?.email, "mika@example.com")
        // The same state a code leaves: signed in, no keys, so sync still needs the join step.
        XCTAssertFalse(c.hasKeys)
    }

    func testARefusedPasskeyShowsTheServersWordsAndSignsNobodyIn() async throws {
        let http = PasskeyHTTP { _, url, _, _ in
            if url.path == "/v1/auth/passkey/options" {
                return (200, Data("{\"challengeId\":\"c2\",\"options\":{\"rpId\":\"nekkoagent.com\",\"challenge\":\"BQY\"}}".utf8))
            }
            return (401, Data("{\"error\":\"passkey-refused\",\"message\":\"That passkey didn't work. Use your email code instead.\"}".utf8))
        }
        let (c, secrets) = cloud(signedIn: false, http)
        do { try await c.signInWithPasskey(using: CannedAuthorizer()); XCTFail("should throw") }
        catch let e as CloudError { XCTAssertEqual(e.code, "passkey-refused"); XCTAssertEqual(e.message, "That passkey didn't work. Use your email code instead.") }
        XCTAssertNil(secrets.get("cloud.token"))
        XCTAssertFalse(c.signedIn)
    }
}

private final class PasskeySecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class PasskeyHTTP: CloudHTTP, @unchecked Sendable {
    private let respond: @Sendable (String, URL, [String: String], Data?) -> (Int, Data)
    private let lock = NSLock()
    private var log: [(String, String, String?)] = []
    init(_ respond: @escaping @Sendable (String, URL, [String: String], Data?) -> (Int, Data)) { self.respond = respond }
    var calls: [(String, String, String?)] { lock.withLock { log } }
    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        lock.withLock { log.append((method, url.path, body.flatMap { String(data: $0, encoding: .utf8) })) }
        return respond(method, url, headers, body)
    }
}

@MainActor
private final class CannedAuthorizer: PasskeyAuthorizer {
    var registered: [PasskeyRegistrationRequest] = []
    var asserted: [PasskeyAssertionRequest] = []
    var autofill: [Bool] = []
    var cancel = false
    func register(_ request: PasskeyRegistrationRequest) async throws -> PasskeyRegistrationResult {
        registered.append(request)
        if cancel { throw PasskeyCancelled() }
        return PasskeyRegistrationResult(credentialId: Data([1]), clientDataJSON: Data([2]), attestationObject: Data([7]))
    }
    func assert(_ request: PasskeyAssertionRequest, autofill: Bool) async throws -> PasskeyAssertionResult {
        asserted.append(request); self.autofill.append(autofill)
        if cancel { throw PasskeyCancelled() }
        return PasskeyAssertionResult(credentialId: Data([1]), clientDataJSON: Data([2]), authenticatorData: Data([3]), signature: Data([4]), userId: Data([5]))
    }
}
