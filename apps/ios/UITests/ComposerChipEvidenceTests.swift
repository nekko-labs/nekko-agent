import XCTest

/// The composer's bar items (model, folder, Asks first) as buttons, in light and dark, in a chat and in
/// New chat, with the model's menu open in a chat. In-memory fixtures only; runs unchanged on the base
/// revision (through `ios-evidence-local.mjs --preset custom --overlay`) for the before shots.
@MainActor
final class ComposerChipEvidenceTests: XCTestCase {
    func testChipEvidence() {
        for theme in ["light", "dark"] {
            let chat = launch(["-uiTestPhotoPreviews", "-appLock", "NO"], theme: theme)
            XCTAssertTrue(chat.textViews.firstMatch.waitForExistence(timeout: 15))
            XCTAssertTrue(chat.buttons["composer.add"].waitForExistence(timeout: 10))
            _ = chat.buttons["composer.folder"].waitForExistence(timeout: 5)
            attach(chat, "chip-chat-\(theme)")
            let model = chat.buttons["chat.modelEffort"]
            if model.waitForExistence(timeout: 5) {
                model.tap()
                _ = chat.buttons.matching(identifier: "modelEffort.high").firstMatch.waitForExistence(timeout: 3)
                attach(chat, "chip-chat-model-open-\(theme)")
            }
            chat.terminate()

            let newChat = launch(["-uiTestNewChat", "-onThisIPhone", "NO"], theme: theme)
            XCTAssertTrue(newChat.textViews["newChat.prompt"].waitForExistence(timeout: 15))
            _ = newChat.buttons["newChat.folder"].waitForExistence(timeout: 5)
            attach(newChat, "chip-new-chat-\(theme)")
            newChat.terminate()
        }
    }

    private func launch(_ args: [String], theme: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO"] + args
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
