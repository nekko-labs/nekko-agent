#if DEBUG
import Foundation
import NekkoKit
import SwiftUI

/// A signed-in Profile page with no network or Keychain access.
@MainActor
struct CloudProfileEvidenceFixture: View {
    @State private var cloud: CloudSync

    init() {
        let secrets = CloudProfileEvidenceSecrets()
        secrets.set("cloud.token", "fixture-token")
        secrets.set("cloud.state", """
        {"account":{"id":"fixture-account","email":"alex@example.com","plan":"pro","canSync":false},"keysAccount":"fixture-account","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false,"zReady":null,"zCatchup":null,"machines":false}
        """)
        _cloud = State(initialValue: CloudSync(
            api: URL(string: "https://fixture.invalid")!,
            http: CloudProfileEvidenceHTTP(),
            secrets: secrets,
            files: nil,
            deviceLabel: "Test iPhone",
            key: { fatalError("The profile fixture does not use sync keys") }))
    }

    var body: some View {
        NavigationStack { CloudView() }
            .environment(cloud)
    }
}

private final class CloudProfileEvidenceSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private struct CloudProfileEvidenceHTTP: CloudHTTP {
    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        let json = url.path.hasSuffix("/v1/auth/me")
            ? "{\"account\":{\"id\":\"fixture-account\",\"email\":\"alex@example.com\",\"plan\":\"pro\",\"canSync\":false}}"
            : "{\"currentKeyId\":null,\"devices\":[]}"
        return (200, Data(json.utf8))
    }
}
#endif
