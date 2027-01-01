import XCTest

/// Answering a waiting automation (#5806) over an in-memory computer.
@MainActor
final class AutomationQuestionTests: XCTestCase {
    func testAQuestionIsShownWholeAndAnswered() {
        let app = launch(["-uiTestAutomationWaiting"])
        XCTAssertTrue(app.staticTexts["Needs you"].waitForExistence(timeout: 10))
        attach(app, "waiting-list")
        app.staticTexts["Send the invoice to Mori Design?"].tap()
        XCTAssertTrue(app.staticTexts["question.text"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["question.text"].label.contains("¥330,000, due on January 31."))
        attach(app, "waiting-question")
        app.buttons.matching(identifier: "question.file").firstMatch.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Design work, December'")).firstMatch.waitForExistence(timeout: 5))
        attach(app, "waiting-file")
        app.buttons["preview.done"].tap()
        XCTAssertTrue(app.buttons["question.yes"].waitForExistence(timeout: 5))
        app.buttons["question.yes"].tap()
        XCTAssertTrue(app.staticTexts["Post this update?"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Send the invoice to Mori Design?"].exists, "answered")
    }

    func testAChangedQuestionIsLookedAtAgainBeforeAnAnswer() {
        let app = launch(["-uiTestAutomationWaiting"])
        XCTAssertTrue(app.staticTexts["Post this update?"].waitForExistence(timeout: 10))
        app.staticTexts["Post this update?"].tap()
        let edit = app.textViews["question.edit"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        attach(app, "waiting-edit")
        app.buttons["question.yes"].tap()
        XCTAssertTrue(app.buttons["question.look"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["question.yes"].exists, "no yes to what is not on screen")
        attach(app, "waiting-changed")
        app.buttons["question.look"].tap()
        XCTAssertTrue(app.staticTexts["Post this new update?"].waitForExistence(timeout: 5))
        XCTAssertEqual(edit.value as? String, "Version 2 is out today.")
        XCTAssertTrue(app.buttons["question.yes"].exists)
    }

    func testWhatCannotBeShownOffersNoYes() {
        let app = launch(["-uiTestAutomationWaiting"])
        XCTAssertTrue(app.staticTexts["Run this on the server?"].waitForExistence(timeout: 10))
        app.staticTexts["Run this on the server?"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["question.blocked"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["question.yes"].exists)
        XCTAssertTrue(app.buttons["question.no"].isHittable)
        attach(app, "waiting-blocked")
    }

    func testAnOlderComputerSaysWhereToAnswer() {
        let app = launch(["-uiTestAutomationWaitingOldComputer"])
        XCTAssertTrue(app.staticTexts["Update Nekko Agent on Studio Mac to change automations from this phone."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any)["automations.waiting"].exists, "nothing to answer from here")
        attach(app, "waiting-old-computer")
    }

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "computer", "-AppleLanguages", "(en)",
                               "-uiTestAutomationOffice"] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
