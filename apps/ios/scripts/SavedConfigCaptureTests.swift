import XCTest

final class SavedConfigCaptureTests: XCTestCase {
    private func launch(_ flags: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-uiTestNewChat"] + flags + ["-onboardingDone", "YES", "-onThisIPhone", "NO", "-theme", "light", "-splash", "NO", "-AppleLanguages", "(en)"]
        app.launch()
        return app
    }
    private func choose(_ app: XCUIApplication, _ kind: String) {
        XCTAssertTrue(app.buttons["newChat.add"].waitForExistence(timeout: 10))
        app.buttons["newChat.add"].tap()
        app.buttons["newChat.mode"].tap()
        XCTAssertTrue(app.buttons["newChat.kind.\(kind)"].waitForExistence(timeout: 5))
        app.buttons["newChat.kind.\(kind)"].tap()
    }
    private func capture(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    @MainActor func testVoiceSaved() {
        let app = launch(["-uiTestVoiceChat"])
        choose(app, "voice")
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15))
        app.swipeUp(); app.swipeUp()
        XCTAssertTrue(app.buttons["media.saved.calm-reader"].waitForExistence(timeout: 5))
        capture(app, "Voice-saved-management")
    }
    @MainActor func testPhotoSaved() {
        let app = launch(["-uiTestImageChat"])
        choose(app, "photo")
        XCTAssertTrue(app.buttons["media.done"].waitForExistence(timeout: 10))
        app.buttons["media.done"].tap()
        app.buttons["newChat.start"].tap()
        let chip = app.buttons["media.settings"]
        XCTAssertTrue(chip.waitForExistence(timeout: 15)); chip.tap()
        XCTAssertTrue(app.otherElements["media.sheet"].waitForExistence(timeout: 10))
        app.swipeUp(); app.swipeUp()
        XCTAssertTrue(app.buttons["media.saved.wide-flux"].waitForExistence(timeout: 5))
        capture(app, "Photo-saved-management")
    }
    @MainActor func testVideoSaved() {
        let app = launch(["-uiTestImageChat", "-imageVideoChat"])
        let chip = app.buttons["media.settings"]
        XCTAssertTrue(chip.waitForExistence(timeout: 15)); chip.tap()
        XCTAssertTrue(app.otherElements["media.sheet"].waitForExistence(timeout: 10))
        app.swipeUp(); app.swipeUp()
        XCTAssertTrue(app.buttons["media.saved.story-clip"].waitForExistence(timeout: 5))
        capture(app, "Video-saved-management")
    }
}
