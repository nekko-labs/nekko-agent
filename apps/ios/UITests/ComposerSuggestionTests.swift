import XCTest

/// #5535: the next-message suggestion belongs to the reply. Use fills the editable draft, never sends.
@MainActor
final class ComposerSuggestionTests: XCTestCase {
    private let suggestion = "Run the snapshot tests on iPad too, and update the reference images if the banner changed them, then tell me which ones moved and why"
    private let reply = "A mountain and a sun."

    func testSuggestionBelowReplyOnlyFillsDraft() {
        checkUse(extra: [])
    }

    func testSuggestionBelowReplyOnlyFillsDraftAtLargeText() {
        checkUse(extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
    }

    func testDraftHidesSuggestionWithoutReplacingDraft() {
        let app = launchWithSuggestion()
        let use = app.buttons["chat.useSuggestion"]
        XCTAssertTrue(use.waitForExistence(timeout: 15))
        let field = app.textViews["chat.message"]
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("My draft")
        XCTAssertFalse(use.exists)
        XCTAssertEqual(field.value as? String, "My draft")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "My draft".count))
        XCTAssertTrue(use.waitForExistence(timeout: 5), "an unsent edit does not dismiss a fresh suggestion")
    }

    func testDismissSuggestionLeavesDraftEmpty() {
        let app = launchWithSuggestion()
        let dismiss = app.buttons["chat.dismissSuggestion"]
        XCTAssertTrue(dismiss.waitForExistence(timeout: 15))
        XCTAssertGreaterThanOrEqual(dismiss.frame.height, 44 - 0.001)
        dismiss.tap()
        let use = app.buttons["chat.useSuggestion"]
        let field = app.textViews["chat.message"]
        XCTAssertFalse(use.exists)
        XCTAssertEqual(field.value as? String ?? "", "")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("a" + XCUIKeyboardKey.delete.rawValue)
        XCTAssertFalse(use.waitForExistence(timeout: 2), "clearing the field does not bring back a dismissed suggestion")
    }

    /// Retains the evidence entry point and attachment names for both revisions.
    func testSuggestionEvidence() {
        let app = launchWithSuggestion(extra: ["-theme", "nekko-plum"])
        let oldUse = app.buttons["composer.useSuggestion"]
        let newUse = app.buttons["chat.useSuggestion"]
        let rest = app.buttons.matching(NSPredicate(format: "identifier IN %@", ["composer.useSuggestion", "chat.useSuggestion"])).firstMatch
        XCTAssertTrue(rest.waitForExistence(timeout: 15))
        attach(app, "suggestion-rest")
        let field = app.textViews["chat.message"]
        if oldUse.exists {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
                .withOffset(CGVector(dx: 0, dy: field.frame.height * 1.5)).tap()
        } else {
            field.tap()
        }
        _ = app.keyboards.firstMatch.waitForExistence(timeout: 3)
        attach(app, "suggestion-after-tap")
        let use = oldUse.exists ? oldUse : newUse
        if use.isHittable { use.tap() }
        else if app.buttons["composer.hideKeyboard"].isHittable {
            app.buttons["composer.hideKeyboard"].tap()
            use.tap()
        }
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 5))
        attach(app, "suggestion-after-use")
    }

    private func checkUse(extra: [String]) {
        let app = launchWithSuggestion(extra: extra)
        let transcript = app.scrollViews["chat.transcript"]
        let text = transcript.staticTexts["chat.suggestionText"]
        let use = transcript.buttons["chat.useSuggestion"]
        XCTAssertTrue(use.waitForExistence(timeout: 15), "Use belongs to the transcript")
        XCTAssertTrue(text.exists)
        XCTAssertEqual(text.label, suggestion)
        XCTAssertGreaterThanOrEqual(use.frame.minY, transcript.staticTexts[reply].frame.maxY)
        XCTAssertGreaterThanOrEqual(use.frame.height, 44 - 0.001)
        XCTAssertFalse(app.buttons["composer.useSuggestion"].exists)
        let field = app.textViews["chat.message"]
        XCTAssertEqual(field.value as? String ?? "", "", "the suggestion is not a draft yet")
        let send = app.buttons["Send"]
        XCTAssertFalse(send.isEnabled, "Offering a suggestion should not enable Send")
        use.tap()
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: send)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed, "Use makes the draft ready to send")
        XCTAssertEqual(field.value as? String, suggestion)
        XCTAssertFalse(use.exists, "the accepted suggestion no longer shows")
        XCTAssertFalse(transcript.staticTexts.matching(NSPredicate(format: "label == %@", "You: " + suggestion)).firstMatch.exists, "the suggestion was not sent")
    }

    /// The photo fixture's chat after one sent turn, which is when the phone asks for a suggestion.
    private func launchWithSuggestion(extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-uiTestPhotoPreviews", "-uiTestSuggestion",
                               "-appLock", "NO", "-splash", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 30))
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts[reply].waitForExistence(timeout: 15))
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
