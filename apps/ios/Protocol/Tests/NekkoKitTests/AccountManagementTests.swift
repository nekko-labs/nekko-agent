import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Unit tests for account management methods on CloudSync:
/// fetchProfile, updateProfile, fetchSessions, revokeSession,
/// revokeOtherSessions, exportData, closeAccount, cancelClosure, deleteAccount.
///
/// These run on macOS CI via ios-native.yml ("ci:macos" / "deploy:ios"); the
/// swift test step in that workflow uses the macOS SDK so JSONValue and @MainActor
/// init are available.
@MainActor
final class AccountManagementTests: XCTestCase {

    // MARK: Helpers

    private func makeCloud(http: AccountMgmtHTTP) -> CloudSync {
        let secrets = AccountMgmtSecrets()
        secrets.set("cloud.token", "test-token")
        secrets.set("cloud.state", """
        {"account":{"id":"u1","email":"alice@example.com","plan":"pro","canSync":false},"keysAccount":"u1","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false}
        """)
        return CloudSync(
            api: URL(string: "https://api.test")!,
            http: http,
            secrets: secrets,
            files: nil,
            deviceLabel: "Test iPhone",
            key: { fatalError("not used in account management tests") }
        )
    }

    // MARK: account(_:) closes parsing

    func testAccountParsingNoClosing() throws {
        let v = try JSONValue.parse(Data("""
        {"id":"u1","email":"a@b.com","plan":"pro","canSync":true}
        """.utf8))
        let account = CloudSync.account(v)
        XCTAssertNil(account.closing)
        XCTAssertEqual(account.email, "a@b.com")
    }

    func testAccountParsingWithClosing() throws {
        let v = try JSONValue.parse(Data("""
        {"id":"u1","email":"a@b.com","plan":"free","canSync":false,"closing":{"deleteAt":"2027-01-15T00:00:00Z"}}
        """.utf8))
        let account = CloudSync.account(v)
        XCTAssertNotNil(account.closing)
        let iso = ISO8601DateFormatter()
        let expected = try XCTUnwrap(iso.date(from: "2027-01-15T00:00:00Z"))
        XCTAssertEqual(account.closing?.deleteAt, expected)
    }

    func testAccountParsingMalformedClosingIgnored() throws {
        let v = try JSONValue.parse(Data("""
        {"id":"u1","email":"a@b.com","plan":"free","canSync":false,"closing":{"deleteAt":"not-a-date"}}
        """.utf8))
        let account = CloudSync.account(v)
        // A malformed date means no closing struct (the ISO8601 formatter returns nil).
        XCTAssertNil(account.closing)
    }

    // MARK: fetchProfile

    func testFetchProfile() async throws {
        let http = AccountMgmtHTTP { method, url, _, _ in
            XCTAssertEqual(method, "GET")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/profile"))
            let json = #"{"displayName":null,"marketing":true,"productUpdates":false}"#
            return (200, Data(json.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        let profile = try await cloud.fetchProfile()
        XCTAssertNil(profile.displayName)
        XCTAssertTrue(profile.marketing)
        XCTAssertFalse(profile.productUpdates)
    }

    // MARK: updateProfile

    func testUpdateProfile() async throws {
        let http = AccountMgmtHTTP { method, url, _, body in
            XCTAssertEqual(method, "PUT")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/profile"))
            let json = #"{"displayName":null,"marketing":false,"productUpdates":true}"#
            return (200, Data(json.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        let profile = try await cloud.updateProfile(marketing: false, productUpdates: true)
        XCTAssertFalse(profile.marketing)
        XCTAssertTrue(profile.productUpdates)
    }

    // MARK: fetchSessions

    func testFetchSessions() async throws {
        let http = AccountMgmtHTTP { _, _, _, _ in
            let json = """
            {"sessions":[
              {"id":"tok1","label":"My iPhone","createdAt":"2026-01-01T00:00:00Z","lastUsedAt":"2026-12-01T00:00:00Z","isCurrent":true,"hasSyncDevice":true},
              {"id":"tok2","label":"Work Mac","createdAt":"2026-02-01T00:00:00Z","lastUsedAt":null,"isCurrent":false,"hasSyncDevice":false}
            ]}
            """
            return (200, Data(json.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        let sessions = try await cloud.fetchSessions()
        XCTAssertEqual(sessions.count, 2)
        XCTAssertTrue(sessions[0].isCurrent)
        XCTAssertEqual(sessions[0].label, "My iPhone")
        XCTAssertFalse(sessions[1].isCurrent)
        XCTAssertNil(sessions[1].lastUsedAt)
    }

    // MARK: revokeSession

    func testRevokeSession() async throws {
        let http = AccountMgmtHTTP { method, url, _, _ in
            XCTAssertEqual(method, "DELETE")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/sessions/tok2"))
            return (204, Data(), [:])
        }
        let cloud = makeCloud(http: http)
        try await cloud.revokeSession(id: "tok2")
        // No throw = success.
    }

    // MARK: revokeOtherSessions

    func testRevokeOtherSessions() async throws {
        let http = AccountMgmtHTTP { method, url, _, _ in
            XCTAssertEqual(method, "POST")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/sessions/revoke-others"))
            return (200, Data(#"{"revoked":3}"#.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        try await cloud.revokeOtherSessions()
        // No throw = success.
    }

    // MARK: exportData

    func testExportData() async throws {
        let exportJSON = #"{"exportedAt":"2026-12-07T00:00:00Z","account":{"id":"u1"}}"#
        let http = AccountMgmtHTTP { method, url, _, _ in
            XCTAssertEqual(method, "GET")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/export"))
            return (200, Data(exportJSON.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        let data = try await cloud.exportData()
        XCTAssertEqual(String(data: data, encoding: .utf8), exportJSON)
    }

    func testExportDataRateLimited() async throws {
        let http = AccountMgmtHTTP { _, _, _, _ in
            return (429, Data(#"{"error":"rate-limited"}"#.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        do {
            _ = try await cloud.exportData()
            XCTFail("Expected rate-limit error")
        } catch let e as CloudError {
            XCTAssertTrue(e.message.contains("3 times per hour"), "Got: \(e.message)")
        }
    }

    // MARK: closeAccount

    func testCloseAccount() async throws {
        let deleteAt = "2026-12-21T00:00:00Z"
        let http = AccountMgmtHTTP { method, url, _, _ in
            if url.path.hasSuffix("/v1/auth/session") { return (204, Data(), [:]) }
            XCTAssertEqual(method, "POST")
            XCTAssertTrue(url.path.hasSuffix("/v1/account/closure"))
            return (200, Data(#"{"deleteAt":"\#(deleteAt)"}"#.utf8), [:])
        }
        let cloud = makeCloud(http: http)
        let date = try await cloud.closeAccount()
        let expected = ISO8601DateFormatter().date(from: deleteAt)!
        XCTAssertEqual(date, expected)
    }

    // MARK: cancelClosure

    func testCancelClosure() async throws {
        // A Sendable-safe tracker: captures a class so the closure can record calls.
        let tracker = PathTracker()
        let http = AccountMgmtHTTP { method, url, _, _ in
            tracker.record(url.path)
            if url.path.hasSuffix("/v1/account/closure/cancel") {
                XCTAssertEqual(method, "POST")
                return (204, Data(), [:])
            }
            if url.path.hasSuffix("/v1/auth/me") {
                return (200, Data(#"{"account":{"id":"u1","email":"alice@example.com","plan":"pro","canSync":false}}"#.utf8), [:])
            }
            if url.path.hasSuffix("/v1/sync/state") {
                return (200, Data(#"{"currentKeyId":null,"devices":[]}"#.utf8), [:])
            }
            return (200, Data("{}".utf8), [:])
        }
        let cloud = makeCloud(http: http)
        try await cloud.cancelClosure()
        XCTAssertTrue(tracker.paths.contains(where: { $0.hasSuffix("/v1/account/closure/cancel") }))
    }

    // MARK: deleteAccount

    func testDeleteAccount() async throws {
        let http = AccountMgmtHTTP { method, url, _, _ in
            if url.path.hasSuffix("/v1/auth/session") { return (204, Data(), [:]) }
            XCTAssertEqual(method, "DELETE")
            XCTAssertTrue(url.path.hasSuffix("/v1/account"))
            return (204, Data(), [:])
        }
        let cloud = makeCloud(http: http)
        try await cloud.deleteAccount()
        // Signs out locally: account should be nil.
        XCTAssertNil(cloud.account)
    }
}

// MARK: Test infrastructure

/// Thread-safe path recorder for use inside @Sendable closures.
private final class PathTracker: @unchecked Sendable {
    private let lock = NSLock()
    private var _paths: [String] = []
    func record(_ path: String) { lock.withLock { _paths.append(path) } }
    var paths: [String] { lock.withLock { _paths } }
}

private final class AccountMgmtSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private struct AccountMgmtHTTP: CloudHTTP {
    let respond: @Sendable (String, URL, [String: String], Data?) -> (Int, Data, [String: String])

    func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        let (status, data, _) = respond(method, url, headers, body)
        return (status, data)
    }

    func exchange(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data, [String: String]) {
        respond(method, url, headers, body)
    }
}
