import XCTest

/// #5524: capture the same fixture states on base and head. Select the live dictation method only on head;
/// it uses a DEBUG speech fixture through the real paired chat mic, without recording or sending anything.
@MainActor
final class LiveComposerEvidenceTests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    func testMatchedComposerStates() {
        let newChat = launch("-uiTestNewChat")
        XCTAssertTrue(newChat.textViews["newChat.prompt"].waitForExistence(timeout: 15))
        holdForVideo()
        attach(newChat, "01-new-chat")
        newChat.terminate()

        let idle = launch("-uiTestChatRefresh")
        waitForPairedComposer(idle)
        holdForVideo()
        attach(idle, "02-paired-chat-idle")
        idle.terminate()

        // This is the same chat and transcript. The existing fixture starts sending scripted
        // agent deltas after four seconds. Wait for the agent's Stop, not Stop dictation.
        let active = launch("-uiTestChatRefresh", extra: ["-refreshStream"])
        XCTAssertTrue(active.textViews["chat.message"].waitForExistence(timeout: 15))
        let stopAgent = active.buttons.matching(NSPredicate(format: "label == %@", "Stop")).firstMatch
        XCTAssertTrue(stopAgent.waitForExistence(timeout: 15), "The seeded agent turn must be running")
        holdForVideo()
        attach(active, "03-paired-chat-agent-turn")
        active.terminate()

        let phone = launch("-uiTestPhoneComposer")
        XCTAssertTrue(phone.textViews["phoneChat.prompt"].waitForExistence(timeout: 15))
        holdForVideo()
        attach(phone, "04-phone-only-chat")
        phone.terminate()
    }

    func testPairedComposerLiveDictation() {
        let app = launch("-uiTestChatRefresh", extra: ["-uiTestLiveDictation", "-voiceSheetSeen", "YES", "-dictationHold", "NO"])
        defer { app.terminate() }
        waitForPairedComposer(app)
        let draft = app.textViews["chat.message"]
        let mic = app.buttons["composer.mic"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5))
        XCTAssertEqual(mic.label, "Dictate")
        XCTAssertFalse(app.buttons["composer.voiceConversation"].exists, "one mic in the chat's box")
        holdForVideo()
        attach(app, "05-dictation-ready")
        mic.tap()

        let stop = app.buttons["composer.stopDictation"]
        XCTAssertTrue(waitForPreview("Plan a", draft: draft, in: app), "The short partial must appear before the full phrase")
        XCTAssertTrue(stop.exists, "A tap starts dictation in the draft")
        XCTAssertEqual(stop.label, "Stop dictation")
        XCTAssertTrue(draft.isHittable, "The paired chat draft stays reachable, rather than opening Talk")
        attach(app, "06-dictation-partial")

        let phrase = "Plan a weekend trip"
        XCTAssertTrue(waitForPreview(phrase, draft: draft, in: app), "The full phrase appears while still listening")
        holdForVideo()
        XCTAssertTrue(stop.isHittable, "Listening continues until Stop dictation is tapped")
        attach(app, "07-dictation-full-preview")
        stop.tap()

        XCTAssertTrue(stop.waitForNonExistence(timeout: 8))
        let committed = NSPredicate(format: "value == %@", phrase)
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: committed, object: draft)], timeout: 8), .completed,
                       "Stopping commits the full phrase exactly once to the unsent draft")
        XCTAssertTrue(draft.isHittable)
        holdForVideo()
        XCTAssertEqual(draft.value as? String, phrase, "The draft persists after the listening UI clears")
        attach(app, "08-dictation-committed-draft")
    }

    /// Send is ready while listening with an empty box: one press ends the dictation and sends what was said.
    func testSendWhileDictatingSendsWithoutStop() {
        let app = launch("-uiTestChatRefresh", extra: ["-uiTestLiveDictation", "-voiceSheetSeen", "YES", "-dictationHold", "NO"])
        defer { app.terminate() }
        waitForPairedComposer(app)
        let draft = app.textViews["chat.message"]
        // The fixture chat's computer is offline, so Send reads "Send when online".
        let send = app.buttons["chat.sendLater"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertFalse(send.isEnabled, "Nothing typed or said yet")
        app.buttons["composer.mic"].tap()
        XCTAssertTrue(waitForPreview("Plan a weekend trip", draft: draft, in: app))
        XCTAssertTrue(send.isEnabled, "No separate Stop first")
        attach(app, "11-send-while-dictating")
        send.tap()
        XCTAssertTrue(app.buttons["composer.stopDictation"].waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Plan a weekend trip"].waitForExistence(timeout: 8), "What was said is in the chat")
        attach(app, "12-sent-from-dictation")
    }

    func testFirstTapReturnsToNewChatAndPreservesTyping() {
        let app = launch("-uiTestNewChat", extra: ["-uiTestLiveDictation", "-voiceSheetSeen", "NO"])
        defer { app.terminate() }
        let field = app.textViews["newChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("Please")
        app.buttons["composer.voiceConversation"].tap()
        let turnOn = app.buttons["voiceIntro.turnOn"]
        XCTAssertTrue(turnOn.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["composer.stopDictation"].exists)
        turnOn.tap()
        XCTAssertTrue(waitForPreview("Plan a weekend trip", draft: field, in: app))
        attach(app, "09-new-chat-listening")
        app.buttons["composer.stopDictation"].tap()
        let committed = NSPredicate(format: "value == %@", "Please Plan a weekend trip")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: committed, object: field)], timeout: 5), .completed)
        attach(app, "10-new-chat-draft")
    }

    private func launch(_ fixture: String, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [fixture, "-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES",
                               "-theme", "nekko-plum", "-splash", "NO", "-appLock", "NO", "-firstPromptIntroSeen", "YES",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func waitForPairedComposer(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["You are at the latest message."].waitForExistence(timeout: 15))
        XCTAssertTrue(app.textViews["chat.message"].waitForExistence(timeout: 5))
    }

    private func waitForPreview(_ words: String, draft: XCUIElement, in app: XCUIApplication) -> Bool {
        // The preview may be separate accessible text or exposed as the editor's displayed value.
        // Match the whole phrase so the final cannot also satisfy the short-partial check.
        let preview = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch
        let visible = NSPredicate { _, _ in preview.exists || (draft.value as? String) == words }
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: visible, object: nil)], timeout: 8) == .completed
    }

    private func holdForVideo() {
        Thread.sleep(forTimeInterval: 1.25)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
