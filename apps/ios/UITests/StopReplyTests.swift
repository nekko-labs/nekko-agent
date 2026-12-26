import XCTest

/// Stop while a reply is being written: the reply ends, what it wrote stays, and the chat offers to carry on.
/// The real chat over an in-memory computer.
@MainActor
final class StopReplyTests: XCTestCase {
    func testStopEndsTheReplyAndOffersToContinue() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-refreshStream", "-refreshOnline", "-uiTestReset", "YES", "-onboarded", "YES", "-splash", "NO", "-appLock", "NO",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let stop = app.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 30), "a reply being written can be stopped")
        let words = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Streaming line 1:")).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 15), "the reply is being written")
        stop.tap()
        XCTAssertTrue(app.descendants(matching: .any)["stoppedReply"].firstMatch.waitForExistence(timeout: 15), "the chat says it stopped")
        XCTAssertFalse(stop.exists, "nothing is running any more")
        XCTAssertTrue(words.exists, "what it wrote stays")
        let resume = app.buttons["stoppedReply.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5), "the reply can be continued")
        XCTAssertEqual(resume.label, "Continue")
        XCTAssertTrue(app.buttons["stoppedReply.edit"].exists, "the message can be edited and sent again")
    }
}
