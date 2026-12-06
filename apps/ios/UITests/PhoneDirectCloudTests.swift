import XCTest

/// Same harness on the unchanged base and feature revisions. All traffic uses
/// in-memory fixtures; no pairing, real credentials, microphone or paid API.
@MainActor
final class PhoneDirectCloudTests: XCTestCase {
    func testMatchedSetupEvidence() {
        for theme in ["light", "dark"] {
            let app = launch("-uiTestNewChat", theme: theme)
            XCTAssertTrue(app.textViews["newChat.prompt"].waitForExistence(timeout: 10))
            attach(app, "\(theme)-direct-new-chat")
            app.terminate()
            let chat = launch("-uiTestPhoneComposer", theme: theme)
            XCTAssertTrue(chat.buttons["phoneChat.model"].waitForExistence(timeout: 10))
            chat.buttons["phoneChat.model"].tap()
            XCTAssertTrue(chat.navigationBars["Model"].waitForExistence(timeout: 5))
            attach(chat, "\(theme)-direct-empty-model-picker")
            // Present only after implementation. The same before harness still
            // captures the original empty picker, not an invented before state.
            let add = chat.buttons["phoneModel.addProvider"]
            if add.exists {
                add.tap()
                XCTAssertTrue(chat.buttons["addPhoneProvider.save"].waitForExistence(timeout: 5))
                attach(chat, "\(theme)-direct-provider-form")
                chat.buttons["Cancel"].firstMatch.tap()
                XCTAssertTrue(add.waitForExistence(timeout: 5))
            }
            chat.terminate()
        }
    }

    /// The Add sheet for a key-page kind (Claude API) and the sign-in kind (OpenRouter).
    func testProviderSetupEvidence() {
        for theme in ["light", "dark"] {
            let chat = launch("-uiTestPhoneComposer", theme: theme)
            XCTAssertTrue(chat.buttons["phoneChat.model"].waitForExistence(timeout: 10))
            chat.buttons["phoneChat.model"].tap()
            let add = chat.buttons["phoneModel.addProvider"]
            XCTAssertTrue(add.waitForExistence(timeout: 5))
            add.tap()
            XCTAssertTrue(chat.buttons["addPhoneProvider.save"].waitForExistence(timeout: 5))
            attach(chat, "\(theme)-provider-claude")
            chat.buttons["addPhoneProvider.kind"].firstMatch.tap()
            let openRouter = chat.buttons["OpenRouter"].firstMatch
            if openRouter.waitForExistence(timeout: 3) {
                openRouter.tap()
                _ = chat.buttons["addPhoneProvider.signIn"].waitForExistence(timeout: 3)
                attach(chat, "\(theme)-provider-openrouter")
            }
            chat.terminate()
        }
    }

    /// The provider heading uses the provider's real mark, and Reload still refreshes its rows.
    func testProviderHeadingEvidence() {
        for theme in ["light", "dark"] {
            let app = launch("-uiTestPhoneComposer", theme: theme, extra: ["-uiTestPhoneProvider"])
            XCTAssertTrue(app.buttons["phoneChat.model"].waitForExistence(timeout: 10))
            app.buttons["phoneChat.model"].tap()
            XCTAssertTrue(app.staticTexts["Fixture Claude"].waitForExistence(timeout: 5), "the provider heading")
            XCTAssertTrue(app.buttons["phoneModel.row"].firstMatch.waitForExistence(timeout: 5), "the fixture models")
            attach(app, "\(theme)-provider-heading")
            let reload = app.buttons["phoneModel.reload"]
            XCTAssertTrue(reload.exists && reload.isHittable, "Reload stays beside the provider heading")
            reload.tap()
            XCTAssertTrue(app.buttons["phoneModel.row"].firstMatch.waitForExistence(timeout: 5), "models return after Reload")
            app.terminate()
        }
    }

    func testDirectTextChatWithoutComputer() {
        let app = launch("-uiTestPhoneProvider", theme: "light")
        let newChat = app.navigationBars.buttons["New chat"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 10))
        newChat.tap()
        let prompt = app.textViews["newChat.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["newChat.phoneNote"].exists, "no \"no tools\" note under the composer")
        XCTAssertTrue(app.buttons["newChat.computer"].label.contains("This iPhone"))
        prompt.tap()
        prompt.typeText("Hello without a computer")
        let start = app.buttons["newChat.start"]
        XCTAssertTrue(start.isEnabled)
        start.tap()
        XCTAssertTrue(app.staticTexts["Hello from this iPhone."].waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any)["phoneChat.place"].exists)
        attach(app, "direct-text-reply-no-computer")
        app.terminate()
    }

    /// New chat’s connect checklist (#2921): over the first message with nothing connected, then closed and undone.
    func testConnectChecklistOnTheFirstMessage() {
        let app = launch("-uiTestPhoneProvider", theme: "dark", extra: ["-connectChecklistClosed", "NO", "-firstMessageSent", "NO"])
        let newChat = app.navigationBars.buttons["New chat"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 10))
        newChat.tap()
        let checklist = app.descendants(matching: .any)["connectChecklist"]
        XCTAssertTrue(checklist.waitForExistence(timeout: 5), "the checklist over the first message")
        for row in ["computer", "folder", "git", "tasks"] {
            XCTAssertTrue(app.buttons["connectChecklist.\(row)"].exists, row)
        }
        attach(app, "connect-checklist-first-message")
        app.buttons["connectChecklist.close"].tap()
        let undo = app.buttons["connectChecklist.undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 3), "Undo where the checklist was")
        undo.tap()
        XCTAssertTrue(checklist.waitForExistence(timeout: 3), "Undo brings it back")
        app.terminate()
    }

    /// The beta off (a new install's default): no computer means Welcome, whose link says beta
    /// and turns it on; This iPhone's Models page opens from it.
    func testBetaOffWelcomeLinkTurnsItOn() {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-theme", "light", "-AppleLanguages", "(en)",
                               "-phoneCloudBeta", "NO"]
        app.launch()
        let link = app.buttons["welcome.phoneModels"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        XCTAssertTrue(link.label.contains("(beta)"), "the link says beta while it is off")
        attach(app, "phone-cloud-beta-off-welcome")
        link.tap()
        XCTAssertTrue(app.buttons["phoneModels.add"].firstMatch.waitForExistence(timeout: 5), "This iPhone's Models page")
        attach(app, "phone-cloud-beta-models-page")
        app.terminate()
    }

    private func launch(_ fixture: String, theme: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-theme", theme, "-AppleLanguages", "(en)",
                               "-phoneCloudBeta", "YES", fixture] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}

@MainActor
final class DrawerEvidenceTests: XCTestCase {
    private func pair(_ app: XCUIApplication) {
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("relay=wss://relay.example.com&room=a1b2c3d4e5f60718&key=00112233445566778899aabbccddeeff&host=BJ7go4GGB9flqEQfjn77eO%2BWT5J%2Bxi8WJkMUlZycp%2BJNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE%3D")
        app.buttons["Pair"].tap()
        // Onboarded, pairing asks iOS for notifications straight away; answer it here
        // rather than inside the next tap's interruption handling.
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if allow.waitForExistence(timeout: 4) { allow.tap() }
        // The pairing celebration covers the app until it goes; Let's go closes it early.
        let celebrated = app.buttons["pairSuccess.done"]
        if celebrated.waitForExistence(timeout: 2) { celebrated.tap() }
        if app.buttons["Not now"].waitForExistence(timeout: 3) { app.buttons["Not now"].tap() }
    }

    func testNavigationAndNew() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        pair(app)
        func shot(_ name: String) {
            let image = XCTAttachment(screenshot: app.screenshot())
            image.name = name
            image.lifetime = .keepAlways
            add(image)
        }
        let baseline = ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] == "1"
        let menu = app.buttons["chats.menu"]
        let center = CGVector(dx: 0.5, dy: 0.5)
        XCTAssertTrue(menu.waitForExistence(timeout: 15))
        shot("01-chats")
        menu.coordinate(withNormalizedOffset: center).tap()
        let marker = app.buttons[baseline ? "Computers" : "drawer.paired"]
        XCTAssertTrue(marker.waitForExistence(timeout: 5))
        shot("02-navigation")
        if baseline {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
            let new = app.navigationBars.buttons["New chat"]
            XCTAssertTrue(new.waitForExistence(timeout: 5))
            new.coordinate(withNormalizedOffset: center).tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
            XCTAssertTrue(marker.waitForNonExistence(timeout: 5))
            menu.coordinate(withNormalizedOffset: center).tap()
            let new = app.buttons["drawer.new"]
            XCTAssertTrue(new.waitForExistence(timeout: 5))
            new.tap()
        }
        XCTAssertTrue(app.descendants(matching: .any)["newChat.prompt"].firstMatch.waitForExistence(timeout: 10))
        shot("03-composer")
    }
}
