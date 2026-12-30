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
        NavigationStack {
            if ProcessInfo.processInfo.arguments.contains("-uiTestProfileLook") { ProfileLookEvidence() } else { CloudView() }
        }
        .environment(cloud)
        .task { try? await cloud.refresh() }
    }
}

/// The profile's mark where the app draws it, and every cat.
private struct ProfileLookEvidence: View {
    var body: some View {
        List {
            Section { NavigationLink { AccountView() } label: { ProfileRow() }.accessibilityIdentifier("profile.row") }
            Section {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 20) {
                    ForEach(Array(ProfileCat.all.enumerated()), id: \.element.id) { i, cat in
                        VStack(spacing: 6) {
                            ProfileMark(look: ProfileLook(name: cat.name, color: [0x2FAE86, 0xE0952A, 0xE2704A, 0x4B98E0, 0xD25F93, 0x79A83A][i % 6], icon: .cat(cat.id)), size: 64)
                            Text(cat.name).font(.caption)
                        }
                    }
                }
                .padding(.vertical, 12)
            }
        }
        .navigationTitle("Settings")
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
        let json = switch url.path {
        case "/v1/auth/me": #"{"account":{"id":"fixture-account","email":"alex@example.com","plan":"pro","canSync":false,"lookRev":1}}"#
        case "/v1/account/profile": #"{"lookRev":1,"look":{"name":"Work","color":3,"icon":{"kind":"cat","id":"pixel"}}}"#
        default: #"{"currentKeyId":null,"devices":[]}"#
        }
        return (200, Data(json.utf8))
    }
}
#endif
