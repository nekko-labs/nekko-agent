import XCTest

/// The open composer keeps its controls each time it opens, and a swipe down on it puts the keyboard away.
@MainActor
final class ComposerControlsTests: XCTestCase {
    private func launch(_ fixture: [String]) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = fixture + ["-uiTestReset", "YES", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        return app
    }

    private func checkControls(_ app: XCUIApplication, _ step: String) {
        for id in ["newChat.start", "newChat.configurations", "newChat.model"] {
            let hittable = expectation(for: NSPredicate(format: "exists == true AND hittable == true"), evaluatedWith: app.buttons[id])
            XCTAssertEqual(XCTWaiter().wait(for: [hittable], timeout: 5), .completed, "\(step): \(id) is missing")
        }
        attach(app, step)
    }

    func testControlsShowEachTimeTheComposerOpens() {
        let app = launch(["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestManyChats", "8"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        bar.tap()
        checkControls(app, "open-first")
        for (i, wait) in [1.5, 0, 1.5].enumerated() {
            app.buttons["newChat.minimize"].tap()
            XCTAssertTrue(bar.waitForExistence(timeout: 5))
            Thread.sleep(forTimeInterval: wait)
            bar.tap()
            checkControls(app, "open-again-\(i)")
        }
        // Opened again while it is still closing.
        let arrow = app.buttons["newChat.minimize"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        arrow.tap()
        app.navigationBars.buttons["New chat"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        if bar.waitForExistence(timeout: 1) { bar.tap() }
        checkControls(app, "open-while-closing")
    }

    func testAShortSwipeDownPutsTheKeyboardAway() {
        let app = launch(["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestManyChats", "8"])
        XCTAssertTrue(app.buttons["agents.compose"].waitForExistence(timeout: 30))
        app.buttons["agents.compose"].tap()
        swipe(app, app.input("newChat.prompt"))
        checkControls(app, "new-chat-swiped")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard stays away when the composer springs back")
    }

    func testASwipeDownInAChatPutsTheKeyboardAway() {
        let app = launch(["-uiTestPhotoPreviews"])
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 30))
        field.tap()
        field.typeText("Tidy up")
        let draft = field.value as? String
        swipe(app, field)
        XCTAssertEqual(field.value as? String, draft)
        attach(app, "chat-swiped")
    }

    private func swipe(_ app: XCUIApplication, _ field: XCUIElement) {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1)
        let from = field.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 60)), withVelocity: 100, thenHoldForDuration: 0.3)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "a swipe down puts the keyboard away")
        Thread.sleep(forTimeInterval: 1)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
