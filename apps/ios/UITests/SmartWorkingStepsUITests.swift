import XCTest

@MainActor
final class SmartWorkingStepsUITests: XCTestCase {
    func testOpeningRequestControlsSmartWorkingSteps() {
        let app = XCUIApplication()
        let baseline = ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] == "1"
        for (arg, name, shouldFold) in [("-refreshSmartGeneral", "conversation-with-repo", true),
                                       ("-refreshSmartCoding", "coding-without-folder", false)] {
            app.launchArguments = ["-uiTestChatRefresh", arg, "-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                                   "-workingSteps", "smart", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            app.launch()
            XCTAssertTrue(app.staticTexts["Here is what I found."].waitForExistence(timeout: 15))
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            add(shot)
            if !baseline {
                let steps = app.buttons["chat.steps"].firstMatch
                XCTAssertEqual(steps.exists, shouldFold, name)
            }
            app.terminate()
        }
    }
}
