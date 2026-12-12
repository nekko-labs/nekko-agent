#if DEBUG
import Foundation
import NekkoKit
import SwiftUI

/// The passkey screens (#4648) with no network, Keychain or system sheet, for the UI tests that photograph them.
/// `-uiTestPasskeys offer | signin | list | account`.
@MainActor
struct PasskeysEvidenceFixture: View {
    @State private var cloud: CloudSync
    private let screen: String

    init() {
        let args = ProcessInfo.processInfo.arguments
        screen = args.firstIndex(of: "-uiTestPasskeys").flatMap { args.indices.contains($0 + 1) ? args[$0 + 1] : nil } ?? "list"
        let secrets = PasskeysEvidenceSecrets()
        if screen != "signin" {
            secrets.set("cloud.token", "fixture-token")
            secrets.set("cloud.state", """
            {"account":{"id":"fixture-account","email":"alex@example.com","plan":"pro","canSync":false},"keysAccount":"fixture-account","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false,"zReady":null,"zCatchup":null,"machines":false}
            """)
        }
        _cloud = State(initialValue: CloudSync(api: URL(string: "https://fixture.invalid")!, http: PasskeysEvidenceHTTP(reminder: screen == "account"),
                                               secrets: secrets, files: nil, deviceLabel: "Test iPhone",
                                               key: { fatalError("The passkey fixture does not use sync keys") }))
    }

    var body: some View {
        Group {
            switch screen {
            case "offer": PasskeyOfferView(cloud: cloud, authorizer: FixturePasskeyAuthorizer()) {}
            case "signin": NavigationStack { CloudSignInView() }
            case "account": NavigationStack { AccountView() }
            default: NavigationStack { AccountPasskeysView() }
            }
        }
        .environment(cloud)
    }
}

@MainActor
private struct FixturePasskeyAuthorizer: PasskeyAuthorizer {
    func register(_ request: PasskeyRegistrationRequest) async throws -> PasskeyRegistrationResult { throw PasskeyCancelled() }
    func assert(_ request: PasskeyAssertionRequest, autofill: Bool) async throws -> PasskeyAssertionResult { throw PasskeyCancelled() }
}

private final class PasskeysEvidenceSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private struct PasskeysEvidenceHTTP: CloudHTTP {
    let reminder: Bool
    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        let json: String
        switch url.path {
        case "/v1/auth/me": json = "{\"account\":{\"id\":\"fixture-account\",\"email\":\"alex@example.com\",\"plan\":\"pro\",\"canSync\":false}}"
        case "/v1/account/passkeys" where reminder:
            json = "{\"passkeys\":[],\"max\":10,\"offer\":false,\"reminder\":true}"
        case "/v1/account/passkeys":
            json = "{\"passkeys\":[{\"id\":\"p1\",\"name\":\"Passkey on iPhone\",\"createdAt\":\"2026-12-10T09:00:00Z\",\"lastUsedAt\":\"2026-12-10T10:30:00Z\",\"synced\":true},{\"id\":\"p2\",\"name\":\"Passkey on iPad\",\"createdAt\":\"2026-11-02T09:00:00Z\",\"lastUsedAt\":null,\"synced\":true}],\"max\":10,\"offer\":false,\"reminder\":false}"
        case let p where p.hasPrefix("/v1/account/passkeys/"): return (204, Data())
        default: json = "{\"currentKeyId\":null,\"devices\":[]}"
        }
        return (200, Data(json.utf8))
    }
}
#endif
