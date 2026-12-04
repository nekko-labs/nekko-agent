import XCTest

/// The base Dark look on the chat list's status fixture (#2405): Dusk neutrals and state tints.
@MainActor
final class DuskTokensEvidenceTests: XCTestCase {
    func testDarkChatStatusEvidence() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatStatus", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "dark"]
        app.launch()
        XCTAssertTrue(app.buttons["chats.mascot"].waitForExistence(timeout: 10))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "dusk-chat-status"
        shot.lifetime = .keepAlways
        add(shot)
    }
}
