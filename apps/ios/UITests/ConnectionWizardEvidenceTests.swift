import XCTest

@MainActor
final class ConnectionWizardEvidenceTests: XCTestCase {
    // Runs unchanged on the base and wizard revisions for matched evidence.
    func testWelcomeAndCloudTransition() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-theme", "nekko", "-uiTestReset", "YES"]
        app.launch()
        let cloud = app.buttons["welcome.cloud"]
        XCTAssertTrue(cloud.waitForExistence(timeout: 10))
        shot(app, "welcome")
        if app.buttons["welcome.direct"].exists {
            // Give the recording a chance to see the idle glances before the tap.
            RunLoop.current.run(until: Date().addingTimeInterval(7))
            cloud.tap()
            XCTAssertTrue(app.buttons["welcome.cloud.continue"].waitForExistence(timeout: 5))
            shot(app, "cloud-step")
        }
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
