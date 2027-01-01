import XCTest

/// The iPhone passkey screens (#4648): the offer, the sign-in button, the list, the confirmation before Remove
/// and the reminder, photographed on a fixture with no network or system sheet.
@MainActor
final class PasskeysEvidenceTests: XCTestCase {
    /// Light Nekko and Dusk, each screen photographed in both.
    private let themes = ["light", "dark"]

    private func launch(_ screen: String, theme: String) -> XCUIApplication {
        let app = XCUIApplication()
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
        for theme in themes {
            let app = launch("offer", theme: theme)
            XCTAssertTrue(app.buttons["passkey.create"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["passkey.notNow"].exists)
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "We strongly recommend using a passkey")).firstMatch.exists)
            attach(app, "passkey-offer-\(theme)")
            app.terminate()
        }
    }

    func testSignInOffersAPasskeyButton() {
        for theme in themes {
            let app = launch("signin", theme: theme)
            XCTAssertTrue(app.buttons["cloud.passkeySignIn"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.textFields["cloud.email"].exists, "the email field is right there")
            attach(app, "passkey-sign-in-\(theme)")
            app.terminate()
        }
    }

    func testListAndRemoveAsksFirst() {
        for theme in themes {
            let app = launch("list", theme: theme)
            let remove = app.buttons["passkey.remove"].firstMatch
            XCTAssertTrue(remove.waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["passkey.add"].exists)
            attach(app, "passkey-list-\(theme)")
            remove.tap()
            XCTAssertTrue(app.buttons["passkey.remove.confirm"].waitForExistence(timeout: 5), "Remove asks first, in place")
            XCTAssertTrue(app.staticTexts["You can still sign in with an email code."].exists)
            attach(app, "passkey-remove-confirmation-\(theme)")
            app.buttons["passkey.remove.cancel"].tap()
            XCTAssertTrue(app.buttons["passkey.remove"].firstMatch.waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    func testReminderOnTheAccountPage() {
        for theme in themes {
            let app = launch("account", theme: theme)
            XCTAssertTrue(app.buttons["passkey.reminder.later"].waitForExistence(timeout: 10))
            attach(app, "passkey-reminder-\(theme)")
            app.terminate()
        }
    }
}
