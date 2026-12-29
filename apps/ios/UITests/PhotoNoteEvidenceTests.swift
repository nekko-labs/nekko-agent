import XCTest

/// #6060: a photo in the box for a model that can't see it says so before Send, in a chat and in New chat.
/// In-memory fixtures only. Runs unchanged on the base revision: it photographs first, then asserts.
@MainActor
final class PhotoNoteEvidenceTests: XCTestCase {
    func testAChatSwitchesToTheModelThatSees() {
        let app = launch(["-photoBlind"])
        XCTAssertTrue(app.descendants(matching: .any)["composer.photos"].firstMatch.waitForExistence(timeout: 20))
        let note = app.staticTexts["composer.photoNote"]
        let shown = note.waitForExistence(timeout: 5)
        attach(app, "photo-note-chat")
        XCTAssertTrue(shown)
        XCTAssertEqual(note.label, "Qwen3 8B can’t see photos.")
        let use = app.buttons["composer.photoNote.switch"]
        XCTAssertEqual(use.label, "Use Gemma 4 E4B")
        use.tap()
        XCTAssertTrue(note.waitForNonExistence(timeout: 5), "the note goes once the model can see")
    }

    func testNewChatSwitchesToTheModelThatSees() {
        let app = launch(["-photoBlind", "-photoNewChat"])
        XCTAssertTrue(app.descendants(matching: .any)["composer.photos"].firstMatch.waitForExistence(timeout: 20))
        let note = app.staticTexts["composer.photoNote"]
        let shown = note.waitForExistence(timeout: 5)
        attach(app, "photo-note-new-chat")
        XCTAssertTrue(shown)
        app.buttons["composer.photoNote.switch"].tap()
        XCTAssertTrue(note.waitForNonExistence(timeout: 5))
    }

    func testAModelThatLacksItsFileSaysWhereToGetIt() {
        let app = launch(["-photoNeedsFile"])
        let note = app.staticTexts["composer.photoNote"]
        let shown = note.waitForExistence(timeout: 20)
        attach(app, "photo-note-needs-file")
        XCTAssertTrue(shown)
        XCTAssertEqual(app.buttons["composer.photoNote.switch"].label, "Choose another model")
    }

    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-uiTestPhotoPreviews", "-onboardingDone", "YES", "-theme", "nekko-plum", "-splash", "<false/>", "-appLock", "NO", "-onThisIPhone", "NO"] + args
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
