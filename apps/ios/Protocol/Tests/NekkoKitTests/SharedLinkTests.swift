import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Opening a share link on the iPhone (#4729): the link, the v1 unlock held to the vector every app pins
/// (`scripts/fixtures/share-v1-vector.json`), keeping the copy, and fetching it as the account or as no one.
enum ShareVector {
    // Copied from scripts/fixtures/share-v1-vector.json; `testTheRepositoryVectorIsTheOneCopiedHere` keeps them equal.
    static let key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    static let nonce = "yMnKy8zNzs_Q0dLT"
    static let name = "checkout-design.html"
    static let type = "text/html"
    static let text = "<!doctype html><h1>Checkout</h1>\n"
    static let blob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    static let id = "AbCdEfGhIjKlMnOpQrSt_-"

    /// The blob with one byte of its ciphertext flipped.
    static var tampered: String {
        var raw = try! SyncCrypto.fromBase64url(blob)
        raw[raw.count - 20] ^= 0x01
        return SyncCrypto.base64url(raw)
    }
}

final class SharedLinkTests: XCTestCase {
    func testTheRepositoryVectorIsTheOneCopiedHere() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("scripts/fixtures/share-v1-vector.json")
        guard let data = try? Data(contentsOf: file) else { throw XCTSkip("repository sources not available") }
        let v = try JSONValue.parse(data)
        XCTAssertEqual(v.str("key"), ShareVector.key)
        XCTAssertEqual(v.str("nonce"), ShareVector.nonce)
        XCTAssertEqual(v.str("name"), ShareVector.name)
        XCTAssertEqual(v.str("type"), ShareVector.type)
        XCTAssertEqual(v.str("text"), ShareVector.text)
        XCTAssertEqual(v.str("blob"), ShareVector.blob)
    }

    func testTheLinkIsTheIdAndTheKeyAndNothingElse() throws {
        let good = try XCTUnwrap(URL(string: "nekko-agent://library/shared?id=\(ShareVector.id)&k=\(ShareVector.key)"))
        XCTAssertEqual(SharedLink.parse(good), SharedLink(id: ShareVector.id, key: ShareVector.key))
        XCTAssertNotNil(SharedLink.parse(URL(string: "nekko-agent://library/shared/?id=\(ShareVector.id)&k=\(ShareVector.key)")!))
        for text in [
            "nekko-agent://library/shared?id=\(ShareVector.id)",
            "nekko-agent://library/shared?k=\(ShareVector.key)",
            "nekko-agent://library/shared?id=short&k=\(ShareVector.key)",
            "nekko-agent://library/shared?id=\(ShareVector.id)&k=\(ShareVector.key)x",
            "nekko-agent://library/shared?id=\(ShareVector.id)&k=\(String(ShareVector.key.dropLast()))%2B",
            "nekko-agent://library/open?id=\(ShareVector.id)&k=\(ShareVector.key)",
            "nekko-agent://chat/shared?id=\(ShareVector.id)&k=\(ShareVector.key)",
            "https://nekkoagent.com/library/shared?id=\(ShareVector.id)&k=\(ShareVector.key)",
        ] {
            XCTAssertNil(SharedLink.parse(URL(string: text)!), text)
        }
        XCTAssertEqual(SharedLink(id: ShareVector.id, key: ShareVector.key)?.web.absoluteString,
                       "https://app.nekkoagent.com/s/\(ShareVector.id)#k=\(ShareVector.key)")
    }

    func testTheVectorOpens() throws {
        let file = try SharedSeal.open(blob: ShareVector.blob, key: ShareVector.key)
        XCTAssertEqual(file.name, ShareVector.name)
        XCTAssertEqual(file.type, ShareVector.type)
        XCTAssertEqual(String(decoding: file.bytes, as: UTF8.self), ShareVector.text)
    }

    func testSealingWithThePinnedKeyAndNonceMakesTheVector() throws {
        let file = SharedFile(name: ShareVector.name, type: ShareVector.type, bytes: Data(ShareVector.text.utf8))
        let blob = try SharedSeal.seal(file, key: SyncCrypto.fromBase64url(ShareVector.key), nonce: SyncCrypto.fromBase64url(ShareVector.nonce))
        XCTAssertEqual(blob, ShareVector.blob, "the same bytes the desktop and the website make")
    }

    func testAChangedByteOrTheWrongKeyIsRefused() throws {
        XCTAssertThrowsError(try SharedSeal.open(blob: ShareVector.tampered, key: ShareVector.key))
        var raw = try SyncCrypto.fromBase64url(ShareVector.blob)
        raw[5] ^= 0x01
        XCTAssertThrowsError(try SharedSeal.open(blob: SyncCrypto.base64url(raw), key: ShareVector.key), "a changed nonce")
        let wrong = SyncCrypto.base64url(Data(repeating: 7, count: 32))
        XCTAssertThrowsError(try SharedSeal.open(blob: ShareVector.blob, key: wrong))
        var v2 = try SyncCrypto.fromBase64url(ShareVector.blob)
        v2[0] = 2
        XCTAssertThrowsError(try SharedSeal.open(blob: SyncCrypto.base64url(v2), key: ShareVector.key)) { e in
            XCTAssertEqual(e as? SharedSeal.Failure, .version)
        }
        XCTAssertThrowsError(try SharedSeal.open(blob: "AQ", key: ShareVector.key), "too short")
        XCTAssertThrowsError(try SharedSeal.open(blob: "not base64url!", key: ShareVector.key))
        XCTAssertThrowsError(try SharedSeal.open(blob: ShareVector.blob, key: "AAEC"), "a short key")
    }

    func testAKindForEveryFile() {
        XCTAssertEqual(SharedCopy.kind(name: "checkout-design.html", type: "text/html"), .web)
        XCTAssertEqual(SharedCopy.kind(name: "notes.md", type: "text/markdown"), .doc)
        XCTAssertEqual(SharedCopy.kind(name: "cat.png", type: "image/png"), .image)
        XCTAssertEqual(SharedCopy.kind(name: "flow.mmd", type: "text/plain"), .diagram)
        XCTAssertEqual(SharedCopy.kind(name: "q3.csv", type: "text/csv"), .data)
        XCTAssertEqual(SharedCopy.kind(name: "deck.pptx", type: ""), .office)
        XCTAssertEqual(SharedCopy.kind(name: "README", type: ""), .doc)
    }

    func testNekkoCloudsAnswersInTheCardsWords() {
        func p(_ code: String) -> SharedProblem { SharedProblem.of(CloudError(status: 400, code: code, message: "m")).0 }
        XCTAssertEqual(p("sign-in"), .signIn)
        XCTAssertEqual(p("no-access"), .denied)
        XCTAssertEqual(p("not-found"), .gone)
        XCTAssertEqual(p("no-longer-shared"), .gone)
        XCTAssertEqual(SharedProblem.of(CloudError(status: 503, code: "busy", message: "Nekko Cloud is busy")).1, "Nekko Cloud is busy")
        XCTAssertEqual(SharedProblem.of(URLError(.notConnectedToInternet)).0, .unavailable)
        XCTAssertTrue(SharedProblem.signIn.offersWeb)
        XCTAssertFalse(SharedProblem.gone.offersWeb)
        XCTAssertFalse(SharedProblem.damaged.offersWeb)
    }
}

@MainActor
final class SharedWithYouTests: XCTestCase {
    let link = SharedLink(id: ShareVector.id, key: ShareVector.key)!

    func make(files: MemoryLibraryFiles = MemoryLibraryFiles(), index: MemoryOfflineFiles = MemoryOfflineFiles()) -> SharedWithYou {
        SharedWithYou(files: files, index: index, pace: {})
    }

    func testALinkIsFetchedUnlockedKeptAndOpened() async throws {
        let files = MemoryLibraryFiles()
        let index = MemoryOfflineFiles()
        let shared = make(files: files, index: index)
        var asked: [String] = []
        var stageAtFetch: SharedStage?
        await shared.open(link) { id in
            asked.append(id)
            stageAtFetch = shared.opening?.stage
            return SharedFetch(blob: ShareVector.blob, revision: 3)
        }
        XCTAssertEqual(asked, [ShareVector.id])
        XCTAssertEqual(stageAtFetch, .download, "the card says Downloading while it downloads")
        XCTAssertNil(shared.opening, "the card is gone once the file opens")
        let opened = try XCTUnwrap(shared.opened)
        XCTAssertTrue(opened.isShared)
        XCTAssertEqual(opened.shareId, ShareVector.id)
        XCTAssertEqual([opened.title, opened.fileName, opened.kind], [ShareVector.name, ShareVector.name, "web"])
        XCTAssertEqual(LibraryViewer.choose(kind: opened.kind, fileName: opened.fileName, thumbOnly: false, kept: true), .web)
        XCTAssertEqual(files.bytes["\(ShareVector.id)/\(ShareVector.name)"], Data(ShareVector.text.utf8), "the unlocked bytes, kept")
        XCTAssertEqual(shared.entries, [opened], "listed as Shared with you")
        XCTAssertNotNil(shared.url(opened))
        XCTAssertEqual(shared.web(opened), link.web)
        XCTAssertEqual(shared.copies.first?.revision, 3)

        // A relaunch lists it again, from the index; its bytes are only on disk.
        let again = make(files: files, index: index)
        XCTAssertEqual(again.entries, [opened])
        XCTAssertNil(index.files.values.first { "\($0)".contains("Checkout") }, "the index holds no contents")
    }

    func testOneCopyPerShareTheNewestReplacingTheLast() async throws {
        let files = MemoryLibraryFiles()
        let shared = make(files: files)
        await shared.open(link) { _ in SharedFetch(blob: ShareVector.blob, revision: 1) }
        let renamed = SharedFile(name: "checkout-v2.html", type: "text/html", bytes: Data("<h1>two</h1>".utf8))
        let blob = try SharedSeal.seal(renamed, key: SyncCrypto.fromBase64url(ShareVector.key), nonce: Data(repeating: 1, count: 12))
        await shared.open(link) { _ in SharedFetch(blob: blob, revision: 2) }
        XCTAssertEqual(shared.copies.map(\.name), ["checkout-v2.html"])
        XCTAssertEqual(Array(files.bytes.keys), ["\(ShareVector.id)/checkout-v2.html"], "the older copy is gone")
        XCTAssertEqual(shared.copies.first?.revision, 2)
    }

    func testAChangedByteIsRefusedAndNothingIsKept() async {
        let files = MemoryLibraryFiles()
        let shared = make(files: files)
        await shared.open(link) { _ in SharedFetch(blob: ShareVector.tampered, revision: 1) }
        XCTAssertEqual(shared.opening?.problem, .damaged)
        XCTAssertEqual(shared.opening?.stage, .unlock, "it got as far as unlocking")
        XCTAssertNil(shared.opened)
        XCTAssertTrue(files.bytes.isEmpty)
        XCTAssertTrue(shared.entries.isEmpty)
        shared.dismiss()
        XCTAssertNil(shared.opening)
    }

    func testARefusalStaysOnTheCard() async {
        let shared = make()
        for (code, want) in [("sign-in", SharedProblem.signIn), ("no-access", .denied), ("no-longer-shared", .gone), ("not-found", .gone)] {
            await shared.open(link) { _ in throw CloudError(status: 403, code: code, message: "refused") }
            XCTAssertEqual(shared.opening?.problem, want, code)
            XCTAssertEqual(shared.opening?.stage, .download)
            XCTAssertNil(shared.opening?.name)
        }
        await shared.open(link) { _ in throw CloudError(status: 503, code: "busy", message: "Nekko Cloud is busy right now.") }
        XCTAssertEqual(shared.opening?.problem, .unavailable)
        XCTAssertEqual(shared.opening?.detail, "Nekko Cloud is busy right now.")
        XCTAssertTrue(shared.entries.isEmpty)
    }

    func testOnlyTheNewestLinkCounts() async {
        let shared = make()
        let other = SharedLink(id: "ZZZZZZZZZZZZZZZZZZZZZZ", key: ShareVector.key)!
        await shared.open(link) { _ in
            // A second link arrives while the first is downloading.
            await shared.open(other) { _ in throw CloudError(status: 410, code: "no-longer-shared", message: "") }
            return SharedFetch(blob: ShareVector.blob, revision: 1)
        }
        XCTAssertEqual(shared.opening?.link, other)
        XCTAssertEqual(shared.opening?.problem, .gone)
        XCTAssertNil(shared.opened, "the first link's file does not open over the second's card")
    }

    func testRemoveForgetsTheCopyAndItsBytes() async throws {
        let files = MemoryLibraryFiles()
        let index = MemoryOfflineFiles()
        let shared = make(files: files, index: index)
        await shared.open(link) { _ in SharedFetch(blob: ShareVector.blob, revision: 1) }
        let entry = try XCTUnwrap(shared.entries.first)
        shared.remove(entry)
        XCTAssertTrue(shared.entries.isEmpty)
        XCTAssertTrue(files.bytes.isEmpty)
        XCTAssertTrue(make(files: files, index: index).entries.isEmpty, "gone after a relaunch too")
    }

    func testACopyWhoseBytesAreGoneIsNotListed() async {
        let files = MemoryLibraryFiles()
        let index = MemoryOfflineFiles()
        let shared = make(files: files, index: index)
        await shared.open(link) { _ in SharedFetch(blob: ShareVector.blob, revision: 1) }
        files.removeAll()
        XCTAssertTrue(make(files: files, index: index).entries.isEmpty)
    }
}

/// `GET /v1/s/<id>` through the phone's Nekko Cloud client, against the in-memory Nekko Cloud.
@MainActor
final class ShareFetchTests: XCTestCase {
    final class ShareCloud: CloudHTTP, @unchecked Sendable {
        let inner = CloudSyncTests.FakeCloud()
        var answers: [String: (Int, JSONValue)] = [:]
        var asked: [(path: String, headers: [String: String])] = []

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            guard url.path.hasPrefix("/v1/s/") else { return try await inner.send(method, url, headers: headers, body: body) }
            asked.append((url.path, headers))
            let id = String(url.path.dropFirst("/v1/s/".count))
            let (status, v) = answers[id] ?? (404, .object(["error": .string("not-found")]))
            return (status, Data(v.serialized().utf8))
        }
    }

    func phone(_ cloud: ShareCloud) -> CloudSync {
        CloudSync(api: URL(string: "https://api.example")!, http: cloud, secrets: CloudSyncTests.MemorySecrets(), files: MemoryOfflineFiles(),
                  deviceLabel: "iPhone", retry: .instant, key: { SyncCrypto.SoftwareKey() })
    }

    func share() -> JSONValue {
        .object(["id": .string(ShareVector.id), "revision": .int(4), "blob": .string(ShareVector.blob), "access": .string("link"), "role": .string("view")])
    }

    func testSignedOutItAsksWithNoAccount() async throws {
        let cloud = ShareCloud()
        cloud.answers[ShareVector.id] = (200, share())
        let p = phone(cloud)
        XCTAssertFalse(p.signedIn)
        let fetched = try await p.fetchShare(ShareVector.id)
        XCTAssertEqual(fetched, SharedFetch(blob: ShareVector.blob, revision: 4))
        XCTAssertEqual(cloud.asked.map(\.path), ["/v1/s/\(ShareVector.id)"])
        XCTAssertNil(cloud.asked.first?.headers["Authorization"], "no Authorization header at all")
    }

    func testSignedInItAsksAsTheAccount() async throws {
        let cloud = ShareCloud()
        cloud.answers[ShareVector.id] = (200, share())
        let p = phone(cloud)
        try await p.verifyCode(email: "ada@example.com", code: "123456")
        XCTAssertTrue(p.signedIn)
        _ = try await p.fetchShare(ShareVector.id)
        XCTAssertEqual(cloud.asked.first?.headers["Authorization"], "Bearer nk_test_1")
    }

    func testARestrictedShareAnswersInTheCardsWords() async throws {
        let cloud = ShareCloud()
        cloud.answers[ShareVector.id] = (401, .object(["error": .string("sign-in"), "access": .string("people")]))
        let p = phone(cloud)
        let shared = SharedWithYou(files: MemoryLibraryFiles(), index: MemoryOfflineFiles(), pace: {})
        let link = SharedLink(id: ShareVector.id, key: ShareVector.key)!
        await shared.open(link, fetch: p.fetchShare)
        XCTAssertEqual(shared.opening?.problem, .signIn)
        cloud.answers[ShareVector.id] = (403, .object(["error": .string("no-access"), "access": .string("people")]))
        await shared.open(link, fetch: p.fetchShare)
        XCTAssertEqual(shared.opening?.problem, .denied)
        cloud.answers[ShareVector.id] = (410, .object(["error": .string("no-longer-shared")]))
        await shared.open(link, fetch: p.fetchShare)
        XCTAssertEqual(shared.opening?.problem, .gone)
        cloud.answers[ShareVector.id] = (200, share())
        await shared.open(link, fetch: p.fetchShare)
        XCTAssertNotNil(shared.opened, "the same link opens once it is shared with you")
    }
}
