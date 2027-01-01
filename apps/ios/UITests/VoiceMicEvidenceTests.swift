import XCTest

/// #5176: the chat's empty message box shows the one mic (tap dictates, double tap talks). Runs unchanged
/// on the base revision for the before shots, where the same place holds the voice-conversation button.
@MainActor
final class VoiceMicEvidenceTests: XCTestCase {
    func testVoiceMicEvidence() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-theme", "nekko-plum", "-splash", "NO",
                               "-uiTestChatRefresh", "-appLock", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
        attach(app, "voice-mic-empty")
        if app.buttons["composer.mic"].exists {
            XCTAssertEqual(app.buttons["composer.mic"].label, "Dictate")
            XCTAssertFalse(app.buttons["composer.voiceConversation"].exists, "one mic in the chat's box")
        }
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
