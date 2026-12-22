import XCTest

/// #5417, #5485: the composer in the desktop's layout with saved configurations, in a chat and in New chat,
/// in Simple and Detailed, and the new model picker. In-memory fixtures only; the before shots come from the
/// same launch arguments on the base revision, which has none of these ids.
@MainActor
final class ComposerConfigurationsEvidenceTests: XCTestCase {
    func testChat() {
        for (theme, expert) in [("light", false), ("light", true), ("dark", true)] {
            let tag = "\(theme)-\(expert ? "detailed" : "simple")"
            let app = launch(theme, expert, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestSavedModes"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
            attach(app, "chat-\(tag)")
            let configurations = app.buttons["chat.configurations"]
            guard configurations.exists else { app.terminate(); continue }
            let add = app.buttons["composer.add"].frame
            for id in ["chat.mode", "composer.mic"] { XCTAssertEqual(app.buttons[id].frame.midY, add.midY, accuracy: 1, id) }
            XCTAssertTrue(app.buttons["Send"].exists, "Send is beside the mic at all times")
            for id in ["chat.configurations", "chat.modelEffort", "chat.context"] {
                XCTAssertGreaterThan(app.buttons[id].frame.midY, add.midY, id)
                XCTAssertTrue(app.buttons[id].isHittable, id)
                XCTAssertLessThanOrEqual(app.buttons[id].frame.maxX, app.frame.maxX, id)
            }
            app.textViews.firstMatch.tap()
            app.textViews.firstMatch.typeText("Also run the iOS tests")
            attach(app, "chat-typing-\(tag)")
            XCTAssertTrue(app.buttons["composer.mic"].exists, "the mic stays once something is typed")
            app.buttons["composer.hideKeyboard"].tap()
            configurations.tap()
            XCTAssertTrue(app.navigationBars["Configurations"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.segmentedControls["configurations.detail"].exists)
            attach(app, "configurations-\(tag)")
            app.buttons["Done"].tap()
            app.buttons["chat.mode"].tap()
            XCTAssertTrue(app.buttons["chat.kind.photo"].waitForExistence(timeout: 5))
            attach(app, "chat-mode-menu-\(tag)")
            app.terminate()
        }
    }

    func testNewChat() {
        for (theme, expert) in [("light", false), ("light", true), ("dark", true)] {
            let tag = "\(theme)-\(expert ? "detailed" : "simple")"
            let app = launch(theme, expert, ["-uiTestPhotoPreviews", "-photoOnly", "-photoNewChat", "-uiTestSavedModes"])
            XCTAssertTrue(app.textViews["newChat.prompt"].waitForExistence(timeout: 15))
            _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
            attach(app, "new-chat-\(tag)")
            let configurations = app.buttons["newChat.configurations"]
            guard configurations.exists else { app.terminate(); continue }
            XCTAssertTrue((configurations.value as? String ?? "").hasPrefix("Phil's"), "a new chat starts in the starred configuration")
            configurations.tap()
            XCTAssertTrue(app.navigationBars["Configurations"].waitForExistence(timeout: 5))
            app.buttons["newChat.configuration.reviews"].tap()
            attach(app, "new-chat-configurations-\(tag)")
            app.buttons["Done"].tap()
            XCTAssertTrue((configurations.value as? String ?? "").hasPrefix("Reviews"))
            app.terminate()
        }
    }

    func testModelPicker() {
        for theme in ["light", "dark"] {
            let app = launch(theme, true, ["-uiTestNewChat"])
            let model = app.buttons["newChat.model"]
            XCTAssertTrue(model.waitForExistence(timeout: 15))
            model.tap()
            let slider = app.descendants(matching: .any)["modelEffort.slider"].firstMatch
            guard slider.waitForExistence(timeout: 5) else { attach(app, "model-picker-\(theme)"); app.terminate(); continue }
            slider.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.4)).tap()
            attach(app, "model-picker-\(theme)")
            app.terminate()
        }
    }

    private func launch(_ theme: String, _ expert: Bool, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO", "-appLock", "NO",
                               "-expertMode", expert ? "YES" : "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
