import XCTest

@MainActor
final class ComputerSettingsEvidenceUITests: XCTestCase {
    private var baseline: Bool { ProcessInfo.processInfo.environment["NEKKO_COMPUTER_BASELINE"] == "1" }

    // One pass down the default computer page. Leave the destructive prompt until last.
    // A disconnected computer, enabled service or configured runners need separate fixtures.
    func testDefaultComputerSettings() {
        let app = launch()
        XCTContext.runActivity(named: "Computers list") { _ in checkList(app) }
        openComputer(app)
        XCTContext.runActivity(named: "Model filters") { _ in checkModels(app) }
        XCTContext.runActivity(named: "No runners and service off") { _ in checkDefaults(app) }
        XCTContext.runActivity(named: "Sign-out confirmation") { _ in checkSignOut(app) }
    }

    private func checkList(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["computers.row"].firstMatch.waitForExistence(timeout: 10))
        if !baseline {
            XCTAssertTrue(app.switches.matching(NSPredicate(format: "identifier BEGINSWITH %@", "computer.connection.")).firstMatch.exists)
            XCTAssertFalse(app.descendants(matching: .any)["computers.cloudFleet"].exists)
        }
        attach(app, "computer-list")
    }

    func testGeneralMenuKeepsExitActionsInSettings() {
        let app = launch(["-uiTestGeneralMenuEvidence"])
        let menu = app.buttons["chats.menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.openPanelMore()
        XCTAssertTrue(app.buttons["Computers"].waitForExistence(timeout: 5))
        if baseline {
            XCTAssertTrue(app.buttons["chats.menu.safety"].exists)
        } else {
            XCTAssertFalse(app.buttons["chats.menu.safety"].exists)
            XCTAssertFalse(app.buttons["Sign out or disconnect"].exists)
        }
        attach(app, "general-computer-menu")
    }

    private func checkModels(_ app: XCUIApplication) {
        let list = app.collectionViews.firstMatch
        let models = app.descendants(matching: .any)["computer.models"]
        if baseline {
            let heading = app.staticTexts["Models"]
            scrollTo(heading, in: list)
            XCTAssertTrue(heading.waitForExistence(timeout: 10))
            XCTAssertTrue(app.staticTexts["Claude Opus"].exists)
            attach(app, "computer-models-default")
            return
        }
        scrollTo(models, in: list)
        XCTAssertTrue(models.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Claude Opus"].exists)
        XCTAssertFalse(app.staticTexts["Qwen3 8B"].exists)
        attach(app, "computer-models-default")
        models.tap()
        let cloud = app.buttons["Cloud"]
        XCTAssertTrue(cloud.waitForExistence(timeout: 5))
        attach(app, "computer-models-expanded")
        cloud.tap()
        XCTAssertTrue(app.staticTexts["Claude Opus"].exists)
        XCTAssertFalse(app.staticTexts["Qwen3 8B"].exists)
        app.buttons["Local"].tap()
        XCTAssertTrue(app.staticTexts["Qwen3 8B"].exists)
        XCTAssertFalse(app.staticTexts["Claude Opus"].exists)
        app.buttons["All"].tap()
        XCTAssertTrue(app.staticTexts["Claude Opus"].exists)
        XCTAssertTrue(app.staticTexts["Qwen3 8B"].exists)
    }

    func testDisconnectPersistsAcrossDetailNavigation() throws {
        if baseline { throw XCTSkip("Connection controls are new") }
        let app = launch()
        let toggle = app.switches.matching(NSPredicate(format: "identifier BEGINSWITH %@", "computer.connection.")).firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        XCTAssertEqual(toggle.value as? String, "1")
        // SwiftUI exposes the labelled row as a switch; tap the trailing switch itself.
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(toggle.value as? String, "0")
        openComputer(app)
        let detailToggle = app.switches.matching(NSPredicate(format: "identifier BEGINSWITH %@", "computer.connection.")).firstMatch
        XCTAssertTrue(detailToggle.waitForExistence(timeout: 5))
        XCTAssertEqual(detailToggle.value as? String, "0")
        XCTAssertFalse(app.buttons["computer.reconnect"].exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertEqual(toggle.value as? String, "0")
        attach(app, "computer-disconnected")
    }

    private func checkSignOut(_ app: XCUIApplication) {
        let signOut = app.buttons["safety.signOut"]
        scrollTo(signOut, in: app.collectionViews.firstMatch)
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "the computer page keeps its sign-out action")
        signOut.tap()
        XCTAssertTrue(app.buttons["Sign out this phone"].waitForExistence(timeout: 5), "the destructive confirmation appears")
        attach(app, "computer-sign-out-confirmation")
    }

    func testCloudProfileSignOutConfirms() throws {
        if baseline { throw XCTSkip("The confirmation is a new surface") }
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestCloudProfileEvidence"]
        app.launch()
        let signOut = app.buttons["cloud.signOut"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "Profile keeps the account sign-out action")
        signOut.tap()
        XCTAssertTrue(app.staticTexts["Sign out of Nekko Cloud?"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["cloud.signOut.confirm"].exists)
        attach(app, "cloud-profile-sign-out-confirmation")
    }

    private func checkDefaults(_ app: XCUIApplication) {
        let instructions = app.staticTexts["service.optInInstructions"]
        scrollTo(instructions, in: app.collectionViews.firstMatch)
        XCTAssertTrue(instructions.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["CI runners"].exists)
        attach(app, "computer-fleet-runners-none")
        if !baseline {
            XCTAssertFalse(app.buttons["service.restart"].exists)
            attach(app, "computer-service-opt-in-off")
        }
    }

    func testEnabledServiceRestartConfirmation() throws {
        if baseline { throw XCTSkip("Service controls are new") }
        let enabled = launch(["-uiTestServiceEnabled"])
        openComputer(enabled)
        let restart = enabled.buttons["service.restart"]
        scrollTo(restart, in: enabled.collectionViews.firstMatch)
        XCTAssertTrue(restart.waitForExistence(timeout: 10))
        XCTAssertTrue(restart.isEnabled)
        restart.tap()
        XCTAssertTrue(enabled.buttons["Cancel"].waitForExistence(timeout: 5))
        XCTAssertTrue(enabled.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "not the computer")).firstMatch.exists)
        attach(enabled, "computer-service-restart-confirmation")
        enabled.buttons["Cancel"].tap()
    }

    func testFleetRunners() {
        let app = launch(["-uiTestFleetRunners"])
        openComputer(app)
        let row = app.descendants(matching: .any)["fleetRunners.computer"].firstMatch
        scrollTo(row, in: app.collectionViews.firstMatch)
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "running a job (1 of 2 VMs)")).firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Travel laptop, Offline")).firstMatch.exists)
        attach(app, "computer-fleet-runners")
    }

    /// Set up now on my computer (#5794): Computers, the picker, the computer's answer, and no computer to use.
    func testFleetSetup() {
        if baseline { return }
        let app = launch(["-uiTestFleetSetup"])
        let now = app.buttons["fleetSetup.now"].firstMatch
        XCTAssertTrue(now.waitForExistence(timeout: 10))
        attach(app, "fleet-setup-1-computers")
        now.tap()
        XCTAssertTrue(app.staticTexts["Nobody is using it"].waitForExistence(timeout: 10))
        attach(app, "fleet-setup-2-pick")
        app.buttons["fleetSetup.computer"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["It’s open on Studio Mac"].waitForExistence(timeout: 10))
        attach(app, "fleet-setup-3-opened")
        app.buttons["Pick another computer"].tap()
        let other = app.buttons["fleetSetup.other"]
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        other.tap()
        XCTAssertTrue(app.staticTexts["First, a computer"].waitForExistence(timeout: 5))
        attach(app, "fleet-setup-4-no-computers")
    }

    func testPhoneRouteEvidence() {
        let app = launch(["-uiTestRouteChoice"])
        openComputer(app)
        XCTAssertTrue(app.buttons["computer.edit"].waitForExistence(timeout: 10))
        attach(app, "computer-connection")
        app.terminate()
        let settings = XCUIApplication()
        let base = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                    "-theme", "computer", "-AppleLanguages", "(en)"]
        settings.launchArguments = base + ["-uiTestPermissionsSettings", "-uiTestCloudAccount"]
        settings.launch()
        XCTAssertTrue(settings.descendants(matching: .any)["settings.account"].firstMatch.waitForExistence(timeout: 10))
        attach(settings, "account-settings")
        settings.terminate()
        let profile = XCUIApplication()
        profile.launchArguments = base + ["-uiTestCloudProfileEvidence", "-uiTestProfileLook"]
        profile.launch()
        let row = profile.buttons["profile.row"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(profile.descendants(matching: .any)["account.plan"].firstMatch.waitForExistence(timeout: 10))
        attach(profile, "account-membership")
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestComputerSettingsEvidence"] + extra
        app.launch()
        return app
    }
    private func openComputer(_ app: XCUIApplication) {
        let row = app.buttons["computers.row"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
    }
    private func scrollTo(_ element: XCUIElement, in list: XCUIElement) {
        for _ in 0..<12 where !element.isHittable { list.swipeUp() }
    }
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
