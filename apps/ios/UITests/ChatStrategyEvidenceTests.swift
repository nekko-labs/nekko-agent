import XCTest

@MainActor
final class ChatStrategyEvidenceTests: XCTestCase {
    func testStrategyAfterPrompts() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-refreshStrategy", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "computer", "-expertMode", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        let reply = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "The ledgers agree")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        let rows = app.descendants(matching: .any).matching(identifier: "turn-strategy").allElementsBoundByIndex
        // One collapsed line, as on the desktop (#4181): the sub-agent model rides in its label.
        let worker = rows.first { $0.label.contains("sub-agents: claude-sonnet-5-5") }
        XCTAssertNotNil(worker)
        XCTAssertFalse(app.descendants(matching: .any)["turn-strategy-details"].exists, "the details start folded away")
        let prompt = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Delegate the ledger review.")).firstMatch
        if let worker {
            XCTAssertLessThan(prompt.frame.maxY, worker.frame.minY)
            XCTAssertLessThan(worker.frame.maxY, reply.frame.minY)
            XCTAssertLessThan(worker.frame.height, 50, "one line, not the old block")
        }
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "chat-strategy"
        shot.lifetime = .keepAlways
        add(shot)
        // A tap opens what the turn recorded.
        worker?.tap()
        let details = app.descendants(matching: .any)["turn-strategy-details"]
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        let open = XCTAttachment(screenshot: app.screenshot())
        open.name = "chat-strategy-open"
        open.lifetime = .keepAlways
        add(open)
    }
}
