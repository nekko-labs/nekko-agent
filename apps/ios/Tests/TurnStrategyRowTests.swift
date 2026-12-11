import XCTest
import NekkoProtocol
@testable import NekkoNative

@MainActor
final class TurnStrategyRowTests: XCTestCase {
    func testStrategyPlacementWithAndWithoutFoldableSteps() async throws {
        let messages = [
            try XCTUnwrap(ChatMessage.from(["id": "old", "role": "user", "content": "Older chat"])),
            try XCTUnwrap(ChatMessage.from(["id": "u1", "role": "user", "content": "Check it",
                                          "turnStrategy": ["tools": "code", "orchestration": "direct"]])),
            try XCTUnwrap(ChatMessage.from(["id": "a", "role": "assistant", "content": "Okay", "reasoning": "Checking"])),
            try XCTUnwrap(ChatMessage.from(["id": "u2", "role": "user", "content": "Then plan",
                                          "turnStrategy": ["tools": "code", "orchestration": "direct"]])),
        ]
        let strategies = TurnStrategy.sections(messages, shownIds: ["u1": "live-u1"])
        let rows = TranscriptRow.of(Transcript.fromMessages(messages).map { $0.id == "u1" ? $0.withId("live-u1") : $0 })
        let expert = TranscriptRow.detailed(rows, footers: [:], strategies: strategies)
        let collapsed = TranscriptRow.folded(rows, open: [], strategies: strategies)
        let expanded = TranscriptRow.folded(rows, open: ["live-u1"], strategies: strategies)

        // The second prompt has no foldable steps, so its approach stays under it in every mode.
        XCTAssertEqual(expert.map(\.id), ["old", "live-u1", "turn-strategy-live-u1", "a", "u2", "turn-strategy-u2"])
        XCTAssertEqual(collapsed.map(\.id), ["old", "live-u1", "steps-live-u1", "a", "u2", "turn-strategy-u2"])
        XCTAssertEqual(expanded.map(\.id), ["old", "live-u1", "steps-live-u1", "turn-strategy-live-u1", "a", "u2", "turn-strategy-u2"])
    }
}
