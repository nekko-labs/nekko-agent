import XCTest
@testable import NekkoProtocol

/// The mode line's name and icons, the edited state, and the calls (#5140, decision 0187).
/// The same cases as Android's `SavedModesTest`.
final class SavedModesTests: XCTestCase {
    private func opts(_ execution: String = "worktree", mode: PcSettings.ChatMode = .guardrails, offline: Bool = false, incognito: Bool = false,
                      effort: Effort? = nil, models: ModeModels? = nil, memory: String? = nil, toolApproach: String? = nil) -> SavedModeOptions {
        SavedModeOptions(executionMode: execution, mode: mode, offline: offline, incognito: incognito, effort: effort, models: models,
                         memory: memory, toolApproach: toolApproach)
    }

    private lazy var everyday = SavedMode(id: "everyday", name: "Everyday", icon: "bolt", options: opts())
    private lazy var phils = SavedMode(id: "phils", name: "Phil's", icon: "bolt", options: opts(mode: .yolo, effort: .high))
    private lazy var risky = SavedMode(id: "risky-business", name: "Risky business", icon: "box", options: opts("sandbox", mode: .ask, offline: true))
    private lazy var modes = [phils, everyday, risky]

    private func session(_ savedModeId: String? = nil, mode: String? = "yolo", effort: String? = "high",
                         run: [String: JSONValue] = [:], executionMode: String? = nil) -> Session {
        Session(id: "s", title: "", providerId: "p", modelId: "m", workspaceId: nil, mode: mode, messages: [], omittedMessages: 0,
                queue: [], updatedAt: 0, effort: effort, runOptions: run, executionMode: executionMode, savedModeId: savedModeId)
    }

    private func state(_ s: Session, list: [SavedMode]?? = .none) -> ModeState {
        SavedModes.state(s, modes: list ?? modes, defaultMode: .guardrails, defaultEffort: nil)
    }

    private func json(_ text: String) throws -> JSONValue { try JSONValue.parse(text) }

    func testAChatThatStillMatchesItsModeIsNamedByIt() {
        let st = state(session("phils"))
        XCTAssertEqual(st.name, "Phil's")
        XCTAssertEqual(st.active?.id, "phils")
        XCTAssertNil(st.edited)
        XCTAssertTrue(st.changed.isEmpty)
    }

    func testMovingASettingAwaySaysEditedAndWhatChanged() {
        let st = state(session("phils", effort: "max"))
        XCTAssertEqual(st.name, "Phil's (edited)")
        XCTAssertNil(st.active)
        XCTAssertEqual(st.edited?.id, "phils")
        XCTAssertEqual(st.changed, ["effort"])
        XCTAssertEqual(SavedModes.suggestedName(st), "Phil's, effort")
    }

    func testTheRecordedModeNamesTheChatNotAnotherModeItsSettingsFit() {
        // Everyday fits a guardrails chat; the chat was put in Phil's and moved to guardrails.
        let st = state(session("phils", mode: "guardrails"))
        XCTAssertEqual(st.name, "Phil's (edited)")
        XCTAssertEqual(st.changed, ["approvals"])
    }

    func testWithNoRecordedModeTheSettingsAreMatchedAndNothingMatchingReadsCustom() {
        XCTAssertEqual(state(session()).name, "Phil's")
        let custom = state(session(mode: "ask", effort: "low"))
        XCTAssertNil(custom.name)
        XCTAssertNil(custom.named)
        XCTAssertEqual(SavedModes.suggestedName(custom), "")
    }

    func testADeletedModeFallsBackToMatching() {
        XCTAssertEqual(state(session("gone")).name, "Phil's")
    }

    func testAComputerWithoutSavedModesHasNoListAndNoName() {
        let st = state(session("phils"), list: .some(nil))
        XCTAssertFalse(st.supported)
        XCTAssertNil(st.name)
        XCTAssertTrue(st.modes.isEmpty)
    }

    func testASandboxChatIsReadAsAskAndOffline() {
        let st = state(session("risky-business", mode: nil, effort: nil, run: ["offline": .bool(true)], executionMode: "sandbox"))
        XCTAssertEqual(st.name, "Risky business")
    }

    func testAModeThatLeavesEffortUnsetMatchesAnyEffort() {
        XCTAssertEqual(state(session("everyday", mode: "guardrails", effort: "max")).name, "Everyday")
    }

    func testTheChatsOwnDefaultEffortFillsInWhenTheChatHasNone() {
        let st = SavedModes.state(session("phils", effort: nil), modes: modes, defaultMode: .guardrails, defaultEffort: .high)
        XCTAssertEqual(st.name, "Phil's")
    }

    func testIconsAreTheOptionsThatDifferFromTheBaseline() {
        func keys(_ o: SavedModeOptions) -> [String] { SavedModes.iconParts(o).map(\.key) }
        XCTAssertEqual(keys(opts("unified")), [])
        XCTAssertEqual(keys(phils.options), ["where", "approvals", "effort"])
        XCTAssertEqual(keys(risky.options), ["where", "approvals", "offline"])
        XCTAssertEqual(keys(opts(incognito: true, effort: .max, models: .cloud, memory: "off", toolApproach: "code")),
                       ["where", "models", "incognito", "effort", "memory", "code"])
        // Normal effort, Guardrails and local models' own offline are the baseline.
        XCTAssertEqual(keys(opts(offline: true, effort: .normal, models: .local)), ["where", "models"])
    }

    func testPartsReadAsTheDesktopsWords() {
        XCTAssertEqual(SavedModes.summaryParts(risky.options).map(\.label), ["sandbox", "always ask", "no network"])
    }

    func testAChatsOptionsComeFromItsRunSettings() {
        let s = session(mode: nil, effort: nil, run: ["gitIsolation": .bool(false), "cloudOnly": .bool(true),
                                                       "memory": .string("off"), "toolApproach": .string("code")])
        let o = SavedModes.optionsOf(s, defaultMode: .ask, defaultEffort: .low)
        XCTAssertEqual(o.executionMode, "unified")
        XCTAssertEqual(o.mode, .ask)
        XCTAssertEqual(o.models, .cloud)
        XCTAssertEqual(o.memory, "off")
        XCTAssertEqual(o.toolApproach, "code")
        XCTAssertEqual(o.effort, .low)
    }

    func testAutoModelAloneReadsAsFusionWhenTheComputerDoesNotSay() {
        var s = session(run: ["autoModel": .bool(true)])
        XCTAssertEqual(SavedModes.optionsOf(s, defaultMode: .guardrails, defaultEffort: nil).models, .fusion)
        s.autoProviderSwitch = false
        XCTAssertNil(SavedModes.optionsOf(s, defaultMode: .guardrails, defaultEffort: nil).models)
    }

    func testTheComputersListAndStarParseStartersIncluded() throws {
        let s = PcSettings.from(try json("""
            {"savedModes":[{"id":"cloud","name":"Cloud only","icon":"cloud","options":{"executionMode":"worktree","mode":"guardrails","offline":false,"incognito":false,"disabledTools":[],"models":"cloud"}},
             {"id":"risky-business","name":"Risky business","icon":"box","options":{"executionMode":"sandbox","mode":"ask","offline":true,"incognito":false,"disabledTools":[]}}],
             "defaultSavedModeId":"cloud"}
            """))
        XCTAssertEqual(s.savedModes?.map(\.id), ["cloud", "risky-business"])
        XCTAssertEqual(s.defaultSavedModeId, "cloud")
        XCTAssertEqual(s.savedModes?.first?.options.models, .cloud)
        XCTAssertEqual(s.savedModes?.last?.options.executionMode, "sandbox")
        XCTAssertNil(PcSettings.from(try json(#"{"effort":"high"}"#)).savedModes)
    }

    func testTheChatCarriesTheModeItWasPutIn() throws {
        let s = try XCTUnwrap(Session.from(try json(#"{"id":"s","savedModeId":"phils","executionMode":"sandbox","autoProviderSwitch":false,"disabledMcpServers":["b","a"]}"#)))
        XCTAssertEqual(s.savedModeId, "phils")
        XCTAssertEqual(s.autoProviderSwitch, false)
        XCTAssertEqual(s.disabledMcpServers, ["b", "a"])
        XCTAssertNil(s.disabledConnectors)
    }

    func testApplyAnswersTheChatAndSaysWhenTheModeNeedsTheComputer() throws {
        let plain = SavedModeApplyResult.from(try json(#"{"id":"s","savedModeId":"phils"}"#))
        XCTAssertEqual(plain.session?.savedModeId, "phils")
        XCTAssertNil(plain.needsComputer)
        let wrapped = SavedModeApplyResult.from(try json(#"{"session":{"id":"s","savedModeId":"risky-business"},"needsComputer":"sandbox"}"#))
        XCTAssertEqual(wrapped.session?.savedModeId, "risky-business")
        XCTAssertEqual(wrapped.needsComputer, "sandbox")
    }

    func testEditOpsAreTheContractsShapes() throws {
        XCTAssertEqual(SavedModes.saveFromChat(chatId: "s", name: "N", star: true).serialized(), #"{"chatId":"s","kind":"saveFromChat","name":"N","star":true}"#)
        XCTAssertEqual(SavedModes.saveFromChat(chatId: "s", name: "N", star: false).serialized(), #"{"chatId":"s","kind":"saveFromChat","name":"N"}"#)
        XCTAssertEqual(SavedModes.updateFromChat(chatId: "s", modeId: "m").serialized(), #"{"chatId":"s","kind":"updateFromChat","modeId":"m"}"#)
        XCTAssertEqual(SavedModes.rename(modeId: "m", name: "N").serialized(), #"{"kind":"rename","modeId":"m","name":"N"}"#)
        XCTAssertEqual(SavedModes.duplicate(modeId: "m").serialized(), #"{"kind":"duplicate","modeId":"m"}"#)
        XCTAssertEqual(SavedModes.delete(modeId: "m").serialized(), #"{"kind":"delete","modeId":"m"}"#)
        XCTAssertEqual(SavedModes.star(modeId: "m").serialized(), #"{"kind":"star","modeId":"m"}"#)
        XCTAssertEqual(SavedModes.star(modeId: nil).serialized(), #"{"kind":"star","modeId":null}"#)
        XCTAssertEqual(SavedModes.applyArgs(sessionId: "s", modeId: "m"), [.string("s"), .string("m")])
        // Every edit can be signed (no fractions or exponents).
        XCTAssertNoThrow(try ChangeProof.canonicalJSON(.array([SavedModes.star(modeId: nil)])))
    }

    func testBothChannelsArePhoneChannelsAndTheComputerDecidesPerCallWhichNeedsAProof() {
        XCTAssertTrue(Channels.all.contains(Channels.savedModesApply))
        XCTAssertTrue(Channels.all.contains(Channels.savedModesEdit))
        XCTAssertFalse(Channels.change.contains(Channels.savedModesEdit))
    }

    func testTheNewListAnswersWithTheStar() throws {
        let l = try XCTUnwrap(SavedModeList.from(try json(#"{"savedModes":[{"id":"a","name":"A","icon":"bolt","options":{}}],"defaultSavedModeId":null}"#)))
        XCTAssertEqual(l.modes.map(\.id), ["a"])
        XCTAssertNil(l.defaultId)
        XCTAssertNil(SavedModeList.from(.null))
    }
}
