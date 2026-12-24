import XCTest

/// No paired computer, network or user data: the real New chat with a seeded draft.
@MainActor
final class NewChatChoicesTests: XCTestCase {
    func testPermissionChoiceEvidence() {
        let app = launch()
        let chip = app.buttons["newChat.configurations"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10))
        attach(app, "permission-new-chat")
        app.openNewChatConfigurations()
        app.buttons["configurations.detail.simple"].tap()
        for raw in ["ask", "guardrails", "yolo"] {
            app.buttons["configurations.approvals.\(raw)"].tap()
            if raw == "yolo" {
                let confirm = app.buttons["yoloWarning.confirm"]
                XCTAssertTrue(confirm.waitForExistence(timeout: 5))
                attach(app, "permission-no-restrictions-warning")
                confirm.tap()
                expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: confirm)
                waitForExpectations(timeout: 5)
            }
            XCTAssertTrue(app.buttons["configurations.approvals.\(raw)"].isSelected)
            attach(app, "permission-selected-\(raw)")
        }
        app.buttons["Done"].tap()
        XCTAssertEqual(chip.value as? String, "No restrictions")
    }

    func testMessageActionsAboveWorkspaceSettings() {
        let app = launch()
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        for id in ["newChat.mode", "composer.voiceConversation", "newChat.start"] {
            let control = app.buttons[id]
            XCTAssertTrue(control.exists, id)
            XCTAssertEqual(control.frame.midY, add.frame.midY, accuracy: 1, id)
        }
        // The shelf under the box: Configurations, the model and the context count. Nothing else (#5567).
        let configurations = app.buttons["newChat.configurations"]
        XCTAssertGreaterThanOrEqual(configurations.frame.minY, add.frame.maxY - 1)
        for id in ["newChat.model", "chat.context"] { XCTAssertEqual(app.buttons[id].frame.midY, configurations.frame.midY, accuracy: 1, id) }
        for id in ["newChat.computer", "newChat.folder"] { XCTAssertFalse(app.buttons[id].exists, id) }
        app.openNewChatConfigurations()
        // Advanced keeps the main folder in its Folders list (#5724); Simple has both rows together.
        app.buttons["configurations.detail.simple"].tap()
        XCTAssertTrue(app.buttons["newChat.folder"].waitForExistence(timeout: 5))
        attach(app, "new-chat-configurations")
        XCTAssertLessThan(app.buttons["newChat.computer"].frame.minY, app.buttons["newChat.folder"].frame.minY)
        app.buttons["newChat.folder"].tap()
        XCTAssertTrue(app.buttons["Manage folders"].waitForExistence(timeout: 3))
    }

    /// The chip fills in without the picker, says how much of the limit is spent, and the picker spells it out (#5568, #5571, #5572).
    func testUsageLimitsOnTheChipAndInThePicker() {
        for (theme, spent) in [("dark", "42"), ("light", "83"), ("dark", "100")] {
            let app = launch(["-uiTestLimits", spent], theme: theme)
            let model = app.buttons["newChat.model"]
            XCTAssertTrue(model.waitForExistence(timeout: 10))
            XCTAssertEqual(model.value as? String, "Computer default, Session limit \(spent)% used")
            attach(app, "usage-chip-\(spent)")
            model.tap()
            let limits = app.descendants(matching: .any)["modelPicker.limits"].firstMatch
            XCTAssertTrue(limits.waitForExistence(timeout: 5))
            XCTAssertGreaterThan(limits.frame.minY, app.descendants(matching: .any)["modelEffort.slider"].firstMatch.frame.maxY, "under effort")
            attach(app, "usage-picker-\(spent)")
            app.terminate()
        }
    }

    /// Shots come before the assertions, so the base revision still yields its "before" pictures.
    /// Just above the middle since 2026-12-24 (Philip's screenshot): the prompt line near 45% of the page.
    func testComposerRestsJustAboveTheMiddle() {
        let app = launch()
        let prompt = app.textViews["newChat.prompt"]
        let add = app.buttons["newChat.add"]
        let model = app.buttons["newChat.model"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        attach(app, "iphone-new-chat-position")
        let page = app.windows.firstMatch.frame
        XCTAssertGreaterThan(prompt.frame.midY, page.minY + page.height * 0.38)
        XCTAssertLessThan(prompt.frame.midY, page.minY + page.height * 0.53)
        XCTAssertLessThan(model.frame.maxY, page.minY + page.height * 0.7)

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
        app.openNewChatConfigurations()
        app.buttons["configurations.detail.simple"].tap()
        attach(app, "iphone-tools-after")
        app.buttons["configurations.approvals.yolo"].tap()
        // Turning No restrictions on warns first (decision 0054).
        XCTAssertTrue(app.buttons["yoloWarning.confirm"].waitForExistence(timeout: 5))
        app.buttons["yoloWarning.confirm"].tap()
        app.buttons["Done"].tap()
        XCTAssertEqual(app.buttons["newChat.configurations"].value as? String, "No restrictions")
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
        XCTAssertTrue(app.staticTexts["newChat.auto"].waitForExistence(timeout: 10))
        app.openNewChatConfigurations()
        let computer = app.buttons["newChat.computer"]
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
        XCTAssertTrue(app.staticTexts["newChat.auto"].waitForExistence(timeout: 10))
        app.openNewChatConfigurations()
        let computer = app.buttons["newChat.computer"]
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

    private func launch(_ extra: [String] = [], theme: String = "computer") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-theme", theme, "-AppleLanguages", "(en)", "-uiTestNewChat", "-expertMode", "YES",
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

extension XCUIApplication {
    /// New chat's Configurations sheet, which holds the computer and the folder.
    func openNewChatConfigurations(file: StaticString = #filePath, line: UInt = #line) {
        let chip = buttons["newChat.configurations"]
        XCTAssertTrue(chip.waitForExistence(timeout: 10), file: file, line: line)
        chip.tap()
        XCTAssertTrue(buttons["newChat.computer"].firstMatch.waitForExistence(timeout: 5), file: file, line: line)
    }
}
