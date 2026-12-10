import XCTest

/// The iPhone passkey screens (#4648): the offer, the sign-in button, the list, the confirmation before Remove
/// and the reminder, photographed on a fixture with no network or system sheet.
@MainActor
final class PasskeysEvidenceTests: XCTestCase {
    private func launch(_ screen: String) -> XCUIApplication {
        let app = XCUIApplication()
        let theme = ProcessInfo.processInfo.environment["NEKKO_PASSKEY_THEME"] ?? "computer"
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-AppleLanguages", "(en)", "-uiTestPasskeys", screen]
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testOfferStep() {
        let app = launch("offer")
        XCTAssertTrue(app.buttons["passkey.create"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["passkey.notNow"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "We strongly recommend using a passkey")).firstMatch.exists)
        attach(app, "passkey-offer")
    }

    func testSignInOffersAPasskeyButton() {
        let app = launch("signin")
        XCTAssertTrue(app.buttons["cloud.passkeySignIn"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.textFields["cloud.email"].exists, "the email field is right there")
        attach(app, "passkey-sign-in")
    }

    func testListAndRemoveAsksFirst() {
        let app = launch("list")
        let remove = app.buttons["passkey.remove"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["passkey.add"].exists)
        attach(app, "passkey-list")
        remove.tap()
        XCTAssertTrue(app.buttons["passkey.remove.confirm"].waitForExistence(timeout: 5), "Remove asks first, in place")
        XCTAssertTrue(app.staticTexts["You can still sign in with an email code."].exists)
        attach(app, "passkey-remove-confirmation")
        app.buttons["passkey.remove.cancel"].tap()
        XCTAssertTrue(app.buttons["passkey.remove"].firstMatch.waitForExistence(timeout: 5))
    }

    func testReminderOnTheAccountPage() {
        let app = launch("account")
        XCTAssertTrue(app.buttons["passkey.reminder.later"].waitForExistence(timeout: 10))
        attach(app, "passkey-reminder")
    }
}
