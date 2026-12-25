import XCTest

/// #5860: a chat's folders and repositories by name in Configurations, and the sheet that opens on what is in the chat.
/// In-memory fixture (`-uiTestFolders`); on the base revision the same steps photograph the single row and the old sheet.
@MainActor
final class ChatFoldersEvidenceTests: XCTestCase {
    func testChatFolders() {
        for (theme, expert) in [("light", false), ("light", true), ("dark", true)] {
            let tag = "\(theme)-\(expert ? "advanced" : "simple")"
            let app = launch(theme, expert, [])
            open(app, "chat.configurations")
            attach(app, "chat-\(tag)")
            let any = app.descendants(matching: .any)
            let remove = app.buttons["connected.remove.design"]
            guard any["connected.app"].firstMatch.waitForExistence(timeout: 3) else { oldSheet(app, "chat-\(tag)"); app.terminate(); continue }
            XCTAssertTrue(app.staticTexts["nekko-labs/nekko-agent"].exists, "a repository shows its owner and name")
            XCTAssertFalse(app.buttons["connected.remove.app"].exists, "a started chat keeps its main folder")
            assertTarget(remove)
            app.buttons["configurations.folders"].tap()
            XCTAssertTrue(app.buttons["folders.other.docs"].waitForExistence(timeout: 5))
            XCTAssertFalse(any["folders.other.tree"].exists, "a chat's worktree is not offered")
            settle()
            for id in ["folders.remove.design", "folders.star.docs"] { assertTarget(app.buttons[id]) }
            attach(app, "chat-folders-\(tag)")
            app.buttons["folders.remove.design"].tap()
            XCTAssertTrue(app.buttons["folders.other.design"].waitForExistence(timeout: 5), "taken out, it can join again")
            settle()
            app.buttons["folders.other.docs"].tap()
            XCTAssertTrue(app.buttons["folders.remove.docs"].waitForExistence(timeout: 5))
            settle()
            app.buttons["folders.star.docs"].tap()
            let starred = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label BEGINSWITH 'Stop'"), object: app.buttons["folders.star.docs"])
            XCTAssertEqual(XCTWaiter.wait(for: [starred], timeout: 5), .completed)
            attach(app, "chat-folders-changed-\(tag)")
            app.terminate()
        }
    }

    func testNewChatFolders() {
        for (theme, expert) in [("light", false), ("dark", true)] {
            let tag = "\(theme)-\(expert ? "advanced" : "simple")"
            let app = launch(theme, expert, ["-photoNewChat"])
            open(app, "newChat.configurations")
            settle()
            attach(app, "new-chat-\(tag)")
            let any = app.descendants(matching: .any)
            guard any["connected.app"].firstMatch.waitForExistence(timeout: 3) else { oldSheet(app, "new-chat-\(tag)"); app.terminate(); continue }
            XCTAssertTrue(any["connected.design"].firstMatch.exists, "both starred ones are connected")
            app.buttons["configurations.folders"].tap()
            let main = app.buttons["newChat.folder"]
            XCTAssertTrue(main.waitForExistence(timeout: 5))
            settle()
            attach(app, "new-chat-folders-\(tag)")
            main.tap()
            app.buttons["design-notes"].firstMatch.tap()
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == 'design-notes'"), object: main)
            XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 5), .completed)
            app.buttons["folders.remove.design"].tap()
            XCTAssertTrue(app.buttons["folders.other.design"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["folders.remove.app"].exists, "the next one is the main folder")
            app.buttons["folders.remove.app"].tap()
            XCTAssertTrue(any["folders.none"].firstMatch.waitForExistence(timeout: 5), "a chat can have no folder")
            attach(app, "new-chat-folders-none-\(tag)")
            app.terminate()
        }
    }

    /// The base revision: one row of names, read only in Simple.
    private func oldSheet(_ app: XCUIApplication, _ name: String) {
        let row = app.buttons["configurations.folders"]
        guard row.exists else { return }
        row.tap()
        settle()
        attach(app, name.replacingOccurrences(of: "chat-", with: "chat-folders-"))
    }

    private func open(_ app: XCUIApplication, _ chip: String) {
        XCTAssertTrue(app.buttons[chip].waitForExistence(timeout: 15))
        _ = app.buttons["chat.context"].waitForExistence(timeout: 5)
        app.buttons[chip].tap()
        XCTAssertTrue(app.descendants(matching: .any)["configurations.detail"].firstMatch.waitForExistence(timeout: 5))
        settle()
    }

    private func assertTarget(_ button: XCUIElement) {
        XCTAssertTrue(button.exists)
        XCTAssertGreaterThanOrEqual(button.frame.width + 0.01, 44, button.identifier)
        XCTAssertGreaterThanOrEqual(button.frame.height + 0.01, 44, button.identifier)
    }

    private func settle() { RunLoop.current.run(until: Date().addingTimeInterval(1)) }

    private func launch(_ theme: String, _ expert: Bool, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO", "-appLock", "NO",
                               "-expertMode", expert ? "YES" : "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-uiTestPhotoPreviews", "-photoOnly", "-uiTestSavedModes", "-uiTestFolders"] + extra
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
