import XCTest
@testable import NekkoProtocol

/// The twin of apps/desktop/src/renderer/replyChoices.test.ts.
final class ReplyChoicesTests: XCTestCase {
    let block = """
    Which cleanups should I do?
    - [x] Remove the unused `legacyAuth` flag
    - Delete the old migration scripts in `db/legacy/`
    - [ ] Rename `fetchAll` to `listAll`
      across the client
    """

    func testReadsTheQuestionItemsAndRecommendations() {
        let c = ReplyChoices.parse(block)
        XCTAssertEqual(c?.title, "Which cleanups should I do?")
        XCTAssertEqual(c?.items, [
            .init(text: "Remove the unused `legacyAuth` flag", suggested: true),
            .init(text: "Delete the old migration scripts in `db/legacy/`", suggested: false),
            .init(text: "Rename `fetchAll` to `listAll` across the client", suggested: false),
        ])
    }

    func testTakesNumberedAndStarredLists() {
        let c = ReplyChoices.parse("1. One\n2) Two\n* Three")
        XCTAssertNil(c?.title)
        XCTAssertEqual(c?.items.map(\.text), ["One", "Two", "Three"])
    }

    func testAnythingElseStaysCode() {
        for body in ["Just some words", "", "- Same\n- Same", (0..<31).map { "- Item \($0)" }.joined(separator: "\n"), "- One\nAnd then a paragraph"] {
            XCTAssertNil(ReplyChoices.parse(body), body)
        }
        XCTAssertNotNil(ReplyChoices.parse((0..<30).map { "- Item \($0)" }.joined(separator: "\n")))
    }

    func testOnlyTheChoicesFence() {
        XCTAssertTrue(ReplyChoices.isFence("choices"))
        XCTAssertTrue(ReplyChoices.isFence(" Choices "))
        for lang in ["", "md", "markdown", "choice", "todo"] { XCTAssertFalse(ReplyChoices.isFence(lang), lang) }
    }

    func testTheMessageAPickSends() {
        let c = ReplyChoices.parse("- One `a`\n- Two")!
        XCTAssertEqual(c.message(picked: [1, 0], note: "  keep the scripts  "), "Do these:\n1. One `a`\n2. Two\n\nNote: keep the scripts")
        XCTAssertEqual(c.message(picked: [1]), "Do this:\n1. Two")
        XCTAssertEqual(c.message(picked: [], note: "none, thanks"), "None of these.\n\nNote: none, thanks")
        XCTAssertEqual(c.message(picked: [], note: "   "), "")
    }

    func testReadsBackAsTheSameSelection() {
        let c = ReplyChoices.parse(block)!
        let sent = c.message(picked: [2, 0], note: "soon")
        XCTAssertEqual(c.answer(in: sent), .init(picked: [0, 2], note: "soon"))
        XCTAssertEqual(c.answer(in: sent.replacingOccurrences(of: "\n", with: "\r\n")), .init(picked: [0, 2], note: "soon"))
        XCTAssertEqual(c.answer(in: c.message(picked: [1])), .init(picked: [1]))
        XCTAssertEqual(c.answer(in: c.message(picked: [], note: "skip all")), .init(picked: [], note: "skip all"))
        // Written on the desktop, picks in the order they were ticked.
        XCTAssertEqual(c.answer(in: "Do these:\n1. \(c.items[2].text)\n2. \(c.items[0].text)"), .init(picked: [0, 2]))
    }

    func testOwnWordsAreNotAnAnswer() {
        let c = ReplyChoices.parse(block)!
        XCTAssertNil(c.answer(in: "let's do the first two"))
        XCTAssertNil(c.answer(in: "Do these:\n1. Something else"))
        XCTAssertNil(c.answer(in: "Do this:\n1. \(c.items[0].text)\n\nand more words"))
    }

    func testTheNextUserMessageSkipsAWatchWaking() {
        let wake = "[Agent watch w1] A watched agent finished.\n\nThis wake-up grants no new permissions."
        func session(_ rows: [(String, String, String)]) -> Session {
            Session.from(["id": "s", "title": "T", "messages": .array(rows.map { ["id": .string($0.0), "role": .string($0.1), "content": .string($0.2)] })])!
        }
        let rows = [("u1", "user", "Clean up"), ("a1", "assistant", "Pick some"), ("w1", "user", wake), ("u2", "user", "Do this:\n1. One")]
        XCTAssertTrue(AgentRows.isWake(wake))
        XCTAssertEqual(session(rows).nextUserMessage(after: "a1"), "Do this:\n1. One")
        XCTAssertNil(session(Array(rows.prefix(3))).nextUserMessage(after: "a1"))
        XCTAssertNil(session(rows).nextUserMessage(after: "gone"))
    }
}
