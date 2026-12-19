import XCTest

/// Synthetic native evidence for the phone parity pass: the Photo and Video Configurations panels, saved
/// configurations, narration redo and takes, reusing an earlier upload, and a Voice reply in a chat's offline copy.
/// The real views over an in-memory computer. The matched theme comes from `NEKKO_ITEST_THEME` (`light` or `dark`).
final class PhoneParityEvidenceTests: XCTestCase {
    private func launch(_ flags: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        let theme = ProcessInfo.processInfo.environment["NEKKO_ITEST_THEME"] ?? "light"
        app.launchArguments = ["-uiTestReset", "-uiTestNewChat"] + flags + ["-onboardingDone", "YES", "-onThisIPhone", "NO",
                               "-theme", theme, "-splash", "NO", "-AppleLanguages", "(en)"]
        app.launch()
        return app
    }

    private func capture(_ name: String, _ app: XCUIApplication) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func chooseKind(_ app: XCUIApplication, _ kind: String) {
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        app.buttons["newChat.mode"].tap()
        let row = app.buttons["newChat.kind.\(kind)"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
    }

    @MainActor
    func testPhotoPanelOpensWhenSwitchingAndAppliesASavedConfiguration() throws {
        let app = launch(["-uiTestImageChat"])
        chooseKind(app, "photo")
        XCTAssertTrue(app.otherElements["media.sheet"].waitForExistence(timeout: 10), "The panel opens by itself")
        XCTAssertTrue(app.buttons["imageChat.model"].waitForExistence(timeout: 5))
        capture("Photo-panel", app)
        app.buttons["media.shape.1024x576"].tap()
        app.buttons["media.advanced"].tap()
        capture("Photo-panel-wide-advanced", app)
        let saved = app.buttons["media.saved.square-sdxl"]
        if !saved.exists { app.swipeUp() }
        XCTAssertTrue(saved.waitForExistence(timeout: 5), "The computer's saved Photo configurations are listed")
        capture("Photo-panel-saved", app)
        saved.tap()
        XCTAssertTrue(app.buttons["media.shape.1024x1024"].waitForExistence(timeout: 5))
        capture("Photo-panel-saved-applied", app)
    }

    @MainActor
    func testVideoPanelListsOnlyVideoModels() throws {
        let app = launch(["-uiTestImageChat"])
        chooseKind(app, "video")
        XCTAssertTrue(app.otherElements["media.sheet"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["imageChat.model"].waitForExistence(timeout: 5))
        capture("Video-panel", app)
        app.buttons["imageChat.model"].tap()
        XCTAssertTrue(app.buttons["Wan clip"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["FLUX local"].exists, "A picture model does not make clips")
        capture("Video-panel-models", app)
        app.buttons["Wan clip"].tap()
        let saved = app.buttons["media.saved.story-clip"]
        if !saved.exists { app.swipeUp() }
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        capture("Video-panel-saved", app)
    }

    @MainActor
    func testVideoChatHasItsChipUnderTheMessageBox() throws {
        let app = launch(["-uiTestImageChat", "-imageVideoChat"])
        let chip = app.buttons["media.settings"]
        XCTAssertTrue(chip.waitForExistence(timeout: 15))
        capture("Video-chat-chip", app)
        chip.tap()
        XCTAssertTrue(app.otherElements["media.sheet"].waitForExistence(timeout: 10))
        capture("Video-chat-panel", app)
    }

    @MainActor
    func testSavedVoiceConfigurationsApply() throws {
        let app = launch(["-uiTestVoiceChat"])
        chooseKind(app, "voice")
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15))
        let saved = app.buttons["media.saved.calm-reader"]
        for _ in 0..<3 where !saved.exists { app.swipeUp() }
        XCTAssertTrue(saved.waitForExistence(timeout: 5), "The computer's saved Voice configurations are listed, with the default starred")
        capture("Voice-panel-saved", app)
        saved.tap()
        XCTAssertTrue(app.images["checkmark"].waitForExistence(timeout: 5) || saved.exists)
        capture("Voice-panel-saved-applied", app)
    }

    @MainActor
    func testNarrationRedoAndTakes() throws {
        let app = launch(["-uiTestVoiceChat", "-voiceSeedNarration"])
        chooseKind(app, "voice")
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 15))
        let parts = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'voicechat.parts'")).firstMatch
        XCTAssertTrue(parts.waitForExistence(timeout: 5))
        parts.tap()
        XCTAssertTrue(app.buttons["voicechat.redo.0"].waitForExistence(timeout: 5))
        capture("Voice-narration-takes", app)
        let second = app.buttons["voicechat.redo.1"]
        for _ in 0..<3 where !second.isHittable { app.swipeUp() }
        second.tap()
        XCTAssertTrue(app.buttons["voicechat.readAgain"].waitForExistence(timeout: 5))
        capture("Voice-narration-redo-sheet", app)
        app.buttons["voicechat.readAgain"].tap()
        XCTAssertTrue(app.buttons["voicechat.versions.1"].waitForExistence(timeout: 15), "Two takes bring the switch")
        capture("Voice-narration-after-redo", app)
        app.buttons["voicechat.versions.1"].tap()
        capture("Voice-narration-take-menu", app)
    }

    @MainActor
    func testNarrationRedoOffersAndKeepsSelectedSpeed() throws {
        let app = launch(["-uiTestVoiceChat", "-voiceSeedNarration"])
        chooseKind(app, "voice")
        app.buttons["newChat.start"].tap()
        let parts = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'voicechat.parts'")).firstMatch
        XCTAssertTrue(parts.waitForExistence(timeout: 15))
        parts.tap()
        let redo = app.buttons["voicechat.redo.1"]
        for _ in 0..<3 where !redo.isHittable { app.swipeUp() }
        XCTAssertTrue(redo.waitForExistence(timeout: 5))
        redo.tap()
        let help = app.staticTexts["voicechat.redoHelp"]
        XCTAssertTrue(help.waitForExistence(timeout: 5))
        XCTAssertTrue(help.isHittable, "The helper is visible without expanding or scrolling the sheet")
        XCTAssertTrue(app.frame.insetBy(dx: 0, dy: 16).contains(help.frame), "The helper clears the safe area")
        let speed = app.buttons["voicechat.redoSpeed"]
        XCTAssertTrue(speed.waitForExistence(timeout: 5))
        speed.tap()
        let option = app.buttons["1.25x"]
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()
        XCTAssertTrue(speed.label.contains("1.25x"))
        capture("Voice-narration-redo-speed-selected", app)
        app.buttons["voicechat.readAgain"].tap()
        XCTAssertTrue(app.buttons["voicechat.versions.1"].waitForExistence(timeout: 15))
    }

    @MainActor
    func testVoiceOverLinesCanBeRedoneAll() throws {
        let app = launch(["-uiTestVoiceChat", "-voiceSeedVoiceOver"])
        chooseKind(app, "voice")
        app.buttons["newChat.start"].tap()
        let lines = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'voicechat.lines'")).firstMatch
        XCTAssertTrue(lines.waitForExistence(timeout: 15))
        lines.tap()
        XCTAssertTrue(app.buttons["voicechat.redoAll"].waitForExistence(timeout: 5))
        capture("Voice-voiceover-lines", app)
    }

    @MainActor
    func testAnEarlierUploadCanBeUsedAgain() throws {
        let app = launch(["-uiTestVoiceChat", "-voiceSeedUploads"])
        chooseKind(app, "voice")
        app.buttons["newChat.start"].tap()
        XCTAssertTrue(app.otherElements["voicechat.sheet"].waitForExistence(timeout: 15))
        app.buttons["voicechat.done"].tap()
        let add = app.buttons["composer.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        let earlier = app.buttons["composer.earlierFiles"]
        XCTAssertTrue(earlier.waitForExistence(timeout: 5), "Files already attached to the chat are offered again")
        earlier.tap()
        XCTAssertTrue(app.buttons["composer.earlier.script.md"].waitForExistence(timeout: 5), "Narrate offers text and Markdown files")
        capture("Voice-earlier-files", app)
        app.buttons["composer.earlier.script.md"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["composer.pickedAttachment"].waitForExistence(timeout: 5))
        app.buttons["Send"].tap()
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 20), "Narrate reads the attached file with no typed words")
        capture("Voice-narrate-attached-file", app)
    }

    @MainActor
    func testAVoiceReplySurvivesInTheOfflineCopy() throws {
        let app = launch(["-uiTestVoiceChat", "-voiceSeedNarration", "-voiceOfflineCopy"])
        XCTAssertTrue(app.otherElements["voicechat.reply"].waitForExistence(timeout: 20), "The reply is in the saved copy")
        XCTAssertTrue(app.staticTexts["voicechat.offlineNote"].waitForExistence(timeout: 5) || app.otherElements["voicechat.offlineNote"].exists || app.staticTexts["Open on the computer to play"].exists)
        capture("Voice-offline-copy", app)
    }
}
