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
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.open"].exists, "the open automation is a tag in the box")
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
        XCTAssertTrue(has(app, "Saved. The next run uses it.").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["map.keep"].exists)
        XCTAssertFalse(has(app, "a change for you").exists, "the agent's old words go once it is kept")
        XCTAssertTrue(app.descendants(matching: .any)["map.openChat"].exists, "Open chat stays")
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
        XCTAssertTrue(has(app, "Saved. The next run uses it.").waitForExistence(timeout: 10))
    }

    func testAReplyWithNoWordsSaysSo() {
        let app = launch()
        ask(app, "Say nothing")
        XCTAssertTrue(has(app, "No answer came back. The chat shows what happened.").waitForExistence(timeout: 10))
        XCTAssertTrue(app.descendants(matching: .any)["map.openChat"].exists)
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
        XCTAssertTrue(has(app, "It is on.").waitForExistence(timeout: 10))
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
        let dark = launch(["-theme", "dark"])
        XCTAssertTrue(row(dark, "Monthly report").waitForExistence(timeout: 15))
        shot(dark, "19-dark")
        openRow(dark, "Monthly report")
        XCTAssertTrue(has(dark, "Check against the brief").waitForExistence(timeout: 10))
        shot(dark, "20-dark-open")
        dark.terminate()
        let light = launch(["-theme", "light"])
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
        XCTAssertTrue(row(app, "Morning mail").isHittable, "the message box does not cover the list")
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

    /// The whole way through once, as recorded for the pull request: the list, the rail, one opened, a stop, a draft, Keep.
    func testFromTheListToAKeptChange() {
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        let rail = { (id: String) in app.descendants(matching: .any)["map.rail.\(id)"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)) }
        rail("github").press(forDuration: 0.2, thenDragTo: rail("gmail"), withVelocity: .slow, thenHoldForDuration: 0.4)
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.gmail"].waitForExistence(timeout: 5))
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        has(app, "Check against the brief").tap()
        XCTAssertTrue(app.descendants(matching: .any)["map.tag.step"].waitForExistence(timeout: 5))
        ask(app, "Run it at 10")
        XCTAssertTrue(app.buttons["map.keep"].waitForExistence(timeout: 10))
        app.buttons["map.keep"].tap()
        XCTAssertTrue(has(app, "Saved. The next run uses it.").waitForExistence(timeout: 10))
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

    // MARK: What a stopped automation needs, and every step in full

    func testAMissingKeySaysWhatItIsAndWhereToConnectIt() {
        let app = launch(["-uiTestAutomationMapNeeds"])
        let invoice = row(app, "Send the monthly invoice")
        XCTAssertTrue(invoice.waitForExistence(timeout: 15))
        XCTAssertTrue(invoice.label.contains("Needs a key or a sign-in"), "a list does not name the key: \(invoice.label)")
        XCTAssertFalse(invoice.label.contains("gmail-app-password"))
        XCTAssertFalse(row(app, "News digest").label.contains("Needs you"), "a lost connection is nobody's to put right")
        shot(app, "30-needs-list")
        invoice.tap()
        XCTAssertTrue(has(app, "2 things to connect").waitForExistence(timeout: 10))
        XCTAssertTrue(has(app, "gmail-app-password").exists)
        XCTAssertTrue(has(app, "Connect it on Studio Mac.").exists)
        XCTAssertTrue(has(app, "Allow it on Studio Mac.").exists)
        shot(app, "31-needs-open")
    }

    func testOneThatPausedItselfIsTurnedBackOnByAPress() {
        let app = launch(["-uiTestAutomationMapNeeds"])
        openRow(app, "Nightly backup")
        XCTAssertTrue(has(app, "It paused itself after 5 failed runs in a row").waitForExistence(timeout: 10))
        XCTAssertTrue(has(app, "It stopped at \"Copy the photos\"").exists)
        shot(app, "32-paused-itself")
        app.buttons["map.turnBackOn"].tap()
        XCTAssertTrue(has(app, "It is on.").waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["map.turnBackOn"].exists)
    }

    func testAnAccountToSignInToAgainIsNamed() {
        let app = launch(["-uiTestAutomationMapNeeds"])
        openRow(app, "Sort the inbox")
        XCTAssertTrue(has(app, "Gmail needs you to sign in again").waitForExistence(timeout: 10))
        XCTAssertTrue(has(app, "Sign in to Gmail on Studio Mac.").exists)
        shot(app, "33-sign-in")
    }

    func testATappedStepShowsAllItDoesAndAllItMade() {
        let app = launch()
        openRow(app, "Monthly report")
        XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
        has(app, "Check against the brief").tap()
        XCTAssertTrue(has(app, "qwen3-14b").waitForExistence(timeout: 5), "the model it uses")
        XCTAssertTrue(has(app, "15m").exists || has(app, "15 min").exists, "when it gives up")
        let made = app.staticTexts["map.stop.output"].firstMatch
        XCTAssertTrue(made.exists)
        XCTAssertTrue(made.label.hasSuffix("That is all of it."), "nothing is cut")
        sleep(1)
        XCTAssertTrue(has(app, "Compare the numbers with the brief").isHittable, "a long one starts at its top")
        shot(app, "34-step-in-full")
        app.swipeUp()
        shot(app, "35-step-output")
    }

    /// A step at the bottom of the screen opens where it can be read, not below the message box.
    func testALowStepIsBroughtIntoView() {
        let app = launch()
        openRow(app, "Monthly report")
        let low = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "map.stop", "Write the email")).firstMatch
        XCTAssertTrue(low.waitForExistence(timeout: 10))
        low.tap()
        let full = app.descendants(matching: .any)["map.stop.full"].firstMatch
        XCTAssertTrue(full.waitForExistence(timeout: 5))
        sleep(1)
        shot(app, "37-low-step")
        let box = app.descendants(matching: .any)["map.input"].firstMatch
        XCTAssertTrue(box.exists)
        XCTAssertLessThan(full.frame.minY + 60, box.frame.minY, "its first lines are above the message box")
    }

    func testTheNeedsReadAtTheLargestText() {
        let app = launch(["-uiTestAutomationMapNeeds", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        openRow(app, "Send the monthly invoice")
        XCTAssertTrue(has(app, "2 things to connect").waitForExistence(timeout: 10))
        shot(app, "36-needs-largest-text")
    }

    /// Fleet's Allocation (#6197): where the next task goes, a computer opened in place, a change, and who goes first.
    func testAllocationShowsWhereWorkGoesAndChangesAComputersPart() {
        let app = launch(["-uiTestAutomationMapFleet"])
        let chip = app.descendants(matching: .any)["map.filter.allocation"].firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        chip.tap()
        XCTAssertTrue(has(app, "Next to GPU tower").waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["map.input"].exists, "the message box is about automations")
        shot(app, "50-allocation")
        app.buttons["alloc.computer.tower"].tap()
        XCTAssertTrue(app.buttons["alloc.when.off"].waitForExistence(timeout: 5))
        sleep(1)
        shot(app, "51-allocation-computer")
        app.buttons["alloc.when.off"].tap()
        XCTAssertTrue(has(app, "No computer takes these").waitForExistence(timeout: 5), "the only one for heavy tasks takes none now")
        app.buttons["alloc.when.hours"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["alloc.day.1"].firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        shot(app, "52-allocation-hours")
        app.swipeUp(); app.swipeUp()
        app.buttons["alloc.first.Dedicated"].tap()
        XCTAssertTrue(app.buttons["alloc.balanced"].waitForExistence(timeout: 5))
        shot(app, "53-allocation-first")
        app.swipeDown(); app.swipeDown(); app.swipeDown()
        app.descendants(matching: .any)["map.filter.needs"].firstMatch.tap()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 5), "a filter goes back to the rows")
    }

    func testARefusedAllocationSaysWhyAndShowsWhatIsSaved() {
        let app = launch(["-uiTestAutomationMapFleet", "-uiTestAutomationMapFleetRefused"])
        let chip = app.descendants(matching: .any)["map.filter.allocation"].firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        chip.tap()
        app.buttons["alloc.computer.here"].tap()
        XCTAssertTrue(app.buttons["alloc.largest.Heavy"].waitForExistence(timeout: 5))
        app.buttons["alloc.largest.Heavy"].tap()
        XCTAssertTrue(has(app, "turned off on Studio Mac").waitForExistence(timeout: 5))
        XCTAssertTrue(has(app, "turned off on Studio Mac").isHittable)
        XCTAssertTrue(app.buttons["alloc.largest.Standard"].isSelected)
        shot(app, "56-allocation-refused")
    }

    func testAllocationAtTheLargestText() {
        let app = launch(["-uiTestAutomationMapFleet", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        let chip = app.descendants(matching: .any)["map.filter.allocation"].firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        chip.tap()
        XCTAssertTrue(has(app, "Where the next task goes").waitForExistence(timeout: 5))
        shot(app, "54-allocation-largest")
        let tower = app.buttons["alloc.computer.tower"]
        for _ in 0..<4 where !tower.isHittable { app.swipeUp() }
        tower.tap()
        app.swipeUp()
        shot(app, "55-allocation-largest-open")
    }

    /// With Fleet off on the computer, or an older one, there is nothing to open.
    func testNoAllocationWhereThereIsNone() {
        let app = launch()
        XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
        XCTAssertFalse(app.descendants(matching: .any)["map.filter.allocation"].exists)
    }

    /// An iPad, both ways up: the list and what is open stand side by side, and every step is there in full without a tap.
    func testAnIPadShowsEveryStepBesideTheList() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "an iPad's own layout")
        for (turn, name) in [(UIDeviceOrientation.portrait, "portrait"), (.landscapeLeft, "landscape")] {
            XCUIDevice.shared.orientation = turn
            let app = launch()
            XCTAssertTrue(row(app, "Monthly report").waitForExistence(timeout: 15))
            shot(app, "40-ipad-list-\(name)")
            openRow(app, "Monthly report")
            XCTAssertTrue(has(app, "Check against the brief").waitForExistence(timeout: 10))
            XCTAssertTrue(row(app, "Morning mail").exists, "the list stays")
            XCTAssertTrue(app.staticTexts["map.stop.output"].firstMatch.exists, "in full, untapped")
            shot(app, "41-ipad-open-\(name)")
            ask(app, "Run it at 10 instead")
            XCTAssertTrue(app.buttons["map.keep"].waitForExistence(timeout: 10))
            shot(app, "42-ipad-draft-\(name)")
            app.terminate()
        }
        let app = launch(["-uiTestAutomationMapNeeds"])
        openRow(app, "Nightly backup")
        XCTAssertTrue(app.buttons["map.turnBackOn"].waitForExistence(timeout: 10))
        shot(app, "43-ipad-needs")
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)", "-uiTestAutomationMap"] + (extra.contains("-theme") ? [] : ["-theme", "computer"]) + extra
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        // `TEST_RUNNER_NEKKO_MAP_SHOTS=<folder>` also writes the pictures there.
        guard let dir = ProcessInfo.processInfo.environment["NEKKO_MAP_SHOTS"] else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try? s.pngRepresentation.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
    }
}
