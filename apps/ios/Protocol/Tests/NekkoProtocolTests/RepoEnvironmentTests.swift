import XCTest
@testable import NekkoProtocol

final class RepoEnvironmentTests: XCTestCase {
    func testChannelsAreClassedLikeTheComputer() {
        XCTAssertEqual(Channels.reposList, "repos:list")
        XCTAssertEqual(Channels.reposClone, "repos:clone")
        XCTAssertTrue(Channels.change.contains(Channels.reposClone), "a clone is signed")
        XCTAssertFalse(Channels.change.contains(Channels.reposList), "listing is a read")
        XCTAssertTrue(Channels.all.contains(Channels.reposList))
        XCTAssertTrue(Channels.all.contains(Channels.reposClone))
    }

    func testOptionActionsParseTolerantly() throws {
        let raw = try JSONValue.parse("""
        {"callId":"c","askedAt":1,"questions":[{"id":"q","header":"h","question":"?","options":[
          {"label":"A","action":{"kind":"addFolder","path":" /work/app "}},
          {"label":"B","action":{"kind":"connectRepo"}},
          {"label":"C","action":{"kind":"pickFolder"}},
          {"label":"D","action":{"kind":"addFolder"}},
          {"label":"E","action":{"kind":"addFolder","path":"   "}},
          {"label":"F","action":{"kind":"teleport"}},
          {"label":"G","action":"addFolder"},
          {"label":"H","action":null},
          {"label":"I"}]}]}
        """)
        let options = try XCTUnwrap(AskRequest.from(raw)?.questions.first?.options)
        XCTAssertEqual(options.map(\.action), [.addFolder(path: "/work/app"), .connectRepo, .pickFolder, nil, nil, nil, nil, nil, nil])
        XCTAssertEqual(options.map(\.label), ["A", "B", "C", "D", "E", "F", "G", "H", "I"], "an unusable action is a plain option, never dropped")
    }

    func testReposListParsing() throws {
        let raw = try JSONValue.parse("""
        {"repos":[
          {"provider":"github","id":"1","fullName":"acme/app","cloneUrl":"https://github.com/acme/app.git","webUrl":"https://github.com/acme/app","defaultBranch":"main","private":true,"description":"The app","updatedAt":"2026-11-01T00:00:00Z"},
          {"provider":"gitlab","id":"2","fullName":"acme/tools","cloneUrl":"https://gitlab.com/acme/tools.git","webUrl":"","defaultBranch":"main","private":false,"description":"","updatedAt":""},
          {"provider":"bitbucket","id":"3","fullName":"acme/x","cloneUrl":"https://x"},
          {"provider":"github","id":"4","fullName":"","cloneUrl":"https://x"}],
         "providers":[{"kind":"github"},{"kind":"gitlab","error":"token expired"}]}
        """)
        let list = RepoList.from(raw)
        XCTAssertEqual(list.repos.map(\.fullName), ["acme/app", "acme/tools"], "unknown providers and nameless repositories are skipped")
        XCTAssertEqual(list.repos[0].provider, .github)
        XCTAssertTrue(list.repos[0].isPrivate)
        XCTAssertEqual(list.repos[0].description, "The app")
        XCTAssertEqual(list.providers, [.init(kind: .github), .init(kind: .gitlab, error: "token expired")])
        XCTAssertEqual(list.errors, ["GitLab: token expired"])
        XCTAssertFalse(list.noProvider)
        XCTAssertTrue(RepoList.from(["repos": [], "providers": []]).noProvider)
        XCTAssertTrue(RepoList.from(nil).noProvider)
    }

    func testCloneArgumentCarriesOnlyFieldsTheGateAccepts() throws {
        let repo = RemoteRepo(provider: .gitlab, id: "2", fullName: "acme/tools", cloneUrl: "https://gitlab.com/acme/tools.git", webUrl: "https://gitlab.com/acme/tools")
        let keys = Set(try XCTUnwrap(repo.cloneArgument.object).keys)
        XCTAssertEqual(keys, ["provider", "fullName", "cloneUrl", "webUrl"])
        let gateKeys: Set = ["cloneUrl", "defaultBranch", "description", "fullName", "id", "private", "provider", "updatedAt", "webUrl"]
        XCTAssertTrue(keys.isSubset(of: gateKeys))
        XCTAssertNoThrow(try ChangeProof.canonicalJSON(repo.cloneArgument), "it can be signed")
    }

    func testCloneResults() throws {
        let cloned = try JSONValue.parse(#"{"workspaces":[{"id":"w","name":"app","path":"/repos/acme/app"}],"folderId":"w","path":"/repos/acme/app","reused":true}"#)
        XCTAssertEqual(RepoCloneResult.from(cloned),
                       .cloned(folders: [WorkspaceFolder(id: "w", name: "app", path: "/repos/acme/app")], folderId: "w", path: "/repos/acme/app", reused: true))
        let fresh = try JSONValue.parse(#"{"workspaces":[],"folderId":null,"path":"/repos/acme/app"}"#)
        XCTAssertEqual(RepoCloneResult.from(fresh), .cloned(folders: [], folderId: nil, path: "/repos/acme/app", reused: false))
        XCTAssertEqual(RepoCloneResult.from(try JSONValue.parse(#"{"needsFolder":true,"suggested":"/Users/me/Code"}"#)), .needsFolder(suggested: "/Users/me/Code"))
        XCTAssertEqual(RepoCloneResult.from(try JSONValue.parse(#"{"sandbox":true,"session":{"id":"s"}}"#)), .sandbox)
        XCTAssertNil(RepoCloneResult.from(try JSONValue.parse(#"{"unexpected":1}"#)))
        XCTAssertNil(RepoCloneResult.from(nil))
        XCTAssertEqual(RepoFolderNeeded().errorDescription,
                       "Choose where repositories sync on your computer first: Settings › General › Repositories folder.")
    }

    func testNoteText() {
        XCTAssertEqual(ChatEnvironment.note(folder: "app", at: "/work/app"),
                       "(Added the folder app to this chat's environment at /work/app. Work there by its full path.)")
        XCTAssertEqual(ChatEnvironment.note(repository: "acme/app", at: "/repos/acme/app"),
                       "(Added the repository acme/app to this chat's environment at /repos/acme/app. Work there by its full path.)")
        XCTAssertEqual(RepoText.added("acme/app"), "Added acme/app to this chat")
    }

    func testSupportingIdsKeepThePrimaryAndNeverDuplicate() {
        XCTAssertEqual(ChatEnvironment.supporting(adding: "new", primary: "app", supporting: ["docs"]), ["docs", "new"])
        XCTAssertEqual(ChatEnvironment.supporting(adding: "new", primary: nil, supporting: []), ["new"], "a phone cannot set the primary")
        XCTAssertNil(ChatEnvironment.supporting(adding: "app", primary: "app", supporting: []))
        XCTAssertNil(ChatEnvironment.supporting(adding: "docs", primary: "app", supporting: ["docs"]))
    }

    func testFolderAlreadyInTheChatAndManagedCheckouts() {
        let folders = [WorkspaceFolder(id: "a", name: "app", path: "/work/app"), WorkspaceFolder(id: "b", name: "docs", path: "C:\\Docs"),
                       WorkspaceFolder(id: "c", name: "other", path: "/work/other")]
        XCTAssertTrue(ChatEnvironment.isInChat(path: "/work/app/", primary: "a", supporting: [], folders: folders))
        XCTAssertTrue(ChatEnvironment.isInChat(path: "c:/docs", primary: nil, supporting: ["b"], folders: folders), "Windows paths compare folded")
        XCTAssertFalse(ChatEnvironment.isInChat(path: "/work/other", primary: "a", supporting: ["b"], folders: folders), "saved, but not in this chat")
        XCTAssertFalse(ChatEnvironment.isInChat(path: "/work/app2", primary: "a", supporting: [], folders: folders))
        XCTAssertTrue(ChatEnvironment.isManagedCheckout("/repo/.git/nekko-worktrees/feat"))
        XCTAssertTrue(ChatEnvironment.isManagedCheckout("C:\\repo\\.git\\nekko-worktrees"))
        XCTAssertFalse(ChatEnvironment.isManagedCheckout("/repo/.git/other"))
        XCTAssertFalse(ChatEnvironment.isManagedCheckout("/repo/nekko-worktrees"))
    }

    func testActionNotesJoinTheAnswerAndPickFolderRuns() {
        func option(_ label: String, _ action: AskAction?) -> AskOption { AskOption(label: label, description: nil, action: action) }
        let q = AskQuestion(id: "q", header: "", question: "?",
                            options: [option("Pick", .pickFolder), option("Add it", .addFolder(path: "/p")), option("No", nil)], multiSelect: false)
        XCTAssertEqual(ChatEnvironment.pendingAction(q, chosen: ["Pick"], done: [:])?.label, "Pick", "pickFolder opens the folder choice")
        XCTAssertNil(ChatEnvironment.pendingAction(q, chosen: ["No"], done: [:]))
        XCTAssertEqual(ChatEnvironment.pendingAction(q, chosen: ["Add it"], done: [:])?.label, "Add it")
        let done = ["q": ChatEnvironment.ActionNote(label: "Add it", note: "(Added.)")]
        XCTAssertNil(ChatEnvironment.pendingAction(q, chosen: ["Add it"], done: done), "it runs once")
        let answers = [AskAnswer(questionId: "q", labels: ["Add it"], note: "please"), AskAnswer(questionId: "r", labels: ["x"])]
        let out = ChatEnvironment.withActionNotes(answers, done)
        XCTAssertEqual(out[0].note, "please (Added.)")
        XCTAssertEqual(out[1], answers[1])
        XCTAssertEqual(ChatEnvironment.withActionNotes([AskAnswer(questionId: "q", labels: ["Add it"])], done)[0].note, "(Added.)")
        XCTAssertNil(ChatEnvironment.withActionNotes([AskAnswer(questionId: "q", labels: ["No"])], done)[0].note, "another option was picked")
        // A skipped folder leaves the answer as the person wrote it.
        let skipped = ["q": ChatEnvironment.ActionNote(label: "Add it", note: "")]
        XCTAssertEqual(ChatEnvironment.withActionNotes(answers, skipped)[0].note, "please")
    }

    func testChoosingAFolderOffersSavedFoldersTheChatLacksByName() {
        let saved = [
            WorkspaceFolder(id: "w1", name: "main", path: "/code/main"),
            WorkspaceFolder(id: "w2", name: "docs", path: "/code/docs"),
            WorkspaceFolder(id: "w3", name: "Zebra", path: "/code/zebra"),
            WorkspaceFolder(id: "w4", name: "api", path: "/code/api"),
            WorkspaceFolder(id: "w5", name: "calm-teal", path: "/code/main/.git/nekko-worktrees/calm-teal"),
            WorkspaceFolder(id: "w6", name: "no path"),
        ]
        XCTAssertEqual(ChatEnvironment.pickable(saved, primary: "w1", supporting: ["w2"]).map(\.name), ["api", "no path", "Zebra"])
        XCTAssertEqual(ChatEnvironment.pickable(saved, primary: nil, supporting: []).count, 5, "a managed checkout is never offered")
    }

    func testSessionReadsSupportingFolders() throws {
        let s = try XCTUnwrap(Session.from(["id": "s", "workspaceId": "a", "supportingWorkspaceIds": ["b", "c"]]))
        XCTAssertEqual(s.supportingWorkspaceIds, ["b", "c"])
        XCTAssertEqual(try XCTUnwrap(Session.from(["id": "s"])).supportingWorkspaceIds, [])
    }
}
