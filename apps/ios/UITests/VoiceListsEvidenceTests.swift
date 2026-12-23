import XCTest

/// Settings → Dictation → Words and Voice commands, and a command saved by saying it in a chat.
@MainActor
final class VoiceListsEvidenceTests: XCTestCase {
    private func launch(_ args: [String], dark: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboarded", "YES", "-splash", "NO", "-appLock", "NO", "-voiceSheetSeen", "YES",
                               "-theme", dark ? "dark" : "light", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + args
        app.launch()
        return app
    }

    func testSettingsOpensWordsAndCommands() {
        let app = launch(["-uiTestPermissionsSettings"])
        let words = app.descendants(matching: .any)["settings.voiceWords"].firstMatch
        for _ in 0..<14 where !(words.exists && words.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(words.isHittable)
        attach(app, "voice-settings")
    }

    func testANewCommandIsSaidAndConfirmed() {
        for dark in [false, true] {
            let app = launch(["-uiTestChatRefresh", "-uiTestLiveDictation", "-uiTestVoiceSay", "Nekko, add a new command called stand-up that says summarize what changed today"], dark: dark)
            XCTAssertTrue(app.buttons["composer.mic"].waitForExistence(timeout: 15))
            app.buttons["composer.mic"].tap()
            XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
            app.buttons["composer.stopDictation"].tap()
            XCTAssertTrue(app.buttons["Confirm"].waitForExistence(timeout: 5))
            attach(app, "voice-command-confirm-\(dark ? "dark" : "light")")
            app.buttons["Confirm"].tap()
            XCTAssertTrue(app.buttons["Confirm"].waitForNonExistence(timeout: 5))
            attach(app, "voice-command-saved-\(dark ? "dark" : "light")")
        }
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
