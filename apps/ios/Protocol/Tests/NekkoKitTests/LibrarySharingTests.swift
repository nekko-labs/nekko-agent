import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Sharing a Library file from the iPhone and joining one inside the app (#5711), against an in-memory Nekko Cloud
/// that answers as `apps/nekko-agent-api/src/shares.ts` does. No email leaves it: `emails` only counts them.
@MainActor
final class LibrarySharingTests: XCTestCase {
    final class SharesCloud: CloudHTTP, @unchecked Sendable {
        struct Share { var blob: String; var revision: Int64; var access: String; var linkRole = "viewer"; var org: String?; var people: [(email: String, role: String, opened: Bool)]; var deleted = false }
        let inner = CloudSyncTests.FakeCloud()
        var shares: [String: Share] = [:]
        var emails: [(to: String, link: String, title: String)] = []
        var mailerWorks = true
        var calls: [(method: String, path: String, body: JSONValue, auth: String?)] = []
        /// Fails the next call to a path ending in this: before the server sees it, or after it did the work.
        var failBefore: (String, Error)?
        var failAfter: (String, Error)?
        var open: ((JSONValue) -> (Int, JSONValue))?
        /// Authorization headers a share's bytes are handed to.
        var admits: Set<String> = []

        init() { inner.features = .object(["library-cloud": true]) }

        func send(_ method: String, _ url: URL, headers: [String: String], body: Data?) async throws -> (Int, Data) {
            let p = url.path
            guard p.hasPrefix("/v1/shares") || p.hasPrefix("/v1/s/") else { return try await inner.send(method, url, headers: headers, body: body) }
            let b = body.flatMap { try? JSONValue.parse($0) } ?? .null
            calls.append((method, p, b, headers["Authorization"]))
            if let (path, e) = failBefore, p.hasSuffix(path) { failBefore = nil; throw e }
            let (status, v) = answer(method, p, b, headers["Authorization"])
            if let (path, e) = failAfter, p.hasSuffix(path) { failAfter = nil; throw e }
            return (status, Data(v.serialized().utf8))
        }

        func detail(_ id: String) -> JSONValue {
            let s = shares[id]!
            return .object(["id": .string(id), "revision": .int(s.revision), "deletedAt": s.deleted ? "2026-12-24T00:00:00Z" : .null,
                            "access": .string(s.access), "linkRole": .string(s.linkRole),
                            "org": s.org.map { .object(["id": .string($0), "name": "Acme"]) } ?? .null,
                            "people": .array(s.people.map { .object(["email": .string($0.email), "name": .null, "role": .string($0.role),
                                                                   "openedAt": $0.opened ? "2026-12-24T00:00:00Z" : .null]) })])
        }

        func answer(_ method: String, _ p: String, _ b: JSONValue, _ auth: String?) -> (Int, JSONValue) {
            func no(_ s: Int, _ e: String) -> (Int, JSONValue) { (s, .object(["error": .string(e), "access": "people"])) }
            if p.hasPrefix("/v1/s/") {
                if p.hasSuffix("/open") { return open?(b) ?? no(404, "not-found") }
                if p.hasSuffix("/redeem") { return b.str("ticket") == String(repeating: "t", count: 43) ? (200, ["blob": .string(ShareVector.blob), "revision": 1]) : no(401, "sign-in") }
                guard let auth else { return no(401, "sign-in") }
                return admits.contains(auth) ? (200, ["blob": .string(ShareVector.blob), "revision": 1]) : no(auth.contains("visitor_") ? 401 : 403, auth.contains("visitor_") ? "sign-in" : "no-access")
            }
            if p == "/v1/shares/suggest" {
                return (200, ["people": .array([.object(["email": "mika@acme.example", "name": "Mika Tanaka", "org": "Acme"])]),
                              "orgs": .array([.object(["id": "org-1", "name": "Acme"])])])
            }
            if p == "/v1/shares" {
                if method == "GET" { return (200, ["shares": .array(shares.map { .object(["id": .string($0.key), "revision": .int($0.value.revision)]) })]) }
                let id = "Share" + String(repeating: "0", count: 16) + "\(shares.count + 1)"
                shares[id] = Share(blob: b.str("blob") ?? "", revision: 1, access: b.str("access") ?? "", linkRole: b.str("linkRole") ?? "viewer", org: b.str("orgId"), people: [])
                return (201, ["id": .string(id), "revision": 1])
            }
            let parts = p.split(separator: "/").map(String.init)
            let id = parts[2]
            guard var s = shares[id] else { return no(404, "not-found") }
            defer { shares[id] = s }
            switch (method, parts.count > 3 ? parts[3] : "") {
            case ("GET", ""): return (200, detail(id))
            case ("PUT", ""):
                if s.deleted { return no(410, "no-longer-shared") }
                if b.long("revision") != s.revision { return no(409, "conflict") }
                s.blob = b.str("blob") ?? ""
                s.revision += 1
                return (200, ["id": .string(id), "revision": .int(s.revision)])
            case ("PUT", "access"):
                s.access = b.str("access") ?? s.access
                s.linkRole = b.str("linkRole") ?? s.linkRole
                s.org = b.str("orgId")
                shares[id] = s
                return (200, detail(id))
            case ("PUT", "people"):
                let had = Set(s.people.map(\.email))
                s.people = (b["people"]?.array ?? []).map { p in
                    (p.str("email")!, p.str("role")!, s.people.first { $0.email == p.str("email") }?.opened ?? false)
                }
                let added = s.people.filter { !had.contains($0.email) }
                var emailed = 0
                if let n = b["notify"], mailerWorks {
                    for a in added { emails.append((a.email, n.str("link") ?? "", n.str("title") ?? "")) }
                    emailed = added.count
                }
                shares[id] = s
                guard case .object(var o) = detail(id) else { return no(500, "") }
                o["emailed"] = .int(Int64(emailed))
                return (200, .object(o))
            case ("DELETE", ""): s.deleted = true; return (204, .null)
            case ("POST", "restore"): s.deleted = false; return (200, ["id": .string(id)])
            default: return no(404, "not-found")
            }
        }
    }

    let secrets = CloudSyncTests.MemorySecrets()
    let server = SharesCloud()
    var file: URL!

    override func setUp() async throws {
        file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).md")
        try Data("# Q4 launch plan\n".utf8).write(to: file)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: file) }

    func phone(signedIn: Bool = true) async throws -> CloudSync {
        let p = CloudSync(api: URL(string: "https://api.example")!, http: server, secrets: secrets, files: MemoryOfflineFiles(),
                          deviceLabel: "iPhone", retry: .instant, key: { SyncCrypto.SoftwareKey() })
        if signedIn { try await p.verifyCode(email: "ada@example.com", code: "123456") }
        return p
    }

    func entry(_ name: String = "plan.md", id: String = "entry-1") -> LibraryEntry {
        LibraryEntry(id: id, deviceId: "d", device: "Studio Mac", path: "/Users/ada/\(name)", title: "Q4 launch plan", kind: "doc", chat: "",
                     modifiedAt: 1, size: 1, thumbOnly: false, hasThumb: false, fileName: name)
    }

    func sheet(_ p: CloudSync, _ e: LibraryEntry? = nil) -> ShareSheetModel { ShareSheetModel(entry: e ?? entry(), url: file, cloud: p) }

    // MARK: Inviting

    func testSendingAnInviteMakesTheShareTheDesktopMakes() async throws {
        let p = try await phone()
        let s = sheet(p)
        await s.load()
        XCTAssertEqual(s.face, .main)
        XCTAssertEqual(s.access, .people, "starts at only the people you add")
        XCTAssertTrue(server.shares.isEmpty, "opening Share shares nothing")
        s.add(ShareSuggestion(email: " Mika@acme.example ", name: "Mika Tanaka"))
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        s.add(ShareSuggestion(email: "ada@example.com", name: nil))
        s.add(ShareSuggestion(email: "mika@", name: nil))
        XCTAssertEqual(s.people.map(\.email), ["mika@acme.example"], "once, never you, never half an address")
        XCTAssertTrue(server.shares.isEmpty, "nothing goes until Send")

        let sent = await s.send()
        XCTAssertEqual(sent, .invited([SharePerson(email: "mika@acme.example", name: "Mika Tanaka")]))
        let (id, share) = try XCTUnwrap(server.shares.first)
        XCTAssertEqual(share.access, "people")
        XCTAssertEqual(share.people.map(\.role), ["viewer"], "Can view only, until Can edit lands")
        XCTAssertEqual(server.emails.count, 1)
        XCTAssertEqual(server.emails.first?.title, "Q4 launch plan")
        let link = try XCTUnwrap(server.emails.first?.link)
        XCTAssertTrue(link.hasPrefix("https://nekkoagent.com/s/\(id)#k="))
        let key = String(link.split(separator: "=").last!)
        let opened = try SharedSeal.open(blob: share.blob, key: key)
        XCTAssertEqual([opened.name, opened.type], ["plan.md", "text/markdown"])
        XCTAssertEqual(String(decoding: opened.bytes, as: UTF8.self), "# Q4 launch plan\n")
        let bodies = server.calls.filter { !$0.path.hasSuffix("/people") }.map { $0.body.serialized() + $0.path }
        XCTAssertFalse(bodies.contains { $0.contains(key) }, "the key is only ever in the emailed link")
        XCTAssertEqual(p.shareRecords["entry-1"]?.people.map(\.email), ["mika@acme.example"], "the face on its card")

        // Reopened, and after a relaunch: the same share, its people, and the same link with nobody emailed again.
        let again = try await phone(signedIn: false)
        let s2 = sheet(again)
        await s2.load()
        XCTAssertEqual(s2.people.map(\.email), ["mika@acme.example"])
        let copied = await s2.link()
        XCTAssertEqual(copied?.absoluteString, link)
        XCTAssertEqual(server.shares.count, 1)
        XCTAssertEqual(server.emails.count, 1)
    }

    func testCopyLinkSharesWithoutEmailingAnyone() async throws {
        let s = sheet(try await phone())
        await s.load()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        let url = await s.link()
        XCTAssertNotNil(url)
        XCTAssertEqual(server.shares.values.first?.people.map(\.email), ["mika@acme.example"], "they can open it")
        XCTAssertTrue(server.emails.isEmpty)
        XCTAssertTrue(s.freshPeople.isEmpty)
    }

    func testWhoElseCanOpenIt() async throws {
        let s = sheet(try await phone())
        await s.load()
        XCTAssertEqual(s.orgs.map(\.name), ["Acme"])
        s.show(.access)
        await s.setAccess(.org, orgId: "org-1")
        XCTAssertEqual(s.face, .main)
        XCTAssertTrue(server.shares.isEmpty, "choosing alone shares nothing")
        _ = await s.link()
        XCTAssertEqual(server.shares.values.first?.access, "org")
        XCTAssertEqual(server.shares.values.first?.org, "org-1")
        await s.setAccess(.link, orgId: nil)
        XCTAssertEqual(server.shares.values.first?.access, "link", "a shared file changes at once")
        XCTAssertEqual(s.access, .link)
    }

    func testRemovingSomeoneAndUndo() async throws {
        let s = sheet(try await phone())
        await s.load()
        for e in ["mika@acme.example", "ren@acme.example"] { s.add(ShareSuggestion(email: e, name: nil)) }
        _ = await s.send()
        let id = try XCTUnwrap(server.shares.keys.first)
        server.shares[id]?.people[1].role = "editor"
        await s.load()
        let undo = await s.remove(s.people[0])
        XCTAssertEqual(server.shares[id]?.people.map(\.email), ["ren@acme.example"])
        XCTAssertEqual(server.shares[id]?.people.map(\.role), ["editor"], "a role made elsewhere stays")
        let back = await undo?()
        XCTAssertEqual(back, true)
        XCTAssertEqual(Set(server.shares[id]?.people.map(\.email) ?? []), ["mika@acme.example", "ren@acme.example"])
        XCTAssertEqual(server.emails.count, 2, "Undo emails nobody")
    }

    func testStopSharingAndUndo() async throws {
        let p = try await phone()
        let s = sheet(p)
        await s.load()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        _ = await s.send()
        let id = try XCTUnwrap(server.shares.keys.first)
        let undo = await s.stop()
        XCTAssertEqual(server.shares[id]?.deleted, true)
        XCTAssertNil(p.shareRecords["entry-1"])
        let back = await undo?()
        XCTAssertEqual(back, true)
        XCTAssertEqual(server.shares[id]?.deleted, false)
        XCTAssertEqual(p.shareRecords["entry-1"]?.id, id, "the same link works again")
    }

    func testTheSharedCopyFollowsTheFile() async throws {
        let p = try await phone()
        let s = sheet(p)
        await s.load()
        _ = await s.link()
        let id = try XCTUnwrap(server.shares.keys.first)
        await s.load()
        XCTAssertEqual(server.shares[id]?.revision, 1, "nothing is sent while the file is the same")
        try Data("# Q4, again\n".utf8).write(to: file)
        await s.load()
        let share = try XCTUnwrap(server.shares[id])
        XCTAssertEqual(share.revision, 2, "the next version, at the same link")
        let key = try XCTUnwrap(p.shareRecords["entry-1"]?.key)
        XCTAssertEqual(String(decoding: try SharedSeal.open(blob: share.blob, key: key).bytes, as: UTF8.self), "# Q4, again\n")
    }

    // MARK: Can edit (#5733)

    func testARoleGoesWithTheInviteOrAtOnceForSomeoneAlreadyOnIt() async throws {
        let s = sheet(try await phone())
        await s.load()
        XCTAssertTrue(s.editable)
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        await s.setRole(s.people[0], "editor")
        XCTAssertTrue(server.shares.isEmpty, "nothing is shared by choosing a role")
        _ = await s.send()
        let id = try XCTUnwrap(server.shares.keys.first)
        XCTAssertEqual(server.shares[id]?.people.map(\.role), ["editor"])
        s.add(ShareSuggestion(email: "ren@acme.example", name: nil))
        await s.setRole(s.people[0], "viewer")
        XCTAssertEqual(server.shares[id]?.people.map(\.role), ["viewer"], "at once, and only for who is already on it")
        XCTAssertEqual(server.emails.count, 1, "changing a role emails nobody")
        XCTAssertEqual(s.freshPeople.map(\.email), ["ren@acme.example"])
    }

    func testTheLinksRole() async throws {
        let s = sheet(try await phone())
        await s.load()
        await s.setAccess(.link, orgId: nil, linkRole: "editor")
        _ = await s.link()
        let id = try XCTUnwrap(server.shares.keys.first)
        XCTAssertEqual(server.shares[id]?.linkRole, "editor")
        await s.setAccess(.link, orgId: nil, linkRole: "viewer")
        XCTAssertEqual(server.shares[id]?.linkRole, "viewer")
        XCTAssertEqual(s.linkRole, "viewer")
    }

    func testPicturesAndDesignsOfferNoEditing() {
        for (name, kind, yes) in [("notes.md", "doc", true), ("page.html", "web", true), ("a.svg", "image", true), ("a.png", "image", false),
                                  ("checkout.html", "design", false), ("checkout-design.html", "web", false), ("design.v2.1.html", "web", false),
                                  ("designer.html", "web", true), ("design.md", "doc", true)] {
            XCTAssertEqual(SharedEdits.editable(name, kind: kind), yes, name)
        }
    }

    // MARK: When it doesn't go to plan

    func testASendThatDidNotGoKeepsEveryoneAndTryAgainSendsTheSameInvite() async throws {
        let s = sheet(try await phone())
        await s.load()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        server.failBefore = ("/v1/shares", URLError(.notConnectedToInternet))
        let first = await s.send()
        XCTAssertNil(first)
        XCTAssertEqual(s.trouble, .offline)
        XCTAssertTrue(s.sendFailed)
        XCTAssertEqual(s.freshPeople.map(\.email), ["mika@acme.example"], "nothing is lost")
        // The share is made this time, but the people call fails.
        server.failBefore = ("/people", URLError(.notConnectedToInternet))
        _ = await s.send()
        XCTAssertTrue(server.emails.isEmpty)
        let third = await s.send()
        XCTAssertEqual(third, .invited([SharePerson(email: "mika@acme.example")]))
        XCTAssertFalse(s.sendFailed)
        XCTAssertNil(s.trouble)
        XCTAssertEqual(server.shares.count, 1, "one share however many tries")
        XCTAssertEqual(server.emails.count, 1)
    }

    func testASendWithNoAnswerThatHadGoneThroughIsNotCalledUnsent() async throws {
        let s = sheet(try await phone())
        await s.load()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        server.failAfter = ("/people", URLError(.timedOut))
        _ = await s.send()
        XCTAssertEqual(s.trouble, .noAnswer, "it may have gone, so it never says nothing was sent")
        let again = await s.send()
        XCTAssertEqual(again, .shared([SharePerson(email: "mika@acme.example")]))
        XCTAssertEqual(server.emails.count, 1)
    }

    func testAnEmailThatDidNotGoOutIsSaid() async throws {
        server.mailerWorks = false
        let s = sheet(try await phone())
        await s.load()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        let sent = await s.send()
        XCTAssertEqual(sent, .unsent(1))
    }

    func testEachAccountStateHasItsFace() async throws {
        let out = sheet(try await phone(signedIn: false))
        await out.load()
        XCTAssertEqual(out.face, .signIn)

        server.inner.plan = "free"
        let p = try await phone()
        let free = sheet(p)
        await free.load()
        XCTAssertEqual(free.face, .plan)

        // The plan changed since: the sheet looks again before it says no.
        server.inner.plan = "pro"
        await free.load()
        XCTAssertEqual(free.face, .main)

        server.inner.features = .object([:])
        let off = sheet(try await phone())
        await off.load()
        XCTAssertEqual(off.face, .unavailable)
    }

    func testSigningInFromShareGoesOnWithTheSameFile() async throws {
        let p = try await phone(signedIn: false)
        let s = sheet(p)
        await s.load()
        XCTAssertEqual(s.face, .signIn)
        try await p.verifyCode(email: "ada@example.com", code: "123456")
        await s.load()
        XCTAssertEqual(s.face, .main)
        XCTAssertEqual(s.entry.id, "entry-1")
    }

    func testAFileThatCannotBeSharedSaysWhy() async throws {
        let p = try await phone()
        let deck = sheet(p, entry("pitch.pptx"))
        await deck.load()
        XCTAssertEqual(deck.face, .refused(.kind))
        try Data(repeating: 65, count: 1_000_001).write(to: file)
        let big = sheet(p)
        await big.load()
        _ = await big.link()
        XCTAssertEqual(big.face, .refused(.tooLarge))
        XCTAssertNoThrow(try ShareableFile.make(name: "a.PNG", bytes: Data(repeating: 0, count: 8_000_000)))
        XCTAssertThrowsError(try ShareableFile.make(name: "a.png", bytes: Data(repeating: 0, count: 8_000_001)))
        XCTAssertThrowsError(try ShareableFile.make(name: "a.txt", bytes: Data([65, 0])), "not text")
        XCTAssertTrue(server.shares.isEmpty)
    }

    func testAShareStoppedSomewhereElse() async throws {
        let p = try await phone()
        let s = sheet(p)
        await s.load()
        _ = await s.link()
        server.shares.removeAll()
        s.add(ShareSuggestion(email: "mika@acme.example", name: nil))
        _ = await s.send()
        XCTAssertEqual(s.trouble, .stopped)
        XCTAssertNil(p.shareRecords["entry-1"])
        XCTAssertEqual(s.freshPeople.count, 1, "Send shares it again with a new link")
        let sent = await s.send()
        XCTAssertNotNil(sent)
    }

    func testForgettingEverythingForgetsTheKeys() async throws {
        let p = try await phone()
        let s = sheet(p)
        await s.load()
        _ = await s.link()
        XCTAssertNotNil(secrets.get("cloud.shares"))
        p.forgetAll()
        XCTAssertTrue(p.shareRecords.isEmpty)
        XCTAssertNil(secrets.get("cloud.shares"))
    }

    func testAnEmailsTitleIsCutOnAWholeCharacter() async {
        XCTAssertEqual(CloudSync.emailTitle(String(repeating: "a", count: 119) + "🐈"), String(repeating: "a", count: 119))
        XCTAssertEqual(CloudSync.emailTitle("Plan 🐈"), "Plan 🐈")
    }

    // MARK: Joining

    let link = SharedLink(id: ShareVector.id, key: ShareVector.key)!

    func testAnAddressWithAnAccountIsSignedInAndTheFileOpens() async throws {
        let p = try await phone(signedIn: false)
        let j = SharedJoin(link: link, cloud: p)
        XCTAssertFalse(j.canSend)
        j.email = "Mika@acme.example"
        await j.sendCode()
        XCTAssertEqual(j.step, .code)
        server.open = { [server] b in
            XCTAssertNil(b["remember"])
            return (201, .object(["token": "nk_mika", "account": server.inner.me()]))
        }
        let wrongCode = await j.verify("000000")
        XCTAssertNil(wrongCode)
        XCTAssertNotNil(j.error)
        XCTAssertEqual(j.step, .code)
        let done = await j.verify("123456")
        XCTAssertEqual(done, .joined)
        XCTAssertTrue(p.signedIn)
        server.admits = ["Bearer nk_mika"]
        let got = try await p.fetchShare(link.id)
        XCTAssertEqual(got.blob, ShareVector.blob)
    }

    func testSomeoneNewChoosesAnAccountOrJustTheFile() async throws {
        let visitor = "visitor_" + String(repeating: "v", count: 43)
        let p = try await phone(signedIn: false)
        server.open = { b in
            switch b.str("as") {
            case nil: return (200, ["choose": true, "email": "mika@acme.example"])
            case "guest": return (200, ["token": .string(visitor)])
            default:
                XCTAssertEqual(b.str("terms"), ShareTerms.shown)
                return (403, ["error": "account-not-available"])
            }
        }
        let j = SharedJoin(link: link, cloud: p)
        j.email = "mika@acme.example"
        await j.sendCode()
        let first = await j.verify("123456")
        XCTAssertNil(first)
        XCTAssertEqual(j.step, .choose)
        let refused = await j.choose(account: true)
        XCTAssertNil(refused)
        XCTAssertEqual(j.step, .choose, "still theirs to choose")
        XCTAssertNotNil(j.error)
        let guest = await j.choose(account: false)
        XCTAssertEqual(guest, .joined)
        XCTAssertFalse(p.signedIn, "no account was made")
        server.admits = ["Bearer \(visitor)"]
        _ = try await p.fetchShare(link.id)
        // Run out: forgotten, and it asks for the address again.
        server.admits = []
        do { _ = try await p.fetchShare(link.id); XCTFail("refused") } catch let e as CloudError { XCTAssertEqual(e.code, "sign-in"); XCTAssertEqual(e.access, "people") }
        XCTAssertNil(secrets.get("cloud.visitor"))
    }

    func testAnotherAddressIsToldApartFromAStoppedShare() async throws {
        let p = try await phone(signedIn: false)
        let j = SharedJoin(link: link, cloud: p)
        j.email = "dana@studio.example"
        await j.sendCode()
        server.open = { _ in (403, ["error": "no-access", "access": "people"]) }
        _ = await j.verify("123456")
        XCTAssertEqual(j.step, .wrong)
        j.useAnother()
        XCTAssertEqual(j.step, .email)
        await j.sendCode()
        server.open = { _ in (410, ["error": "no-longer-shared"]) }
        _ = await j.verify("123456")
        XCTAssertEqual(j.step, .gone)
    }

    func testJoiningWithAnotherAddressNeverReplacesTheAccountSignedIn() async throws {
        let visitor = "visitor_" + String(repeating: "w", count: 43)
        let p = try await phone()
        let account = p.account
        server.open = { b in
            XCTAssertEqual(b["remember"]?.bool, true)
            return (201, ["token": .string(visitor)])
        }
        let j = SharedJoin(link: link, cloud: p)
        j.email = "mika@acme.example"
        await j.sendCode()
        let done = await j.verify("123456")
        XCTAssertEqual(done, .joined)
        XCTAssertEqual(p.account, account)
        server.admits = ["Bearer \(visitor)"]
        let got = try await p.fetchShare(link.id)
        XCTAssertEqual(got.blob, ShareVector.blob, "the account is refused, the proven address is not")
    }

    func testTheBrowsersTicketNeedsNoSecondCode() async throws {
        let p = try await phone(signedIn: false)
        let ticket = String(repeating: "t", count: 43)
        let url = URL(string: "nekko-agent://library/shared?id=\(link.id)&k=\(link.key)&ticket=\(ticket)")!
        XCTAssertEqual(SharedLink.parse(url)?.ticket, ticket)
        let got = try await p.fetchShare(link.id, ticket: ticket)
        XCTAssertEqual(got.blob, ShareVector.blob)
        do { _ = try await p.fetchShare(link.id, ticket: "spent"); XCTFail("asks for the address") } catch let e as CloudError { XCTAssertEqual(e.code, "sign-in") }
    }
}
