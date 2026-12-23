import XCTest

/// #5138: the chat's message box with the keyboard down and up, and the Configurations sheet, on the same
/// in-memory chat. Runs unchanged on the base revision for the before shots: it photographs first
/// and only opens the sheet when its chip exists.
@MainActor
final class ComposerModeLineEvidenceTests: XCTestCase {
    func testModeLineEvidence() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-theme", "nekko-plum", "-splash", "NO",
                               "-uiTestPhotoPreviews", "-appLock", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 10))
        attach(app, "mode-line-closed")

        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("Also run the iOS tests before you push")
        attach(app, "mode-line-typing")
        let hide = app.buttons["composer.hideKeyboard"]
        if hide.waitForExistence(timeout: 3) { hide.tap() }
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 5)

        let mode = app.buttons["chat.configurations"]
        if mode.waitForExistence(timeout: 3) {
            XCTAssertTrue(app.buttons["Send"].exists, "Send is there")
            mode.tap()
            XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
            attach(app, "mode-line-sheet")
        }
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
