import Foundation
import NekkoProtocol

/// Passkeys for the Nekko Cloud account on the iPhone (#4648, decision 0176).
///
/// The server (apps/nekko-agent-api/src/passkeys.ts) makes the challenge and checks the answer;
/// the phone only asks the system (AuthenticationServices, in the app target) and carries the answer
/// back. This file is the testable middle: the server's options JSON read into plain requests, and
/// the system's credential turned back into the server's RegistrationResponseJSON and
/// AuthenticationResponseJSON, base64url throughout. It never sees a private key: the Secure
/// Enclave and iCloud Keychain hold those.

/// What the system must make a passkey from (from POST /v1/account/passkeys/options).
public struct PasskeyRegistrationRequest: Equatable, Sendable {
    public var rpId: String
    public var challenge: Data
    public var userName: String
    public var userId: Data
    public var excluded: [Data]
}

/// What the system must sign (from POST /v1/auth/passkey/options). No allowed list: the person's own device picks the account.
public struct PasskeyAssertionRequest: Equatable, Sendable {
    public var rpId: String
    public var challenge: Data
    public var allowed: [Data]
}

/// What the system answered to a registration.
public struct PasskeyRegistrationResult: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var attestationObject: Data
    public init(credentialId: Data, clientDataJSON: Data, attestationObject: Data) {
        self.credentialId = credentialId; self.clientDataJSON = clientDataJSON; self.attestationObject = attestationObject
    }
}

/// What the system answered to an assertion.
public struct PasskeyAssertionResult: Equatable, Sendable {
    public var credentialId: Data
    public var clientDataJSON: Data
    public var authenticatorData: Data
    public var signature: Data
    public var userId: Data?
    public init(credentialId: Data, clientDataJSON: Data, authenticatorData: Data, signature: Data, userId: Data?) {
        self.credentialId = credentialId; self.clientDataJSON = clientDataJSON; self.authenticatorData = authenticatorData
        self.signature = signature; self.userId = userId
    }
}

/// The person closed the system sheet, or the device refused. Never shown as an error.
public struct PasskeyCancelled: Error, Equatable, Sendable { public init() {} }

/// Asks the system for a passkey. The app target implements it with AuthenticationServices;
/// tests answer with canned results.
public protocol PasskeyAuthorizer: Sendable {
    @MainActor func register(_ request: PasskeyRegistrationRequest) async throws -> PasskeyRegistrationResult
    /// `autofill` waits quietly and answers from the email field's suggestion (the AutoFill-assisted request).
    @MainActor func assert(_ request: PasskeyAssertionRequest, autofill: Bool) async throws -> PasskeyAssertionResult
}

public enum PasskeyMapping {
    static func bytes(_ v: JSONValue?) -> Data? { v?.string.flatMap { try? SyncCrypto.fromBase64url($0) } }

    /// Reads the server's registration options. Nil when the options lack what a ceremony needs.
    public static func registrationRequest(_ options: JSONValue) -> PasskeyRegistrationRequest? {
        guard let rpId = options["rp"]?.str("id"), !rpId.isEmpty,
              let challenge = bytes(options["challenge"]), !challenge.isEmpty,
              let user = options["user"], let userId = bytes(user["id"]), !userId.isEmpty else { return nil }
        let name = user.str("name") ?? user.str("displayName") ?? ""
        let excluded = (options["excludeCredentials"]?.array ?? []).compactMap { bytes($0["id"]) }
        return PasskeyRegistrationRequest(rpId: rpId, challenge: challenge, userName: name, userId: userId, excluded: excluded)
    }

    /// Reads the server's sign-in options.
    public static func assertionRequest(_ options: JSONValue) -> PasskeyAssertionRequest? {
        guard let rpId = options.str("rpId"), !rpId.isEmpty, let challenge = bytes(options["challenge"]), !challenge.isEmpty else { return nil }
        let allowed = (options["allowCredentials"]?.array ?? []).compactMap { bytes($0["id"]) }
        return PasskeyAssertionRequest(rpId: rpId, challenge: challenge, allowed: allowed)
    }

    /// The body the server's `POST /v1/account/passkeys` reads as `response`.
    public static func registrationResponse(_ r: PasskeyRegistrationResult) -> JSONValue {
        let id = SyncCrypto.base64url(r.credentialId)
        return .object([
            "id": .string(id), "rawId": .string(id), "type": .string("public-key"),
            "clientExtensionResults": .object([:]),
            "authenticatorAttachment": .string("platform"),
            "response": .object([
                "clientDataJSON": .string(SyncCrypto.base64url(r.clientDataJSON)),
                "attestationObject": .string(SyncCrypto.base64url(r.attestationObject)),
                // An iPhone passkey lives on the device and can be used from another one through iCloud Keychain.
                "transports": .array([.string("internal"), .string("hybrid")]),
            ]),
        ])
    }

    /// The body the server's `POST /v1/auth/passkey/verify` reads as `response`.
    public static func assertionResponse(_ r: PasskeyAssertionResult) -> JSONValue {
        let id = SyncCrypto.base64url(r.credentialId)
        var response: [String: JSONValue] = [
            "clientDataJSON": .string(SyncCrypto.base64url(r.clientDataJSON)),
            "authenticatorData": .string(SyncCrypto.base64url(r.authenticatorData)),
            "signature": .string(SyncCrypto.base64url(r.signature)),
        ]
        if let u = r.userId, !u.isEmpty { response["userHandle"] = .string(SyncCrypto.base64url(u)) }
        return .object([
            "id": .string(id), "rawId": .string(id), "type": .string("public-key"),
            "clientExtensionResults": .object([:]),
            "authenticatorAttachment": .string("platform"),
            "response": .object(response),
        ])
    }
}

/// The wording of design v3, with the name of what unlocks the iPhone.
public enum PasskeyCopy {
    public enum Unlock: Sendable { case faceID, touchID, screenLock
        public var say: String {
            switch self { case .faceID: "Face ID"; case .touchID: "Touch ID"; case .screenLock: "screen lock" }
        }
    }

    public static func offer(_ unlock: Unlock) -> String {
        "We strongly recommend using a passkey to protect your data against quickly evolving hackers. It's as easy as one button to add, and you can use your \(unlock.say)."
    }
    public static let title = "Add a passkey"
    public static let create = "Create a passkey"
    public static let notNow = "Not now"
    public static let later = "Later"
    public static let signIn = "Sign in with a passkey"
    public static let waiting = "Waiting for your device"
    public static let saved = "Passkey saved"
    public static let cancelled = "No passkey was created. You can add one any time in your account."
    public static let signInCancelled = "No passkey was used. Use your email code instead."
    public static let removeDetail = "You can still sign in with an email code."
    public static let emailAlwaysWorks = "The email code always works, so you can't get locked out."
    public static func saved(_ unlock: Unlock) -> String { "Next time, sign in with your \(unlock.say)." }
    public static func remove(_ name: String) -> String { "Remove \(name)?" }
    public static func defaultName(device: String) -> String { "Passkey on \(device)" }
}

public extension CloudSync {
    struct Passkey: Identifiable, Equatable, Sendable {
        public var id: String
        public var name: String
        public var createdAt: Date?
        public var lastUsedAt: Date?
        /// Kept in iCloud Keychain (or another provider) rather than only on this device.
        public var synced: Bool
    }

    /// The account's passkeys and whether to offer one now or remind on the account page.
    struct PasskeyState: Equatable, Sendable {
        public var passkeys: [Passkey] = []
        public var max = 10
        /// The step after sign-in: once, for an account never offered a passkey.
        public var offer = false
        /// The line on the account page, until dismissed twice.
        public var reminder = false
    }

    static func passkeyState(_ v: JSONValue) -> PasskeyState {
        let iso = ISO8601DateFormatter()
        let isoFrac = ISO8601DateFormatter()
        isoFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func date(_ s: String?) -> Date? { s.flatMap { iso.date(from: $0) ?? isoFrac.date(from: $0) } }
        let list = (v["passkeys"]?.array ?? []).compactMap { p -> Passkey? in
            guard let id = p.str("id") else { return nil }
            return Passkey(id: id, name: p.str("name") ?? "Passkey", createdAt: date(p.str("createdAt")),
                           lastUsedAt: date(p.str("lastUsedAt")), synced: p["synced"]?.bool ?? false)
        }
        return PasskeyState(passkeys: list, max: Int(v["max"]?.int64 ?? 10), offer: v["offer"]?.bool ?? false, reminder: v["reminder"]?.bool ?? false)
    }
}
