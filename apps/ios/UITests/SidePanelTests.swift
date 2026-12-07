import XCTest

/// The glass side panel (#4273) over the seeded chat list: it opens from the
/// menu button and the left edge, reaches its destinations, and closes by a tap
/// beside it. The connect sheet opens from Connectors.
@MainActor
final class SidePanelTests: XCTestCase {
    private func launch(theme: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-AppleLanguages", "(en)", "-uiTestChatSearch"]
        app.launch()
        return app
    }

    private func openPanel(_ app: XCUIApplication) {
        let menu = app.buttons["chats.menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 15), "the chat list")
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !(menu.isHittable && app.frame.contains(CGPoint(x: menu.frame.midX, y: menu.frame.midY))) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["panel.chats"].waitForExistence(timeout: 5), "the panel opens")
    }

    func testPanelReachesEveryDestination() {
        let app = launch(theme: "dark")
        openPanel(app)
        sleep(1)
        for id in ["chats.menu.search", "panel.new", "panel.chats", "panel.library", "panel.code", "panel.more",
                   "chats.menu.account", "chats.menu.settings"] {
            XCTAssertTrue(app.buttons[id].exists, "\(id) in the panel")
        }
        XCTAssertTrue(app.buttons.matching(identifier: "panel.recent").firstMatch.exists, "recent chats")
        attach(app, "side-panel-dark-open")

        // More is remembered: open it only if a run before left it closed.
        if !app.buttons["panel.connectors"].exists { app.buttons["panel.more"].tap() }
        XCTAssertTrue(app.buttons["panel.connectors"].waitForExistence(timeout: 3), "More opens in place")
        XCTAssertTrue(app.buttons["panel.computers"].exists, "Computers under More")
        // Code holds Git, Automations, Logs and Files, and is remembered like More.
        app.openPanelCode()
        for id in ["chats.menu.pullRequests", "panel.automations", "computer.logs", "computer.files"] { XCTAssertTrue(app.buttons[id].exists, "\(id) under Code") }
        sleep(1)
        attach(app, "side-panel-dark-more")

        app.buttons["chats.menu.account"].tap()
        XCTAssertTrue(app.buttons["Usage and limits"].waitForExistence(timeout: 3), "the account's destinations")
        XCTAssertTrue(app.buttons["Profile"].exists)
        attach(app, "side-panel-dark-account")

        // Git opens Pull requests and closes the panel.
        app.buttons["chats.menu.pullRequests"].tap()
        XCTAssertTrue(app.navigationBars["Pull requests"].waitForExistence(timeout: 5), "Git opens Pull requests")
        XCTAssertFalse(app.buttons["panel.chats"].exists, "the panel closed")

        // Back to the list; Connectors, then the connect sheet.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        openPanel(app)
        app.buttons["panel.connectors"].tap()
        let github = app.buttons["connectors.connect.github"]
        XCTAssertTrue(github.waitForExistence(timeout: 5), "Connectors")
        attach(app, "side-panel-connectors")
        github.tap()
        XCTAssertTrue(app.buttons["connect.save"].waitForExistence(timeout: 5), "the connect sheet")
        XCTAssertTrue(app.staticTexts["Pull requests"].exists, "what it lets Nekko do")
        XCTAssertFalse(app.buttons["connect.save"].isEnabled, "Connect waits for a token")
        sleep(1)
        attach(app, "side-panel-connect-github")
        app.buttons["Cancel"].firstMatch.tap()
    }

    func testEdgeSwipeAndTapBesideClose() {
        let app = launch(theme: "light")
        XCTAssertTrue(app.buttons["chats.menu"].firstMatch.waitForExistence(timeout: 15))
        sleep(1)
        // The edge swipe adds nothing VoiceOver can land on (an edge view once did).
        auditAccessibility(app, "side-panel-chats")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(app.buttons["panel.chats"].waitForExistence(timeout: 5), "a swipe from the left edge opens it")
        XCTAssertTrue(app.buttons["chats.menu.search"].exists, "the swipe offers the list's search too")
        sleep(1)
        attach(app, "side-panel-light-open")
        auditAccessibility(app, "side-panel-open")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(waitGone(app.buttons["panel.chats"], 5), "a tap beside it closes it")

        openPanel(app)
        app.buttons["chats.menu.search"].tap()
        XCTAssertTrue(app.textFields["chats.search"].waitForExistence(timeout: 5), "Search opens the list's search")
    }

    private func waitGone(_ e: XCUIElement, _ t: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(t)
        while Date() < deadline { if !e.exists { return true }; RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        return !e.exists
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

extension XCUIApplication {
    /// The side panel's More opens in place and is remembered: open it when a row under it is wanted.
    func openPanelMore() {
        if !buttons["panel.computers"].waitForExistence(timeout: 2) { buttons["panel.more"].firstMatch.tap() }
        _ = buttons["panel.computers"].waitForExistence(timeout: 3)
    }

    /// The side panel's Code (Git, Automations, Logs, Files), opened when a row under it is wanted.
    func openPanelCode() {
        if !buttons["computer.logs"].waitForExistence(timeout: 2) { buttons["panel.code"].firstMatch.tap() }
        _ = buttons["computer.logs"].waitForExistence(timeout: 3)
    }
}
