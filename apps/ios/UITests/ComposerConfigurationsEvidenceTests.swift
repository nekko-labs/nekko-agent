import XCTest

/// #5417, #5485: the composer in the desktop's layout with saved configurations, in a chat and in New chat,
/// in Simple and Advanced, and the new model picker. In-memory fixtures only; the before shots come from the
/// same launch arguments on the base revision, which has none of these ids.
@MainActor
final class ComposerConfigurationsEvidenceTests: XCTestCase {
    func testChat() {
        for (theme, expert) in [("light", false), ("light", true), ("dark", true)] {
            let tag = "\(theme)-\(expert ? "advanced" : "simple")"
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
            XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
            XCTAssertLessThan(app.buttons["configurations.detail.simple"].frame.minX, app.frame.width / 4, "the switch is at the sheet's top left")
            // Folders is in both views: a value in Simple, a list to change in Advanced (#5707).
            XCTAssertTrue(app.descendants(matching: .any)["configurations.folders"].firstMatch.exists)
            XCTAssertEqual(app.buttons["configurations.pill.phils"].exists, expert, "Simple has no saved configurations")
            if !expert {
                XCTAssertTrue(app.descendants(matching: .any)["configurations.runsOn"].firstMatch.isHittable, "all of Simple fits without scrolling")
                let order = ["run.incognito", "configurations.folders", "configurations.approvals.ask", "configurations.runsOn"]
                    .map { app.descendants(matching: .any)[$0].firstMatch.frame.minY }
                XCTAssertEqual(order, order.sorted(), "Incognito, Folders, Approvals, Runs on")
            }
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
            let tag = "\(theme)-\(expert ? "advanced" : "simple")"
            let app = launch(theme, expert, ["-uiTestPhotoPreviews", "-photoOnly", "-photoNewChat", "-uiTestSavedModes"])
            XCTAssertTrue(app.textViews["newChat.prompt"].waitForExistence(timeout: 15))
            _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
            attach(app, "new-chat-\(tag)")
            let configurations = app.buttons["newChat.configurations"]
            guard configurations.exists else { app.terminate(); continue }
            XCTAssertTrue((configurations.value as? String ?? "").hasPrefix("Phil's"), "a new chat starts in the starred configuration")
            configurations.tap()
            XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
            if expert { app.buttons["newChat.configuration.reviews"].tap() }
            attach(app, "new-chat-configurations-\(tag)")
            app.buttons["Done"].tap()
            XCTAssertTrue((configurations.value as? String ?? "").hasPrefix(expert ? "Reviews" : "Phil's"))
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

    /// #5707: Advanced shows every row of the desktop's Advanced panel, in its groups and order, and each one changes
    /// the chat. The shots scroll down the sheet, then open MCP servers and Skills.
    func testAdvancedShowsEveryDesktopOption() {
        for theme in ["light", "dark"] {
            let app = launch(theme, true, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestSavedModes"])
            let chip = app.buttons["chat.configurations"]
            XCTAssertTrue(chip.waitForExistence(timeout: 15))
            _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
            chip.tap()
            XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
            let any = app.descendants(matching: .any)
            let rows = ["configurations.runOn", "run.gitIsolation", "configurations.folders", "run.memory", "configurations.skills", "configurations.prompts",
                        "run.incognito", "run.readOtherChats", "run.offline", "configurations.approvals", "run.disabledTools", "configurations.mcp",
                        "configurations.connectors", "run.orchestrationMode", "run.toolApproach"]
            let sheet = app.collectionViews.firstMatch
            var page = 0
            // Read as each row comes up: the list drops the ones scrolled past.
            var labels: [String: String] = [:]
            attach(app, "advanced-\(theme)-\(page)")
            for id in rows {
                var tries = 0
                while !(any[id].firstMatch.exists && any[id].firstMatch.isHittable) && tries < 6 {
                    sheet.swipeUp(velocity: .slow)
                    tries += 1
                    page += 1
                    attach(app, "advanced-\(theme)-\(page)")
                }
                let row = any[id].firstMatch
                guard row.exists else { XCTFail("\(id) is in Advanced"); continue }
                labels[id] = row.label
            }
            // The chat's own choices read back: one skill, one saved prompt, Browser off of three servers (Figma is off everywhere).
            XCTAssertTrue(labels["configurations.skills"]?.contains("1 added") == true, "skills: \(labels["configurations.skills"] ?? "no row")")
            XCTAssertTrue(labels["configurations.mcp"]?.contains("1 of 3 on") == true, "mcp: \(labels["configurations.mcp"] ?? "no row")")
            XCTAssertTrue(labels["configurations.connectors"]?.contains("2 of 2 on") == true, "connectors: \(labels["configurations.connectors"] ?? "no row")")
            // Read other chats: on by default, and the switch reaches the chat.
            let read = app.switches["run.readOtherChats"]
            reveal(read, in: sheet, under: app.buttons["Done"])
            XCTAssertEqual(read.value as? String, "1")
            read.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            let off = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "0"), object: read)
            XCTAssertEqual(XCTWaiter.wait(for: [off], timeout: 5), .completed)
            attach(app, "advanced-\(theme)-read-other-chats-off")
            reveal(app.buttons["configurations.mcp"], in: sheet, under: app.buttons["Done"])
            app.buttons["configurations.mcp"].tap()
            XCTAssertTrue(app.switches["switch.files"].waitForExistence(timeout: 5))
            XCTAssertEqual(app.switches["switch.browser"].value as? String, "0")
            XCTAssertFalse(app.switches["switch.figma"].isEnabled, "a server off on the computer stays off here")
            app.switches["switch.browser"].coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            let on = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "1"), object: app.switches["switch.browser"])
            XCTAssertEqual(XCTWaiter.wait(for: [on], timeout: 5), .completed)
            attach(app, "advanced-\(theme)-mcp-servers")
            app.navigationBars["MCP servers"].buttons["Done"].tap()
            XCTAssertTrue(app.navigationBars["MCP servers"].waitForNonExistence(timeout: 5))
            // Skills is above: the list drops it once it is scrolled past.
            reveal(app.buttons["configurations.skills"], in: sheet, under: app.buttons["Done"])
            app.buttons["configurations.skills"].tap()
            XCTAssertTrue(app.buttons["pick.plan"].waitForExistence(timeout: 5))
            app.buttons["pick.plan"].tap()
            let picked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: app.buttons["pick.plan"])
            XCTAssertEqual(XCTWaiter.wait(for: [picked], timeout: 5), .completed)
            attach(app, "advanced-\(theme)-skills")
            app.terminate()
        }
    }

    /// The chip never shows setting icons, in Advanced or Simple (2026-12-24): switching keeps it the same width.
    func testTheChipShowsNoIconsInEitherView() {
        let app = launch("light", true, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestSavedModes"])
        let chip = app.buttons["chat.configurations"]
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
        let advanced = chip.frame.width
        attach(app, "chip-advanced")
        chip.tap()
        let simple = app.buttons["configurations.detail.simple"]
        XCTAssertTrue(simple.waitForExistence(timeout: 5))
        simple.tap()
        app.buttons["Done"].tap()
        XCTAssertTrue(simple.waitForNonExistence(timeout: 5))
        attach(app, "chip-simple")
        XCTAssertEqual(chip.frame.width, advanced, accuracy: 1, "Advanced showed no extra icons")
    }

    /// Swipes the sheet until `element` is on screen: up while it is below, down while it is above (or scrolled away).
    /// It only swipes down while something is above, so the sheet is never pulled shut.
    /// `header` is the sheet's Done: a row under its bar still counts as hittable, and a tap there reaches the bar.
    private func reveal(_ element: XCUIElement, in list: XCUIElement, under header: XCUIElement) {
        for _ in 0..<8 where !(element.exists && element.isHittable && element.frame.midY > header.frame.maxY + 24) {
            if element.exists && element.frame.minY > list.frame.midY { list.swipeUp(velocity: .slow) } else { list.swipeDown(velocity: .slow) }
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
