import XCTest
@testable import NekkoProtocol

/// New chat's settings before there is a chat (#5724). Android's twin is `NewChatStartTest.kt`.
final class NewChatStartTests: XCTestCase {
    private func mode(_ id: String, _ change: (inout SavedModeOptions) -> Void = { _ in }) -> SavedMode {
        var o = SavedModeOptions(executionMode: "worktree", mode: .guardrails, offline: false, incognito: false)
        change(&o)
        return SavedMode(id: id, name: id, icon: "bolt", options: o)
    }

    private func chat(_ v: JSONValue) -> Session { Session.from(v)! }

    func testAChatWithNoConfigurationStartsInAWorktreeAndTakesEachChoice() {
        XCTAssertEqual(NewChatStart().session.executionMode, "worktree")
        let s = NewChatStart(options: ["gitIsolation": false, "memory": "off", "readOtherChats": false, "disabledTools": ["bash"], "savedPromptIds": ["p1"]],
                             mode: "ask", workspaceId: "app", supportingWorkspaceIds: ["docs"]).session
        XCTAssertEqual(s.executionMode, "unified")
        XCTAssertEqual(s.runOptions["memory"], "off")
        XCTAssertEqual(s.readOtherChats, false)
        XCTAssertEqual(s.disabledTools, ["bash"])
        XCTAssertEqual(s.savedPromptIds, ["p1"])
        XCTAssertEqual(s.mode, "ask")
        XCTAssertEqual(s.workspaceId, "app")
        XCTAssertEqual(s.supportingWorkspaceIds, ["docs"])
        XCTAssertTrue(s.messages.isEmpty)
    }

    func testChoicesGoOverThePickedConfigurationWhichGoesOverTheStarredOne() {
        let starred = mode("everyday") { $0.memory = "project"; $0.disabledTools = ["bash"] }
        let picked = mode("quiet") { $0.offline = true; $0.toolApproach = "list" }
        var start = NewChatStart(starred: starred, picked: picked)
        XCTAssertEqual(start.session.savedModeId, "quiet")
        XCTAssertEqual(start.session.runOptions["memory"], "project", "what the picked one leaves unset stays")
        XCTAssertEqual(start.session.disabledTools, [])
        XCTAssertEqual(start.session.runOptions["offline"], true)
        XCTAssertEqual(start.changed, [])
        start.options = ["memory": "off"]
        start.mode = "ask"
        XCTAssertEqual(start.changed, ["approvals", "memory"])
        start.options = ["memory": "project"]
        start.mode = "guardrails"
        XCTAssertEqual(start.changed, [], "changed back is not changed")
    }

    func testAConfigurationCantBlockTheInternetForACloudModel() {
        let picked = mode("quiet") { $0.offline = true }
        XCTAssertNotEqual(NewChatStart(picked: picked, cloudModel: true).session.runOptions["offline"], true)
        XCTAssertNil(NewChatStart(picked: picked, cloudModel: true).toSend["offline"])
    }

    func testASandboxIsStartedByTheComputerNeverByAPick() {
        let box = mode("box") { $0.executionMode = "sandbox" }
        XCTAssertEqual(NewChatStart(picked: box).session.executionMode, "worktree")
        XCTAssertEqual(NewChatStart(starred: box, options: ["gitIsolation": false]).session.executionMode, "sandbox")
        XCTAssertEqual(NewChatStart(starred: box, picked: mode("everyday")).session.executionMode, "worktree")
    }

    func testNoChatStartsIncognitoByItselfAndAPickedOneIsAskedForByName() {
        let hidden = mode("private") { $0.incognito = true }
        XCTAssertEqual(NewChatStart(starred: hidden, picked: hidden).session.runOptions["incognito"], false)
        XCTAssertEqual(NewChatStart(starred: hidden, picked: hidden).toSend, [:])
        let start = NewChatStart(picked: hidden)
        XCTAssertEqual(start.session.runOptions["incognito"], true)
        XCTAssertEqual(start.toSend, ["incognito": true])
        XCTAssertEqual(NewChatStart(picked: hidden, options: ["incognito": false]).toSend, ["incognito": false])
    }

    func testPickingAndMovingKeepWhatStillApplies() {
        let all: [String: JSONValue] = ["memory": "off", "readOtherChats": false, "savedPromptIds": ["p"], "disabledMcpServers": ["m"], "incognito": true]
        XCTAssertEqual(NewChatStart.afterPicking(all), ["readOtherChats": false, "savedPromptIds": ["p"]])
        XCTAssertEqual(NewChatStart.afterMoving(all), ["memory": "off", "readOtherChats": false, "incognito": true])
        XCTAssertEqual(NewChatStart.known(["memory": "off", "allowedMcpTools": ["x"], "executionMode": "sandbox"]), ["memory": "off"])
    }

    func testOnlyWhatTheChatDoesNotHaveIsAskedFor() {
        let made = chat(["id": "s", "executionMode": "worktree", "disabledTools": ["b", "a"], "disabledMcpServers": ["m"], "savedPromptIds": ["1", "2"]])
        let same: [String: JSONValue] = ["gitIsolation": true, "incognito": false, "offline": false, "cloudOnly": false, "readOtherChats": true, "memory": "all",
                                         "disabledTools": ["a", "b"], "disabledMcpServers": ["m"], "disabledConnectors": [], "approachSkills": [], "savedPromptIds": ["1", "2"]]
        XCTAssertEqual(NewChatStart.missing(same, from: made), [:])
        let changed: [String: JSONValue] = ["gitIsolation": false, "incognito": true, "offline": true, "cloudOnly": true, "readOtherChats": false, "memory": "off",
                                            "disabledTools": [], "disabledMcpServers": [], "disabledConnectors": ["slack"], "approachSkills": ["x"], "savedPromptIds": ["2", "1"],
                                            "orchestrationMode": "solo", "toolApproach": "list", "autoModel": false]
        XCTAssertEqual(NewChatStart.missing(changed, from: made), changed)
        XCTAssertEqual(NewChatStart.missing(["gitIsolation": true], from: chat(["id": "s", "executionMode": "sandbox"])), [:])
        XCTAssertEqual(NewChatStart.missing(["gitIsolation": true], from: chat(["id": "s"])), ["gitIsolation": true])
    }

    func testSimpleNamesTheChoicesASummaryLeavesOut() {
        XCTAssertEqual(NewChatStart().alsoSet, [])
        XCTAssertEqual(NewChatStart(options: ["gitIsolation": false, "readOtherChats": false, "approachSkills": ["a"], "savedPromptIds": ["1", "2"],
                                              "disabledMcpServers": ["m"], "orchestrationMode": "solo"]).alsoSet,
                       ["no worktree", "other chats not read", "1 skill", "2 saved prompts", "1 MCP server off", "orchestration"])
    }

    func testEveryGuardedSettingIsOneNewChatOffers() {
        XCTAssertTrue(NewChatStart.guarded.isSubset(of: NewChatStart.keys))
        XCTAssertTrue(NewChatStart.needsConfirming(["readOtherChats": true]))
        XCTAssertFalse(NewChatStart.needsConfirming(["savedPromptIds": ["p"], "toolApproach": "list"]))
    }
}
