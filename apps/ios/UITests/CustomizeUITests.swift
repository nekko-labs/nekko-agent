import XCTest

/// Customize over an in-memory computer (`CustomizeFixture`): the page's order, a tone that reaches the
/// computer or goes back, the theme strip's mode switch, and working steps that open and fold.
@MainActor
final class CustomizeUITests: XCTestCase {
    private func launch(_ extra: [String] = [], theme: String = "x-plum-dark", language: String = "en") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestCustomize", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", theme,
                               "-workingSteps", "smart", "-reduceMotion", "system", "-phoneCloudBeta", "YES",
                               "-AppleLanguages", "(\(language))"] + extra
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["customize.tone"].waitForExistence(timeout: 20))
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name; shot.lifetime = .keepAlways
        add(shot)
    }

    private func tone(_ app: XCUIApplication, _ name: String) -> XCUIElement { app.buttons["customize.tone.\(name)"] }

    private func waitSelected(_ e: XCUIElement, _ what: String) {
        let done = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: e)
        XCTAssertEqual(XCTWaiter.wait(for: [done], timeout: 6), .completed, what)
    }

    private func reveal(_ app: XCUIApplication, _ e: XCUIElement) {
        for _ in 0..<8 where !(e.exists && e.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(e.isHittable, e.identifier)
    }

    func testToneGoesToTheComputer() {
        let app = launch()
        waitSelected(tone(app, "Friendly"), "the computer's own tone shows first")
        XCTAssertTrue(app.staticTexts["customize.tone.scope"].label.contains("MacBook Pro"))
        attach(app, "customize-top")
        tone(app, "Friendly").swipeLeft()
        waitSelected(tone(app, "Professional"), "one swipe, one tone")
        attach(app, "customize-tone-professional")
        for name in ["Concise", "Explanatory"] {
            tone(app, name).tap()
            waitSelected(tone(app, name), name)
            sleep(1)
            attach(app, "customize-tone-\(name.lowercased())")
        }
        XCTAssertFalse(app.staticTexts["customize.tone.error"].exists)
    }

    func testARefusedToneGoesBack() {
        let app = launch(["-customizeRefuses"])
        waitSelected(tone(app, "Friendly"), "saved")
        tone(app, "Professional").tap()
        let error = app.staticTexts["customize.tone.error"]
        XCTAssertTrue(error.waitForExistence(timeout: 6))
        XCTAssertTrue(error.isHittable, "the reason is on screen without scrolling")
        waitSelected(tone(app, "Friendly"), "back to the saved tone")
        attach(app, "customize-tone-refused")
    }

    func testAnOlderComputerIsNotSaidToListen() {
        let app = launch(["-customizeOld"])
        XCTAssertTrue(app.staticTexts["customize.tone.scope"].label.contains("needs an update"))
        attach(app, "customize-tone-older")
    }

    func testThemeStripAndMode() {
        let app = launch()
        XCTAssertTrue(app.switches["Dark mode"].exists, "Nekko has both modes")
        app.buttons["customize.theme.nebula"].tap()
        waitSelected(app.buttons["customize.theme.nebula"], "Nebula")
        XCTAssertTrue(app.switches["Dark mode"].waitForNonExistence(timeout: 3), "Nebula is dark only")
        attach(app, "customize-theme-nebula")
        app.buttons["customize.theme.nekko"].tap()
        XCTAssertTrue(app.switches["Dark mode"].waitForExistence(timeout: 3))
        app.switches["Dark mode"].tap()
        sleep(1)
        attach(app, "customize-light")
        app.buttons["customize.allThemes"].tap()
        XCTAssertTrue(app.buttons["Match my computer"].waitForExistence(timeout: 4))
    }

    func testWorkingSteps() {
        let app = launch()
        let picker = app.segmentedControls["customize.workingSteps"]
        reveal(app, app.buttons["customize.workingSteps.play"])
        sleep(6)
        attach(app, "customize-steps-smart")
        for (i, name) in [(1, "show"), (2, "fold"), (0, "smart")] {
            if !picker.isHittable { app.swipeDown(velocity: .slow) }
            picker.buttons.element(boundBy: i).tap()
            XCTAssertTrue(picker.buttons.element(boundBy: i).isSelected)
            sleep(1)
            attach(app, "customize-steps-\(name)")
        }
    }

    func testGerman() {
        let app = launch(language: "de")
        sleep(1)
        attach(app, "customize-de")
        reveal(app, app.buttons["customize.workingSteps.play"])
        attach(app, "customize-de-steps")
    }

    func testLargestText() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        sleep(1)
        attach(app, "customize-large")
    }

    func testLargestAccessibilityText() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        sleep(1)
        attach(app, "customize-largest")
        app.swipeUp(velocity: .slow)
        attach(app, "customize-largest-tone")
        // The tab names stay whole: one line each, and the row scrolls to the last one.
        let tabs = ["Experience", "Connectors", "Skills"].map { app.buttons["customize.\($0)"] }
        for tab in tabs { XCTAssertLessThan(tab.frame.height, 90, "\(tab.label) is on one line") }
        // By its frame: asking an off-screen button whether it is hittable fails the test.
        let row = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 0, dy: tabs[0].frame.midY))
        for _ in 0..<5 where tabs[2].frame.maxX > app.frame.maxX {
            row.withOffset(CGVector(dx: 340, dy: 0)).press(forDuration: 0.05, thenDragTo: row.withOffset(CGVector(dx: 60, dy: 0)))
        }
        XCTAssertLessThanOrEqual(tabs[2].frame.maxX, app.frame.maxX, "Skills can be scrolled to")
        attach(app, "customize-largest-tabs-scrolled")
        tabs[2].tap()
        waitSelected(tabs[2], "Skills opens")
    }
}
