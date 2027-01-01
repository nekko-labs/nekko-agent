import XCTest

/// A chat whose last reply stopped says why and carries on, and a reply's choices can be ticked and sent (#5412). A command that needs a key says to fill it in on the computer (#5931).
/// In-memory fixtures only; the before shots come from the same launch arguments on the base revision.
@MainActor
final class ChatAnswersEvidenceTests: XCTestCase {
    func testStoppedReply() {
        for theme in uiTestThemes {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestStoppedReply"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let notice = app.descendants(matching: .any)["stoppedReply"].firstMatch
            let found = notice.waitForExistence(timeout: 5)
            attach(app, "stopped-reply-\(theme)")
            guard requireControl(found, "stopped reply notice", theme: theme) else { app.terminate(); continue }
            XCTAssertTrue(app.staticTexts["Usage limit reached"].exists)
            XCTAssertTrue(app.staticTexts["stoppedReply.when"].label.contains("The limit resets"))
            let retry = app.buttons["stoppedReply.resume"]
            XCTAssertTrue(retry.isHittable)
            retry.tap()
            XCTAssertTrue(app.staticTexts["A mountain and a sun."].waitForExistence(timeout: 5))
            XCTAssertFalse(notice.exists, "the chat moved on")
            attach(app, "stopped-reply-carried-on-\(theme)")
            app.terminate()
        }
    }

    /// Stopped by the person: Continue, or the message's own words changed and sent in its place.
    func testEditAStoppedMessage() {
        for theme in uiTestThemes {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestStoppedByPerson"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let edit = app.buttons["stoppedReply.edit"]
            let found = edit.waitForExistence(timeout: 5)
            attach(app, "stopped-by-person-\(theme)")
            guard requireControl(found, "Edit message button", theme: theme) else { app.terminate(); continue }
            XCTAssertEqual(app.buttons["stoppedReply.resume"].label, "Continue")
            edit.tap()
            let editor = app.descendants(matching: .any)["stoppedReply.editor"].firstMatch
            XCTAssertTrue(editor.waitForExistence(timeout: 5))
            XCTAssertEqual(editor.value as? String, "Check the long chat fade on Android too")
            editor.typeText(" and iPad")
            attach(app, "stopped-edit-\(theme)")
            app.buttons["stoppedReply.send"].tap()
            XCTAssertTrue(app.staticTexts["A mountain and a sun."].waitForExistence(timeout: 5))
            XCTAssertFalse(app.descendants(matching: .any)["stoppedReply"].exists, "the chat moved on")
            let sent = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'You: Check the long chat fade'"))
            XCTAssertEqual(sent.count, 1, "the edited message replaced the first one")
            XCTAssertTrue(sent.firstMatch.label.contains("iPad"))
            attach(app, "stopped-edit-sent-\(theme)")
            app.terminate()
        }
    }

    func testChoices() {
        for theme in uiTestThemes {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestChoices"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let first = app.buttons["replyChoices.item.0"]
            let found = first.waitForExistence(timeout: 5)
            attach(app, "choices-\(theme)")
            guard requireControl(found, "first reply choice", theme: theme) else { app.terminate(); continue }
            XCTAssertTrue(first.isSelected, "the reply's own recommendation starts ticked")
            XCTAssertFalse(app.buttons["replyChoices.item.1"].isSelected)
            app.buttons["replyChoices.item.0"].tap()
            app.buttons["replyChoices.item.1"].tap()
            XCTAssertFalse(first.isSelected)
            XCTAssertTrue(app.buttons["replyChoices.item.1"].isSelected)
            XCTAssertEqual(app.staticTexts["replyChoices.count"].label, "2 of 4")
            let note = app.descendants(matching: .any)["replyChoices.note"].firstMatch
            note.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the note opens the keyboard and keeps it")
            app.typeText("After the release")
            XCTAssertTrue(app.buttons["replyChoices.send"].isHittable, "Send stays above the keyboard")
            attach(app, "choices-note-\(theme)")
            app.buttons["replyChoices.send"].tap()
            XCTAssertTrue(app.staticTexts["A mountain and a sun."].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["replyChoices.send"].exists, "answered: the block is locked")
            let sent = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'You: Do these:'")).firstMatch
            XCTAssertTrue(sent.exists)
            XCTAssertTrue(sent.label.contains("1. Delete the old migration scripts in `db/legacy/`"))
            XCTAssertTrue(sent.label.contains("Note: After the release"))
            attach(app, "choices-sent-\(theme)")
            app.terminate()
        }
    }

    /// A command that needs a key: what it asks for, the command, and nothing to type or run.
    func testSecureRun() {
        for theme in uiTestThemes {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestSecureRun"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let notice = app.staticTexts["secureRun.notice"]
            let found = notice.waitForExistence(timeout: 5)
            attach(app, "secure-run-\(theme)")
            guard requireControl(found, "secure run card", theme: theme) else { app.terminate(); continue }
            XCTAssertEqual(notice.label, "Fill this in on the computer this chat runs on.")
            for words in ["Set up iPhone push notifications", "Push key from Apple (.p8)", "Key ID (10 characters)", "Team ID (10 characters)", "fly-io-api-token from Hypergate"] {
                XCTAssertTrue(app.staticTexts[words].exists, words)
            }
            XCTAssertEqual(app.staticTexts["secureRun.command"].label, "fly secrets import -a nekko-agent-relay")
            let card = app.descendants(matching: .any)["secureRun"].firstMatch
            XCTAssertEqual(card.descendants(matching: .button).count, 0, "nothing to run")
            XCTAssertEqual(card.descendants(matching: .textField).count + card.descendants(matching: .secureTextField).count, 0, "nothing to type")
            app.terminate()
        }
    }

    /// Once the computer's message says how it went, the card says that instead.
    func testSecureRunEnded() {
        for theme in uiTestThemes {
            let app = launch(theme, ["-uiTestPhotoPreviews", "-photoOnly", "-uiTestSecureRun", "-uiTestSecureRunEnded"])
            XCTAssertTrue(app.buttons["composer.add"].waitForExistence(timeout: 15))
            let ends = app.staticTexts.matching(identifier: "secureRun.outcome")
            let found = ends.firstMatch.waitForExistence(timeout: 5)
            attach(app, "secure-run-ended-\(theme)")
            guard requireControl(found, "secure run outcome", theme: theme) else { app.terminate(); continue }
            XCTAssertEqual(ends.allElementsBoundByIndex.map(\.label), ["It failed with exit code 1.", "It worked.", "It was skipped."])
            XCTAssertFalse(app.staticTexts["secureRun.notice"].exists)
            app.terminate()
        }
    }

    // Only a deliberate before screenshot may predate the control being tested.
    private func requireControl(_ found: Bool, _ name: String, theme: String,
                                file: StaticString = #filePath, line: UInt = #line) -> Bool {
        if !found && ProcessInfo.processInfo.environment["NEKKO_EVIDENCE_BASELINE"] != "1" {
            XCTFail("Missing \(name) in \(theme)", file: file, line: line)
        }
        return found
    }

    private func launch(_ theme: String, _ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-theme", theme, "-splash", "NO", "-appLock", "NO",
                               "-expertMode", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
