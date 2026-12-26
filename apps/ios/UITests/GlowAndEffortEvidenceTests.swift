import XCTest

/// The turn glow beside the message box (#5614) and the effort slider's dots (#5615). The before shots come from
/// the same launch arguments on the base revision.
@MainActor
final class GlowAndEffortEvidenceTests: XCTestCase {
    func testGlowBesideTheBox() {
        for theme in ["light", "dark"] {
            let app = launch(theme, ["-uiTestChatRefresh"])
            let field = app.textViews["chat.message"]
            XCTAssertTrue(field.waitForExistence(timeout: 15))
            settle()
            attach(app, "glow-your-turn-\(theme)")
            field.tap()
            field.typeText("One line\nand another\nand a third\nand a fourth")
            settle()
            attach(app, "glow-tall-draft-keyboard-\(theme)")
            app.terminate()

            let working = launch(theme, ["-uiTestChatRefresh", "-refreshStream"])
            XCTAssertTrue(working.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch.waitForExistence(timeout: 20))
            settle()
            attach(working, "glow-agents-turn-\(theme)")
            working.terminate()
        }
    }

    /// Both ends are one light across the width, with no brighter frame around the middle.
    func testTheGlowHasNoFrame() {
        for theme in ["dark", "light"] {
            let new = launch(theme, ["-uiTestNewChat"])
            XCTAssertTrue(new.buttons["newChat.model"].waitForExistence(timeout: 15))
            settle()
            attach(new, "no-frame-new-chat-\(theme)")
            new.terminate()

            let chat = launch(theme, ["-uiTestChatRefresh"])
            XCTAssertTrue(chat.textViews["chat.message"].waitForExistence(timeout: 15))
            settle()
            attach(chat, "no-frame-your-turn-\(theme)")
            chat.terminate()

            let working = launch(theme, ["-uiTestChatRefresh", "-refreshStream"])
            XCTAssertTrue(working.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch.waitForExistence(timeout: 20))
            settle()
            attach(working, "no-frame-agents-turn-\(theme)")
            working.terminate()
        }
    }

    /// The agent's end moving like quiet northern lights, over two scenes. The motion itself is in the recording.
    func testTheGlowMoves() {
        for theme in ["light", "dark"] {
            let app = launch(theme, ["-uiTestChatRefresh", "-refreshStream"])
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch.waitForExistence(timeout: 20))
            for i in 0..<5 {
                attach(app, "curtain-\(theme)-\(i)")
                Thread.sleep(forTimeInterval: 5)
            }
            app.terminate()
        }
    }

    func testEffortDots() {
        for theme in ["light", "dark"] {
            let app = launch(theme, ["-uiTestNewChat", "-expertMode", "YES"])
            let model = app.buttons["newChat.model"]
            XCTAssertTrue(model.waitForExistence(timeout: 15))
            model.tap()
            let slider = app.descendants(matching: .any)["modelEffort.slider"].firstMatch
            XCTAssertTrue(slider.waitForExistence(timeout: 5))
            for (name, x) in [("lowest", 0.01), ("highest", 0.99), ("middle", 0.5)] {
                slider.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).tap()
                settle()
                attach(app, "effort-\(name)-\(theme)")
            }
            // A tap on a level behind the handle goes back to it.
            let middle = slider.value as? String
            slider.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).tap()
            XCTAssertNotEqual(slider.value as? String, middle)
            app.terminate()
        }
    }

    private func settle() { Thread.sleep(forTimeInterval: 1) }

    private func launch(_ theme: String, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO", "-appLock", "NO",
                               "-firstPromptIntroSeen", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
