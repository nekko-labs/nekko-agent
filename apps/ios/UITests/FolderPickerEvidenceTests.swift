import XCTest

/// #2415: an agent's "Choose the folder…" on the iPhone, the real `FolderPicker` on a fixture
/// (`-uiTestFolderPicker`, no paired computer): the saved folders the chat lacks, light and dark,
/// then a typed path. Screenshots are attached as `folder-picker-<name>`.
final class FolderPickerEvidenceTests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testFolderPickerEvidence() {
        for theme in ["light", "dark"] {
            let app = launch(theme: theme)
            XCTAssertTrue(app.buttons["folders.row"].firstMatch.waitForExistence(timeout: 15), "the saved folders are listed")
            XCTAssertEqual(app.buttons.matching(identifier: "folders.row").count, 3, "the chat's own folders and a checkout are left out")
            XCTAssertFalse(app.staticTexts["calm-teal"].exists)
            RunLoop.current.run(until: Date().addingTimeInterval(1))
            attach(app, "folder-picker-\(theme)")
            if theme == "light" {
                let field = app.textFields["folders.path"]
                field.tap()
                field.typeText("/Users/alex/side-project")
                XCTAssertTrue(app.buttons["folders.add"].isEnabled)
                RunLoop.current.run(until: Date().addingTimeInterval(1))
                attach(app, "folder-picker-typed-path")
            }
            app.terminate()
        }
    }

    private func launch(theme: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-uiTestFolderPicker"]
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
