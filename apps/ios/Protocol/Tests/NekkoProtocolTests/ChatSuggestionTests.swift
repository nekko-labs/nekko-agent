import XCTest
@testable import NekkoProtocol

final class ChatSuggestionTests: XCTestCase {
    func testTheReplyBecomesASuggestionPinnedToTheMessage() {
        let raw: JSONValue = ["next": "Run the tests", "options": ["Run the tests", "", "Open a PR"]]
        let s = ChatSuggestion.from(raw, messageId: "m2")
        XCTAssertEqual(s, ChatSuggestion(next: "Run the tests", options: ["Run the tests", "Open a PR"], messageId: "m2"))
    }

    func testNothingToOfferIsNoSuggestion() {
        XCTAssertNil(ChatSuggestion.from(nil, messageId: "m2"))
        XCTAssertNil(ChatSuggestion.from(.null, messageId: "m2"))
        XCTAssertNil(ChatSuggestion.from(["next": .null, "options": ["a"]], messageId: "m2"))
        XCTAssertNil(ChatSuggestion.from(["next": "  \n", "options": []], messageId: "m2"))
        XCTAssertNil(ChatSuggestion.from("just text", messageId: "m2"))
    }

    func testItIsCurrentOnlyWhileIdleOnTheSameMessage() {
        let s = ChatSuggestion(next: "Go on", messageId: "m2")
        XCTAssertTrue(s.isCurrent(running: false, anchor: "m2"))
        XCTAssertFalse(s.isCurrent(running: true, anchor: "m2"), "a new turn drops it")
        XCTAssertFalse(s.isCurrent(running: false, anchor: "m3"), "a newer last message drops it")
        XCTAssertFalse(s.isCurrent(running: false, anchor: nil), "the person's own message is last")
    }
}
