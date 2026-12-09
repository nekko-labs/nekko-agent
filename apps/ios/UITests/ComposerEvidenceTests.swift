import XCTest

/// #2448: the composer's bottom row as the desktop's (+, folder, asks-first, mic beside Send) and
/// New chat's icon-only Chat / Image toggle at the box's top right. In-memory fixtures only.
/// Runs unchanged on the base revision through native-mode-evidence.yml for the before shots:
/// it photographs first and asserts the new controls only when they exist.
@MainActor
final class ComposerEvidenceTests: XCTestCase {
    func testComposerEvidence() {
        let chat = launch(["-uiTestPhotoPreviews", "-appLock", "NO"])
        let field = chat.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        XCTAssertTrue(chat.buttons["composer.add"].waitForExistence(timeout: 10))
        attach(chat, "composer-chat")
        let folder = chat.buttons["composer.folder"]
        if folder.waitForExistence(timeout: 5) {
            XCTAssertTrue(chat.buttons["chat.asksFirst"].exists, "Simple's asks-first icon follows the folder")
            folder.tap()
            XCTAssertTrue(chat.buttons["Files"].waitForExistence(timeout: 5))
            attach(chat, "composer-chat-folder-menu")
        }
        chat.terminate()

        let newChat = launch(["-uiTestNewChat", "-onThisIPhone", "NO"])
        XCTAssertTrue(newChat.textViews["newChat.prompt"].waitForExistence(timeout: 15))
        attach(newChat, "composer-new-chat")
        let add = newChat.buttons["newChat.add"]
        if add.waitForExistence(timeout: 3) {
            XCTAssertTrue(newChat.buttons["newChat.folder"].exists)
            add.tap()
            let photo = newChat.buttons["newChat.kind.photo"]
            XCTAssertTrue(photo.waitForExistence(timeout: 3))
            photo.tap()
            add.tap()
            XCTAssertTrue(newChat.buttons["newChat.kind.photo"].waitForExistence(timeout: 3))
            XCTAssertTrue(newChat.buttons["newChat.kind.photo"].isSelected)
            newChat.buttons["newChat.kind.photo"].tap()
            attach(newChat, "composer-new-chat-image")
        }
    }

    func testNewChatGreetingAndKeyboard() {
        let app = launch(["-uiTestNewChat", "-onThisIPhone", "NO", "-uiTestGreetingIndex", "4", "-AppleLanguages", "(en)"])
        let field = app.textViews["newChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        let greeting = app.staticTexts["What could use a fresh pair of eyes?"]
        XCTAssertTrue(greeting.waitForExistence(timeout: 5))
        XCTAssertTrue(field.isHittable)
        XCTAssertGreaterThan(field.frame.midY, app.frame.height * 0.37)
        XCTAssertLessThan(field.frame.midY, app.frame.height * 0.50)
        attach(app, "composer-new-chat-long-greeting")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        field.typeText("An unsent draft")
        XCTAssertTrue((field.value as? String)?.contains("An unsent draft") == true)
        XCTAssertLessThanOrEqual(field.frame.midY, app.keyboards.firstMatch.frame.minY)
        attach(app, "composer-new-chat-keyboard")
    }

    private func launch(_ args: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-theme", "nekko-plum", "-splash", "NO"] + args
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
