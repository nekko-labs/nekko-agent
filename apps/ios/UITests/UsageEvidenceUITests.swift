import XCTest

/// Evidence for Usage and limits (#5854): the real screen over a synthetic in-memory computer
/// (`UsageEvidenceFixture`, debug builds only). The populated test also runs on the base revision, where the
/// spending, savings and limit rows do not exist yet.
@MainActor
final class UsageEvidenceUITests: XCTestCase {
    func testPopulatedUsageEvidence() {
        let app = launch()
        XCTAssertTrue(app.staticTexts["Studio Mac"].waitForExistence(timeout: 10))
        attach(app, "iphone-usage-populated")
        app.swipeUp()
        attach(app, "iphone-usage-populated-scrolled")
    }

    // The limit rows are new: run these on the source revision only.
    func testMonthlyLimit80Evidence() {
        let app = launch(["-uiTestUsageLimit80"])
        XCTAssertTrue(app.staticTexts["Monthly spending reached the 80% threshold."].waitForExistence(timeout: 10))
        attach(app, "iphone-usage-limit-80")
    }

    func testMonthlyLimit100Evidence() {
        let app = launch(["-uiTestUsageLimit100"])
        XCTAssertTrue(app.staticTexts["Monthly spending reached the 100% threshold."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Other computers"].exists)
        attach(app, "iphone-usage-limit-100")
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestUsageEvidence"] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
