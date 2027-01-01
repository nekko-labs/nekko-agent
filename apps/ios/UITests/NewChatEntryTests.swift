import XCTest

/// Both ways into New chat from Agents with a connected computer: the pencil and the slim bar (#5051).
/// Simulator builds get the iPhone's 1 MB main stack (project.yml), so a view tree too deep for a
/// phone crashes here as it does on one.
@MainActor
final class NewChatEntryTests: XCTestCase {
    func testTimedRelaunchOpensAgentsComposer() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-AppleLanguages", "(en)", "-uiTestTimedReturn"]
        app.launch()
        XCTAssertTrue(app.newChatPrompt.waitForExistence(timeout: 15))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.newChatPrompt.typeText("Keep this draft")
        minimize(app)
        XCTAssertTrue(app.buttons["agents.compose"].label.contains("Keep this draft"))
        app.navigationBars["Agents"].buttons["New chat"].tap()
        XCTAssertTrue(app.newChatPrompt.waitForExistence(timeout: 8))
        XCTAssertEqual(app.newChatPrompt.value as? String, "Keep this draft")
    }

    func testPencilAndSlimBarOpenNewChat() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-AppleLanguages", "(en)", "-uiTestPhoneParity"]
        app.launch()
        let agents = app.navigationBars["Agents"]
        XCTAssertTrue(agents.waitForExistence(timeout: 15))

        agents.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 8), "The pencil opens New chat")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Entry focuses the editor")
        prompt.typeText("Check the build")
        minimize(app)

        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.label.contains("Check the build"), "The unsent message stays in the bar")
        bar.tap()
        XCTAssertTrue(prompt.waitForExistence(timeout: 8), "The slim bar opens New chat")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Entry focuses the editor")
        prompt.typeText(" today")
        XCTAssertEqual(prompt.value as? String, "Check the build today")
        minimize(app)

        bar.tap()
        XCTAssertTrue(prompt.waitForExistence(timeout: 8), "New chat opens again")
        XCTAssertEqual(prompt.value as? String, "Check the build today")
    }

    /// A long message scrolls under the finger; only at its top does a swipe down minimize the composer (#5574).
    func testSwipeDownInTheMessageScrollsItFirst() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-AppleLanguages", "(en)", "-uiTestPhoneParity"]
        app.launch()
        XCTAssertTrue(app.navigationBars["Agents"].waitForExistence(timeout: 15))
        app.navigationBars["Agents"].buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 8))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        prompt.typeText((1...14).map { "Line \($0)" }.joined(separator: "\n"))
        attach(app, "swipe-1-long-message")
        let from = prompt.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        func swipe() { from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 300))) }
        swipe()
        XCTAssertFalse(app.buttons["agents.compose"].waitForExistence(timeout: 1), "the text scrolled and the composer stayed")
        XCTAssertTrue(prompt.isHittable)
        attach(app, "swipe-2-text-at-top")
        swipe()
        XCTAssertTrue(app.buttons["agents.compose"].waitForExistence(timeout: 5), "at the top of the text the swipe minimizes")
        attach(app, "swipe-3-minimized")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func minimize(_ app: XCUIApplication) {
        app.buttons["newChat.minimize"].tap()
        XCTAssertTrue(app.buttons["agents.compose"].waitForExistence(timeout: 5), "Minimizing returns to the slim bar")
    }
}
