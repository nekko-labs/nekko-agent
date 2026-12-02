#if DEBUG
import Foundation
import NekkoKit
import NekkoProtocol
import SwiftUI

// Evidence-only overlay: both revisions use the real CloudView, synthetic cached chats,
// and a local HTTP stub. The existing DEBUG launch flag routes here on both revisions.
@MainActor
struct ChatStatusFixture: View {
    @State private var cloud: CloudSync

    init() {
        let secrets = SyncedChatsEvidenceSecrets()
        secrets.set("cloud.token", "fixture-token")
        secrets.set("cloud.keyring.1", SyncCrypto.base64url(Data(repeating: 0, count: 64)))
        secrets.set("cloud.state", """
        {"account":\(SyncedChatsEvidenceHTTP.account),"keysAccount":"fixture","deviceId":"phone","keyId":1,"cursor":0,"revisions":{},"waiting":false,"zReady":true,"reachBackfilled":true,"machines":false,"chatGroupNames":{"g_fixture1":"Release planning"},"chatGroupsBackfilled":true}
        """)
        let key = SyncCrypto.SoftwareKey()
        _cloud = State(initialValue: CloudSync(
            api: URL(string: "https://fixture.invalid")!, http: SyncedChatsEvidenceHTTP(),
            secrets: secrets, files: SyncedChatsEvidenceFiles(), deviceLabel: "Evidence iPhone", key: { key }))
    }

    var body: some View {
        NavigationStack { CloudView() }.environment(cloud)
    }
}

private final class SyncedChatsEvidenceSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var slots: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { slots[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { slots[key] = value } }
}

@MainActor
private final class SyncedChatsEvidenceFiles: OfflineFiles {
    private var chats: JSONValue?

    init() {
        let at = Date().timeIntervalSince1970 * 1000 - 120_000
        chats = .array([
            chat("1", "Review the rollout checklist", at, "g_fixture1"),
            chat("2", "Draft the accessibility notes", at - 60_000, "Research notes"),
            chat("3", "Check the export copy", at - 120_000, "g_fixture3"),
        ])
    }

    private func chat(_ id: String, _ title: String, _ at: Double, _ group: String) -> JSONValue {
        .object(["id": .string(id), "title": .string(title), "updatedAt": .double(at),
                 "chatGroup": .string(group), "messages": .array([])])
    }

    func load(_ computerId: String, _ name: String) -> JSONValue? {
        guard computerId == "cloud", name == "chats" else { return nil }
        return chats
    }

    func save(_ computerId: String, _ name: String, _ value: JSONValue) {
        if computerId == "cloud", name == "chats" { chats = value }
    }

    func remove(_ computerId: String) { if computerId == "cloud" { chats = nil } }
}

private struct SyncedChatsEvidenceHTTP: CloudHTTP {
    static let account = #"{"id":"fixture","email":"reader@example.invalid","plan":"pro","canSync":true}"#

    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        guard method == "GET" else { throw URLError(.badURL) }
        let json: String
        switch url.path {
        case "/v1/auth/me": json = "{\"account\":\(Self.account)}"
        case "/v1/sync/state": json = #"{"currentKeyId":1,"device":"phone","devices":[]}"#
        case "/v1/sync/pull": json = #"{"objects":[],"next":0,"more":false}"#
        default: throw URLError(.badURL)
        }
        return (200, Data(json.utf8))
    }
}
#endif
