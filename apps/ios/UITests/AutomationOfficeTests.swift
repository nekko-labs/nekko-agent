import XCTest

@MainActor
final class AutomationOfficeTests: XCTestCase {
    private let titles = ["Check my email", "Watch a price", "Review every pull request",
                          "Try the app like a new user", "Keep the site up"]

    func testOfficeNavigationAndRequests() {
        let app = launch(["-uiTestAutomationOffice", "-uiTestAutomationOfficeReset"])
        XCTAssertTrue(app.staticTexts["Welcome to Automations"].waitForExistence(timeout: 10))
        attach(app, "office-after-welcome")
        for index in 0..<5 { XCTAssertTrue(app.descendants(matching: .any)["automations.example.\(index)"].exists) }

        let room = app.descendants(matching: .any)["automations.room.0"]
        XCTAssertTrue(room.waitForExistence(timeout: 5))
        room.tap()
        XCTAssertTrue(app.staticTexts[titles[0]].waitForExistence(timeout: 5))
        let art = app.descendants(matching: .any)["automations.art"]
        XCTAssertTrue(art.exists)
        swipe(art, left: true)
        XCTAssertTrue(app.staticTexts[titles[1]].waitForExistence(timeout: 5))
        swipe(art, left: false)
        XCTAssertTrue(app.staticTexts[titles[0]].waitForExistence(timeout: 5))
        app.descendants(matching: .any)["automations.example.2"].tap()
        for text in ["Bugs", "Safety", "Design", "Wait for my OK"] { XCTAssertTrue(app.staticTexts[text].exists) }
        app.descendants(matching: .any)["automations.example.3"].tap()
        XCTAssertTrue(app.staticTexts["On a phone"].exists)
        XCTAssertTrue(app.staticTexts["On a laptop"].exists)
        app.descendants(matching: .any)["automations.example.4"].tap()
        XCTAssertTrue(app.staticTexts["If not healthy, retry up to 3 times"].exists)
        XCTAssertTrue(app.buttons["Not now"].isHittable, "the full example fits on the compact phone")
        attach(app, "office-after-example")
        app.buttons["Start with this one"].tap()
        let editor = app.textViews["automations.request"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Automation setup request"].isHittable)
        XCTAssertTrue((editor.value as? String ?? "").contains("When monitoring sends an alert"))
        editor.tap()
        editor.typeText(" Edited")
        XCTAssertTrue((editor.value as? String ?? "").contains("Edited"))
        let copy = app.buttons["automations.copy"]
        XCTAssertTrue(copy.isEnabled)
        copy.tap()
        XCTAssertEqual(copy.label, "Copied")
        attach(app, "office-after-request-edited")
        app.buttons["automations.close"].tap()
        app.buttons["Start with this one"].tap()
        XCTAssertFalse((app.textViews["automations.request"].value as? String ?? "").contains("Edited"))
        app.buttons["automations.close"].tap()
        app.buttons["Start with my own"].tap()
        XCTAssertTrue(app.textViews["automations.request"].waitForExistence(timeout: 5))
        XCTAssertTrue((app.textViews["automations.request"].value as? String ?? "").isEmpty)
        XCTAssertFalse(app.buttons["automations.copy"].isEnabled)
        app.buttons["automations.close"].tap()
        app.buttons["Not now"].tap()
        XCTAssertTrue(app.buttons["Show examples"].waitForExistence(timeout: 5))
        attach(app, "office-after-dismissed")
        app.terminate()
        app.launchArguments = launchArguments(["-uiTestAutomationOffice"])
        app.launch()
        XCTAssertTrue(app.buttons["Show examples"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Welcome to Automations"].exists)
        app.buttons["Show examples"].tap()
        XCTAssertTrue(app.staticTexts["Welcome to Automations"].waitForExistence(timeout: 5))
        app.buttons["Make my first one"].tap()
        XCTAssertTrue(app.textViews["automations.request"].waitForExistence(timeout: 5))
        XCTAssertTrue((app.textViews["automations.request"].value as? String ?? "").isEmpty)
        XCTAssertFalse(app.buttons["automations.copy"].isEnabled)
    }

    func testAutomationsOrAnErrorShowTheMapAndNoWelcome() {
        var app = launch(["-uiTestAutomationOffice", "-uiTestAutomationOfficePopulated", "-uiTestAutomationOfficePaused"])
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "map.row").matching(NSPredicate(format: "label BEGINSWITH 'Nightly tests'")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Automations are paused on Studio Mac. Run now still works."].exists)
        XCTAssertFalse(app.staticTexts["Welcome to Automations"].exists)
        XCTAssertFalse(app.buttons["Show examples"].exists)
        attach(app, "office-after-populated")
        app.terminate()
        app = launch(["-uiTestAutomationOffice", "-uiTestAutomationOfficeError"])
        XCTAssertTrue(app.staticTexts["Fixture could not load automations"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Show examples"].exists)
        XCTAssertFalse(app.staticTexts["Welcome to Automations"].exists)
        attach(app, "office-after-error")
        app.terminate()
        // Empty, but too old: what to do first is said instead of the welcome.
        app = launch(["-uiTestAutomationOffice", "-uiTestAutomationOfficeReset", "-uiTestAutomationWaitingOldComputer"])
        XCTAssertTrue(app.descendants(matching: .any)["map.older"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Welcome to Automations"].exists)
        XCTAssertFalse(app.buttons["Show examples"].exists)
        attach(app, "office-after-older")
    }

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = launchArguments(extra)
        app.launch()
        return app
    }

    private func launchArguments(_ extra: [String]) -> [String] {
        ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "computer", "-AppleLanguages", "(en)"] + extra
    }

    private func swipe(_ element: XCUIElement, left: Bool) {
        let start = element.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.8 : 0.2, dy: 0.5))
        let end = element.coordinate(withNormalizedOffset: CGVector(dx: left ? 0.2 : 0.8, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: end)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
