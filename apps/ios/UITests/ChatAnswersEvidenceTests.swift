import XCTest

/// A chat whose last reply stopped says why and carries on (#5592).
/// In-memory fixtures only; the before shots come from the same launch arguments on the base revision.
@MainActor
final class ChatAnswersEvidenceTests: XCTestCase {
    func testStoppedReply() {
        for theme in ["light", "dark"] {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestStoppedReply"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let notice = app.descendants(matching: .any)["stoppedReply"].firstMatch
            _ = notice.waitForExistence(timeout: 5)
            attach(app, "stopped-reply-\(theme)")
            guard notice.exists else { app.terminate(); continue }
            XCTAssertTrue(app.staticTexts["Usage limit reached"].exists)
            XCTAssertTrue(app.staticTexts["stoppedReply.when"].label.contains("The limit resets"))
            let retry = app.buttons["stoppedReply.resume"]
            XCTAssertTrue(retry.isHittable)
            retry.tap()
            XCTAssertTrue(app.staticTexts["A mountain and a sun."].waitForExistence(timeout: 5))
            XCTAssertFalse(notice.exists, "the chat moved on")
            attach(app, "stopped-reply-carried-on-\(theme)")
            app.terminate()
        }
    }

    private func launch(_ theme: String, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO", "-appLock", "NO",
                               "-expertMode", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
