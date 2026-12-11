import XCTest

/// The phone composer on iPhone, the reference for Android: Agents with the slim bar, the open New chat,
/// three typed lines, a chat's composer and the model menu, in light and dark. In-memory fixtures only.
@MainActor
final class ComposerParityEvidenceTests: XCTestCase {
    func testLight() { run("light") }
    func testDark() { run("dark") }

    private func run(_ theme: String) {
        continueAfterFailure = true
        let app = launch(theme, ["-uiTestNewChat", "-uiTestDraftSelection"])
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1)
        attach(app, "\(theme)-1-agents-slim")
        bar.tap()
        let prompt = app.textViews["newChat.prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        Thread.sleep(forTimeInterval: 1.5)
        attach(app, "\(theme)-2-new-chat-open")
        prompt.typeText("Tidy up the settings page\nand fix the spacing between rows\nthen run the tests")
        Thread.sleep(forTimeInterval: 0.8)
        attach(app, "\(theme)-3-new-chat-three-lines")
        let model = app.buttons["newChat.model"]
        if model.exists {
            model.tap()
            Thread.sleep(forTimeInterval: 1.2)
            attach(app, "\(theme)-4-model-menu")
        }
        app.terminate()

        let chat = launch(theme, ["-uiTestPhotoPreviews"])
        let field = chat.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        field.typeText("Tidy up the settings page")
        Thread.sleep(forTimeInterval: 1)
        attach(chat, "\(theme)-5-chat-composer")
        chat.terminate()
    }

    private func launch(_ theme: String, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO",
                               "-appLock", "NO", "-AppleLanguages", "(en)"] + extra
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
