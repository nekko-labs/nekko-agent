import XCTest

/// The same seeded Agents list and draft, from an isolated install on both revisions: open the
/// composer from the bar, type, swipe down (or go back), and open it again.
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
        app.buttons["agents.compose"].tap()
        let prompt = app.input("newChat.prompt")
        XCTAssertTrue(prompt.waitForExistence(timeout: 8))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Entry focuses the editor")
        prompt.typeText("Check the build")
        XCTAssertEqual(prompt.value as? String, "Check the build")
        Thread.sleep(forTimeInterval: 1.0)
        attach(app, "anchored-compose")
        // The before revision pushes a page and has no minimize control: stop at the open composer.
        guard app.buttons["newChat.minimize"].exists else { return }
        // Swipe down from the empty space above the composer.
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0)
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5), "Swiping down minimizes to the slim bar")
        Thread.sleep(forTimeInterval: 0.6)
        attach(app, "anchored-minimized")
        XCTAssertTrue(bar.label.contains("Check the build"), "The unsent message stays in the bar")
        bar.tap()
        XCTAssertEqual(prompt.value as? String, "Check the build")
    }

    /// Nekko over the open composer laughs at a tap, and the keyboard stays up.
    func testPerchedNekkoLaughsWithTheKeyboardUp() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 15))
        bar.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        let cat = app.buttons["newChat.mascot"]
        XCTAssertTrue(cat.waitForExistence(timeout: 5), "The perched Nekko is a button")
        Thread.sleep(forTimeInterval: 0.6)
        cat.tap()
        XCTAssertEqual(cat.value as? String, "Laughing")
        attach(app, "anchored-laugh")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "A tap on Nekko leaves the keyboard up")
        expectation(for: NSPredicate(format: "value == %@", "Idle"), evaluatedWith: cat)
        waitForExpectations(timeout: 4)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
