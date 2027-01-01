import XCTest

@MainActor
final class FirstRunTests: XCTestCase {
    /// The welcome offers three routes and keeps the existing pairing validation.
    func testWelcomeLeadsToPairing() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        let pair = app.buttons["welcome.tailscale"]
        XCTAssertTrue(pair.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Connect your iPhone"].exists)
        XCTAssertTrue(app.buttons["welcome.cloud"].exists)
        XCTAssertTrue(app.buttons["welcome.direct"].exists)
        attach(app, "Welcome")
        auditAccessibility(app, "welcome")
        openWelcomePairing(app, choice: pair)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("not a link")
        app.buttons["Pair"].tap()
        XCTAssertTrue(app.staticTexts["That isn’t a Nekko Agent pairing link."].waitForExistence(timeout: 5))
        attach(app, "Pair")
        auditAccessibility(app, "pair")
    }

    func testSideButtonWithoutAComputerOpensPairingInstructions() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-phoneCloudBeta", "NO",
                               "-uiTestReset", "YES", "-uiTestSideButtonTalk"]
        app.launch()

        XCTAssertTrue(app.navigationBars["Pair"].waitForExistence(timeout: 10))
        // Pair also works with a pasted link, without granting camera access.
        let denyCamera = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"].firstMatch
        if denyCamera.waitForExistence(timeout: 2) { denyCamera.tap() }
        XCTAssertTrue(app.staticTexts["On the computer: Settings → Remote access → Pair a device."].exists)
        XCTAssertTrue(app.input("nekko-agent-pair:?relay=…").exists)
        attach(app, "side-button-pairing")
    }

    /// A computer too old to prove who it is can't pair: its first-seen key is never trusted.
    func testRefusesALinkWithNoHostKey() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        openWelcomePairing(app, choice: app.buttons["welcome.tailscale"])
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("relay=wss://relay.example.com&room=a1b2c3d4e5f60718&key=00112233445566778899aabbccddeeff")
        app.buttons["Pair"].tap()
        XCTAssertTrue(app.staticTexts["Update Nekko Agent on your computer, then make a new pairing code."].waitForExistence(timeout: 5))
    }

    /// A plain ws:// relay on the open internet is refused before anything is dialed.
    func testRefusesAPublicCleartextRelay() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        openWelcomePairing(app, choice: app.buttons["welcome.tailscale"])
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("relay=ws://relay.example.com&room=a1b2c3d4e5f60718&key=00112233445566778899aabbccddeeff")
        app.buttons["Pair"].tap()
        let msg = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "not encrypted")).firstMatch
        XCTAssertTrue(msg.waitForExistence(timeout: 5))
    }

    /// The largest accessibility text size still lays out: no clipped controls on the first screens.
    func testLargestTextSizesStillFit() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL", "-uiTestReset", "YES"]
        app.launch()
        let pair = app.buttons["welcome.tailscale"]
        XCTAssertTrue(pair.waitForExistence(timeout: 10))
        attach(app, "Welcome (accessibility XL text)")
        // All choices scroll into reach at this size.
        let cloud = app.buttons["welcome.cloud"]
        for _ in 0..<4 where !cloud.isHittable { app.swipeUp() }
        XCTAssertTrue(cloud.isHittable)
        for _ in 0..<6 where !pair.isHittable { app.swipeUp() }
        XCTAssertTrue(pair.isHittable)
        openWelcomePairing(app, choice: pair)
        let field = app.input("nekko-agent-pair:?relay=…")
        if !field.waitForExistence(timeout: 5) { app.swipeUp() }
        XCTAssertTrue(field.exists)
        attach(app, "Pair (accessibility XL text)")
    }

    func testDirectConnectAndBack() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        let direct = app.buttons["welcome.direct"]
        XCTAssertTrue(direct.waitForExistence(timeout: 10))
        direct.tap()
        XCTAssertTrue(app.staticTexts["Connect your iPhone and computer to the same trusted local network."].exists)
        attach(app, "Direct Connect")
        app.buttons["welcome.back"].tap()
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["welcome.cloud"].exists)
        openWelcomePairing(app, choice: direct)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("relay=ws://192.168.1.4:4400&room=a1b2c3d4e5f60718&key=00112233445566778899aabbccddeeff&alt=wss://relay.example.com")
        app.buttons["Pair"].tap()
        XCTAssertTrue(app.staticTexts["Use a pairing code with only local network addresses for Direct Connect."].waitForExistence(timeout: 5))
    }

    /// IO-31: the three first-run steps, each audited in light and dark. Step 3
    /// follows the first pairing; here a launch argument opens it directly.
    func testTheFirstRunInLightAndDark() {
        for theme in uiTestThemes {
            let app = XCUIApplication()
            app.launchArguments = ["-appLock", "NO", "-onboarded", "NO", "-theme", theme, "-uiTestReset", "YES"]
            app.launch()
            let next = app.buttons["firstRun.continue"]
            XCTAssertTrue(next.waitForExistence(timeout: 10), "step 1 on a fresh install")
            XCTAssertTrue(app.staticTexts["Step 1 of 3"].exists)
            XCTAssertTrue(app.buttons["firstRun.skip"].exists)
            attach(app, "(theme)-firstrun-1")
            auditAccessibility(app, "(theme)-firstrun-1", covered: bar(app, above: next))
            next.tap()
            let experience = app.buttons["experience.continue"]
            XCTAssertTrue(experience.waitForExistence(timeout: 5))
            XCTAssertTrue(app.segmentedControls["mode.switch"].exists)
            attach(app, "\(theme)-experience")
            experience.tap()
            let pair = app.buttons["welcome.tailscale"]
            XCTAssertTrue(pair.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["Step 2 of 3"].exists)
            attach(app, "(theme)-firstrun-2")
            auditAccessibility(app, "(theme)-firstrun-2", covered: bar(app, above: pair))
            app.terminate()

            app.launchArguments = ["-appLock", "NO", "-onboarded", "NO", "-theme", theme, "-uiTestReset", "YES", "-uiTestNotificationStep"]
            app.launch()
            let allow = app.buttons["permissions.continue"]
            XCTAssertTrue(allow.waitForExistence(timeout: 10), "step 3")
            XCTAssertTrue(app.staticTexts["Step 3 of 3"].exists)
            // OS notification grants survive the app-data reset. Explicitly open
            // the row rather than assuming it is the first unfinished permission.
            let notifications = app.buttons["permissions.row.notifications"]
            XCTAssertTrue(notifications.exists)
            if !app.buttons["permissions.action.notifications"].exists { notifications.tap() }
            XCTAssertTrue(app.buttons["permissions.action.notifications"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["permissions.row.network"].exists)
            attach(app, "(theme)-firstrun-3")
            auditAccessibility(app, "(theme)-firstrun-3", covered: bar(app, above: allow))
            // Continuing without requesting a permission never prompts for optional access.
            allow.tap()
            XCTAssertFalse(app.alerts.firstMatch.waitForExistence(timeout: 2))
            XCTAssertTrue(waitGone(allow, 5))
            app.terminate()
        }
    }

    /// After a Tailscale pairing: the setup guide with its live checks (no tailnet
    /// on the simulator, so both read as still to do), and the welcome screen's
    /// Nekko Cloud way in (no longer "coming soon"), in each appearance.
    func testTailscaleSetupGuideInLightAndDark() {
        for theme in uiTestThemes {
            let app = XCUIApplication()
            app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-theme", theme, "-uiTestReset", "YES", "-uiTestTailscaleSetup"]
            app.launch()
            let later = app.buttons["tailscaleSetup.done"]
            XCTAssertTrue(later.waitForExistence(timeout: 10), "the setup guide after pairing")
            XCTAssertTrue(app.staticTexts["Turn Tailscale on on this iPhone"].exists)
            XCTAssertTrue(app.buttons["tailscaleSetup.open"].exists)
            attach(app, "\(theme)-tailscale-setup")
            auditAccessibility(app, "\(theme)-tailscale-setup")
            later.tap()
            XCTAssertTrue(waitGone(later, 5))
            app.terminate()

            app.launchArguments = ["-appLock", "NO", "-onboarded", "YES", "-theme", theme, "-uiTestReset", "YES"]
            app.launch()
            let pair = app.buttons["welcome.tailscale"]
            XCTAssertTrue(pair.waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["welcome.cloud"].exists, "Nekko Cloud is a way in")
            XCTAssertFalse(app.staticTexts["Coming soon"].exists)
            attach(app, "\(theme)-welcome-cloud")
            app.terminate()
        }
    }

    /// Skip ends the first run on step 1: straight to pairing, with no step label.
    func testSkipGoesStraightToPairing() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-onboarded", "NO", "-uiTestReset", "YES"]
        app.launch()
        let skip = app.buttons["firstRun.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 10))
        skip.tap()
        XCTAssertTrue(app.buttons["welcome.tailscale"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Step 2 of 3"].exists, "skipped: no more steps")
        attach(app, "firstrun-skipped")
    }

    /// The pinned bottom bar over a screen, measured from its button.
    private func bar(_ app: XCUIApplication, above button: XCUIElement) -> CGRect {
        let window = app.windows.firstMatch.frame
        let top = button.frame.minY - 12
        return CGRect(x: window.minX, y: top, width: window.width, height: window.maxY - top)
    }

    private func waitGone(_ e: XCUIElement, _ seconds: TimeInterval) -> Bool {
        let p = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter.wait(for: [p], timeout: seconds) == .completed
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

extension XCUIApplication {
    /// A SwiftUI text input by its title: a one-line TextField is a text field,
    /// a vertical-axis one is a text view.
    func input(_ label: String) -> XCUIElement {
        let types = [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue]
        return descendants(matching: .any).matching(NSPredicate(
            format: "(elementType == %d OR elementType == %d) AND (label == %@ OR placeholderValue == %@ OR identifier == %@)",
            types[0], types[1], label, label, label)).firstMatch
    }
}

extension XCUIApplication {
    /// The New chat composer's text field. Its placeholder differs by place and design ("Ask anything"
    /// in the anchored composer, "What should your computer do?" in the pushed page), so find it by
    /// the identifier that stays the same, which is also what VoiceOver users and UI tests rely on.
    var newChatPrompt: XCUIElement { input("newChat.prompt") }
}

extension XCUIElement {
    /// Types into a text input once it really has the keyboard. Right after a screen
    /// opens, a tap can land while the app is still settling: the field does not take
    /// focus, and `typeText` fails with "Neither element nor any descendant has
    /// keyboard focus" (the pair field in runs 48550781798 and 48550776284, #3536).
    /// So wait for the field to be hittable, tap, and if it still has no focus after a
    /// moment, tap it once more before typing.
    func tapAndType(_ text: String) {
        func focused() -> Bool { (value(forKey: "hasKeyboardFocus") as? Bool) == true }
        for attempt in 1...2 {
            let ready = Date().addingTimeInterval(10)
            while !isHittable, Date() < ready { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
            tap()
            let deadline = Date().addingTimeInterval(attempt == 1 ? 4 : 8)
            while !focused(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
            if focused() { break }
        }
        typeText(text)
    }
    /// Taps until `done`, again every `timeout` while the element is still there.
    /// A menu still settling swallows a tap on its item and stays up with nothing
    /// done (Settings in run 40418883765, "Ask about this change" in 40382380988),
    /// and so does a back button while the app is coming back to the front.
    func tapUntil(timeout: TimeInterval = 20, until done: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(3 * timeout)
        var taps = 0, lastTap = Date.distantPast
        while Date() < deadline {
            if done() { return true }
            if taps < 3, Date().timeIntervalSince(lastTap) > timeout, exists {
                tap()
                taps += 1
                lastTap = Date()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        return done()
    }
}

@MainActor
func openWelcomePairing(_ app: XCUIApplication, choice: XCUIElement) {
    XCTAssertTrue(choice.waitForExistence(timeout: 10))
    for _ in 0..<6 where !choice.isHittable { app.swipeUp() }
    choice.tap()
    let pair = app.buttons["welcome.pair"]
    XCTAssertTrue(pair.waitForExistence(timeout: 5))
    for _ in 0..<6 where !pair.isHittable { app.swipeUp() }
    pair.tap()
}
