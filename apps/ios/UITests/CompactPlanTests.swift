import XCTest

/// The plan is a line at the end of the chat (`phone-plan-in-chat-design-v3.html`): "Plan" and one
/// line per step, folded; every step beneath it, opened. A running turn names its step; a finished one says Done.
@MainActor
final class CompactPlanTests: XCTestCase {
    private func launch(display: String = "balanced", _ flags: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestTurnDetails", "-planFixture", "-planDisplay", display, "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"] + flags
        app.launch()
        return app
    }

    private func step(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)["chat.planStep.\(id)"].firstMatch
    }

    func testComposerEvidence() {
        let app = launch()
        let row = app.buttons["chat.planRow"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = "compact-plan-composer"
        image.lifetime = .keepAlways
        add(image)
        row.tap()
        XCTAssertTrue(step(app, "compare").waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Verify"].exists, "the loop kind is not drawn")
        let open = XCTAttachment(screenshot: app.screenshot())
        open.name = "compact-plan-open"
        open.lifetime = .keepAlways
        add(open)
    }

    func testFoldedRowThenTheWholeListAndBack() {
        let app = launch()
        let row = app.buttons["chat.planRow"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        XCTAssertEqual(row.label, "Plan, 1 of 5 steps done")
        XCTAssertEqual(row.value as? String, "Collapsed")
        XCTAssertGreaterThanOrEqual(row.frame.height, 44 - 0.5)
        for id in ["read", "check", "compare", "review", "ship"] { XCTAssertFalse(step(app, id).exists, "folded, no step is listed") }
        XCTAssertFalse(app.staticTexts["Check the totals"].exists, "no current step title on the folded row")
        row.tap()
        XCTAssertTrue(step(app, "ship").waitForExistence(timeout: 5))
        XCTAssertEqual(row.value as? String, "Expanded")
        XCTAssertTrue(step(app, "read").label.hasSuffix("done"))
        XCTAssertTrue(step(app, "check").label.hasSuffix("not done"), "a running step is shown as not done")
        // The steps list in plan order, one under another.
        let ids = ["read", "check", "compare", "review", "ship"]
        for (a, b) in zip(ids, ids.dropFirst()) { XCTAssertLessThan(step(app, a).frame.minY, step(app, b).frame.minY) }
        row.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: step(app, "ship"))
        waitForExpectations(timeout: 5)
    }

    func testARunningTurnNamesItsStep() {
        let app = launch(["-planRunning"])
        let row = app.buttons["chat.planRow"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        XCTAssertEqual(row.label, "Plan, 1 of 5 steps done. In progress: Check the totals")
        XCTAssertFalse(app.staticTexts["Working…"].exists, "the plan names the step, so the status line does not repeat it")
        shot("plan-running")
        row.tap()
        XCTAssertTrue(step(app, "check").waitForExistence(timeout: 5))
        XCTAssertTrue(step(app, "check").label.hasSuffix("In progress"))
        XCTAssertTrue(step(app, "compare").label.hasSuffix("not done"))
        shot("plan-running-open")
    }

    func testAFinishedTurnSaysDoneBesideThePlanOnly() {
        let app = launch(["-planDone"])
        let row = app.buttons["chat.planRow"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        XCTAssertEqual(row.label, "Plan, 5 of 5 steps done. Done")
        let details = app.descendants(matching: .any)["turn.details.reply"].firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5), "the reply keeps its metrics")
        XCTAssertFalse(details.label.hasPrefix("Done"), "Done is said once")
        shot("plan-done")
    }

    private func shot(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func testPlanDisplayPreference() {
        let full = launch(display: "full")
        XCTAssertTrue(full.buttons["chat.planRow"].waitForExistence(timeout: 15))
        XCTAssertTrue(step(full, "ship").waitForExistence(timeout: 5), "full starts unfolded")
        full.terminate()
        let hidden = launch(display: "hidden")
        XCTAssertTrue(hidden.navigationBars.firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(hidden.buttons["chat.planRow"].waitForExistence(timeout: 3), "hidden draws no row")
    }
}
