import XCTest

/// What a chat is watching, above its message box and in the chat list, and cancelling it.
/// The first shot of each test also runs on the code before this change (`-only before`).
@MainActor
final class WatchersTests: XCTestCase {
    private func launch(_ flags: [String] = [], theme: String = "dark") -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestWatchers", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", theme] + flags
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func gone(_ e: XCUIElement, _ why: String) {
        let done = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        XCTAssertEqual(XCTWaiter.wait(for: [done], timeout: 10), .completed, why)
    }

    /// Before and after: the same chat, the same three watchers.
    func testTheChatAtRest() {
        for theme in ["dark", "light"] {
            let app = launch(theme: theme)
            XCTAssertTrue(app.staticTexts["Merge it when it's green and check the deploy"].waitForExistence(timeout: 15))
            _ = app.buttons["chat.watchers"].waitForExistence(timeout: 3)
            shot(app, "watchers-chat-\(theme)")
        }
    }

    func testOpenOneAndCancelIt() {
        let app = launch()
        let fold = app.buttons["chat.watchers"]
        XCTAssertTrue(fold.waitForExistence(timeout: 15))
        XCTAssertTrue(fold.label.contains("Watching 3 things"), fold.label)
        XCTAssertGreaterThanOrEqual(fold.frame.height, 44)
        fold.tap()
        let rows = app.buttons.matching(identifier: "chat.watcher")
        XCTAssertTrue(rows.element(boundBy: 2).waitForExistence(timeout: 5))
        shot(app, "watchers-open-dark")
        rows.element(boundBy: 0).tap()
        let cancel = app.buttons["watcher.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["example/project#555"].exists)
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertTrue(cancel.isHittable, "Cancel fits in the sheet without scrolling")
        shot(app, "watchers-pr-dark")
        cancel.tap()
        gone(cancel, "the sheet closes once the watcher is gone")
        XCTAssertTrue(fold.waitForExistence(timeout: 5))
        XCTAssertTrue(fold.label.contains("Watching 2 things"), fold.label)
        // Claude Code's own: asked to stop, and gone only when it says so.
        rows.element(boundBy: 1).tap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Claude Code’s background watcher"].exists)
        Thread.sleep(forTimeInterval: 0.8)
        shot(app, "watchers-background-dark")
        cancel.tap()
        XCTAssertTrue(app.buttons["Cancelling…"].waitForExistence(timeout: 3))
        gone(cancel, "the sheet closes once Claude Code has stopped it")
        let last = app.buttons["chat.watcher"]
        XCTAssertTrue(last.waitForExistence(timeout: 5))
        XCTAssertTrue(last.label.contains("Watching Timer"), last.label)
    }

    func testAFailureSaysItIsStillWatching() {
        let app = launch(["-watchersOne", "-watchersFail"], theme: "light")
        let line = app.buttons["chat.watcher"]
        XCTAssertTrue(line.waitForExistence(timeout: 15))
        XCTAssertTrue(line.label.contains("Watching PR #555"), line.label)
        line.tap()
        let cancel = app.buttons["watcher.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        let failed = app.staticTexts["watcher.failed"]
        XCTAssertTrue(failed.waitForExistence(timeout: 5))
        XCTAssertTrue(failed.label.contains("The computer did not answer. It is still watching."), failed.label)
        XCTAssertEqual(cancel.label, "Try again")
        Thread.sleep(forTimeInterval: 0.6)
        shot(app, "watchers-failed-light")
    }

    /// The watching chat's row, in the list's Watching group (folded at first).
    private func chat(_ app: XCUIApplication) -> XCUIElement {
        let group = app.buttons["chats.group.status:watching"]
        XCTAssertTrue(group.waitForExistence(timeout: 15))
        if group.value as? String == "Collapsed" { group.tap() }
        return app.descendants(matching: .any).matching(identifier: "chats.row").matching(NSPredicate(format: "label CONTAINS %@", "Ship the release")).firstMatch
    }

    /// Before and after: touch and hold a watching chat in the list.
    func testTheListMenu() {
        let app = launch(["-watchersList"])
        let row = chat(app)
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Pin"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        shot(app, "watchers-menu-dark")
    }

    func testCancelFromTheList() {
        let app = launch(["-watchersList"])
        let row = chat(app)
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.press(forDuration: 1.2)
        let menu = app.buttons["Cancel watchers…"]
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Mark as done"].exists, "Claude Code can still wake it")
        menu.tap()
        let cancels = app.buttons.matching(identifier: "watchers.cancel")
        XCTAssertTrue(cancels.element(boundBy: 2).waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.6)
        shot(app, "watchers-picker-dark")
        cancels.element(boundBy: 2).tap()
        gone(cancels.element(boundBy: 2), "Claude Code's is gone")
        app.buttons["Done"].tap()
        // Only Nekko's own are left, so it can be marked done, which cancels both.
        let done = app.buttons["Mark as done"]
        for _ in 0..<5 where !done.exists {
            Thread.sleep(forTimeInterval: 1)
            row.press(forDuration: 1.2)
            if done.waitForExistence(timeout: 2) { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        }
        XCTAssertTrue(done.exists)
        shot(app, "watchers-menu-done-dark")
        done.tap()
        gone(app.buttons["chats.group.status:watching"], "nothing can wake it any more")
        XCTAssertEqual(app.buttons["chats.group.status:done"].label, "Done, 2", "the chat stays in the list, under Done")
        shot(app, "watchers-done-dark")
    }
}
