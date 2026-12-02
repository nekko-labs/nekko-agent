import XCTest

final class SyncedChatsEvidenceUITests: XCTestCase {
    @MainActor
    func testSyncedChatsGroupLabels() {
        continueAfterFailure = false
        let baseline = ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] == "1"
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-uiTestChatStatus"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Review the rollout checklist"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Draft the accessibility notes"].exists)
        XCTAssertTrue(app.staticTexts["Check the export copy"].exists)
        for label in ["Release planning", "Research notes"] {
            XCTAssertEqual(app.staticTexts[label].exists, !baseline, label)
        }
        XCTAssertFalse(app.staticTexts["g_fixture3"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "synced-chats"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
