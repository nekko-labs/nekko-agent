import XCTest

/// #5535: identical capture steps on base and head, using only existing DEBUG fixtures.
/// The UI's selectors distinguish legacy controls from their replacements, so the
/// custom evidence runner does not need a revision-specific environment variable.
@MainActor
final class TranscriptPolishEvidenceTests: XCTestCase {
    private let prompt = "Read the release notes and check which changes need a migration. Compare the setup steps with the last release and tell me what to update before Friday."
    private let suggestion = "Run the snapshot tests on iPad too, and update the reference images if the banner changed them, then tell me which ones moved and why"

    override func setUp() async throws { continueAfterFailure = false }

    func testCompletedWorkDisclosure() {
        let app = launch(["-uiTestTurnDetails", "-turnDetailsToolOnly"])
        let transcript = app.scrollViews["chat.transcript"]
        let status = transcript.buttons["chat.steps"]
        let details = transcript.descendants(matching: .any)["turn.details.measured"]
        let tool = transcript.buttons.matching(NSPredicate(format: "label CONTAINS %@", "swift test")).firstMatch
        waitFor(status, "hittable == true")
        XCTAssertTrue(details.waitForExistence(timeout: 10))
        XCTAssertTrue(details.label.contains("500 out"), "Measured details stay visible when work is folded")

        let legacy = status.label == "Show steps"
        let folded = legacy ? "label == 'Show steps'" : "value == 'Collapsed'"
        let expanded = legacy ? "label == 'Hide steps'" : "value == 'Expanded'"
        waitFor(status, folded)
        if !legacy {
            XCTAssertEqual(status.label, "Completed 1 task · 50s")
            XCTAssertFalse(details.label.hasPrefix("Done."), "Only the status row announces completion")
            XCTAssertGreaterThanOrEqual(status.frame.height, 44 - 0.001)
        }
        XCTAssertFalse(tool.exists)
        capture(app, "completed-work-folded")

        // On head, tap the text side of the row, not just the chevron.
        if legacy { status.tap() }
        else { status.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5)).tap() }
        waitFor(status, expanded)
        XCTAssertTrue(tool.waitForExistence(timeout: 5))
        capture(app, "completed-work-expanded")

        if legacy { status.tap() }
        else { status.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap() }
        waitFor(status, folded)
        XCTAssertTrue(tool.waitForNonExistence(timeout: 5))
        hold(0.8)
    }

    func testRunningProgress() {
        let app = launch(["-uiTestReplyVoices", "-uiTestRunning"])
        let transcript = app.scrollViews.firstMatch
        let status = transcript.buttons["chat.steps"]
        let note = "I'll read the test and the page it waits on first."
        waitFor(status, "hittable == true")
        XCTAssertTrue(transcript.staticTexts["Running the login test five times to be sure it holds."].exists)
        if status.label == "Show steps" {
            XCTAssertTrue(transcript.staticTexts[note].exists)
        } else {
            XCTAssertEqual(status.label, note)
            XCTAssertEqual(status.value as? String, "Collapsed")
            XCTAssertFalse(transcript.progressIndicators.firstMatch.exists)
        }
        // The legacy spinner is accessibility-hidden. Compare these pixels and the video.
        capture(app, "running-progress-folded")
    }

    func testLongSentPrompt() {
        let app = launch(["-uiTestStarAsk", "-starAskPrompts", "0"])
        let transcript = app.scrollViews["chat.transcript"]
        let field = app.textViews["chat.message"]
        let send = app.buttons["Send"]

        // Clear the preloaded draft by sending it to the fixture, then send the same
        // plain, photo-free long prompt on both revisions. No provider call is made.
        waitFor(send, "hittable == true")
        send.tap()
        XCTAssertTrue(transcript.staticTexts["Reply 2: done, nothing else needs you."].waitForExistence(timeout: 15))
        XCTAssertTrue(send.waitForNonExistence(timeout: 5))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText(prompt)
        XCTAssertEqual(field.value as? String, prompt)
        hideKeyboardIfNeeded(app)
        waitFor(send, "hittable == true")
        send.tap()
        let reply = transcript.staticTexts["Reply 3: done, nothing else needs you."]
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        let bubble = transcript.staticTexts.matching(NSPredicate(format: "label == %@", "You: " + prompt)).firstMatch
        XCTAssertTrue(bubble.waitForExistence(timeout: 5))
        hold(0.4) // Let follow-to-bottom settle before checking what's in frame.
        XCTAssertTrue(transcript.frame.contains(bubble.frame), "The whole long prompt is in frame")
        capture(app, "long-prompt-sent")
    }

    func testSuggestedFollowUpAcceptance() {
        let app = launchPhotoFixture(["-uiTestSuggestion"])
        let transcript = app.scrollViews["chat.transcript"]
        let field = app.textViews["chat.message"]
        let send = app.buttons["Send"]
        waitFor(send, "hittable == true")
        send.tap()
        let reply = transcript.staticTexts["A mountain and a sun."]
        XCTAssertTrue(reply.waitForExistence(timeout: 15))

        let use = app.buttons.matching(NSPredicate(format: "identifier IN %@",
                                                    ["composer.useSuggestion", "chat.useSuggestion"])).firstMatch
        waitFor(use, "hittable == true")
        XCTAssertFalse(send.exists, "The suggestion has not filled the draft yet")
        if use.identifier == "chat.useSuggestion" {
            XCTAssertTrue(transcript.buttons["chat.useSuggestion"].exists)
            let suggestedText = transcript.staticTexts["chat.suggestionText"]
            XCTAssertEqual(suggestedText.label, suggestion)
            XCTAssertGreaterThanOrEqual(use.frame.minY, reply.frame.maxY)
        }
        capture(app, "suggested-follow-up-offered")

        use.tap()
        waitFor(field, "value == %@", suggestion)
        XCTAssertTrue(use.waitForNonExistence(timeout: 5))
        XCTAssertTrue(send.waitForExistence(timeout: 5), "Use fills an editable draft, not a sent turn")
        XCTAssertFalse(transcript.staticTexts.matching(NSPredicate(format: "label == %@", "You: " + suggestion)).firstMatch.exists)
        hideKeyboardIfNeeded(app)
        capture(app, "suggested-follow-up-accepted")
    }

    func testModeChipSimpleAndExpert() {
        for expert in [false, true] {
            let app = launchPhotoFixture(["-photoOnly", "-uiTestSavedModes"], expert: expert)
            let mode = app.buttons["chat.mode"]
            waitFor(mode, "value == %@", "Phil's, worktree, no restrictions, high")
            XCTAssertTrue(mode.isHittable)
            XCTAssertFalse(app.keyboards.firstMatch.exists, "The compact keyboard layout hides icons on both revisions")
            // The accessibility value keeps the option names even when the icons
            // are visually hidden. Compare Simple vs Expert at rest in the shots.
            capture(app, expert ? "mode-chip-expert" : "mode-chip-simple")
            app.terminate()
        }
    }

    private func launch(_ fixture: [String], expert: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = fixture + ["-uiTestReset", "-onboarded", "YES", "-splash", "NO", "-appLock", "NO",
                                         "-theme", "computer", "-workingSteps", "fold", "-reduceMotion", "system",
                                         "-expertMode", expert ? "YES" : "NO", "-simpleChoices", "{}",
                                         "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    private func launchPhotoFixture(_ extra: [String], expert: Bool = false) -> XCUIApplication {
        // The photo route wins before Turn Details. The latter flag also trips
        // NativeFixtureRoute.isolated, which the photo flag alone does not do on base.
        launch(["-uiTestPhotoPreviews", "-uiTestTurnDetails"] + extra, expert: expert)
    }

    private func hideKeyboardIfNeeded(_ app: XCUIApplication) {
        let keyboard = app.keyboards.firstMatch
        if keyboard.exists {
            let hide = app.buttons["composer.hideKeyboard"]
            waitFor(hide, "hittable == true")
            hide.tap()
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        }
    }

    private func waitFor(_ element: XCUIElement, _ format: String, _ arguments: CVarArg...,
                         file: StaticString = #filePath, line: UInt = #line) {
        let predicate = NSPredicate(format: "exists == true AND (" + format + ")", argumentArray: arguments)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 15), .completed,
                       "Waiting for \(format) on \(element)", file: file, line: line)
    }

    private func capture(_ app: XCUIApplication, _ name: String) {
        hold(0.8) // Leave each state on screen long enough to cut a short clip.
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func hold(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }
}
