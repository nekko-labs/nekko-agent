import XCTest

/// #5140: the Configurations sheet with the computer's saved configurations, on an in-memory chat in Phil's. Runs
/// unchanged on the base revision for the before shots: it photographs the sheet first and only
/// touches pills when they exist.
@MainActor
final class SavedModesEvidenceTests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-expertMode", "YES", "-theme", "nekko-plum", "-splash", "NO",
                               "-uiTestPhotoPreviews", "-photoOnly", "-uiTestSavedModes", "-appLock", "NO",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func openSheet(_ app: XCUIApplication) -> Bool {
        let mode = app.buttons["chat.configurations"]
        guard mode.waitForExistence(timeout: 15) else { return false }
        mode.tap()
        return app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5)
    }

    func testSavedModesEvidence() {
        let app = launch()
        XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
        attach(app, "saved-modes-line")
        let line = app.buttons["chat.configurations"].value as? String
        guard openSheet(app) else { return }
        attach(app, "saved-modes-sheet")

        let phils = app.buttons["configurations.pill.phils"]
        guard phils.waitForExistence(timeout: 3) else { return }
        XCTAssertEqual(line, "Phil's, worktree, no restrictions, high")

        phils.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["Rename"].waitForExistence(timeout: 5))
        attach(app, "saved-modes-context-menu")
        app.buttons["Rename"].tap()
        XCTAssertTrue(app.alerts["Rename configuration"].waitForExistence(timeout: 5))
        app.alerts.buttons["Cancel"].tap()

        app.buttons["configurations.pill.risky-business"].tap()
        XCTAssertTrue(app.staticTexts["This configuration runs in a Sandbox, which is set up on the computer. The chat keeps its other settings."].waitForExistence(timeout: 5))
        attach(app, "saved-modes-sandbox-note")
    }

    func testEditedModeEvidence() {
        let app = launch(["-uiTestModeEdited"])
        XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
        let line = app.buttons["chat.configurations"].value as? String
        guard openSheet(app) else { return }
        guard app.buttons["configurations.update"].waitForExistence(timeout: 3) else { return }
        XCTAssertTrue(app.staticTexts["Changed from “Phil's”: effort"].exists)
        XCTAssertEqual(line, "Phil's (edited), worktree, no restrictions, max")
        attach(app, "saved-modes-edited")
        app.buttons["configurations.saveNew"].tap()
        XCTAssertTrue(app.textFields["configurations.saveNew.name"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["configurations.saveNew.name"].value as? String, "Phil's, effort")
        attach(app, "saved-modes-save-new")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
