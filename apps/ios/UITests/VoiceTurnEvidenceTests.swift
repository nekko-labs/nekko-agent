import XCTest

/// Whose turn it is while the microphone is on, and the list of what you can say. The transcriber is scripted;
/// no microphone is opened. The before shots come from the same launch arguments on the base revision.
@MainActor
final class VoiceTurnEvidenceTests: XCTestCase {
    func testTurns() {
        for theme in ["light", "dark"] {
            let yours = launch("-uiTestChatRefresh", theme)
            listen(yours)
            attach(yours, "voice-your-turn-\(theme)")
            if yours.descendants(matching: .any)["voice.turn"].firstMatch.exists {
                XCTAssertTrue(yours.descendants(matching: .any)["voice.turn"].firstMatch.label.contains("Your turn"))
                yours.buttons["voice.phrases"].tap()
                XCTAssertTrue(yours.staticTexts.matching(NSPredicate(format: "label CONTAINS 'delete the last word'")).firstMatch.waitForExistence(timeout: 5))
                attach(yours, "voice-phrases-\(theme)")
                yours.swipeUp()
                attach(yours, "voice-phrases-all-\(theme)")
                yours.buttons["Done"].tap()
                XCTAssertTrue(yours.buttons["composer.stopDictation"].waitForExistence(timeout: 5), "reading the list keeps listening")
            }
            yours.terminate()

            let nekkos = launch("-uiTestChatRefresh", theme, ["-refreshStream"])
            // The seeded reply starts streaming after four seconds: the agent's Stop, not Stop dictation.
            let stopAgent = nekkos.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch
            XCTAssertTrue(stopAgent.waitForExistence(timeout: 20), "the seeded agent turn must be running")
            listen(nekkos)
            attach(nekkos, "voice-nekkos-turn-\(theme)")
            let line = nekkos.descendants(matching: .any)["voice.turn"].firstMatch
            if line.exists { XCTAssertTrue(line.label.contains("Nekko is thinking"), line.label) }
            nekkos.terminate()
        }
    }

    func testNewChatListsOnlyPunctuation() {
        let app = launch("-uiTestNewChat", "light")
        XCTAssertTrue(app.textViews["newChat.prompt"].waitForExistence(timeout: 15))
        app.buttons["composer.voiceConversation"].tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
        attach(app, "voice-new-chat")
        let phrases = app.buttons["voice.phrases"]
        guard phrases.exists else { return app.terminate() }
        phrases.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'question mark'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Nekko, send it'")).firstMatch.exists)
        app.terminate()
    }

    private func listen(_ app: XCUIApplication) {
        let mic = app.buttons["composer.mic"]
        XCTAssertTrue(mic.waitForExistence(timeout: 15))
        mic.tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1)
    }

    private func launch(_ fixture: String, _ theme: String, _ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [fixture, "-uiTestLiveDictation", "-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES",
                               "-theme", theme, "-splash", "NO", "-appLock", "NO", "-firstPromptIntroSeen", "YES", "-voiceSheetSeen", "YES",
                               "-dictationHold", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
