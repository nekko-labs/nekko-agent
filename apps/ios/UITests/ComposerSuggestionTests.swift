import XCTest

/// #5241: after a reply the empty box shows the computer's suggested next message under a
/// Suggested line with Use. A tap anywhere on the suggestion, below its first line too, opens
/// the keyboard with the box still empty; Use types it in without sending.
@MainActor
final class ComposerSuggestionTests: XCTestCase {
    private let suggestion = "Run the snapshot tests on iPad too, and update the reference images if the banner changed them, then tell me which ones moved and why"

    func testTapBelowTheFirstLineOpensTheKeyboard() {
        checkTapAndUse(extra: [])
    }

    func testTapBelowTheFirstLineOpensTheKeyboardAtLargeText() {
        checkTapAndUse(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
    }

    /// Screenshots only, so it runs unchanged on the base revision for the before shots.
    func testSuggestionEvidence() {
        let app = launchWithSuggestion(extra: ["-theme", "nekko-plum"])
        attach(app, "suggestion-rest")
        let field = app.textViews["chat.message"]
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: field.frame.height * 1.5)).tap()
        _ = app.keyboards.firstMatch.waitForExistence(timeout: 3)
        attach(app, "suggestion-after-tap")
        let use = app.buttons["composer.useSuggestion"]
        if use.exists { use.tap() }
        _ = app.buttons["Send"].waitForExistence(timeout: 3)
        attach(app, "suggestion-after-use")
    }

    private func checkTapAndUse(extra: [String]) {
        let app = launchWithSuggestion(extra: extra)
        let field = app.textViews["chat.message"]
        let use = app.buttons["composer.useSuggestion"]
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard starts down")
        XCTAssertGreaterThanOrEqual(use.frame.height, 44, "Use is a 44 pt target")

        // The text view is one line tall while empty: the middle of the suggestion's second line is under it.
        let below = field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
            .withOffset(CGVector(dx: 0, dy: field.frame.height * 1.5))
        below.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "a tap below the first line opens the keyboard")
        XCTAssertEqual(field.value as? String ?? "", "", "the box stays empty")
        XCTAssertTrue(use.exists, "Use stays until something is typed")

        use.tap()
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 5), "the suggestion is in the box, waiting for Send")
        XCTAssertEqual(field.value as? String, suggestion)
        XCTAssertFalse(use.exists, "the Suggested line goes once the box has text")
    }

    /// The photo fixture's chat after one sent turn, which is when the phone asks for a suggestion.
    private func launchWithSuggestion(extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-uiTestPhotoPreviews", "-uiTestSuggestion",
                               "-appLock", "NO", "-splash", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 30))
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["A mountain and a sun."].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["composer.useSuggestion"].waitForExistence(timeout: 15), "the suggestion shows after the reply")
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
