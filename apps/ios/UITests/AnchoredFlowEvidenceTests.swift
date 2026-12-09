import XCTest

/// The same seeded Agents list and draft, from an isolated install on both revisions.
@MainActor
final class AnchoredFlowEvidenceTests: XCTestCase {
    func testOpenComposerFromAgents() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        let agents = app.navigationBars["Agents"]
        XCTAssertTrue(agents.waitForExistence(timeout: 15))
        attach(app, "anchored-agents")
        let baseline = ProcessInfo.processInfo.environment["NEKKO_ANCHORED_BASELINE"] == "1"
        if baseline {
            agents.buttons["New chat"].tap()
        } else {
            app.buttons["agents.compose"].tap()
        }
        let prompt = app.input("newChat.prompt")
        XCTAssertTrue(prompt.waitForExistence(timeout: 8))
        if baseline { prompt.tap() }
        else { XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Entry focuses the editor") }
        prompt.typeText("Check the build")
        XCTAssertEqual(prompt.value as? String, "Check the build")
        attach(app, "anchored-compose")
        if !baseline {
            app.navigationBars.buttons.element(boundBy: 0).tap()
            XCTAssertTrue(app.buttons["chats.newDraft"].waitForExistence(timeout: 5))
            app.buttons["agents.compose"].tap()
            XCTAssertEqual(prompt.value as? String, "Check the build")
        }
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
