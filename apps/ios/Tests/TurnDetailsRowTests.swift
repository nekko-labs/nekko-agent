import XCTest
import NekkoProtocol
@testable import NekkoNative

@MainActor
final class TurnDetailsRowTests: XCTestCase {
    private func reply(_ id: String, tools: [String] = [], stop: JSONValue = "complete", interrupted: Bool = false) throws -> ChatMessage {
        try XCTUnwrap(ChatMessage.from([
            "interrupted": .bool(interrupted),
            "id": .string(id), "role": "assistant", "content": .string(tools.isEmpty ? "Finished" : ""),
            "toolCalls": .array(tools.map { ["id": .string($0), "name": "read_file", "input": ["path": "file.swift"]] }),
            "turnStats": ["providerId": "p", "modelId": "m", "inputTokens": 100, "outputTokens": 50,
                          "wallMs": 5000, "calls": 1, "stop": stop],
        ]))
    }

    func testFooterStaysVisibleWhenSimpleFoldsAToolOnlyTurn() async throws {
        let messages = [try reply("a", tools: ["c1", "c2"])]
        let footers = TurnDetails.footers(messages)
        let rows = TranscriptRow.of(Transcript.fromMessages(messages), footers: footers)
        let folded = TranscriptRow.folded(rows, open: [], footers: footers)
        XCTAssertEqual(folded.map(\.id), ["steps-start", "turn-details-a"])
        guard case .details(let details, let showsStatus) = try XCTUnwrap(folded.last) else { return XCTFail("folding must keep the footer") }
        XCTAssertTrue(details.successful)
        XCTAssertFalse(showsStatus, "the footer must not repeat the folded status")
        XCTAssertEqual(try status(folded).state, .completed)
        XCTAssertEqual(try status(folded).wallMs, 5000)
        let open = TranscriptRow.folded(rows, open: ["start"], footers: footers)
        XCTAssertEqual(open.filter { $0.id == "turn-details-a" }.count, 1)
        XCTAssertEqual(TranscriptRow.detailed(rows, footers: footers).last?.id, "turn-details-a")
    }

    private func status(_ items: [FoldItem], turn: String = "start") throws -> StepFold {
        try XCTUnwrap(items.compactMap { item -> StepFold? in
            if case .summary(let id, let status) = item, id == turn { return status }
            return nil
        }.first, "Expected the folded status for " + turn)
    }

    func testFoldedSuccessRequiresAConfirmedEndingForThatTurn() async throws {
        let tool = try reply("tools", tools: ["call"])
        let final = try reply("final")
        let messages = [tool, final]
        let footers = TurnDetails.footers(messages)
        let rows = TranscriptRow.of(Transcript.fromMessages(messages), footers: footers)
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [], footers: footers)).state, .completed)
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [])).state, .settled, "settled legacy rows cannot prove success")
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [], live: LiveTurn(running: true), footers: footers)).state, .working)
        let question = try XCTUnwrap(AskRequest.from(["callId": "approval"]))
        let pending = LiveTurn(question: question)
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [], live: pending, footers: footers)).state, .waiting)
        let failed = Transcript.apply(LiveTurn(running: true), .error(sessionId: "s", message: "Provider failed"))
        let afterDone = Transcript.apply(failed, .done(sessionId: "s", messageId: nil))
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [], live: afterDone, footers: footers)).state, .stopped)

        for (stop, interrupted): (JSONValue, Bool) in [("loop", false), ("runaway", false), ("unknown", false), ("complete", true)] {
            let ended = [tool, try reply("final", stop: stop, interrupted: interrupted)]
            let endingFooters = TurnDetails.footers(ended)
            let endingRows = TranscriptRow.of(Transcript.fromMessages(ended), footers: endingFooters)
            let ending = try status(TranscriptRow.folded(endingRows, open: [], footers: endingFooters))
            XCTAssertEqual(ending.state, interrupted ? .stopped : .settled)
            XCTAssertEqual(ending.wallMs, 5000, "elapsed time is not evidence of success")
        }

        let newerWork = TranscriptRow.block(.tool(id: "later", name: "read", label: "Read", status: .waiting, output: nil, input: [:]))
        XCTAssertEqual(try status(TranscriptRow.folded(rows + [newerWork], open: [], footers: footers)).state, .settled,
                       "a preceding completion cannot prove newer waiting work completed")
        let stopped = Transcript.apply(LiveTurn(running: true), .error(sessionId: "s", message: "Stopped"))
        let withoutFinalProof = TurnDetails.footers([tool])
        XCTAssertEqual(try status(TranscriptRow.folded(rows, open: [], live: stopped, footers: withoutFinalProof)).state, .settled,
                       "an earlier tool-only ending does not upgrade a later unconfirmed reply")
    }

    func testPurposeGroupsCannotSwallowThePreviousTurnFooter() async throws {
        let messages = [try reply("a1", tools: ["c1", "c2"]), try reply("a2", tools: ["c3", "c4"])]
        let footers = TurnDetails.footers(messages)
        let rows = TranscriptRow.of(Transcript.fromMessages(messages), footers: footers)
        XCTAssertEqual(rows.count, 2, "same-purpose calls on opposite sides of a footer are separate groups")
        let items = TranscriptRow.detailed(rows, footers: footers)
        XCTAssertEqual(items.map(\.id), [rows[0].id, "turn-details-a1", rows[1].id, "turn-details-a2"])
    }

    func testCarriedAssistantIdRendersExactlyOneFooter() async throws {
        let message = try reply("saved-a")
        let shown = Transcript.fromMessages([message]).map { $0.withId("live-42-0") }
        let footers = TurnDetails.footers([message], shownIds: ["saved-a": "live-42-0"])
        let rows = TranscriptRow.of(shown, footers: footers)
        XCTAssertEqual(TranscriptRow.detailed(rows, footers: footers).map(\.id), ["live-42-0", "turn-details-saved-a"])
    }
}
