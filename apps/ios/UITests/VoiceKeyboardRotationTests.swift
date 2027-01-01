import XCTest

/// #6077: the phone mic starts on its first tap with the keyboard closed, and rotating the phone changes
/// the layout only: listening and the words captured so far carry on. The microphone is the DEBUG fixture
/// (`-uiTestLiveDictation`), which says "Plan a" at once and "Plan a weekend trip" after four seconds.
@MainActor
final class VoiceKeyboardRotationTests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    override func tearDown() {
        XCUIDevice.shared.orientation = .portrait
        super.tearDown()
    }

    // MARK: First tap with the keyboard closed

    func testNewChatMicStartsOnFirstTapWithKeyboardClosed() {
        let app = launch("-uiTestNewChat", anchored: true)
        defer { app.terminate() }
        let field = openNewChatWithKeyboardClosed(app)
        let mic = app.buttons["composer.voiceConversation"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        mic.tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "Listening does not need the keyboard")
        XCTAssertTrue(waitForPreview("Plan a", draft: field, in: app))
    }

    func testPhoneChatMicStartsOnFirstTapWithKeyboardClosed() {
        let app = launch("-uiTestPhoneComposer")
        defer { app.terminate() }
        let field = app.textViews["phoneChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let mic = app.buttons["composer.voiceConversation"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        mic.tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
        XCTAssertTrue(waitForPreview("Plan a", draft: field, in: app))
    }

    func testPairedChatMicStartsOnFirstTapWithKeyboardClosed() {
        let app = launch("-uiTestChatRefresh")
        defer { app.terminate() }
        let draft = app.textViews["chat.message"]
        XCTAssertTrue(draft.waitForExistence(timeout: 15))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.buttons["composer.mic"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
        XCTAssertTrue(waitForPreview("Plan a", draft: draft, in: app))
    }

    /// The keyboard opened and closed again before the mic is tapped: the box is the same one, and the mic still listens.
    func testPairedChatMicStartsAfterTheKeyboardWasOpenedAndClosed() {
        let app = launch("-uiTestChatRefresh")
        defer { app.terminate() }
        let draft = app.textViews["chat.message"]
        XCTAssertTrue(draft.waitForExistence(timeout: 15))
        draft.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.buttons.matching(identifier: "composer.hideKeyboard").firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
        app.buttons["composer.mic"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
    }

    func testPhoneChatMicStartsAfterTheKeyboardWasOpenedAndClosed() {
        let app = launch("-uiTestPhoneComposer")
        defer { app.terminate() }
        let field = app.textViews["phoneChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.buttons.matching(identifier: "composer.hideKeyboard").firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8))
        app.buttons["composer.voiceConversation"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
    }

    // MARK: Rotation

    func testNewChatListeningSurvivesRotation() {
        let app = launch("-uiTestNewChat", anchored: true)
        defer { app.terminate() }
        let field = openNewChatWithKeyboardClosed(app)
        let mic = app.buttons["composer.voiceConversation"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        mic.tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
        XCTAssertTrue(waitForPreview("Plan a", draft: field, in: app))
        rotateAndCheckListening(app, field: field)
    }

    func testPhoneChatListeningSurvivesRotation() {
        let app = launch("-uiTestPhoneComposer")
        defer { app.terminate() }
        let field = app.textViews["phoneChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        app.buttons["composer.voiceConversation"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
        XCTAssertTrue(waitForPreview("Plan a", draft: field, in: app))
        rotateAndCheckListening(app, field: field)
    }

    func testPairedChatListeningSurvivesRotation() {
        let app = launch("-uiTestChatRefresh")
        defer { app.terminate() }
        let draft = app.textViews["chat.message"]
        XCTAssertTrue(draft.waitForExistence(timeout: 15))
        app.buttons["composer.mic"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
        XCTAssertTrue(waitForPreview("Plan a", draft: draft, in: app))
        rotateAndCheckListening(app, field: draft)
    }

    /// The real app shell: a chat opened from the Agents list, which a large iPhone turned sideways moves into panes.
    func testChatOpenedFromAgentsListeningSurvivesRotation() {
        let app = launch("-uiTestNewChat", anchored: true)
        defer { app.terminate() }
        let done = app.buttons["chats.group.status:done"]
        XCTAssertTrue(done.waitForExistence(timeout: 15))
        done.tap()
        let row = app.cells.element(boundBy: 5)
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let draft = app.textViews["chat.message"]
        XCTAssertTrue(draft.waitForExistence(timeout: 20))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.buttons["composer.mic"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "One tap listens")
        XCTAssertTrue(waitForPreview("Plan a", draft: draft, in: app))
        rotateAndCheckListening(app, field: draft)
    }

    private func rotateAndCheckListening(_ app: XCUIApplication, field: XCUIElement) {
        let stop = app.buttons["composer.stopDictation"]
        for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
            XCUIDevice.shared.orientation = orientation
            Thread.sleep(forTimeInterval: 1.5)
            XCTAssertTrue(stop.exists, "Still listening after rotating to \(orientation.rawValue)")
        }
        // The capture also goes on to its end: the longer phrase arrives, and Stop commits it.
        XCTAssertTrue(waitForPreview("Plan a weekend trip", draft: field, in: app), "Words keep arriving after rotation")
        stop.tap()
        let committed = NSPredicate(format: "value == %@", "Plan a weekend trip")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: committed, object: field)], timeout: 8), .completed,
                       "The words captured before and after rotating land in the draft")
    }

    /// A Talk conversation (scripted, silent) goes on through a turn of the phone: the same bar, no "Stopped".
    func testTalkCarriesOnThroughRotation() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-theme", "dark",
                               "-AppleLanguages", "(en)", "-expertMode", "NO", "-skipYoloWarning", "NO",
                               "-uiTestVoiceConversation", "-uiTestReduceMotion", "-uiTestTalkSlow", "YES"]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["Your turn"].waitForExistence(timeout: 15))
        for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
            XCUIDevice.shared.orientation = orientation
            Thread.sleep(forTimeInterval: 2)
            XCTAssertTrue(app.buttons["talk.end"].exists, "Talk is still open after rotating to \(orientation.rawValue)")
            XCTAssertFalse(app.staticTexts["Stopped"].exists, "Rotating is not a stop")
        }
        XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 40), "The conversation goes on to the reply")
        app.buttons["talk.end"].tap()
        XCTAssertTrue(app.textViews["phoneChat.prompt"].waitForExistence(timeout: 5))
    }

    // MARK: Helpers

    /// New chat opens from the Agents bar with the keyboard up; "Hide keyboard" closes it and leaves the open composer.
    private func openNewChatWithKeyboardClosed(_ app: XCUIApplication) -> XCUIElement {
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        bar.tap()
        let field = app.textViews["newChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        let hide = app.buttons.matching(identifier: "composer.hideKeyboard").firstMatch
        XCTAssertTrue(hide.waitForExistence(timeout: 5), "Hide keyboard is on the keyboard bar")
        hide.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 8), "The keyboard is closed")
        return field
    }

    private func launch(_ fixture: String, anchored: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [fixture, "-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES",
                               "-theme", "nekko-plum", "-splash", "NO", "-appLock", "NO", "-firstPromptIntroSeen", "YES",
                               "-uiTestLiveDictation", "-voiceSheetSeen", "YES", "-dictationHold", "NO",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + (anchored ? ["-uiTestDraftSelection"] : [])
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        return app
    }

    private func waitForPreview(_ words: String, draft: XCUIElement, in app: XCUIApplication) -> Bool {
        let preview = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
        let visible = NSPredicate { _, _ in preview.exists || (draft.value as? String) == words }
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: visible, object: nil)], timeout: 8) == .completed
    }
}
