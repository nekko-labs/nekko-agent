import XCTest

/// Real New chat and model picker against a disposable, synthetic computer. No provider calls.
@MainActor
final class FirstModelLimitTests: XCTestCase {
    func testFirstPickAndSameProviderSwitch() {
        let baseline = ProcessInfo.processInfo.environment["NEKKO_LIMIT_BASELINE"] == "1"
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestFirstModelLimit", "-uiTestReset", "YES", "-onboarded", "YES",
                               "-splash", "NO", "-appLock", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_GB"]
        app.launch()
        let model = app.buttons["newChat.model"]
        XCTAssertTrue(model.waitForExistence(timeout: 10))
        XCTAssertEqual(model.label, "Choose a model")
        XCTAssertFalse(app.staticTexts["30-day limit"].exists)
        attach(app, "no-model")

        pick("GPT-6.2 Astra", model: model, app: app)
        assertLimit(baseline ? "30-day" : "5-hour", percent: baseline ? "91%" : "35%", in: app)
        attach(app, "first-astra-pick")

        pick("GPT-6.2 Sol", model: model, app: app)
        assertLimit(baseline ? "30-day" : "1-day", percent: baseline ? "91%" : "42%", in: app)
        attach(app, "switch-to-sol")
    }

    private func pick(_ name: String, model: XCUIElement, app: XCUIApplication) {
        model.tap()
        // Wait for the picker's own limits read, then the composer must make a separate one.
        XCTAssertTrue(app.staticTexts["30-day limit"].waitForExistence(timeout: 5))
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        // New chat keeps the picker open to adjust effort after choosing a model.
        app.buttons["Done"].tap()
        let selected = NSPredicate(format: "label BEGINSWITH %@", name)
        expectation(for: selected, evaluatedWith: model)
        waitForExpectations(timeout: 5)
    }

    private func assertLimit(_ name: String, percent: String, in app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["\(name) limit"].waitForExistence(timeout: 5))
        let words = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "\(percent) · resets")).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "Expected \(name) with \(percent) used")
        if name != "30-day" { XCTAssertFalse(app.staticTexts["30-day limit"].exists) }
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
