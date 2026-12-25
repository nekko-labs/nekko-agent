import XCTest

/// The glass side panel (#4273) over the seeded chat list: it opens from the
/// menu button and the left edge, reaches its destinations, and closes by a tap
/// beside it. The connect sheet opens from Connectors.
@MainActor
final class SidePanelTests: XCTestCase {
    private func launch(theme: String, _ extra: String...) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-AppleLanguages", "(en)", "-uiTestChatSearch"] + extra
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
        for id in ["chats.menu.search", "panel.new", "panel.chats", "panel.automations", "panel.library", "panel.code", "panel.more",
                   "chats.menu.account", "chats.menu.settings"] {
            XCTAssertTrue(app.buttons[id].exists, "\(id) in the panel")
        }
        XCTAssertTrue(app.buttons.matching(identifier: "panel.recent").firstMatch.exists, "recent chats")
        attach(app, "side-panel-dark-open")

        // Extras is remembered: open it only if a run before left it closed.
        if !app.buttons["panel.connectors"].exists { app.buttons["panel.more"].tap() }
        XCTAssertTrue(app.buttons["panel.connectors"].waitForExistence(timeout: 3), "Extras opens in place")
        XCTAssertTrue(app.buttons["panel.computers"].exists, "Computers under Extras")
        // Automations has its own row, right after Agents and before Library.
        let rows = ["panel.chats", "panel.automations", "panel.library", "panel.code"].map { app.buttons[$0].firstMatch.frame.minY }
        XCTAssertEqual(rows, rows.sorted(), "Agents, Automations, Library, Code")
        // Code holds Git, Logs and Files, and is remembered like Extras.
        app.openPanelCode()
        for id in ["chats.menu.pullRequests", "computer.logs", "computer.files"] { XCTAssertTrue(app.buttons[id].exists, "\(id) under Code") }
        XCTAssertEqual(app.buttons.matching(identifier: "panel.automations").count, 1, "Automations is not also under Code")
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

    /// Swiping a chat right: a short swipe opens the panel and leaves the chat alone, a long one pins it instead.
    func testSwipeRightOpensThePanelThenPins() {
        // Chats on this iPhone pin with no computer behind them.
        let app = launch(theme: "dark", "-uiTestPhoneChats")
        let row = app.descendants(matching: .any).matching(identifier: "chats.row")
            .matching(NSPredicate(format: "label CONTAINS 'Phone chat 3'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the chat list")
        sleep(1)
        XCTAssertFalse(row.label.contains("Pinned"))
        func swipe(_ points: CGFloat) {
            let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: points, dy: 0)), withVelocity: 200, thenHoldForDuration: 0.6)
        }
        swipe(90)
        XCTAssertTrue(app.buttons["panel.chats"].waitForExistence(timeout: 5), "the first stage opens the panel")
        sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(waitGone(app.buttons["panel.chats"], 5))
        XCTAssertFalse(row.label.contains("Pinned"), "the first stage pins nothing")

        swipe(200)
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline, !row.label.contains("Pinned") { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        XCTAssertTrue(row.label.contains("Pinned"), "the second stage pins the chat")
        XCTAssertFalse(app.buttons["panel.chats"].exists, "and leaves the panel closed")
        attach(app, "chat-swipe-pinned")

        // The rows' other gestures still work: a swipe left shows Archive, a vertical drag scrolls.
        let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -100, dy: 0)), withVelocity: 200, thenHoldForDuration: 0.1)
        XCTAssertTrue(app.buttons["Archive"].waitForExistence(timeout: 3), "a swipe left still archives")
        app.navigationBars.firstMatch.tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show 14 more'")).firstMatch.tap()
        sleep(1)
        let y = row.frame.minY
        let hold = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        hold.press(forDuration: 0.05, thenDragTo: hold.withOffset(CGVector(dx: 0, dy: -200)))
        XCTAssertTrue(!row.exists || row.frame.minY < y, "the list scrolls from a chat")

        // A vertical drag left the panel alone.
        XCTAssertFalse(app.buttons["panel.chats"].exists)
    }

    /// Beside the chats (here, the space below a folded group) the panel follows the finger.
    func testSwipeRightBesideTheChatsOpensThePanel() {
        let app = launch(theme: "light")
        XCTAssertTrue(app.buttons["chats.menu"].firstMatch.waitForExistence(timeout: 15))
        sleep(1)
        let space = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6))
        space.press(forDuration: 0.05, thenDragTo: space.withOffset(CGVector(dx: 240, dy: 0)))
        XCTAssertTrue(app.buttons["panel.chats"].waitForExistence(timeout: 5), "it opens the panel")
        sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(waitGone(app.buttons["panel.chats"], 5), "and settles open, so a tap beside closes it")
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
    /// The side panel's Extras opens in place and is remembered: open it when a row under it is wanted.
    func openPanelMore() {
        if !buttons["panel.computers"].waitForExistence(timeout: 2) { buttons["panel.more"].firstMatch.tap() }
        _ = buttons["panel.computers"].waitForExistence(timeout: 3)
    }

    /// The side panel's Code (Git, Logs, Files), opened when a row under it is wanted.
    func openPanelCode() {
        if !buttons["computer.logs"].waitForExistence(timeout: 2) { buttons["panel.code"].firstMatch.tap() }
        _ = buttons["computer.logs"].waitForExistence(timeout: 3)
    }
}
