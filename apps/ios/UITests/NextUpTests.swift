import XCTest

/// Next up (#5368) over an in-memory computer (`-uiTestNextUp`, `NextUpFixture`): the right overlay opens above the current screen,
/// to-dos in the desktop's order, add, tick off, delete with Undo, and notes with a new one written.
@MainActor
final class NextUpTests: XCTestCase {
    private func launch(theme: String = "light", _ extra: String...) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNextUp", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", theme,
                               "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func todo(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'nextUp.todo.text' AND label == %@", text)).firstMatch
    }

    private func todoTexts(_ app: XCUIApplication) -> [String] {
        app.descendants(matching: .any).matching(identifier: "nextUp.todo.text").allElementsBoundByIndex.map(\.label)
    }

    private func open(_ app: XCUIApplication) {
        let button = app.buttons["nextUp.open"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15))
        button.tap()
        XCTAssertTrue(app.buttons["nextUp.close"].waitForExistence(timeout: 5))
    }

    private func assertDismissed(_ close: XCUIElement, returningTo control: XCUIElement,
                                 file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(control.wait(for: \.isHittable, toEqual: true, timeout: 5),
                      "The underlying screen should be tappable again", file: file, line: line)
        XCTAssertTrue(close.wait(for: \.isHittable, toEqual: false, timeout: 5),
                      "The hidden Close control must not receive taps", file: file, line: line)
    }

    private func drag(_ app: XCUIApplication, from: CGVector, to: CGVector) {
        app.coordinate(withNormalizedOffset: from).press(forDuration: 0.05,
            thenDragTo: app.coordinate(withNormalizedOffset: to))
    }

    func testOpensOverAgentsAndChangesToDosAndNotes() {
        let app = launch()
        open(app)
        XCTAssertTrue(todo(app, "Review the pricing page copy").waitForExistence(timeout: 10), "the computer's to-dos")

        // Open ones in the order added, then done ones.
        XCTAssertEqual(todoTexts(app), ["Review the pricing page copy", "Book the venue for Friday", "Send the March invoice"])
        sleep(1)
        attach(app, "next-up-todos")
        auditAccessibility(app, "next-up-todos")

        // Add one: it lands at the end of the open ones.
        let add = app.textFields["nextUp.addTodo"]
        add.tap()
        add.typeText("Water the plants\n")
        XCTAssertTrue(todo(app, "Water the plants").waitForExistence(timeout: 5))
        XCTAssertEqual(todoTexts(app), ["Review the pricing page copy", "Book the venue for Friday", "Water the plants", "Send the March invoice"])

        // Tick one off: it moves under the open ones, newest done first.
        app.buttons["Mark Review the pricing page copy done"].tap()
        XCTAssertTrue(app.buttons["Mark Review the pricing page copy not done"].waitForExistence(timeout: 5))
        XCTAssertEqual(todoTexts(app), ["Book the venue for Friday", "Water the plants", "Review the pricing page copy", "Send the March invoice"])

        // Delete with Undo.
        todo(app, "Book the venue for Friday").swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        let undo = app.buttons["nextUp.undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 5), "Undo after a delete")
        XCTAssertTrue(undo.isHittable, "Undo must be tappable")
        XCTAssertFalse(todo(app, "Book the venue for Friday").exists)
        attach(app, "next-up-undo")
        undo.tap()
        XCTAssertTrue(todo(app, "Book the venue for Friday").waitForExistence(timeout: 5), "back as it was")
        attach(app, "next-up-restored")

        // Notes: newest edited first, and a new one goes to the top.
        app.buttons["Notes"].firstMatch.tap()
        let notes = app.descendants(matching: .any).matching(identifier: "nextUp.note.text")
        XCTAssertTrue(notes.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue((notes.element(boundBy: 0).value as? String ?? "").hasPrefix("Launch checklist"), "the newest edit first")
        sleep(1)
        attach(app, "next-up-notes")
        auditAccessibility(app, "next-up-notes")
        let write = app.descendants(matching: .any)["nextUp.addNote"]
        write.tap()
        write.typeText("Call the printer about Friday")
        app.buttons["nextUp.saveNote"].tap()
        let first = notes.element(boundBy: 0)
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        let saved = expectation(for: NSPredicate(format: "value BEGINSWITH 'Call the printer'"), evaluatedWith: first)
        wait(for: [saved], timeout: 5)
        attach(app, "next-up-note-added")
    }

    func testSwipeAndDismissOverAgentsAndConversation() {
        continueAfterFailure = false
        let app = launch()
        let group = app.buttons["chats.group.status:done"].firstMatch
        let chat = app.descendants(matching: .any).matching(identifier: "chats.row").firstMatch
        XCTAssertTrue(group.waitForExistence(timeout: 15))
        if !chat.exists { group.tap() }
        let showMore = app.buttons["chats.showMore"].firstMatch
        if showMore.exists { showMore.tap() }
        XCTAssertTrue(chat.waitForExistence(timeout: 5))
        attach(app, "agents-closed")

        let close = app.buttons["nextUp.close"]
        drag(app, from: CGVector(dx: 0.985, dy: 0.44), to: CGVector(dx: 0.47, dy: 0.44))
        XCTAssertTrue(close.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(todo(app, "Review the pricing page copy").waitForExistence(timeout: 5))
        attach(app, "agents-open")
        drag(app, from: CGVector(dx: 0.30, dy: 0.30), to: CGVector(dx: 0.79, dy: 0.30))
        assertDismissed(close, returningTo: chat)
        attach(app, "agents-dismissed")

        chat.tap()
        let back = app.navigationBars.buttons["BackButton"]
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 10))
        attach(app, "conversation-closed")
        drag(app, from: CGVector(dx: 0.985, dy: 0.44), to: CGVector(dx: 0.47, dy: 0.44))
        XCTAssertTrue(close.wait(for: \.isHittable, toEqual: true, timeout: 5))
        attach(app, "conversation-open")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.50)).tap()
        assertDismissed(close, returningTo: back)
        attach(app, "conversation-dismissed")
        open(app)
        close.tap()
        assertDismissed(close, returningTo: back)

        // A shorter XCTest drag can start interactive Back but release before UIKit commits the pop.
        // Start at the left edge and travel across the screen, then assert the actual navigation.
        let menu = app.buttons["chats.menu"].firstMatch
        drag(app, from: CGVector(dx: 0.015, dy: 0.44), to: CGVector(dx: 0.92, dy: 0.44))
        XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 8), "The left-edge swipe should return to Agents")
        XCTAssertFalse(back.exists, "The conversation must no longer be on screen")
        XCTAssertTrue(chat.waitForExistence(timeout: 8))
        attach(app, "agents-after-back")
        menu.tap()
        XCTAssertTrue(app.buttons["panel.library"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["panel.nextUp"].exists)
    }

    /// Nothing kept yet: each tab says so, and where they stay.
    func testEmptyNotebook() {
        let app = launch("-uiTestNextUpEmpty")
        open(app)
        XCTAssertTrue(app.descendants(matching: .any)["nextUp.todos.empty"].waitForExistence(timeout: 15))
        app.buttons["Notes"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["No notes yet. They stay on Studio Mac."].waitForExistence(timeout: 5))
        attach(app, "next-up-empty-notes")
    }

    /// The to-dos and notes in dark (the journey above runs in light).
    func testInDark() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark")
        open(app)
        XCTAssertTrue(todo(app, "Review the pricing page copy").waitForExistence(timeout: 15))
        sleep(1)
        attach(app, "next-up-todos-dark")
        auditAccessibility(app, "next-up-todos-dark")
        app.buttons["Notes"].firstMatch.tap()
        sleep(1)
        attach(app, "next-up-notes-dark")
    }
}
