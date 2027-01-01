import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Library on the iPhone (#4388): reading a `library` record the way the engine writes it, what the page shows
/// for each state of sync, and `CloudSync` keeping the files and the index.
@MainActor
final class MemoryLibraryFiles: LibraryFiles {
    var bytes: [String: Data] = [:]
    var thumbs: [String: Data] = [:]
    var removedAll = 0
    var writes = 0
    func write(_ id: String, name: String, data: Data) -> Bool { writes += 1; bytes["\(id)/\(name)"] = data; return true }
    func writeThumbnail(_ id: String, data: Data) -> Bool { thumbs[id] = data; return true }
    func url(_ id: String, name: String) -> URL? { bytes["\(id)/\(name)"] == nil ? nil : URL(fileURLWithPath: "/library/\(id)/\(name)") }
    func data(_ id: String, name: String) -> Data? { bytes["\(id)/\(name)"] }
    func thumbnail(_ id: String) -> Data? { thumbs[id] }
    func remove(_ id: String) {
        bytes = bytes.filter { !$0.key.hasPrefix("\(id)/") }
        thumbs[id] = nil
    }
    func removeAll() { bytes = [:]; thumbs = [:]; removedAll += 1 }
}

final class LibraryRecordTests: XCTestCase {
    let thumb = "data:image/png;base64,iVBORw0KGgo="

    func file(_ over: [String: JSONValue] = [:], data: String? = SyncCrypto.base64url(Data("<h1>hi</h1>".utf8)), thumb: String? = nil,
              top: [String: JSONValue] = [:]) -> JSONValue {
        var f: [String: JSONValue] = ["deviceId": .string("dev1"), "device": .string("Desk"), "path": .string("/u/p/checkout.html"),
                                      "title": .string("Checkout"), "kind": .string("design"), "chat": .string("Shop"),
                                      "modifiedAt": .double(42), "size": .int(11)]
        for (k, v) in over { f[k] = v }
        var o: [String: JSONValue] = ["v": .int(1), "file": .object(f)]
        if let data { o["data"] = .string(data) }
        if let thumb { o["thumb"] = .string(thumb) }
        for (k, v) in top { o[k] = v }
        return .object(o)
    }

    func testAFileOpens() throws {
        guard case .file(let f)? = LibraryRecord.parse(file(thumb: thumb)) else { return XCTFail("did not open") }
        XCTAssertEqual([f.deviceId, f.device, f.path, f.title, f.kind, f.chat], ["dev1", "Desk", "/u/p/checkout.html", "Checkout", "design", "Shop"])
        XCTAssertEqual(f.data, Data("<h1>hi</h1>".utf8))
        XCTAssertEqual(f.size, 11)
        XCTAssertNotNil(f.thumb)
        XCTAssertEqual(LibraryRecord.parse(file())?.localId, "dev1\n/u/p/checkout.html")
    }

    func testAThumbnailOnlyRecordNeedsAThumbnail() {
        guard case .file(let f)? = LibraryRecord.parse(file(data: nil, thumb: thumb)) else { return XCTFail("did not open") }
        XCTAssertNil(f.data)
        XCTAssertNil(LibraryRecord.parse(file(data: nil)), "nothing to show")
    }

    func testATombstoneOpens() {
        let v: JSONValue = .object(["v": .int(1), "deleted": .bool(true), "deletedAt": .double(5), "deviceId": .string("dev1"), "path": .string("/a/b.md")])
        XCTAssertEqual(LibraryRecord.parse(v), .deleted(deviceId: "dev1", path: "/a/b.md"))
    }

    func testWhatTheEngineRefusesIsRefused() {
        XCTAssertNil(LibraryRecord.parse(file(top: ["v": .int(2)])), "another version")
        XCTAssertNil(LibraryRecord.parse(file(["kind": .string("video")])), "an unknown kind")
        XCTAssertNil(LibraryRecord.parse(file(["path": .string("checkout.html")])), "a relative path")
        XCTAssertNil(LibraryRecord.parse(file(["path": .string("../x.html")])), "a relative path")
        XCTAssertNotNil(LibraryRecord.parse(file(["path": .string("C:\\Users\\a\\x.html")])), "a Windows path is absolute")
        XCTAssertNil(LibraryRecord.parse(.object(["v": .int(1), "deleted": .bool(true), "deviceId": .string("d"), "path": .string("rel")])))
        XCTAssertNil(LibraryRecord.parse(file(data: "not base64url!")))
        XCTAssertNil(LibraryRecord.parse(file(data: SyncCrypto.base64url(Data(count: LibraryRecord.maxFileBytes + 1)))), "over 8 MB")
    }

    func testARecordWithoutItsComputerOrFileIsRefused() {
        XCTAssertNil(LibraryRecord.parse(file(["deviceId": .string("")])), "no computer")
        XCTAssertNil(LibraryRecord.parse(.object(["v": .int(1), "data": .string("")])), "no file")
        XCTAssertNil(LibraryRecord.parse(file(["path": .string("/a\u{0}b")])), "a path with a NUL")
        XCTAssertNil(LibraryRecord.parse(file(["path": .string("/" + String(repeating: "a", count: LibraryRecord.maxPath))])), "a path over the limit")
        XCTAssertNil(LibraryRecord.parse(file(top: ["data": .int(5)])), "data that is not text")
        for bad: JSONValue in [
            .object(["v": .int(2), "deleted": .bool(true), "deviceId": .string("d"), "path": .string("/a")]),
            .object(["v": .int(1), "deleted": .bool(true), "path": .string("/a")]),
            .object(["v": .int(1), "deleted": .bool(true), "deviceId": .string("d")]),
        ] { XCTAssertNil(LibraryRecord.parse(bad)) }
        for kind in ["doc", "web", "design", "diagram", "data", "office", "image"] {
            XCTAssertNotNil(LibraryRecord.parse(file(["kind": .string(kind)])), kind)
        }
        XCTAssertEqual(LibraryKind.allCases.count, 7)
    }

    func testAThumbnailThatIsNotABoundedImageIsDropped() {
        for bad in ["data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,", "data:image/png;base64,ab\"><script>",
                    "javascript:alert(1)", "data:image/png;base64," + String(repeating: "A", count: LibraryRecord.maxThumb)] {
            guard case .file(let f)? = LibraryRecord.parse(file(thumb: bad)) else { return XCTFail("the file is still listed") }
            XCTAssertNil(f.thumb, bad)
        }
        XCTAssertNil(LibraryRecord.parse(file(data: nil, thumb: "data:image/gif;base64,R0lGOD=")), "a thumbnail-only record with a bad thumbnail has nothing")
    }

    func testFileNamesAreSafe() {
        XCTAssertEqual(LibraryRecord.safeName("/u/p/Plan v2.pdf"), "Plan v2.pdf")
        XCTAssertEqual(LibraryRecord.safeName("C:\\x\\a:b.md"), "a_b.md")
        XCTAssertEqual(LibraryRecord.safeName("/u/.."), "file")
        XCTAssertEqual(LibraryRecord.safeName("/"), "file")
    }
}

final class LibraryViewerTests: XCTestCase {
    func choose(_ kind: String, _ name: String, thumbOnly: Bool = false, kept: Bool = true) -> LibraryViewer {
        LibraryViewer.choose(kind: kind, fileName: name, thumbOnly: thumbOnly, kept: kept)
    }

    func testEachKindOpensInItsViewer() {
        XCTAssertEqual(choose("image", "shot.PNG"), .image)
        XCTAssertEqual(choose("doc", "plan.md"), .markdown)
        XCTAssertEqual(choose("doc", "report.pdf"), .quickLook)
        XCTAssertEqual(choose("web", "index.html"), .web)
        XCTAssertEqual(choose("design", "checkout.htm"), .web)
        XCTAssertEqual(choose("diagram", "flow.mmd"), .diagram)
        XCTAssertEqual(choose("diagram", "flow.png"), .image)
        XCTAssertEqual(choose("data", "rows.csv"), .text)
        XCTAssertEqual(choose("office", "deck.pptx"), .quickLook)
        XCTAssertEqual(choose("data", "model.xlsx"), .quickLook)
    }

    func testAThumbnailOnlyFileSaysSoAndAMissingOneIsNotOpened() {
        XCTAssertEqual(choose("doc", "big.md", thumbOnly: true, kept: false), .thumbnailOnly)
        XCTAssertEqual(choose("doc", "plan.md", kept: false), .missing)
    }
}

final class LibraryGateTests: XCTestCase {
    func page(signedIn: Bool = true, phase: CloudSync.Phase = .idle, canSync: Bool = true, feature: Bool = true,
              storefront: String? = "USA", trial: Int? = nil, entries: Int = 0) -> LibraryGate.Page {
        LibraryGate.page(signedIn: signedIn, phase: phase, canSync: canSync, featureOn: feature, storefront: storefront, trialDays: trial, entries: entries)
    }

    func testEachStateWithoutSyncHasItsOwnAction() {
        XCTAssertEqual(page(signedIn: false, phase: .signedOut).action, .signIn)
        XCTAssertEqual(page(signedIn: false, phase: .signedOut).state, .signedOut)
        for (phase, state) in [(CloudSync.Phase.needsJoin, LibraryGate.State.needsJoin), (.awaitingApproval, .awaitingApproval), (.notSetUp, .notSetUp)] {
            XCTAssertEqual(page(phase: phase).state, state)
            XCTAssertEqual(page(phase: phase).action, .openSync)
        }
    }

    func testTheListShowsWhenSyncAndTheFeatureAreOn() {
        XCTAssertEqual(page().state, .list)
        XCTAssertEqual(page(phase: .error).state, .list, "a failed sync keeps what was synced")
        XCTAssertTrue(page(phase: .error, entries: 0).failed)
        XCTAssertFalse(page(phase: .error, entries: 2).failed)
        XCTAssertFalse(LibraryGate.page(signedIn: true, phase: .syncing, canSync: true, featureOn: true,
                                        storefront: nil, trialDays: nil, entries: 0, libraryLoaded: true).loading)
        XCTAssertFalse(page(phase: .idle, entries: 0).loading)
        XCTAssertTrue(page(phase: .syncing, entries: 0).loading, "the first sync shows the skeleton")
        XCTAssertFalse(page(phase: .syncing, entries: 3).loading)
    }

    func testAPlanThatDoesNotSyncOrALibraryFeatureThatIsOffNeedsAPlan() {
        XCTAssertEqual(page(phase: .needsPlan, canSync: false).state, .needsPlan)
        XCTAssertEqual(page(feature: false).state, .needsPlan)
    }

    func testTheUnitedStatesMayOfferTheTrialWithTheApisNumber() {
        XCTAssertEqual(page(canSync: false, trial: 14).offer, .trial(days: 14))
        XCTAssertEqual(page(canSync: false, trial: 3).offer, .trial(days: 3))
        XCTAssertEqual(page(canSync: false, trial: 3).action, .startAtWebsite)
        XCTAssertEqual(page(canSync: false, trial: nil).offer, .seePlans, "billing off: no trial offered")
        XCTAssertEqual(page(canSync: false, trial: 0).offer, .seePlans)
        XCTAssertEqual(page(canSync: false, storefront: "US", trial: 7).offer, .trial(days: 7))
    }

    func testEveryOtherStorefrontGetsNoOfferAndNoCallToBuy() {
        for storefront in ["GBR", "JPN", "DEU", "", nil] as [String?] {
            let p = page(canSync: false, storefront: storefront, trial: 14)
            XCTAssertEqual(p.offer, .neutral, "\(storefront ?? "nil")")
            XCTAssertEqual(p.action, .manageAccount)
        }
    }
}

/// `library` records through `CloudSync`, against the same fake Nekko Cloud as the other sync tests.
extension CloudSyncTests {
    func sealLibrary(_ fake: FakeCloud, _ mac: Computer, device: String = "dev-mac", path: String = "/u/p/checkout.html", title: String = "Checkout",
                     kind: String = "design", body: String? = "<h1>hi</h1>", thumb: String? = nil, modified: Double = 1000, rev: Int64,
                     tombstone: Bool = false, oid: String? = nil, keyring: SyncCrypto.Keyring? = nil, epoch: UInt32? = nil) throws {
        let k = keyring ?? mac.keyring
        let e = epoch ?? mac.epoch
        let o = try oid ?? SyncCrypto.objectId(keyring: k, collection: "library", localId: "\(device)\n\(path)")
        var plain: [String: JSONValue]
        if tombstone {
            plain = ["v": .int(1), "deleted": .bool(true), "deletedAt": .double(modified), "deviceId": .string(device), "path": .string(path)]
        } else {
            plain = ["v": .int(1), "file": .object(["deviceId": .string(device), "device": .string("Studio Mac"), "path": .string(path), "title": .string(title),
                                                    "kind": .string(kind), "chat": .string("Shop"), "modifiedAt": .double(modified), "size": .int(0)])]
            if let body { plain["data"] = .string(SyncCrypto.base64url(Data(body.utf8))) }
            if let thumb { plain["thumb"] = .string(thumb) }
        }
        fake.add("library", o, rev, e, try SyncCrypto.sealRecord(keyring: k, account: fake.account, keyId: e, collection: "library", objectId: o,
                                                                  revision: UInt64(rev), plaintext: Data(JSONValue.object(plain).serialized().utf8)))
    }

    func libraryPhone(_ fake: FakeCloud, key: SyncCrypto.SoftwareKey = SyncCrypto.SoftwareKey(), secrets: MemorySecrets = MemorySecrets(),
                      files: MemoryOfflineFiles = MemoryOfflineFiles(), store: MemoryLibraryFiles = MemoryLibraryFiles()) -> CloudSync {
        CloudSync(api: URL(string: "https://api.example")!, http: fake, secrets: secrets, files: files, deviceLabel: "iPhone",
                  libraryFiles: store, key: { key })
    }

    func signedIn(_ fake: FakeCloud, _ mac: Computer, _ p: CloudSync) async throws {
        try await p.verifyCode(email: "ada@example.com", code: "123456")
        try await p.restore(recoveryKey: mac.recovery.text)
    }

    func testLibraryFilesAreKeptOnDiskAndListedWhenTheFeatureIsOn() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, thumb: "data:image/png;base64,iVBORw0KGgo=", modified: 2000, rev: 1)
        try sealLibrary(fake, mac, path: "/u/p/notes.md", title: "Notes", kind: "doc", body: nil, thumb: "data:image/png;base64,iVBORw0KGgo=", modified: 1000, rev: 1)
        let store = MemoryLibraryFiles()
        let p = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertTrue(p.libraryEnabled)
        XCTAssertEqual(p.libraryEntries.map(\.title), ["Checkout", "Notes"], "newest change first")
        let page = try XCTUnwrap(p.libraryEntries.first)
        XCTAssertEqual([page.kind, page.device, page.chat, page.fileName], ["design", "Studio Mac", "Shop", "checkout.html"])
        XCTAssertFalse(page.thumbOnly)
        XCTAssertEqual(store.bytes["\(page.id)/checkout.html"], Data("<h1>hi</h1>".utf8))
        XCTAssertNotNil(p.libraryURL(page))
        XCTAssertNotNil(p.libraryThumbnail(page))
        let notes = try XCTUnwrap(p.libraryEntries.last)
        XCTAssertTrue(notes.thumbOnly, "over the limit on its computer")
        XCTAssertNil(p.libraryURL(notes), "no bytes on this iPhone")
        // A changed file updates in place; a deleted one leaves with its bytes.
        try sealLibrary(fake, mac, title: "Checkout v2", body: "<h1>two</h1>", modified: 3000, rev: 2)
        try sealLibrary(fake, mac, path: "/u/p/notes.md", kind: "doc", rev: 2, tombstone: true)
        try await p.sync()
        XCTAssertEqual(p.libraryEntries.map(\.title), ["Checkout v2"])
        XCTAssertEqual(store.bytes["\(page.id)/checkout.html"], Data("<h1>two</h1>".utf8))
        XCTAssertNil(store.thumbs[notes.id])
    }

    func testLatePreviewHasItsOwnRevisionAndDoesNotRewriteTheFile() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 2)
        let store = MemoryLibraryFiles()
        let phone = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, phone)
        let file = try XCTUnwrap(phone.libraryEntries.first)
        let writes = store.writes
        let kind = "library-preview"
        for (parent, rev): (Int64, Int64) in [(2, 1), (1, 7)] {
            let body = JSONValue.object(["v": .int(1), "fileRevision": .int(parent), "thumb": .string("data:image/webp;base64,UklGRg==")])
            let blob = try SyncCrypto.sealRecord(keyring: mac.keyring, account: fake.account, keyId: mac.epoch, collection: kind,
                                                 objectId: file.id, revision: UInt64(rev), plaintext: Data(body.serialized().utf8))
            fake.add(kind, file.id, rev, mac.epoch, blob)
            try await phone.sync()
            XCTAssertEqual(phone.libraryEntries.first?.previewRevision, 1)
            XCTAssertEqual(store.thumbs[file.id], Data("RIFF".utf8))
            XCTAssertEqual(store.writes, writes)
        }
        try sealLibrary(fake, mac, rev: 3)
        try await phone.sync()
        XCTAssertNil(store.thumbs[file.id])
    }

    func testWarmReplayKeepsOfflinePicturesAndRetriesAnIncompleteBatch() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let (key, secrets, files, store) = (SyncCrypto.SoftwareKey(), MemorySecrets(), MemoryOfflineFiles(), MemoryLibraryFiles())
        let p = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        try await signedIn(fake, mac, p)
        let file = try XCTUnwrap(p.libraryEntries.first)
        func picture(_ rev: Int64) throws {
            let kind = "library-preview"
            let body = JSONValue.object(["v": .int(1), "fileRevision": .int(1), "thumb": .string("data:image/webp;base64,UklGRg==")])
            let blob = try SyncCrypto.sealRecord(keyring: mac.keyring, account: fake.account, keyId: mac.epoch,
                                                 collection: kind, objectId: file.id, revision: UInt64(rev), plaintext: Data(body.serialized().utf8))
            fake.add(kind, file.id, rev, mac.epoch, blob)
        }
        try picture(1)
        try await p.sync()
        let writes = store.writes
        for revision: Int64 in [1, 2, 3] {
            if revision > 1 { try picture(revision) }
            fake.omitPreviewBatch = revision == 3
            let json = try XCTUnwrap(secrets.items["cloud.state"])
            var state = try JSONDecoder().decode(CloudSync.State.self, from: Data(json.utf8))
            state.cursor = 0
            secrets.items["cloud.state"] = String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
            let again = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
            try await again.sync()
            XCTAssertEqual(again.libraryEntries.first?.previewRevision, revision)
            XCTAssertEqual(store.writes, writes)
            XCTAssertEqual(fake.previewBatches.count, Int(revision - 1))
        }
        XCTAssertEqual(fake.previewPayloads, 2, "one normal delta and one recovery after a missing batch")
    }

    func testTheIndexSurvivesARelaunchWithoutHoldingBytes() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let (key, secrets, files, store) = (SyncCrypto.SoftwareKey(), MemorySecrets(), MemoryOfflineFiles(), MemoryLibraryFiles())
        let p = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        try await signedIn(fake, mac, p)
        let again = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        XCTAssertEqual(again.libraryEntries, p.libraryEntries)
        XCTAssertEqual(again.libraryEntries.count, 1)
    }

    func testARecordFiledUnderAnotherObjectIdIsNeverListed() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        let other = try SyncCrypto.objectId(keyring: mac.keyring, collection: "library", localId: "dev-mac\n/somewhere/else.html")
        try sealLibrary(fake, mac, rev: 1, oid: other)
        try sealLibrary(fake, mac, path: "rel/path.html", rev: 1)
        try sealLibrary(fake, mac, path: "/u/p/clip.mov", kind: "video", rev: 1)
        let p = libraryPhone(fake)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(p.libraryEntries, [])
    }

    func testWithTheFeatureOffNothingIsReadOrKept() async throws {
        let fake = FakeCloud()
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let store = MemoryLibraryFiles()
        let p = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertFalse(p.libraryEnabled)
        XCTAssertEqual(p.libraryEntries, [])
        XCTAssertTrue(store.bytes.isEmpty)
    }

    func testTurningTheFeatureOnReadsRecordsTheCursorAlreadyPassed() async throws {
        let fake = FakeCloud()
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let store = MemoryLibraryFiles()
        let p = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(p.libraryEntries, [])
        fake.features = .object(["library-cloud": .bool(true)])
        try await p.refresh()
        try await p.sync()
        XCTAssertEqual(p.libraryEntries.count, 1, "the one-time read from the start")
        // And turning it off again leaves no trace.
        fake.features = .object([:])
        try await p.refresh()
        XCTAssertEqual(p.libraryEntries, [])
        XCTAssertTrue(store.bytes.isEmpty)
    }

    func testSigningOutRemovesTheLibraryAndSigningBackBringsItBack() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let (key, secrets, files, store) = (SyncCrypto.SoftwareKey(), MemorySecrets(), MemoryOfflineFiles(), MemoryLibraryFiles())
        let p = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(p.libraryEntries.count, 1)
        await p.signOut()
        XCTAssertEqual(p.libraryEntries, [])
        XCTAssertTrue(store.bytes.isEmpty)
        XCTAssertTrue(store.thumbs.isEmpty)
        XCTAssertEqual(libraryPhone(fake, key: key, secrets: secrets, files: files, store: store).libraryEntries, [], "nothing after a relaunch either")
        try await p.verifyCode(email: "ada@example.com", code: "123456")
        try await p.sync()
        XCTAssertEqual(p.libraryEntries.count, 1, "the same revision is read again, as its file is gone")
    }

    func testForgettingEverythingRemovesTheLibrary() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let store = MemoryLibraryFiles()
        let p = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, p)
        p.forgetAll()
        XCTAssertEqual(p.libraryEntries, [])
        XCTAssertTrue(store.bytes.isEmpty)
    }

    func testATombstoneFiledUnderAnotherObjectIdRemovesNothing() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let p = libraryPhone(fake)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(p.libraryEntries.count, 1)
        let other = try SyncCrypto.objectId(keyring: mac.keyring, collection: "library", localId: "dev-mac\n/elsewhere.html")
        try sealLibrary(fake, mac, rev: 2, tombstone: true, oid: other)
        try await p.sync()
        XCTAssertEqual(p.libraryEntries.count, 1, "the server cannot delete a file by filing a tombstone under another id")
    }

    func testTheBackfillRunsOnceAndLaterSyncsDoNotReadLibraryAgain() async throws {
        let fake = FakeCloud()
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let store = MemoryLibraryFiles()
        let p = libraryPhone(fake, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(p.libraryEntries, [], "the feature is off: the cursor passed the record")
        XCTAssertEqual(store.writes, 0)
        fake.features = .object(["library-cloud": .bool(true)])
        try await p.refresh()
        try await p.sync()
        XCTAssertEqual(p.libraryEntries.count, 1)
        XCTAssertEqual(store.writes, 1, "the backfill read the record once")
        try await p.sync()
        try await p.sync()
        XCTAssertEqual(store.writes, 1, "and never again")
    }

    func testARelaunchDoesNotBackfillAgain() async throws {
        let fake = FakeCloud()
        fake.features = .object(["library-cloud": .bool(true)])
        let mac = try computer(fake)
        try sealLibrary(fake, mac, rev: 1)
        let (key, secrets, files, store) = (SyncCrypto.SoftwareKey(), MemorySecrets(), MemoryOfflineFiles(), MemoryLibraryFiles())
        let p = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        try await signedIn(fake, mac, p)
        XCTAssertEqual(store.writes, 1)
        let again = libraryPhone(fake, key: key, secrets: secrets, files: files, store: store)
        try await again.sync()
        XCTAssertEqual(store.writes, 1, "the saved state says Library was read from the start")
        XCTAssertEqual(again.libraryEntries.count, 1)
    }

    func testTheTrialDaysAreTheApisAndAbsentWhenBillingIsOff() async throws {
        let fake = FakeCloud()
        let p = libraryPhone(fake)
        let none = await p.trialDays()
        XCTAssertNil(none, "the call answers 404 while billing is off")
    }

    func testAChatsFileIsFoundInLibraryByPathPreferringItsComputer() {
        func entry(_ id: String, _ device: String, _ path: String, at: Double = 1) -> LibraryEntry {
            LibraryEntry(id: id, deviceId: "dev-" + device, device: device, path: path, title: "", kind: "design", chat: "", modifiedAt: at,
                         size: 1, thumbOnly: false, hasThumb: false, fileName: "x.html")
        }
        let all = [entry("a", "Studio", "/Users/a/Proj/x.html", at: 1), entry("b", "Laptop", "/Users/a/proj/X.HTML", at: 2),
                   entry("c", "Laptop", "C:\\work\\y.html")]
        XCTAssertNil(LibraryMatch.entry(for: "/Users/a/proj/none.html", in: all))
        XCTAssertEqual(LibraryMatch.entry(for: "/users/a/proj/x.html", in: all)?.id, "b", "newest when no computer is known")
        XCTAssertEqual(LibraryMatch.entry(for: "/Users/a/proj/x.html", in: all, computerId: "account:dev-Studio")?.id, "a")
        XCTAssertEqual(LibraryMatch.entry(for: "/Users/a/proj/x.html", in: all, computerId: "dev-Studio")?.id, "a")
        XCTAssertEqual(LibraryMatch.entry(for: "/Users/a/proj/x.html", in: all, computerId: "paired-1", computerName: "studio")?.id, "a")
        XCTAssertEqual(LibraryMatch.entry(for: "c:/work/y.html", in: all)?.id, "c", "a Windows path in either slash")
    }
}
