import XCTest

@MainActor
final class DraftSelectionTests: XCTestCase {
    func testSessionAndNewDraftOpenTheirOwnComposers() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                               "-theme", "light", "-AppleLanguages", "(en)"]
        app.launch()
        let newChat = app.navigationBars["Agents"].buttons["New chat"]
        let prompt = app.input("newChat.prompt")
        let reply = app.input("chat.message")
        // The unsent message waits in the slim bar under the list.
        let draftRow = app.buttons["agents.compose"]
        let text = "Keep this unsent New prompt"

        XCTAssertTrue(newChat.waitForExistence(timeout: 10))
        XCTAssertFalse(draftRow.label.contains(text))
        newChat.tap()
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText(text)
        expectValue(text, in: prompt)
        backToChats(app, newChat)

        let group = app.buttons["chats.group.status:draft"]
        XCTAssertTrue(group.waitForExistence(timeout: 5))
        if group.value as? String == "Collapsed" { group.tap() }
        let session = app.staticTexts["A new idea"]
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        attach(app, "draft-selection-list")
        session.tap()
        expectValue("Reply only in A new idea", in: reply)
        XCTAssertFalse(prompt.exists)
        attach(app, "draft-selection-session")
        backToChats(app, newChat)

        XCTAssertTrue(draftRow.waitForExistence(timeout: 5))
        XCTAssertTrue(draftRow.label.contains(text))
        draftRow.tap()
        expectValue(text, in: prompt)
        XCTAssertFalse(reply.exists)
        attach(app, "draft-selection-local-row")
        backToChats(app, newChat)
        newChat.tap()
        expectValue(text, in: prompt)
        attach(app, "draft-selection-toolbar-new")
    }

    /// A large iPhone turned sideways swaps the list for two panes; the open composer must come along.
    func testTurningThePhoneKeepsTheOpenComposer() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        defer { XCUIDevice.shared.orientation = .portrait }
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestReset", "YES",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                               "-theme", "light", "-AppleLanguages", "(en)"]
        app.launch()
        let bar = app.buttons["agents.compose"]
        let prompt = app.input("newChat.prompt")
        let text = "Typed before turning"
        XCTAssertTrue(bar.waitForExistence(timeout: 10))
        bar.tap()
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText(text)
        expectValue(text, in: prompt)
        XCUIDevice.shared.orientation = .landscapeLeft
        expectValue(text, in: prompt)
        attach(app, "draft-rotation-sideways")
        XCUIDevice.shared.orientation = .portrait
        expectValue(text, in: prompt)
        attach(app, "draft-rotation-upright")
    }

    private func expectValue(_ text: String, in element: XCUIElement) {
        expectation(for: NSPredicate(format: "exists == true AND value == %@", text), evaluatedWith: element)
        waitForExpectations(timeout: 8)
    }

    private func backToChats(_ app: XCUIApplication, _ newChat: XCUIElement) {
        // The composer minimizes with its down arrow; a chat goes back with the bar's back button.
        let minimize = app.buttons["newChat.minimize"]
        if minimize.exists { minimize.tap() } else { app.navigationBars.firstMatch.buttons.element(boundBy: 0).tap() }
        XCTAssertTrue(newChat.waitForExistence(timeout: 5))
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
