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
            let checkWidth = expert && theme == "light"
            if checkWidth { XCTAssertTrue(configurations.waitForExistence(timeout: 15)) }
            guard configurations.exists else { app.terminate(); continue }
            if checkWidth { checkChipWidth(configurations, in: app) }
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
            // The list is lazy: a row that has scrolled away is gone, so each label is read while its row is on screen.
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
                XCTAssertTrue(any[id].firstMatch.exists, "\(id) is in Advanced")
                if ["configurations.skills", "configurations.mcp", "configurations.connectors"].contains(id) { labels[id] = any[id].firstMatch.label }
            }
            // The chat's own choices read back: one skill, one saved prompt, Browser off of three servers (Figma is off everywhere).
            for (id, value) in [("configurations.skills", "1 added"), ("configurations.mcp", "1 of 3 on"), ("configurations.connectors", "2 of 2 on")] {
                XCTAssertTrue(labels[id, default: ""].contains(value), "\(id) reads \(labels[id, default: "nothing"])")
            }
            // Read other chats: on by default, and the switch reaches the chat.
            let read = app.switches["run.readOtherChats"]
            reveal(read, in: sheet)
            XCTAssertEqual(read.value as? String, "1")
            read.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
            let off = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "0"), object: read)
            XCTAssertEqual(XCTWaiter.wait(for: [off], timeout: 5), .completed)
            attach(app, "advanced-\(theme)-read-other-chats-off")
            reveal(app.buttons["configurations.mcp"], in: sheet)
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
            reveal(app.buttons["configurations.skills"], in: sheet)
            XCTAssertTrue(app.buttons["configurations.skills"].waitForExistence(timeout: 5))
            app.buttons["configurations.skills"].tap()
            XCTAssertTrue(app.buttons["pick.plan"].waitForExistence(timeout: 5))
            app.buttons["pick.plan"].tap()
            let picked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: app.buttons["pick.plan"])
            XCTAssertEqual(XCTWaiter.wait(for: [picked], timeout: 5), .completed)
            attach(app, "advanced-\(theme)-skills")
            app.terminate()
        }
    }

    /// #5724: New chat's Advanced has the same rows as an open chat, with the computer and the main folder still to
    /// pick, and what is changed there stays with the draft: in the sheet, on the chip and in Simple.
    func testNewChatAdvancedShowsEveryDesktopOption() {
        for theme in ["light", "dark"] {
            let app = launch(theme, true, ["-uiTestPhotoPreviews", "-photoOnly", "-photoNewChat", "-uiTestSavedModes"])
            let chip = app.buttons["newChat.configurations"]
            XCTAssertTrue(chip.waitForExistence(timeout: 15))
            _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
            chip.tap()
            XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
            let any = app.descendants(matching: .any)
            let rows = ["newChat.computer", "run.gitIsolation", "configurations.folders", "run.memory", "configurations.skills", "configurations.prompts",
                        "run.incognito", "run.readOtherChats", "run.offline", "configurations.approvals", "run.disabledTools", "configurations.mcp",
                        "configurations.connectors", "run.orchestrationMode", "run.toolApproach"]
            let sheet = app.collectionViews.firstMatch
            var page = 0
            attach(app, "new-chat-advanced-\(theme)-\(page)")
            for id in rows {
                var tries = 0
                while !(any[id].firstMatch.exists && any[id].firstMatch.isHittable) && tries < 6 {
                    sheet.swipeUp(velocity: .slow)
                    tries += 1
                    page += 1
                    attach(app, "new-chat-advanced-\(theme)-\(page)")
                }
                XCTAssertTrue(any[id].firstMatch.exists, "\(id) is in New chat's Advanced")
            }
            // The worktree is still to choose: nothing has started.
            for id in ["run.readOtherChats", "run.gitIsolation"] {
                let toggle = app.switches[id]
                reveal(toggle, in: sheet)
                XCTAssertTrue(toggle.isEnabled, id)
                let next = toggle.value as? String == "1" ? "0" : "1"
                toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
                let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", next), object: toggle)
                XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 5), .completed, id)
            }
            attach(app, "new-chat-advanced-\(theme)-changed")
            reveal(app.buttons["configurations.folders"], in: sheet)
            app.buttons["configurations.folders"].tap()
            XCTAssertTrue(app.buttons["newChat.folder"].waitForExistence(timeout: 5), "the main folder is picked with the others")
            attach(app, "new-chat-advanced-\(theme)-folders")
            app.navigationBars["Folders"].buttons["Done"].tap()
            let simple = app.buttons["configurations.detail.simple"]
            XCTAssertTrue(simple.waitForExistence(timeout: 5))
            simple.tap()
            XCTAssertTrue(app.buttons["configurations.alsoSet"].waitForExistence(timeout: 5))
            attach(app, "new-chat-advanced-\(theme)-simple")
            app.buttons["Done"].tap()
            XCTAssertTrue(simple.waitForNonExistence(timeout: 5))
            XCTAssertTrue((chip.value as? String ?? "").contains("(edited)"), chip.value as? String ?? "")
            attach(app, "new-chat-advanced-\(theme)-chip")
            app.terminate()
        }
    }

    /// #5724: with the computer offline and its settings never read, New chat's Advanced still has every row, and a
    /// list that lives on the computer says to reconnect.
    func testNewChatAdvancedHasEveryRowWhileOffline() {
        let app = launch("dark", true, ["-uiTestNewChat"])
        let chip = app.buttons["newChat.configurations"]
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        attach(app, "new-chat-offline-composer")
        chip.tap()
        let any = app.descendants(matching: .any)
        XCTAssertTrue(any["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
        let sheet = app.collectionViews.firstMatch
        attach(app, "new-chat-offline-advanced-0")
        for (i, id) in ["newChat.computer", "run.gitIsolation", "configurations.folders", "run.memory", "configurations.skills", "configurations.prompts",
                        "run.incognito", "run.readOtherChats", "run.offline", "configurations.approvals", "run.disabledTools", "configurations.mcp",
                        "configurations.connectors", "run.orchestrationMode", "run.toolApproach"].enumerated() {
            for _ in 0..<6 where !(any[id].firstMatch.exists && any[id].firstMatch.isHittable) { sheet.swipeUp(velocity: .slow) }
            XCTAssertTrue(any[id].firstMatch.exists, "\(id) is in New chat's Advanced while offline")
            if i == 9 || i == 14 { attach(app, "new-chat-offline-advanced-\(i == 9 ? 1 : 2)") }
        }
        reveal(app.buttons["configurations.mcp"], in: sheet)
        app.buttons["configurations.mcp"].tap()
        XCTAssertTrue(app.staticTexts["Reconnect to the computer to see this list."].waitForExistence(timeout: 5))
        attach(app, "new-chat-offline-mcp")
    }

    /// Compare the same empty composer, then restore Advanced before testing its controls.
    private func checkChipWidth(_ chip: XCUIElement, in app: XCUIApplication) {
        let advanced = chip.frame.width
        attach(app, "chip-advanced")
        for view in ["simple", "advanced"] {
            chip.tap()
            let button = app.buttons["configurations.detail.\(view)"]
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            button.tap()
            app.buttons["Done"].tap()
            XCTAssertTrue(button.waitForNonExistence(timeout: 5))
            if view == "simple" {
                attach(app, "chip-simple")
                XCTAssertEqual(chip.frame.width, advanced, accuracy: 1, "Advanced showed no extra icons")
            }
        }
    }

    /// Swipes the sheet until `element` is on screen: up while it is below, down while it is above. One the lazy list
    /// has not made could be either way, so it is looked for to the end of the list first, then back up: swiping down
    /// only on the way to a row above never pulls the sheet shut.
    /// A row half under the sheet's header still counts as hittable, and a tap on its middle lands on the header (Done
    /// closes the sheet), so the middle has to be clear of it.
    private func reveal(_ element: XCUIElement, in list: XCUIElement) {
        let header = XCUIApplication().descendants(matching: .any)["configurations.detail"].firstMatch.frame.maxY
        for (toTheEnd, swipes) in [(true, 3), (false, 8)] {
            for _ in 0..<swipes {
                let exists = element.exists
                if exists && element.isHittable && element.frame.midY > header + 8 { return }
                if exists ? element.frame.minY > list.frame.midY : toTheEnd { list.swipeUp(velocity: .slow) } else { list.swipeDown(velocity: .slow) }
            }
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
