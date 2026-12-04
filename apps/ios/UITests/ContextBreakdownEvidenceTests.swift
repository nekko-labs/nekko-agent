import XCTest

/// New chat and the chat composer laid out like the desktop, with the context ring on both and
/// its breakdown sheet (nekko-designs/phone-chat-like-desktop-design.html). In-memory fixtures only.
@MainActor
final class ContextBreakdownEvidenceTests: XCTestCase {
    func testContextRingEvidence() { run(expert: false) }

    /// Expert writes the count beside the ring.
    func testContextRingExpertEvidence() { run(expert: true) }

    private func run(expert: Bool) {
        let mode = ["-expertMode", expert ? "YES" : "NO"]
        let tag = expert ? "-expert" : ""
        let newChat = launch(["-uiTestPhotoPreviews", "-photoNewChat", "-appLock", "NO"] + mode)
        XCTAssertTrue(newChat.textViews["newChat.prompt"].waitForExistence(timeout: 15))
        let newRing = newChat.buttons["chat.context"]
        if newRing.waitForExistence(timeout: 10) {
            XCTAssertTrue(newChat.buttons["newChat.folder"].exists, "the folder sits in the box")
            XCTAssertTrue(newChat.buttons["newChat.tools"].exists, "and the mode after it")
        }
        attach(newChat, "context-new-chat\(tag)")
        if newRing.exists {
            newRing.tap()
            XCTAssertTrue(newChat.staticTexts["Free space"].waitForExistence(timeout: 5))
            XCTAssertTrue(newChat.staticTexts["Your message"].exists, "a new chat counts the draft")
            attach(newChat, "context-new-chat-breakdown\(tag)")
        }
        newChat.terminate()

        let chat = launch(["-uiTestPhotoPreviews", "-appLock", "NO"] + mode)
        XCTAssertTrue(chat.buttons["composer.add"].waitForExistence(timeout: 15))
        let ring = chat.buttons["chat.context"]
        XCTAssertTrue(ring.waitForExistence(timeout: 10))
        attach(chat, "context-chat\(tag)")
        ring.tap()
        if chat.staticTexts["Free space"].waitForExistence(timeout: 5) {
            XCTAssertTrue(chat.staticTexts["Total in use"].exists)
            XCTAssertTrue(chat.staticTexts["Window reported by the model catalog. Usage is estimated."].exists)
        }
        attach(chat, "context-chat-breakdown\(tag)")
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
