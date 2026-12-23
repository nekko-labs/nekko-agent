import XCTest

/// No paired computer, network or user data: the real New chat with a seeded draft.
@MainActor
final class NewChatChoicesTests: XCTestCase {
    /// Overlaid unchanged on base and head by native-mode-evidence.yml. Select by wire ID, never renamed text.
    func testPermissionChoiceEvidence() {
        let app = launch()
        let picker = app.buttons["newChat.tools"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10))
        attach(app, "permission-new-chat")
        for raw in ["ask", "guardrails", "yolo"] {
            picker.tap()
            for choice in ["ask", "guardrails", "yolo"] {
                XCTAssertTrue(app.buttons["tools.\(choice)"].waitForExistence(timeout: 3))
            }
            attach(app, "permission-choices-\(raw)")
            app.buttons["tools.\(raw)"].tap()
            // The same harness runs on cdd7340d4, which has no warning sheet.
            let confirm = app.buttons["yoloWarning.confirm"]
            if raw == "yolo", confirm.waitForExistence(timeout: 5) {
                attach(app, "permission-no-restrictions-warning")
                confirm.tap()
                expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: confirm)
                waitForExpectations(timeout: 5)
            }
            XCTAssertFalse((picker.value as? String ?? "").isEmpty)
            attach(app, "permission-selected-\(raw)")
        }
    }

    func testMessageActionsAboveWorkspaceSettings() {
        let app = launch()
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        let folder = app.buttons["newChat.folder"]
        for id in ["newChat.mode", "composer.voiceConversation", "newChat.start"] {
            let control = app.buttons[id]
            XCTAssertTrue(control.exists, id)
            XCTAssertEqual(control.frame.midY, add.frame.midY, accuracy: 1, id)
        }
        XCTAssertTrue(folder.isHittable)
        XCTAssertGreaterThanOrEqual(folder.frame.minY, add.frame.maxY)
        // The shelf under the box: the folder, then approvals and the model, whose value is the effort (#5122).
        XCTAssertGreaterThanOrEqual(app.buttons["newChat.tools"].frame.minY, folder.frame.maxY - 1)
        XCTAssertEqual(app.buttons["newChat.tools"].frame.midY, app.buttons["newChat.model"].frame.midY, accuracy: 1)
    }

    /// Shots come before the assertions, so the base revision still yields its "before" pictures.
    func testComposerRestsInTheLowerMiddle() {
        let app = launch()
        let prompt = app.textViews["newChat.prompt"]
        let add = app.buttons["newChat.add"]
        let model = app.buttons["newChat.model"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        attach(app, "iphone-new-chat-position")
        let page = app.windows.firstMatch.frame
        XCTAssertGreaterThan(prompt.frame.minY, page.midY)
        XCTAssertLessThan(model.frame.maxY, page.minY + page.height * 0.85)

        add.tap()
        let photos = app.buttons["newChat.photos"]
        XCTAssertTrue(photos.waitForExistence(timeout: 5))
        attach(app, "iphone-new-chat-position-add")
        XCTAssertLessThan(photos.frame.maxY, add.frame.minY)
        photos.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 0, dy: -200)).tap()
        XCTAssertTrue(photos.waitForNonExistence(timeout: 5))

        prompt.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        attach(app, "iphone-new-chat-position-keyboard")
        XCTAssertLessThanOrEqual(model.frame.maxY, keyboard.frame.minY)
        prompt.typeText(Array(repeating: "A long draft keeps its place on the page.", count: 14).joined(separator: " "))
        attach(app, "iphone-new-chat-position-long-draft")
        XCTAssertTrue(prompt.isHittable)
    }

    func testConcreteChoicesAndIndependentRecommendations() {
        let app = launch()
        // The effort rides on the model chip (#5122): its value is the level, and the model sheet holds the slider.
        let effort = app.buttons["newChat.model"]
        XCTAssertTrue(effort.waitForExistence(timeout: 10))
        // Nothing chosen yet: the computer's default, with the model's own recommendation in the sheet.
        XCTAssertEqual(effort.value as? String, "Computer default")
        attach(app, "iphone-new-chat-after")
        effort.tap()
        let recommended = app.staticTexts["Medium (Recommended)"]
        XCTAssertTrue(recommended.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Computer default"].exists)
        attach(app, "iphone-effort-after")
        let slider = app.descendants(matching: .any)["modelEffort.slider"].firstMatch
        XCTAssertTrue(slider.isHittable)
        slider.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).press(
            forDuration: 0.15, thenDragTo: slider.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)))
        XCTAssertEqual(slider.value as? String, "Low")
        XCTAssertTrue(recommended.exists, "Saving Low must not move Recommended or dismiss the slider")
        app.buttons["Done"].tap()
        XCTAssertEqual(effort.value as? String, "Low")
        app.buttons["newChat.tools"].tap()
        XCTAssertFalse(app.buttons["Computer default"].exists)
        attach(app, "iphone-tools-after")
        app.buttons["tools.yolo"].tap()
        // Turning No restrictions on warns first (decision 0054).
        XCTAssertTrue(app.buttons["yoloWarning.confirm"].waitForExistence(timeout: 5))
        app.buttons["yoloWarning.confirm"].tap()
        XCTAssertEqual(app.buttons["newChat.tools"].value as? String, "No restrictions")
        app.buttons["newChat.tools"].tap()
        XCTAssertTrue(app.buttons["tools.guardrails"].exists)
        app.buttons["tools.yolo"].tap()
    }

    func testMascotLaughRestartsAndReturnsToIdle() { checkLaugh(reduced: false) }
    func testReducedMotionStillShowsLaugh() { checkLaugh(reduced: true) }

    private func checkLaugh(reduced: Bool) {
        let app = launch(reduced ? ["-uiTestReduceMotion"] : [])
        let cat = app.buttons["newChat.mascot"]
        XCTAssertTrue(cat.waitForExistence(timeout: 10))
        cat.tap()
        XCTAssertEqual(cat.value as? String, "Laughing")
        cat.tap()
        XCTAssertEqual(cat.value as? String, "Laughing")
        attach(app, reduced ? "iphone-laugh-reduced-motion" : "iphone-laugh")
        let idle = NSPredicate(format: "value == %@", "Idle")
        expectation(for: idle, evaluatedWith: cat)
        waitForExpectations(timeout: 4)
    }

    /// The same fixture and assertions are overlaid on the unchanged base for evidence.
    func testAutomaticRoutingAndManualOverride() {
        let app = launch(["-uiTestAutomatic"])
        let computer = app.buttons["newChat.computer"]
        XCTAssertTrue(computer.waitForExistence(timeout: 10))
        if ProcessInfo.processInfo.environment["NEKKO_AUTOMATIC_BASELINE"] != "1" {
            let picked = NSPredicate(format: "label CONTAINS %@", "Auto · Studio Mac")
            expectation(for: picked, evaluatedWith: computer)
            waitForExpectations(timeout: 10)
            XCTAssertTrue(app.staticTexts["newChat.auto"].label.contains("MacBook is busy"))
            // Its catalog name once the context ring has read the provider's models, else its id.
            let model = app.buttons["newChat.model"].label
            XCTAssertTrue(model.contains("Qwen3 8B") || model.contains("qwen3:8b"), model)
        }
        attach(app, "automatic-new-chat")
        computer.tap()
        let macbook = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "MacBook")).firstMatch
        XCTAssertTrue(macbook.waitForExistence(timeout: 3))
        attach(app, "automatic-run-on-menu")
        let rename = app.buttons["newChat.computer.rename"]
        if rename.waitForExistence(timeout: 1) {
            rename.tap()
            XCTAssertTrue(app.staticTexts["Only this iPhone sees this name. Leave it empty to use the computer’s own name."].waitForExistence(timeout: 3))
            attach(app, "automatic-rename-alert")
            app.buttons["Cancel"].tap()
            computer.tap()
            XCTAssertTrue(macbook.waitForExistence(timeout: 3))
        }
        macbook.tap()
        XCTAssertFalse(computer.label.contains("Auto"))
        XCTAssertFalse(app.staticTexts["newChat.auto"].exists)
        attach(app, "automatic-manual-macbook")
    }

    func testAutomaticAllBusyFallback() {
        let app = launch(["-uiTestAutomatic", "-uiTestAllBusy"])
        let computer = app.buttons["newChat.computer"]
        XCTAssertTrue(computer.waitForExistence(timeout: 10))
        if ProcessInfo.processInfo.environment["NEKKO_AUTOMATIC_BASELINE"] != "1" {
            let line = app.staticTexts["newChat.auto"]
            let fallback = NSPredicate(format: "label CONTAINS %@", "Every computer is busy")
            expectation(for: fallback, evaluatedWith: line)
            waitForExpectations(timeout: 10)
            XCTAssertTrue(computer.label.contains("MacBook"))
        }
        attach(app, "automatic-all-busy")
    }

    func testAutomaticStartWaitsForProbe() throws {
        guard ProcessInfo.processInfo.environment["NEKKO_AUTOMATIC_BASELINE"] != "1" else { throw XCTSkip("Before state has no Automatic") }
        let app = launch(["-uiTestAutomatic", "-uiTestSlowAuto"])
        let line = app.staticTexts["newChat.auto"]
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        XCTAssertTrue(line.label.contains("Finding a free computer"))
        XCTAssertFalse(app.buttons["newChat.start"].isEnabled)
        let picked = NSPredicate(format: "label CONTAINS %@", "MacBook is busy")
        expectation(for: picked, evaluatedWith: line)
        waitForExpectations(timeout: 20)
        XCTAssertTrue(app.buttons["newChat.start"].isEnabled)
    }

    private func option(_ title: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ AND NOT identifier BEGINSWITH %@", title, "newChat.")).firstMatch
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", "computer", "-AppleLanguages", "(en)", "-uiTestNewChat", "-expertMode", "YES",
                               "-skipYoloWarning", "NO"] + extra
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
