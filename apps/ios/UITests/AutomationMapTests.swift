import XCTest

/// The Automations map (flow-map.md) over made-up computers: fleet, an app traced, one opened, a stop tagged, a draft,
/// Keep, a computer asleep, the largest text, light and dark, and a wide screen. No real computer, account or key.
@MainActor
final class AutomationMapTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    func testFleetGroupsByComputerWithTheRailAndFilters() {
        let app = launch()
        XCTAssertTrue(has(app, "Studio Mac").waitForExistence(timeout: 15))
        XCTAssertTrue(row(app, "Monthly report").exists)
        XCTAssertTrue(app.buttons["map.filter.needs"].exists, "Needs you shows its count")
        XCTAssertTrue(app.buttons["map.filter.running"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["map.rail.gmail"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["map.rail.slack"].exists)
        shot(app, "01-fleet")
    }

    func testAutomationsGroupByKindOnTheSameRows() {
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        app.segmentedControls.buttons["Automations"].tap()
        XCTAssertTrue(app.buttons["map.kind"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(has(app, "Studio Mac").exists)
        shot(app, "02-automations-by-kind")
    }

    func testAnAppTracedByTapAndBySlideKeepsATag() {
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        let gmail = app.descendants(matching: .any)["map.rail.gmail"]
        // A slide along the rail lights each app with its label, and letting go keeps the last one.
        let top = gmail.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let down = app.descendants(matching: .any)["map.rail.github"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        top.press(forDuration: 0.1, thenDragTo: down)
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.github"].waitForExistence(timeout: 5), "letting go keeps the app as a tag")
        XCTAssertFalse(row(app, "Morning mail").exists, "rows that do not use it fold away")
        XCTAssertTrue(row(app, "Pull request checks").exists)
        shot(app, "03-app-github-tag")
        app.buttons["Remove GitHub"].tap()
        XCTAssertTrue(row(app, "Morning mail").waitForExistence(timeout: 5))
        gmail.tap()
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.gmail"].waitForExistence(timeout: 5))
        XCTAssertFalse(row(app, "Pull request checks").exists)
        gmail.tap()
        XCTAssertFalse(app.descendants(matching: .any)["map.tag.gmail"].exists, "tapping again removes it")
    }

    func testOpeningOneShowsItsStopsAndATappedStopBecomesATag() {
        let app = launch()
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        XCTAssertTrue(has(app, "Write the email").exists)
        XCTAssertTrue(has(app, "Stopped here").exists, "where the last run stopped")
        shot(app, "04-opened")
        has(app, "Check against the brief").tap()
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.step"].waitForExistence(timeout: 5))
        XCTAssertTrue(has(app, "Compare the numbers with the brief and list anything missing.").exists)
        shot(app, "05-stop-tagged")
        app.buttons["map.back"].tap()
        XCTAssertTrue(row(app, "Morning mail").waitForExistence(timeout: 5))
    }

    func testAValueKeptOnTheComputerSaysSo() {
        let app = launch()
        openRow(app, "File new bug reports")
        XCTAssertTrue(has(app, "Create an issue").waitForExistence(timeout: 10))
        has(app, "Create an issue").tap()
        XCTAssertTrue(has(app, "Kept on the computer").waitForExistence(timeout: 5))
        shot(app, "06-hidden-value")
    }

    func testADraftIsDrawnOnTheLineAndKeepIsOnlyOnAPress() {
        let app = launch()
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        ask(app, "Add a Slack message when it is sent")
        XCTAssertTrue(app.buttons["map.keep"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["map.undo"].exists)
        XCTAssertTrue(has(app, "Tell Slack it is sent").exists)
        XCTAssertTrue(has(app, "New").firstMatch.exists)
        XCTAssertTrue(app.buttons["map.openChat"].exists || app.links["map.openChat"].exists || app.descendants(matching: .any)["map.openChat"].exists)
        shot(app, "07-draft")
        app.buttons["map.keep"].tap()
        XCTAssertTrue(has(app, "Kept.").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["map.keep"].exists)
        shot(app, "08-kept")
    }

    func testKeepStopsWhenItWasChangedAfterItWasProposed() {
        let app = launch(["-uiTestAutomationMapChanged"])
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        ask(app, "Add a Slack message")
        app.buttons["map.keep"].waitForExistence(timeout: 10)
        app.buttons["map.keep"].tap()
        XCTAssertTrue(has(app, "It was changed after this was proposed. Ask again to work from how it is now.").waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["map.keep"].exists, "the draft stays")
        shot(app, "09-changed-after")
    }

    func testTheFirstTimeTheComputerAsksItsOwnerAndKeepCanBePressedAgain() {
        let app = launch(["-uiTestAutomationMapFirstTime"])
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        ask(app, "Add a Slack message")
        app.buttons["map.keep"].waitForExistence(timeout: 10)
        app.buttons["map.keep"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'now asks if this phone may change automations'")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["map.keep"].exists)
        shot(app, "10-first-time")
        app.buttons["map.keep"].tap()
        XCTAssertTrue(has(app, "Kept.").waitForExistence(timeout: 10))
    }

    func testALostReplySaysItMayHaveBeenSaved() {
        let app = launch(["-uiTestAutomationMapLostReply"])
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        ask(app, "Add a Slack message")
        app.buttons["map.keep"].waitForExistence(timeout: 10)
        app.buttons["map.keep"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'may have been saved'")).firstMatch.waitForExistence(timeout: 10))
    }

    func testANewAutomationIsARowAtTheTopWithTurnOn() {
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        ask(app, "Make a new automation that posts a digest")
        XCTAssertTrue(app.buttons["map.turnOn"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["map.notNow"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["map.newDraft"].exists)
        XCTAssertTrue(has(app, "Weekday digest").exists)
        shot(app, "11-new-automation")
        app.buttons["map.turnOn"].tap()
        XCTAssertTrue(has(app, "Turned on.").waitForExistence(timeout: 10))
    }

    func testAModelThatMayNotRunAloneCannotBeTurnedOn() {
        let app = launch(["-uiTestAutomationMapRefused"])
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        ask(app, "Make a new automation")
        XCTAssertTrue(app.buttons["map.notNow"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["map.turnOn"].exists)
        XCTAssertTrue(has(app, "This model does not run on its own.").exists)
    }

    func testPartKeptOnTheComputerOffersNoKeep() {
        let app = launch(["-uiTestAutomationMapAtComputer"])
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        ask(app, "Add a Slack message")
        XCTAssertTrue(app.descendants(matching: .any)["map.atComputer"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["map.keep"].exists)
        XCTAssertTrue(app.buttons["map.undo"].exists)
        shot(app, "12-at-computer")
    }

    func testAnAsleepComputerIsDimmedWithItsLastListAndOffersToConnect() {
        let app = launch(["-uiTestAutomationMapAsleep"])
        XCTAssertTrue(has(app, "Travel laptop").waitForExistence(timeout: 15))
        XCTAssertTrue(has(app, "Asleep").exists)
        XCTAssertTrue(row(app, "Weekly calendar brief").exists)
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'As of'")).firstMatch.exists)
        shot(app, "13-asleep")
        openRow(app, "Weekly calendar brief")
        XCTAssertTrue(app.buttons["Connect"].waitForExistence(timeout: 5))
        shot(app, "14-connect-offer")
        let cancel = app.buttons["Cancel"]
        if cancel.waitForExistence(timeout: 3) { cancel.tap() }
    }

    func testAnOlderComputerShowsNoLinesAndSaysWhereToOpenAStep() {
        let app = launch()
        openRow(app, "Legacy chores")
        XCTAssertTrue(has(app, "Open on the computer to see what each step does.").waitForExistence(timeout: 10))
        shot(app, "15-older-computer")
    }

    func testAWaitingQuestionStaysFirst() {
        let app = launch(["-uiTestAutomationMapWaiting"])
        XCTAssertTrue(has(app, "Send the invoice to Mori Design?").waitForExistence(timeout: 15))
        shot(app, "16-waiting-first")
    }

    func testTheLargestTextWrapsAndTheRailStaysReachable() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        XCTAssertTrue(app.descendants(matching: .any)["map.screen"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any)["map.rail.gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["map.input"].isHittable)
        shot(app, "17-largest-text")
        openRow(app, "Monthly report")
        XCTAssertTrue(app.buttons["map.back"].waitForExistence(timeout: 10))
        shot(app, "18-largest-text-open")
    }

    func testDarkAndLight() {
        let dark = launch(["-AppleInterfaceStyle", "Dark"])
        XCTAssertTrue(row(dark, "Monthly report").waitForExistence(timeout: 15))
        shot(dark, "19-dark")
        openRow(dark, "Monthly report")
        XCTAssertTrue(has(dark, "Check against the brief").waitForExistence(timeout: 10))
        shot(dark, "20-dark-open")
        dark.terminate()
        let light = launch(["-AppleInterfaceStyle", "Light"])
        XCTAssertTrue(row(light, "Monthly report").waitForExistence(timeout: 15))
        shot(light, "21-light")
    }

    func testTheMapStandsBesideTheOpenAutomationWhenThereIsRoom() {
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        openRow(app, "Monthly report")
        XCTAssertTrue(app.descendants(matching: .any)["map.pane"].waitForExistence(timeout: 10))
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        XCTAssertTrue(row(app, "Morning mail").exists, "the map stays")
        shot(app, "22-wide-open")
        XCUIDevice.shared.orientation = .portrait
    }

    func testAHundredRowsFoldToHeadingsAndOpenOneAtATime() {
        let app = launch(["-uiTestAutomationMapMany", "-uiTestAutomationMapOneComputer"])
        XCTAssertTrue(app.buttons["map.kind"].firstMatch.waitForExistence(timeout: 15) || app.buttons["map.computer"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(row(app, "Automation 0").exists, "folded")
        shot(app, "23-many-folded")
        let head = app.buttons["map.computer"].firstMatch
        head.tap()
        XCTAssertTrue(app.descendants(matching: .any)["map.row"].firstMatch.waitForExistence(timeout: 5))
        shot(app, "24-many-open")
    }

    func testWithTheSwitchOffTheScreenIsAsItWas() {
        let app = launch(["-uiTestAutomationMapOff"])
        XCTAssertTrue(has(app, "Workflows").waitForExistence(timeout: 15) || has(app, "Tasks").waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["map.screen"].exists)
        shot(app, "25-switch-off")
    }

    // MARK: Helpers

    /// Anything on screen whose words contain `text`: a stop or a heading is one element that reads its parts together.
    private func has(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func openRow(_ app: XCUIApplication, _ name: String) {
        let r = row(app, name)
        XCTAssertTrue(r.waitForExistence(timeout: 20), "\(name) is listed")
        r.tap()
    }

    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "map.row").matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    private func ask(_ app: XCUIApplication, _ text: String) {
        let box = app.descendants(matching: .any)["map.input"]
        XCTAssertTrue(box.waitForExistence(timeout: 5))
        box.tap()
        box.typeText(text)
        app.buttons["map.send"].tap()
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestAutomationMap"] + extra
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let s = app.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        let dir = ProcessInfo.processInfo.environment["NEKKO_MAP_SHOTS"] ?? "/tmp/fa/native-ios"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try? s.pngRepresentation.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
    }
}
