import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Repositories and folders in a chat's environment from the phone (#2415, decision 0133).
@MainActor
final class ChatRepositoriesTests: XCTestCase {
    final class Box: @unchecked Sendable { var session: JSONValue = [:] }

    func makeOnline(primary: String? = "app", supporting: [String] = []) async throws -> (ComputersStore, SigningConnection, Box) {
        let box = Box()
        var base: [String: JSONValue] = ["id": "s", "title": "T", "messages": [], "queue": [], "supportingWorkspaceIds": .array(supporting.map(JSONValue.string))]
        if let primary { base["workspaceId"] = .string(primary) }
        box.session = .object(base)
        var conns: [SigningConnection] = []
        let s = ComputersStore(store: MemoryStore(), makeConnection: { cfg in
            let c = SigningConnection(config: cfg)
            c.replies = [
                Channels.settingsGet: { _ in ["defaultProviderId": "p", "defaultModelId": "m"] },
                Channels.sessionGet: { _ in box.session },
                Channels.chatPending: { _ in [:] },
                Channels.workspaceList: { _ in [["id": "app", "name": "app", "path": "/work/app"]] },
            ]
            conns.append(c)
            return c
        }, deviceName: { "iPhone" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) })
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        s.changeSigner = SoftwareChangeSigner()
        conns[0].online()
        for _ in 0..<50 { await Task.yield() }
        try await Task.sleep(nanoseconds: 30_000_000)
        return (s, conns[0], box)
    }

    let repo = RemoteRepo(provider: .github, id: "1", fullName: "acme/api", cloneUrl: "https://github.com/acme/api.git",
                          webUrl: "https://github.com/acme/api", defaultBranch: "main", isPrivate: true, description: "API")

    func testListReposIsAPlainReadWithABoundedSearch() async throws {
        let (s, c, _) = try await makeOnline()
        c.replies[Channels.reposList] = { _ in
            ["repos": [["provider": "github", "id": "1", "fullName": "acme/api", "cloneUrl": "https://github.com/acme/api.git",
                        "webUrl": "", "defaultBranch": "main", "private": true, "description": "API", "updatedAt": ""]],
             "providers": [["kind": "github"]]]
        }
        let all = try await s.listRepos()
        XCTAssertEqual(all.repos.map(\.fullName), ["acme/api"])
        _ = try await s.listRepos(search: "  " + String(repeating: "x", count: 300))
        XCTAssertEqual(c.callsTo(Channels.reposList).first, [])
        XCTAssertEqual(c.callsTo(Channels.reposList).last?.first?.string?.count, 200)
        XCTAssertTrue(c.signedTo(Channels.reposList).isEmpty, "a read needs no proof")
    }

    func testCloneIsSignedThenJoinsTheChatKeepingThePrimary() async throws {
        let (s, c, box) = try await makeOnline(primary: "app", supporting: ["docs"])
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.reposClone] = { _ in
            ["workspaces": [["id": "app", "name": "app", "path": "/work/app"], ["id": "api", "name": "api", "path": "/repos/acme/api"]],
             "folderId": "api", "path": "/repos/acme/api"]
        }
        c.replies[Channels.sessionSetSupportingWorkspaces] = { _ in
            box.session = ["id": "s", "title": "T", "messages": [], "queue": [], "workspaceId": "app", "supportingWorkspaceIds": ["docs", "api"]]
            return .null
        }
        let note = try await chat.addRepository(repo)
        XCTAssertEqual(note, "(Added the repository acme/api to this chat's environment at /repos/acme/api. Work there by its full path.)")
        let clone = try XCTUnwrap(c.signedTo(Channels.reposClone).first)
        XCTAssertEqual(clone[0], repo.cloneArgument)
        XCTAssertEqual(clone[1], ["sessionId": "s"])
        XCTAssertEqual(c.signedTo(Channels.sessionSetSupportingWorkspaces), [["s", ["docs", "api"]]], "the primary is untouched; the repository joins the supporting list")
        XCTAssertEqual(s.workspaces.map(\.id), ["app", "api"], "the folder list refreshes")
        XCTAssertEqual(chat.session?.supportingWorkspaceIds, ["docs", "api"])
        chat.stop()
    }

    func testAReusedRepositoryAlreadyInTheChatIsNotAddedTwice() async throws {
        let (s, c, _) = try await makeOnline(primary: "app", supporting: ["api"])
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.reposClone] = { _ in ["workspaces": [["id": "api", "name": "api", "path": "/repos/acme/api"]], "folderId": "api", "path": "/repos/acme/api", "reused": true] }
        _ = try await chat.addRepository(repo)
        XCTAssertTrue(c.callsTo(Channels.sessionSetSupportingWorkspaces).isEmpty)
        chat.stop()
    }

    func testNeedsFolderClonesNothingAndChangesNoFolders() async throws {
        let (s, c, _) = try await makeOnline()
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.reposClone] = { _ in ["needsFolder": true, "suggested": "/Users/me/Code"] }
        do { _ = try await chat.addRepository(repo); XCTFail("must say where to go") } catch let e as RepoFolderNeeded {
            XCTAssertEqual(e.suggested, "/Users/me/Code")
        }
        XCTAssertTrue(c.callsTo(Channels.sessionSetSupportingWorkspaces).isEmpty)
        XCTAssertEqual(s.workspaces.map(\.id), ["app"])
        chat.stop()
    }

    func testSandboxChatRecordsTheRepositoryWithoutAFolder() async throws {
        let (s, c, _) = try await makeOnline()
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.reposClone] = { _ in ["sandbox": true, "session": ["id": "s"]] }
        let note = try await chat.addRepository(repo)
        XCTAssertTrue(note.contains("this chat's sandbox"), note)
        XCTAssertTrue(c.callsTo(Channels.sessionSetSupportingWorkspaces).isEmpty)
        chat.stop()
    }

    func testAddFolderMatchesByPathAndSkipsWhatTheChatHasOrManagedCheckouts() async throws {
        let (s, c, box) = try await makeOnline(primary: "app", supporting: [])
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.workspaceAddByPath] = { _ in [["id": "app", "name": "app", "path": "/work/app"], ["id": "lib", "name": "lib", "path": "/work/lib"]] }
        c.replies[Channels.sessionSetSupportingWorkspaces] = { _ in
            box.session = ["id": "s", "title": "T", "messages": [], "queue": [], "workspaceId": "app", "supportingWorkspaceIds": ["lib"]]
            return .null
        }
        // Already the chat's primary: nothing is called, no note.
        let skipped = try await chat.addFolder(path: "/work/app/")
        XCTAssertEqual(skipped, "")
        // A managed checkout is a work location, not an environment folder.
        let managed = try await chat.addFolder(path: "/work/app/.git/nekko-worktrees/x")
        XCTAssertEqual(managed, "")
        XCTAssertTrue(c.callsTo(Channels.workspaceAddByPath).isEmpty)
        let note = try await chat.addFolder(path: "/work/lib")
        XCTAssertEqual(note, "(Added the folder lib to this chat's environment at /work/lib. Work there by its full path.)")
        XCTAssertEqual(c.signedTo(Channels.workspaceAddByPath), [["/work/lib"]])
        XCTAssertEqual(c.signedTo(Channels.sessionSetSupportingWorkspaces), [["s", ["lib"]]])
        // A path the computer does not list as a folder is an error, and the question stays open.
        c.replies[Channels.workspaceAddByPath] = { _ in [["id": "app", "name": "app", "path": "/work/app"]] }
        do { _ = try await chat.addFolder(path: "/nowhere"); XCTFail("must fail") } catch {
            XCTAssertTrue(error.localizedDescription.contains("/nowhere"), error.localizedDescription)
        }
        chat.stop()
    }

    func testAFailedCloneThrowsAndAddsNothing() async throws {
        let (s, c, _) = try await makeOnline()
        let chat = ChatModel(sessionId: "s", store: s)
        await chat.start()?.value
        c.replies[Channels.reposClone] = { _ in throw RelayError("Not allowed from a paired phone (change-off): repos:clone", fromComputer: true) }
        do { _ = try await chat.addRepository(repo); XCTFail("must fail") } catch {
            XCTAssertTrue(error.localizedDescription.contains("turned off"), error.localizedDescription)
        }
        XCTAssertTrue(c.callsTo(Channels.sessionSetSupportingWorkspaces).isEmpty)
        chat.stop()
    }
}
