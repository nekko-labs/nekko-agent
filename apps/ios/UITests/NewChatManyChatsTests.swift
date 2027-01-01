import XCTest

/// New chat over three computers' long lists (#5956): the composer stays above the keyboard's bar as the message
/// grows under a photo, and the model picker marks the pick in Recent and keeps its account in view.
@MainActor
final class NewChatManyChatsTests: XCTestCase {
    private func launch(chats: String? = nil, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestManyChats", chats ?? ProcessInfo.processInfo.environment["NEKKO_MANY_CHATS"] ?? "1500", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    func testComposerStaysAboveTheKeyboardBar() {
        let app = launch()
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        bar.tap()
        let prompt = app.input("newChat.prompt")
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        let hide = app.buttons["composer.hideKeyboard"]
        XCTAssertTrue(hide.waitForExistence(timeout: 10))
        for part in ["The left side of the slider is cut off, ", "and picking a recent model does not mark it there, ",
                     "only under its provider. There is also a delay when typing here, ", "and the row under this box is hidden by the keyboard."] {
            prompt.typeText(part)
            check(app, hide)
        }
        // Closing the photo picker used to leave the bar out of the keyboard's room.
        app.buttons["newChat.add"].tap()
        let photos = app.buttons["newChat.photos"]
        XCTAssertTrue(photos.waitForExistence(timeout: 5))
        photos.tap()
        Thread.sleep(forTimeInterval: 3)
        app.swipeDown(velocity: .fast)
        Thread.sleep(forTimeInterval: 1)
        if app.buttons["Cancel"].exists { app.buttons["Cancel"].firstMatch.tap() }
        Thread.sleep(forTimeInterval: 1)
        if !hide.exists { prompt.tap() }
        XCTAssertTrue(hide.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
        attach(app, "new-chat-after-photos")
        check(app, hide)
    }

    func testScrollingNewChatNotesInBothDirectionsKeepsComposerOpen() {
        continueAfterFailure = false
        let app = launch(chats: "0", extra: ["-uiTestScrollableNewChatNotes"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        bar.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        let notes = app.scrollViews["newChat.notesScroll"]
        XCTAssertTrue(notes.waitForExistence(timeout: 5))
        let close = app.buttons["connectChecklist.close"]
        let last = app.buttons["connectChecklist.tasks"]
        XCTAssertTrue(close.isHittable)
        let top = close.frame.midY
        XCTAssertTrue(!last.isHittable || last.frame.maxY > notes.frame.maxY, "The checklist must overflow the viewport")

        notes.swipeUp(velocity: .fast)
        XCTAssertTrue(last.isHittable, "Scrolling forward reveals the last note")
        XCTAssertLessThanOrEqual(last.frame.maxY, notes.frame.maxY + 1)
        XCTAssertTrue(app.buttons["newChat.minimize"].isHittable)
        XCTAssertTrue(keyboard.exists)

        notes.swipeDown(velocity: .fast)
        XCTAssertTrue(close.isHittable, "Scrolling back reveals the first note")
        XCTAssertEqual(close.frame.midY, top, accuracy: 1)
        XCTAssertTrue(app.buttons["newChat.minimize"].isHittable, "A downward flick in the notes must not minimize New chat")
        XCTAssertTrue(keyboard.exists)
        XCTAssertFalse(bar.exists)
    }

    func testTallDraftKeepsUsageCreditWarningVisibleBeforeSend() {
        continueAfterFailure = false
        let app = launch(chats: "0", extra: ["-uiTestScrollableNewChatNotes", "-uiTestFableOnCredits"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        bar.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        let notes = app.scrollViews["newChat.notesScroll"]
        XCTAssertTrue(notes.waitForExistence(timeout: 5), "The tall draft must exercise the compact notes fallback")

        let send = app.buttons["newChat.start"]
        XCTAssertTrue(send.isHittable && send.isEnabled)
        attach(app, "tall-draft-usage-credit-warning")
        let warning = app.staticTexts["composer.planNotice"]
        XCTAssertTrue(warning.exists && warning.isHittable, "The billing notice must be visible without scrolling")
        XCTAssertEqual(warning.label, "On the Pro plan, Fable uses your usage credits for every message.")
        XCTAssertGreaterThanOrEqual(warning.frame.minY, send.frame.maxY - 1)
        XCTAssertLessThanOrEqual(warning.frame.maxY, keyboard.frame.minY)
    }

    /// The rows dissolve before the slim bar, and scrolled to the end the last one rests clear of the fade.
    func testRowsFadeBeforeTheSlimBar() {
        let app = launch(chats: "8", extra: ["-theme", "nekko-plum"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        let done = app.buttons["chats.group.status:done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        done.tap()
        let more = app.buttons["chats.showMore"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        Thread.sleep(forTimeInterval: 1)
        attach(app, "agents-bar-top")
        app.swipeUp(velocity: .slow)
        Thread.sleep(forTimeInterval: 1)
        attach(app, "agents-bar-scrolled")
        for _ in 0..<6 { app.swipeUp(velocity: .fast) }
        Thread.sleep(forTimeInterval: 1)
        attach(app, "agents-bar-end")
        // Show fewer ends the list.
        XCTAssertTrue(more.exists)
        XCTAssertLessThanOrEqual(more.frame.maxY, bar.frame.minY, "the end of the list is behind the bar")
        bar.tap()
        XCTAssertTrue(app.input("newChat.prompt").waitForExistence(timeout: 10))
        attach(app, "agents-bar-open")
    }

    private func check(_ app: XCUIApplication, _ hide: XCUIElement) {
        Thread.sleep(forTimeInterval: 0.6)
        let row = app.buttons["newChat.configurations"].frame
        XCTAssertLessThanOrEqual(row.maxY, hide.frame.minY + 2, "the row under the message box is behind the keyboard's bar")
    }

    func testPickedModelIsMarkedInRecentAndItsAccountIsInView() {
        let app = launch()
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        bar.tap()
        let model = app.buttons["newChat.model"]
        XCTAssertTrue(model.waitForExistence(timeout: 10))
        app.buttons["composer.hideKeyboard"].tap()
        model.tap()
        let slider = app.descendants(matching: .any)["modelPicker.accounts"].firstMatch
        XCTAssertTrue(slider.waitForExistence(timeout: 10))
        attach(app, "model-picker-opened")
        let recent = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Acme Works' AND label CONTAINS 'claude-opus-5-6'")).firstMatch
        XCTAssertTrue(recent.exists)
        recent.tap()
        Thread.sleep(forTimeInterval: 1)
        attach(app, "model-picker-recent-picked")
        XCTAssertTrue(recent.isSelected, "the pick is marked in Recent")
        let side = slider.buttons["Acme Works · Team"]
        XCTAssertTrue(side.isSelected)
        XCTAssertGreaterThanOrEqual(side.frame.minX, 16, "the picked account's side is cut off")
        XCTAssertLessThanOrEqual(side.frame.maxX, app.frame.maxX - 16)

        // Looking at a third account, then picking from Recent: the slider goes to the pick's account.
        slider.buttons["Northwind · Team"].tap()
        recent.tap()
        XCTAssertTrue(recent.isSelected)
        XCTAssertTrue(side.isSelected, "the slider follows a pick from Recent")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
