import XCTest

@MainActor
final class AccountMenuEvidenceUITests: XCTestCase {
    private var baseline: Bool { ProcessInfo.processInfo.environment["NEKKO_ACCOUNT_MENU_BASELINE"] == "1" }

    func testSignedOutMenuEvidence() {
        let app = launch()
        openMenu(app)
        if app.buttons["chats.menu.account"].exists {
            XCTAssertTrue(app.buttons["Search"].exists)
            XCTAssertTrue(app.buttons["Settings"].exists)
            XCTAssertFalse(app.buttons["chats.menu.safety"].exists)
            XCTAssertFalse(app.buttons["Sign out or disconnect"].exists)
        }
        attach(app, "iphone-account-menu-signed-out")
    }

    func testSignedInAccountDestinationsEvidence() throws {
        if baseline { throw XCTSkip("The account row is new") }
        let app = launch(["-uiTestCloudAccount"])
        openMenu(app)
        let account = app.buttons["chats.menu.account"]
        XCTAssertTrue(account.waitForExistence(timeout: 5))
        XCTAssertTrue(account.label.contains("alex@example.com"))
        account.tap()
        // Native context-menu children expose their visible labels, not SwiftUI accessibility identifiers.
        XCTAssertTrue(app.buttons["Profile"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Customization"].exists)
        XCTAssertTrue(app.buttons["Usage and limits"].exists)
        XCTAssertTrue(app.buttons["Connectors"].exists)
        XCTAssertFalse(app.buttons["Sign out or disconnect"].exists)
        attach(app, "iphone-account-menu-signed-in-expanded")
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)"] + extra
        app.launch()
        pair(app)
        return app
    }

    private func pair(_ app: XCUIApplication) {
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("relay=wss://relay.example.com&room=a1b2c3d4e5f60718&key=00112233445566778899aabbccddeeff&host=BJ7go4GGB9flqEQfjn77eO%2BWT5J%2Bxi8WJkMUlZycp%2BJNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE%3D")
        app.buttons["Pair"].tap()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if allow.waitForExistence(timeout: 4) { allow.tap() }
        let celebrated = app.buttons["pairSuccess.done"]
        if celebrated.waitForExistence(timeout: 2) { celebrated.tap() }
        if app.buttons["Not now"].waitForExistence(timeout: 3) { app.buttons["Not now"].tap() }
    }

    private func openMenu(_ app: XCUIApplication) {
        let menu = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Computers and settings")).firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let frame = menu.frame
            if menu.exists, !frame.isEmpty, app.frame.contains(CGPoint(x: frame.midX, y: frame.midY)) { break }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
