import XCTest

@MainActor
final class PhoneParityTests: XCTestCase {
    func testAChatWithSeveralFoldersCanWaitForItsComputer() {
        let app = launch("-uiTestNewChat", extra: ["-uiTestStarredDraft"])
        let start = app.buttons["newChat.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        // Its folders wait with it and are confirmed when the computer is back (#5724).
        XCTAssertTrue(start.isEnabled)
        XCTAssertEqual(start.label, "Start when online")
        XCTAssertEqual(app.textViews["newChat.prompt"].value as? String, "Review both folders")
        attach(app, "offline-starred-folders")
    }

    func testNewChatMarkdownVoiceAndPolicy() {
        let app = launch("-uiTestNewChat")
        let field = app.textViews["newChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["composer.voiceConversation"].exists)
        XCTAssertFalse(app.buttons["composer.dictate"].exists, "one mic: dictation is the keyboard's")
        attach(app, "new-chat-after")
        field.tap()
        field.typeText("**Bold** and _italic_\n- First item")
        XCTAssertTrue((field.value as? String)?.contains("**Bold**") == true)
        XCTAssertTrue(app.buttons["composer.bold"].exists)
        attach(app, "new-chat-markdown-keyboard")
        app.openNewChatConfigurations()
        XCTAssertTrue(app.buttons["configurations.approvals.guardrails"].waitForExistence(timeout: 3))
        attach(app, "policy-keyboard-after")
        app.buttons["configurations.approvals.yolo"].tap()
        // Turning No restrictions on warns first (decision 0054).
        XCTAssertTrue(app.buttons["yoloWarning.confirm"].waitForExistence(timeout: 5))
        app.buttons["yoloWarning.confirm"].tap()
        app.buttons["Done"].tap()
        XCTAssertEqual(app.buttons["newChat.configurations"].value as? String, "No restrictions")
        XCTAssertTrue((field.value as? String)?.contains("**Bold**") == true)
    }

    func testTalkRunsInTheMessageBoxUntilEnd() {
        for dark in [false, true] {
            let name = dark ? "dark" : "light"
            let app = launch("-uiTestVoiceConversation", extra: ["-uiTestReduceMotion", "-uiTestTalkSlow", "YES", "-theme", name])
            XCTAssertTrue(app.staticTexts["Your turn"].waitForExistence(timeout: 8))
            XCTAssertTrue(app.descendants(matching: .any)["talk.live"].waitForExistence(timeout: 5), "the words show as they are said")
            attach(app, "talk-listening-\(name)")
            XCTAssertTrue(app.staticTexts["Nekko is thinking"].waitForExistence(timeout: 15))
            XCTAssertTrue(app.staticTexts["Mic on"].exists)
            attach(app, "talk-thinking-\(name)")
            XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 15))
            XCTAssertTrue(app.staticTexts["Talk to interrupt"].exists)
            attach(app, "talk-speaking-\(name)")
            app.buttons["talk.end"].tap()
            XCTAssertTrue(app.textViews["phoneChat.prompt"].waitForExistence(timeout: 3), "the message box is back")
            XCTAssertFalse(app.buttons["talk.end"].exists)
        }
    }

    func testTalkingOverAReplyStopsIt() {
        let app = launch("-uiTestVoiceConversation", extra: ["-uiTestTalkInterrupt", "YES"])
        XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 40))
        XCTAssertTrue(app.staticTexts["Your turn"].waitForExistence(timeout: 12), "the reply stopped without a tap")
        XCTAssertTrue(app.descendants(matching: .any)["talk.live"].exists, "what is said over it shows as it is said")
        attach(app, "talk-interrupted")
        XCTAssertTrue(app.staticTexts["Nekko is thinking"].waitForExistence(timeout: 12), "what was said over it is the next message")
        app.buttons["talk.end"].tap()
    }

    func testPauseTurnsTheMicrophoneOffAndKeepsTheReply() {
        for dark in [false, true] {
            let name = dark ? "dark" : "light"
            let app = launch("-uiTestVoiceConversation", extra: ["-uiTestReduceMotion", "-theme", name])
            XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 20))
            app.buttons["talk.pause"].tap()
            XCTAssertTrue(app.staticTexts["Paused"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["The microphone is off."].exists)
            attach(app, "talk-paused-\(name)")
            app.buttons["Keep talking"].tap()
            XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 3), "it goes on where it was")
            app.buttons["talk.end"].tap()
        }
    }

    func testTalkTranslatesBothWaysAndGoesOnAfterEnd() {
        for dark in [false, true] {
            let name = dark ? "dark" : "light"
            let app = launch("-uiTestVoiceConversation", extra: ["-uiTestReduceMotion", "-uiTestTalkTranslate", "YES", "-theme", name])
            XCTAssertTrue(app.staticTexts["Speak English or Japanese"].waitForExistence(timeout: 8))
            attach(app, "translate-listening-\(name)")
            XCTAssertTrue(app.staticTexts["Speaking English"].waitForExistence(timeout: 18))
            attach(app, "translate-speaking-\(name)")
            XCTAssertTrue(app.staticTexts["Speaking Japanese"].waitForExistence(timeout: 25), "it keeps translating")
            app.buttons["talk.end"].tap()
            let chip = app.buttons["composer.translating"]
            XCTAssertTrue(chip.waitForExistence(timeout: 3))
            attach(app, "translate-after-end-\(name)")
            chip.tap()
            XCTAssertTrue(chip.waitForNonExistence(timeout: 3))
        }
    }

    func testTalkStopsInTheBackground() {
        let app = launch("-uiTestVoiceConversation", extra: ["-uiTestReduceMotion"])
        XCTAssertTrue(app.staticTexts["Nekko is speaking"].waitForExistence(timeout: 15))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(app.staticTexts["Stopped"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["talk.again"].exists)
        attach(app, "talk-after-background")
    }

    func testTheFirstDoubleTapExplainsVoiceBeforeListening() {
        for (stage, theme) in [("ready", "light"), ("ready", "dark"), ("download", "light")] {
            let app = launch("-uiTestPhoneComposer", extra: ["-voiceSheetSeen", "NO", "-uiTestVoiceSheet", stage, "-theme", theme])
            let mic = app.buttons["composer.voiceConversation"]
            XCTAssertTrue(mic.waitForExistence(timeout: 10))
            mic.doubleTap()
            XCTAssertTrue(app.buttons["voiceIntro.turnOn"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["talk.end"].exists)
            attach(app, "voice-sheet-\(stage)-\(theme)")
            app.buttons["voiceIntro.notNow"].tap()
            XCTAssertTrue(app.buttons["voiceIntro.turnOn"].waitForNonExistence(timeout: 5))
            XCTAssertFalse(app.buttons["talk.end"].exists, "Not now starts nothing")
        }
    }

    func testPhoneOnlyMarkdownAndVoice() {
        let app = launch("-uiTestPhoneComposer")
        let field = app.textViews["phoneChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["composer.voiceConversation"].exists)
        XCTAssertFalse(app.buttons["composer.dictate"].exists, "one mic: dictation is the keyboard's")
        attach(app, "phone-only-after")
        field.tap()
        field.typeText("**Draft** with a list\n- Item")
        XCTAssertTrue(app.buttons["composer.bold"].exists)
        XCTAssertTrue(app.buttons["phoneChat.send"].isEnabled)
        attach(app, "phone-only-keyboard-after")
    }

    func testGroupsAndFolderManagement() { checkGroups(reduced: false) }
    func testGroupsWithReducedMotion() { checkGroups(reduced: true) }

    private func checkGroups(reduced: Bool) {
        let app = launch("-uiTestPhoneParity", extra: reduced ? ["-uiTestReduceMotion"] : [])
        XCTAssertTrue(app.staticTexts["Building"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Verifying"].exists)
        attach(app, reduced ? "groups-reduced-before-move" : "groups-after")
        app.buttons["Advance agent"].tap()
        XCTAssertTrue(app.staticTexts["Verifying"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["Building"].exists)
        attach(app, reduced ? "groups-reduced-after-move" : "groups-verifying")
        app.buttons["Advance agent"].tap()
        XCTAssertTrue(app.staticTexts["Watching"].waitForExistence(timeout: 3))
        attach(app, "groups-watching")
        // One native menu (#2449): no Reset while the view is the default, Show is a
        // submenu whose toggles keep it open, and a tap outside closes it.
        app.buttons["View options"].tap()
        XCTAssertTrue(viewOptionsGroupBy(app).waitForExistence(timeout: 5), "View options has Group by")
        XCTAssertFalse(app.buttons["Reset to defaults"].exists, "no Reset while the view is the default")
        let always = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "chats.view.showEmptyGroups", "Always show groups")).firstMatch
        guard openViewOptionsSubmenu("Show", showing: always, in: app) else { return }
        attach(app, "groups-show-options")
        always.tap()
        closeViewOptions(app)
        XCTAssertTrue(app.staticTexts["Building"].waitForExistence(timeout: 3))
        attach(app, "groups-always-visible")
        // The view now differs from the defaults, so Reset shows.
        app.buttons["View options"].tap()
        XCTAssertTrue(app.buttons["Reset to defaults"].waitForExistence(timeout: 5), "Reset once the view differs")
        attach(app, "groups-view-menu-reset")
        closeViewOptions(app)
        app.buttons["Folders"].tap()
        XCTAssertTrue(app.buttons["files.addFolder"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["files.star.app"].exists)
        attach(app, "folders-after")
        app.buttons["Manage App"].tap()
        XCTAssertTrue(app.buttons["Remove saved folder"].waitForExistence(timeout: 3))
        attach(app, "folders-remove-menu")
    }

    private func launch(_ fixture: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES",
                               "-uiTestReset", "YES", "-theme", "dark", "-AppleLanguages", "(en)", "-expertMode", "NO",
                               "-skipYoloWarning", "NO", fixture] + extra
        app.terminate()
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
