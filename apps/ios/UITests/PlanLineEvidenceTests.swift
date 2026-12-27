import XCTest

/// Before and after pictures of the agent's plan (run on both revisions): folded, opened, and with the
/// keyboard up. The before build draws a sheet above the message box, the after build a line at the end
/// of the chat, so each step looks for whichever of the two it finds.
@MainActor
final class PlanLineEvidenceTests: XCTestCase {
    func testPlanFoldedOpenedAndWithTheKeyboard() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestTurnDetails", "-planFixture", "-planDisplay", "balanced", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        let line = app.buttons["chat.planRow"], sheet = app.buttons["chat.planFolded"]
        XCTAssertTrue(line.waitForExistence(timeout: 20) || sheet.waitForExistence(timeout: 5), "the plan shows")
        let toggle = { line.exists ? line : sheet }
        settle()
        shot("plan-1-folded")

        toggle().tap()
        settle()
        shot("plan-2-opened")
        // Fold it again: the open sheet's header or the line itself.
        let fold = app.buttons["chat.planOpen"].exists ? app.buttons["chat.planOpen"] : line
        fold.tap()
        settle()

        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        settle()
        shot("plan-3-folded-keyboard")

        toggle().tap()
        settle()
        shot("plan-4-opened-keyboard")
    }

    private func settle() { Thread.sleep(forTimeInterval: 0.9) }

    private func shot(_ name: String) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }
}
