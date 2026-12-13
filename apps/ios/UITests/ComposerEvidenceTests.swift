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
        // The + menu: attachments, the chat's tools, then New chat opening into the three kinds.
        let newChatRow = chat.buttons["composer.newChat"]
        chat.buttons["composer.add"].tap()
        _ = chat.buttons["composer.newPhoto"].waitForExistence(timeout: 3)
        let opened = newChatRow.waitForExistence(timeout: 3)
        attach(chat, "composer-chat-add-menu")
        if opened {
            XCTAssertTrue(chat.buttons["composer.files"].exists)
            newChatRow.tap()
            XCTAssertTrue(chat.buttons["composer.newVideo"].waitForExistence(timeout: 3))
            attach(chat, "composer-chat-add-menu-new-chat")
        }
        chat.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
        _ = chat.buttons["composer.newChat"].waitForNonExistence(timeout: 3)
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
            // Mode sits last and opens in place (absent on the base revision, whose kinds lead the menu).
            let mode = newChat.buttons["newChat.mode"]
            let hasMode = mode.waitForExistence(timeout: 3)
            attach(newChat, "composer-new-chat-add-menu")
            if hasMode { mode.tap() }
            let photo = newChat.buttons["newChat.kind.photo"]
            XCTAssertTrue(photo.waitForExistence(timeout: 3))
            attach(newChat, "composer-new-chat-mode-open")
            photo.tap()
            add.tap()
            if mode.waitForExistence(timeout: 3) { mode.tap() }
            XCTAssertTrue(newChat.buttons["newChat.kind.photo"].waitForExistence(timeout: 3))
            XCTAssertTrue(newChat.buttons["newChat.kind.photo"].isSelected)
            newChat.buttons["newChat.kind.photo"].tap()
            attach(newChat, "composer-new-chat-image")
        }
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
