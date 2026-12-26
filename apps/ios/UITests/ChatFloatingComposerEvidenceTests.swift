import XCTest

/// A chat's foot: the transcript runs behind the message box and fades into it, with no clip line, keyboard down
/// and up, and scrolled up from the end (the chip above the box). The same steps run on the base for the before shots.
@MainActor
final class ChatFloatingComposerEvidenceTests: XCTestCase {
    override func setUp() async throws { continueAfterFailure = false }

    func testFloatingComposer() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestTurnDetails", "-turnDetailsLong", "-uiTestReset", "-onboarded", "YES", "-splash", "NO", "-appLock", "NO",
                               "-theme", "computer", "-workingSteps", "fold", "-expertMode", "YES", "-simpleChoices", "{}",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let transcript = app.scrollViews["chat.transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 60))
        capture(app, "foot-down-end")
        for _ in 0..<2 { transcript.swipeDown() }
        capture(app, "foot-down-scrolled")
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture(app, "foot-up-scrolled")
        // Drag the transcript down: the keyboard goes with the finger.
        transcript.swipeUp()
        capture(app, "foot-up-after-swipe")
    }

    private func capture(_ app: XCUIApplication, _ name: String) {
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
