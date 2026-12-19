import XCTest

/// Synthetic native evidence for Voice chats on the phone (spec/phone/voice-chats.md): the real views over an
/// in-memory computer, no recordings, voices or relay. The matched theme comes from `NEKKO_ITEST_THEME`
/// (`light` or `dark`); the same tests run on an iPhone and an iPad simulator.
final class VoiceChatEvidenceTests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let theme = ProcessInfo.processInfo.environment["NEKKO_ITEST_THEME"] ?? "light"
        app.launchArguments = ["-uiTestReset", "-uiTestNewChat", "-uiTestVoiceChat", "-onboardingDone", "YES", "-onThisIPhone", "NO",
                               "-theme", theme, "-splash", "NO", "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    private func capture(_ name: String, _ app: XCUIApplication) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func chooseVoice(_ app: XCUIApplication) {
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        app.buttons["newChat.mode"].tap()
        let kind = app.buttons["newChat.kind.voice"]
        XCTAssertTrue(kind.waitForExistence(timeout: 5), "Voice is a row of the Mode menu")
        kind.tap()
    }

    @MainActor
    func testNewVoiceChatOpensItsSettingsAndNarrates() throws {
        let app = launch()
        chooseVoice(app)
        XCTAssertTrue(app.staticTexts["newChat.voiceIntro"].waitForExistence(timeout: 5))
        capture("VoiceChat-new-chat", app)
        let start = app.buttons["newChat.start"]
        XCTAssertTrue(start.isEnabled)
        start.tap()
        // A new Voice chat opens its settings by itself.
        let sheet = app.otherElements["voicechat.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 15), "The settings sheet opens by itself")
        XCTAssertTrue(app.buttons["voicechat.task.narrate"].waitForExistence(timeout: 5))
        capture("VoiceChat-settings-narrate", app)
        app.buttons["voicechat.persona"].tap()
        XCTAssertTrue(app.buttons["Heart"].waitForExistence(timeout: 5))
        capture("VoiceChat-settings-voices", app)
        app.buttons["Heart"].tap()
        app.buttons["voicechat.task.edit"].tap()
        capture("VoiceChat-settings-edit", app)
        app.buttons["voicechat.task.transcribe"].tap()
        capture("VoiceChat-settings-transcribe", app)
        app.buttons["voicechat.task.narrate"].tap()
        app.buttons["voicechat.done"].tap()
        XCTAssertTrue(app.buttons["voicechat.settings"].waitForExistence(timeout: 10), "The chip says the task and voice")
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("Good morning and welcome")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 20), "The reply is a card with a player")
        XCTAssertTrue(app.buttons["voicechat.play"].exists)
        XCTAssertTrue(app.buttons["voicechat.save"].exists)
        let parts = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'voicechat.parts'")).firstMatch
        if parts.waitForExistence(timeout: 5) { parts.tap() }
        capture("VoiceChat-reply-narration", app)
    }

    @MainActor
    func testATranscriptReplyShowsSpeakersAndStartTimes() throws {
        let app = launch(["-voiceSeedTranscript"])
        chooseVoice(app)
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15) || app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        if app.buttons["voicechat.done"].exists { app.buttons["voicechat.done"].tap() }
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        capture("VoiceChat-reply-transcript", app)
    }

    @MainActor
    func testAComputerWithVoiceOffSaysSoAndMakesNoChat() throws {
        let app = launch(["-voiceOldHost"])
        chooseVoice(app)
        app.buttons["newChat.start"].tap()
        let error = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Voice is turned off'")).firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 10))
        XCTAssertFalse(app.otherElements["voicechat.sheet"].exists)
        capture("VoiceChat-voice-off", app)
    }

    @MainActor
    func testVoiceOverSettingsOfferLanguageVideoSpeaksAndRunsLong() throws {
        let app = launch()
        chooseVoice(app)
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["voicechat.language"].waitForExistence(timeout: 5), "Narrate has a Language row")
        capture("VoiceChat-settings-narrate-language", app)
        app.buttons["voicechat.task.voiceover"].tap()
        XCTAssertTrue(app.buttons["voicechat.language"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["voicechat.videoSpeaks"].exists)
        app.buttons["voicechat.language"].tap()
        app.buttons["Japanese"].tap()
        // Kokoro voices are English only: the note says whose voices are listed.
        XCTAssertTrue(app.staticTexts["voicechat.languageNote"].waitForExistence(timeout: 5))
        capture("VoiceChat-settings-voiceover-japanese", app)
        app.swipeUp()
        let runsLong = app.buttons["voicechat.runsLong"]
        XCTAssertTrue(runsLong.waitForExistence(timeout: 5), "Voice over has a Runs long row")
        XCTAssertTrue("\(runsLong.label) \(runsLong.value ?? "")".contains("Ask me"), "Runs long defaults to Ask me")
        capture("VoiceChat-settings-voiceover-runs-long", app)
    }

    @MainActor
    func testARepliesLinesThatRunLongOfferFixesOnAskMe() throws {
        let app = launch(["-voiceSeedRunsLong"])
        chooseVoice(app)
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15) || app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        if app.buttons["voicechat.done"].exists { app.buttons["voicechat.done"].tap() }
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["voicechat.misfit.2"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["voicechat.fit.trim.2"].exists && app.buttons["voicechat.fit.speed.3"].exists && app.buttons["voicechat.fitAll.over"].exists)
        capture("VoiceChat-reply-runs-long", app)
        app.buttons["voicechat.fit.speed.2"].tap()
        XCTAssertTrue(app.buttons["voicechat.fit.over.3"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["voicechat.fit.speed.2"].exists, "The fixed line leaves the list")
        capture("VoiceChat-reply-runs-long-one-fixed", app)
        app.buttons["voicechat.fit.over.3"].tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.buttons["voicechat.fit.over.3"])
        waitForExpectations(timeout: 10)
    }

    @MainActor
    func testAnOlderReplyListsLinesThatRunLongWithoutButtons() throws {
        let app = launch(["-voiceSeedRunsLongOld"])
        chooseVoice(app)
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15) || app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        if app.buttons["voicechat.done"].exists { app.buttons["voicechat.done"].tap() }
        XCTAssertTrue(app.staticTexts["voicechat.misfit.2"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["voicechat.fit.trim.2"].exists)
        capture("VoiceChat-reply-runs-long-old", app)
    }
}
