import XCTest
@testable import NekkoProtocol

/// Advanced Configurations' rules, the desktop panel's (#5707). The same cases as Android's `ChatConfigurationRulesTest`.
final class ChatConfigurationRulesTests: XCTestCase {
    typealias R = ChatConfigurationRules

    func testOrchestrationFollowsTheChatUnderTheComputersCeiling() {
        XCTAssertEqual(OrchestrationChoice.effective(chat: nil, computer: nil), .balanced)
        XCTAssertEqual(OrchestrationChoice.effective(chat: "swarm", computer: "balanced"), .swarm)
        XCTAssertEqual(OrchestrationChoice.effective(chat: nil, computer: "swarm"), .swarm)
        // No subagents on the computer is a ceiling a chat can't lift.
        XCTAssertEqual(OrchestrationChoice.effective(chat: "swarm", computer: "solo"), .solo)
        XCTAssertEqual(OrchestrationChoice.allCases.map(\.rawValue), ["solo", "swarm", "balanced"])
    }

    func testRowsSayWhyTheyAreOff() {
        XCTAssertNil(R.memoryLock(.init()))
        XCTAssertNotNil(R.memoryLock(.init(sandbox: true)))
        XCTAssertNotNil(R.memoryLock(.init(incognito: true)))
        XCTAssertNil(R.readOtherChatsLock(.init()))
        XCTAssertNotNil(R.readOtherChatsLock(.init(incognito: true)))
        XCTAssertNotNil(R.internetLock(.init(cloudModel: true)))
        XCTAssertNil(R.internetLock(.init(offline: true, cloudModel: true)), "an offline chat can always go back online")
        XCTAssertEqual(R.outsideLock(.init(offline: true)), "Off while offline")
        XCTAssertNil(R.worktreeLock(.init()))
        XCTAssertNotNil(R.worktreeLock(.init(started: true)), "the computer refuses to move a started chat")
        XCTAssertNotNil(R.savedPromptsLock(.init(sandbox: true)))
    }

    func testClaudeCodeAndAgentAppsLockCodeModeAndSubagents() {
        XCTAssertEqual(R.Engine.of(providerKind: "claude-code"), .claudeCode)
        XCTAssertEqual(R.Engine.of(providerKind: "acp-agent"), .agentApp)
        XCTAssertEqual(R.Engine.of(providerKind: "anthropic"), .nekko)
        XCTAssertEqual(R.Engine.of(providerKind: nil), .unknown)
        XCTAssertNil(R.codeModeLock(.init()))
        XCTAssertNotNil(R.codeModeLock(.init(engine: .claudeCode)))
        XCTAssertNotNil(R.codeModeLock(.init(sandbox: true)))
        XCTAssertNil(R.orchestrationLock(.init()))
        XCTAssertNotNil(R.orchestrationLock(.init(engine: .agentApp)))
        XCTAssertNotNil(R.orchestrationLock(.init(computerStrategy: "solo")))
        XCTAssertNotNil(R.orchestrationLock(.init(spawnAgentOff: true)))
        XCTAssertTrue(R.codeMode(toolApproach: nil), "a chat that never chose runs code mode")
        XCTAssertFalse(R.codeMode(toolApproach: "list"))
    }

    func testListsKeepThePickedOrderAndSortTheOffSwitches() {
        XCTAssertEqual(R.picked(["review"], "plan", on: true), ["review", "plan"])
        XCTAssertEqual(R.picked(["review", "plan"], "review", on: false), ["plan"])
        XCTAssertEqual(R.picked(["review"], "review", on: true), ["review"])
        XCTAssertEqual(R.offList(["slack"], "browser", on: false), ["browser", "slack"])
        XCTAssertEqual(R.offList(["browser", "slack"], "browser", on: true), ["slack"])
    }

    func testTheComputerSendsServersAndConnectorsAsNamesOnly() throws {
        let settings = PcSettings.from(try JSONValue.parse("""
        {"mcpServers":[{"id":"fs","name":"Files","enabled":true},{"id":"x"},{"id":"f","name":"Figma","enabled":false}],
         "connectors":[{"kind":"github","connected":true},{"kind":"linear","connected":true}]}
        """))
        XCTAssertEqual(settings.mcpServers, [McpServerInfo(id: "fs", name: "Files", enabled: true), McpServerInfo(id: "f", name: "Figma", enabled: false)])
        XCTAssertEqual(settings.connectors, ["github", "linear"])
        XCTAssertNil(PcSettings.from(try JSONValue.parse("{}")).mcpServers, "an older computer sends none")
        XCTAssertEqual(R.connectorName("github"), "GitHub")
        XCTAssertEqual(R.connectorName("custom"), "custom")
    }

    func testAChatReadsItsOtherChatsAndSavedPrompts() throws {
        let s = try XCTUnwrap(Session.from(try JSONValue.parse(#"{"id":"s","readOtherChats":false,"savedPromptIds":["p1","p2"]}"#)))
        XCTAssertEqual(s.readOtherChats, false)
        XCTAssertEqual(s.savedPromptIds, ["p1", "p2"])
        let unset = try XCTUnwrap(Session.from(try JSONValue.parse(#"{"id":"s"}"#)))
        XCTAssertNil(unset.readOtherChats)
        XCTAssertEqual(unset.savedPromptIds, [])
    }
}
