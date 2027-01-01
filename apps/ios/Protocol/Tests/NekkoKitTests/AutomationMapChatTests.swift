import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// The Automations map's message box (flow-map.md): what is sent, what is shown back, and what a press leaves behind.
@MainActor
final class AutomationMapChatTests: XCTestCase {
    private var providers: JSONValue = [["id": "p", "kind": "openai", "label": "Usual", "enabled": true]]
    private var models: JSONValue = []

    private func makeMap() async throws -> (AutomationMapModel, SigningConnection) {
        var made: SigningConnection?
        let s = ComputersStore(
            store: MemoryStore(),
            makeConnection: { cfg in
                let c = SigningConnection(config: cfg)
                c.replies = [
                    Channels.settingsGet: { _ in ["experimental": ["newAutomations": true], "defaultProviderId": "p", "defaultModelId": "m"] },
                    Channels.workflowsList: { _ in [["id": "report", "name": "Monthly report", "enabled": true, "shape": ["start:schedule", "prompt"]]] },
                    Channels.tasksList: { _ in [["id": "day", "title": "Daily wrap", "kind": "recurring", "status": "active", "lastResult": "All 40 passed."]] },
                    Channels.providersList: { _ in self.providers },
                    Channels.modelsList: { _ in self.models },
                    Channels.sessionCreate: { _ in ["id": "chat1", "title": "", "messages": []] },
                    Channels.sessionGet: { _ in ["id": "chat1", "messages": []] },
                    Channels.chatSend: { _ in .null },
                ]
                made = c
                return c
            },
            deviceName: { "iPhone" }, deriveKey: { _, _ in Data(repeating: 7, count: 32) }, summariesDebounce: 0.01)
        s.changeSigner = SoftwareChangeSigner()
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        let c = try XCTUnwrap(made)
        c.online()
        await settle()
        let m = AutomationMapModel(store: s)
        await m.load()
        m.follow()
        return (m, c)
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 40_000_000)
    }

    private func say(_ c: SigningConnection, _ event: [String: JSONValue]) {
        c.emit(Events.agentEvent, .object(event.merging(["sessionId": "chat1"]) { a, _ in a }))
    }

    private func draft(_ c: SigningConnection, _ call: String) {
        say(c, ["type": "tool_result", "result": ["toolCallId": .string(call), "output": "Drafted.", "automation": [
            "kind": "change", "at": 1, "workflowId": "report", "name": "Monthly report", "updatedAt": 5, "patch": ["name": "Report"]]]])
    }

    private func sent(_ c: SigningConnection) -> [String] { c.callsTo(Channels.chatSend).compactMap { $0.first?.str("text") } }

    func testAChatMadeAutomationShowsItsAnswerAndThePhoneNeverKeepsIt() async throws {
        let (m, _) = try await makeMap()
        XCTAssertEqual(m.results, ["day": "All 40 passed."])
        XCTAssertFalse(m.computerIsOlder)
        XCTAssertTrue(m.items.contains { $0.id == "day" })
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(ListedAutomation.list(workflows: [], tasks: [["id": "day", "title": "Daily wrap", "lastResult": "All 40 passed."]])), as: UTF8.self).contains("passed"))
    }

    func testNothingTaggedSaysItComesFromTheMap() async throws {
        let (m, c) = try await makeMap()
        await m.ask("What runs tonight?")
        XCTAssertEqual(sent(c), ["On my automations map:\n\nWhat runs tonight?"])
    }

    func testAnUndoIsToldToTheAgentOnce() async throws {
        let (m, c) = try await makeMap()
        await m.ask("Run it at 10")
        draft(c, "c1")
        await settle()
        XCTAssertNotNil(m.proposal)
        await m.dismiss()
        XCTAssertNil(m.proposal)
        m.close()
        await m.ask("Rename it")
        await m.ask("Thanks")
        let took = sent(c).map { $0.hasPrefix("I took back your last change, so leave it out.\n") }
        XCTAssertEqual(took, [false, true, false])
    }

    func testAnUndoIsStillToldWhenTheNextMessageDidNotGo() async throws {
        let (m, c) = try await makeMap()
        await m.ask("Run it at 10")
        draft(c, "c1")
        await settle()
        await m.dismiss()
        m.close()
        c.replies[Channels.chatSend] = { _ in throw RelayError("The connection was lost.") }
        await m.ask("Rename it")
        c.replies[Channels.chatSend] = { _ in .null }
        await m.ask("Rename it")
        XCTAssertTrue(try XCTUnwrap(sent(c).last).hasPrefix("I took back your last change"))
    }

    func testWordsThatArriveAfterUndoOrStopStayInTheChat() async throws {
        let (m, c) = try await makeMap()
        await m.ask("Run it at 10")
        say(c, ["type": "text", "delta": "Here is a change."])
        draft(c, "c1")
        await settle()
        await m.dismiss()
        say(c, ["type": "text", "delta": " Press Keep."])
        say(c, ["type": "done"])
        await settle()
        XCTAssertEqual(m.bubble?.text, "", "the old words do not come back, and nothing claims there was no answer")
        XCTAssertEqual(m.bubble?.busy, false)

        m.close()
        await m.ask("Try again")
        say(c, ["type": "text", "delta": "Looking"])
        await settle()
        XCTAssertEqual(m.bubble?.text, "Looking", "the next answer shows")
        m.stop()
        say(c, ["type": "text", "delta": " at it"])
        say(c, ["type": "done"])
        await settle()
        XCTAssertEqual(m.bubble?.text, "Stopped.")
        XCTAssertEqual(c.callsTo(Channels.chatAbort), [["chat1"]])
    }

    func testAnAnswerWithNoWordsAndNoDraftSaysSo() async throws {
        let (m, c) = try await makeMap()
        await m.ask("Run it at 10")
        say(c, ["type": "done"])
        await settle()
        XCTAssertEqual(m.bubble?.text, "No answer came back. The chat shows what happened.")
    }

    func testAnAgentAppLeavesDraftingToAnotherModel() async throws {
        providers = [["id": "p", "kind": "claude-code", "label": "Claude Code", "enabled": true], ["id": "q", "kind": "openai", "label": "Other", "enabled": true]]
        models = [["id": "big", "name": "Big"]]
        let (m, c) = try await makeMap()
        await m.ask("Run it at 10")
        XCTAssertEqual(c.callsTo(Channels.chatSend).first?.first?.str("providerId"), "q")

        providers = [["id": "p", "kind": "claude-code", "label": "Claude Code", "enabled": true]]
        let (alone, d) = try await makeMap()
        await alone.ask("Run it at 10")
        XCTAssertTrue(d.callsTo(Channels.chatSend).isEmpty)
        XCTAssertEqual(alone.bubble?.text, "Claude Code cannot change automations from here yet. Add another model on the computer.")
    }

    func testTurningOnePausedByItselfBackOnIsOneSignedChange() async throws {
        let (m, c) = try await makeMap()
        c.replies[Channels.workflowsList] = { _ in [["id": "report", "name": "Monthly report", "enabled": false, "why": ["paused"], "shape": ["start:schedule", "prompt"]]] }
        c.replies[Channels.automationsFlow] = { _ in ["workflow": ["id": "report", "name": "Monthly report", "enabled": false, "steps": [], "triggers": [], "autoPaused": ["at": 1, "failures": 3, "since": 1]], "runs": []] }
        c.replies[Channels.workflowUpdate] = { _ in ["id": "report"] }
        await m.load()
        await m.open(m.items[0].key)
        XCTAssertEqual(m.problems.count, 1)
        XCTAssertTrue(c.callsTo(Channels.workflowUpdate).isEmpty, "only a press turns it on")
        await m.turnBackOn()
        XCTAssertEqual(c.callsTo(Channels.workflowUpdate).map { Array($0.prefix(2)) }, [["report", ["enabled": true]]])
        XCTAssertEqual(m.notice, .turnedOn)
    }
}
