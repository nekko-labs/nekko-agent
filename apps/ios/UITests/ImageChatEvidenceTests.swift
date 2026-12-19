import XCTest

/// Synthetic native evidence; no provider, relay, downloads or hardware authorization.
/// Parent runs on the final source ref with the existing native-mode-evidence workflow.
final class ImageChatEvidenceTests: XCTestCase {
    @MainActor
    func testImageChatControlsGenerationAndExistingPhotoViewer() throws {
        let app = launch()
        // The + menu's Mode rows pick the kind (the Chat/Image toggle is gone).
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        // Mode sits last in the + menu and opens in place.
        app.buttons["newChat.mode"].tap()
        let kind = app.buttons["newChat.kind.photo"]
        XCTAssertTrue(kind.waitForExistence(timeout: 5))
        kind.tap()
        capture("ImageChat-kind-local-only", app)
        // Switching to Photo opens its Configurations panel by itself.
        let model = app.buttons["imageChat.model"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        model.tap()
        app.buttons["FLUX local"].tap()
        capture("ImageChat-model-and-parameters", app)
        app.buttons["media.done"].tap()
        let start = app.buttons["newChat.start"]
        XCTAssertTrue(start.isEnabled)
        start.tap()
        let photo = app.buttons["chat.photo"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 15), "The signed image turn renders its assistant attachment")
        capture("ImageChat-generated-assistant-attachment", app)
        photo.tap()
        capture("ImageChat-existing-authorized-photo-viewer", app)
    }

    /// Edit under a made picture puts it in the message box; Send makes the edit (images + size, signed).
    @MainActor
    func testEditAMadePicture() throws {
        let app = launch()
        // The + menu's Mode rows pick the kind (the Chat/Image toggle is gone).
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        // Mode sits last in the + menu and opens in place.
        app.buttons["newChat.mode"].tap()
        let kind = app.buttons["newChat.kind.photo"]
        XCTAssertTrue(kind.waitForExistence(timeout: 5))
        kind.tap()
        // Switching to Photo opens its Configurations panel by itself.
        let model = app.buttons["imageChat.model"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        model.tap()
        app.buttons["FLUX local"].tap()
        app.buttons["media.done"].tap()
        app.buttons["newChat.start"].tap()
        let edit = app.buttons["chat.editPicture"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 15), "A made picture offers Edit")
        capture("ImageChat-made-picture-with-edit", app)
        edit.tap()
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("Make the sky orange")
        capture("ImageChat-edit-attached-in-composer", app)
        app.buttons["Send"].tap()
        // The edit is a second made picture, with its own Edit.
        let two = expectation(for: NSPredicate(format: "count == 2"), evaluatedWith: app.buttons.matching(identifier: "chat.editPicture"))
        wait(for: [two], timeout: 15)
        capture("ImageChat-edited-picture", app)
    }

    @MainActor
    func testOlderHostExplicitlyDisallowsImageGeneration() throws {
        let app = launch(["-imageOldHost"])
        // The + menu's Mode rows pick the kind (the Chat/Image toggle is gone).
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        // Mode sits last in the + menu and opens in place.
        app.buttons["newChat.mode"].tap()
        let kind = app.buttons["newChat.kind.photo"]
        XCTAssertTrue(kind.waitForExistence(timeout: 5))
        kind.tap()
        XCTAssertFalse(app.buttons["newChat.start"].isEnabled)
        let error = app.staticTexts["imageChat.error"]
        for _ in 0..<4 where !error.exists { app.swipeUp() }
        XCTAssertTrue(app.staticTexts["imageChat.error"].waitForExistence(timeout: 5))
        capture("ImageChat-older-host-no-text-fallback", app)
    }

    @MainActor
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-uiTestNewChat", "-uiTestImageChat", "-onboardingDone", "YES", "-onThisIPhone", "NO", "-theme", "nekko-plum", "-splash", "NO"] + extra
        app.launch()
        return app
    }

    @MainActor
    private func capture(_ name: String, _ app: XCUIApplication) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
