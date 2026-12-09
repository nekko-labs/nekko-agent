import XCTest

@MainActor
final class CompactPlanTests: XCTestCase {
    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestTurnDetails", "-planFixture", "-planDisplay", "balanced", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["chat.planFolded"].waitForExistence(timeout: 15))
        return app
    }

    func testComposerEvidence() {
        let app = launch()
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = "compact-plan-composer"
        image.lifetime = .keepAlways
        add(image)
        // The plan open: titles in one column, no Build/Verify/Ship words before them (#2843).
        app.buttons["chat.planFolded"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat.planStep.compare"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Verify"].exists, "the loop kind is not drawn")
        let open = XCTAttachment(screenshot: app.screenshot())
        open.name = "compact-plan-open"
        open.lifetime = .keepAlways
        add(open)
    }

    func testTimelineOrderAndStepTapThrough() {
        let app = launch()
        let stop = { (id: String) in app.buttons["chat.planStop.\(id)"] }
        let row = { (id: String) in app.descendants(matching: .any)["chat.planStep.\(id)"].firstMatch }
        let ids = ["read", "check", "compare", "review", "ship"]
        for (index, id) in ids.enumerated() {
            XCTAssertTrue(stop(id).exists)
            XCTAssertTrue(stop(id).label.hasPrefix("Step \(index + 1) of 5:"))
            if index > 0 {
                XCTAssertLessThan(stop(ids[index - 1]).frame.midX, stop(id).frame.midX)
                XCTAssertEqual(stop(ids[index - 1]).frame.midY, stop(id).frame.midY, accuracy: 1)
            }
        }
        let folded = app.buttons["chat.planFolded"]
        XCTAssertTrue(folded.label.contains("2 of 5"), "the folded header exposes the active step's position")
        XCTAssertTrue(folded.label.contains("Check the totals"), "the folded header names the active step")
        XCTAssertTrue(stop("read").label.hasSuffix("Done"))
        XCTAssertTrue(stop("ship").label.hasSuffix("Pending"))
        XCTAssertFalse(row("compare").exists, "upcoming steps are stops, not extra rows")
        stop("read").tap()
        XCTAssertTrue(row("read").waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Read the importer"].isHittable)
        app.buttons["chat.planOpen"].tap()
        stop("ship").tap()
        XCTAssertTrue(row("ship").waitForExistence(timeout: 5))
        app.buttons["chat.planOpen"].tap()
        XCTAssertTrue(stop("read").waitForExistence(timeout: 5))
    }

    func testTimelineOnlyAndHiddenPreferences() {
        let app = launch()
        app.buttons["Configure plan display"].tap()
        app.buttons["Timeline only"].tap()
        XCTAssertTrue(app.buttons["chat.planStop.check"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Check the totals"].exists)
        app.buttons["Configure plan display"].tap()
        app.buttons["Hide entirely"].tap()
        XCTAssertFalse(app.buttons["chat.planFolded"].exists)
        XCTAssertFalse(app.buttons["chat.planStop.check"].exists)
    }
}
