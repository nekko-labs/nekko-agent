import XCTest

/// The app in the simulator against a real relay + headless agent + fake model
/// (apps/ios/scripts/itest-stack.sh): pair from a deep link, start a chat,
/// watch the reply stream in, get an approval card for a guarded tool and deny
/// it. Each step is a screenshot attachment (the PR's visual evidence).
///
/// Opt-in: the CI passes `TEST_RUNNER_NEKKO_ITEST_LINK`; without it this skips.
@MainActor
final class LiveRelayTests: XCTestCase {
    /// How long a step the computer drives may take to reach the phone: a
    /// reply from the fake model, an approval or question card, a tool step,
    /// a changed file, a queued prompt's turn. On a loaded runner each of these
    /// has arrived after a 20 to 45 s wait ran out, a different one each run,
    /// with the rest of the journey green (#831); the edited queued prompt,
    /// which follows a whole slow reply, gets twice this.
    private let computerWait: TimeInterval = 120
    /// How long the phone itself may take to react (a card or sheet closing, a
    /// line appearing) while a run is in flight: on a loaded runner one query of
    /// the tree has taken 3 to 12 s there, so a 10 or 15 s wait saw two reads (#1019).
    private let busyWait: TimeInterval = 60

    /// Exercise the real Settings list in isolation, without a relay.
    func testRevealFinishedRepliesInSettings() {
        let app = XCUIApplication()
        app.launchArguments = ["-appLock", "NO", "-uiTestReset", "YES", "-uiTestPermissionsSettings"]
        app.launch()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 10))
        let finished = app.switches["settings.notify.finished"]
        XCTAssertTrue(revealNotificationControl(finished, in: app))
    }

    func testPairStreamAndApproveFromThePhone() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let theme = ProcessInfo.processInfo.environment["NEKKO_ITEST_THEME"] ?? "light"
        let app = XCUIApplication()
        // Settings persist across runs on one simulator: start each from the defaults it checks.
        // Live Activities stay off until the step that checks one (see there).
        let defaults = ["-splash", "NO", "-appLock", "NO", "-expertMode", "YES", "-workingSteps", "show", "-notifyFinished", "YES", "-dictationHold", "NO", "-theme", theme == "dark" ? "dark" : "light"]
        app.launchArguments = defaults + ["-onboarded", "NO", "-liveActivityLevel", "none", "-uiTestReset", "YES"]
        app.launch()
        allowSystemAlerts()

        // The first run (IO-31): what the app does, then pairing, then notifications.
        let intro = app.buttons["firstRun.continue"]
        XCTAssertTrue(intro.waitForExistence(timeout: 10))
        intro.tap()
        let experience = app.buttons["experience.continue"]
        XCTAssertTrue(experience.waitForExistence(timeout: 5))
        experience.tap()
        // Pair through the paste field; testPairFromADeepLink covers the link path.
        // On a freshly made simulator the first tap after install can land while
        // the screen is still settling (the light pass, #831): tap Continue again
        // while the intro is still showing.
        let start = app.buttons["welcome.tailscale"]
        var taps = 1
        while !start.waitForExistence(timeout: 5), taps < 4, intro.exists { intro.tap(); taps += 1 }
        XCTAssertTrue(start.exists, "pairing follows the intro")
        attach(app, "\(theme)-0-welcome")
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        attach(app, "\(theme)-1-pair")
        app.buttons["Pair"].firstMatch.tap()
        passCelebration(app, attachAs: "\(theme)-1a-paired")
        // Step 3 follows the first pairing (after the celebration): the permission
        // checklist (#2262). Notifications are asked from their own row, the only
        // system prompt here; Continue alone never prompts.
        let finish = app.buttons["permissions.continue"]
        XCTAssertTrue(finish.waitForExistence(timeout: 20), "the permission checklist follows pairing")
        attach(app, "\(theme)-1b-notifications-step")
        // The rows fade in only after the first status refresh, which took longer than a few
        // seconds on a loaded runner. Skipping the row then left notifications undetermined, so
        // Settings → Send a test notification asked for permission itself and never got a result
        // inside its 20 seconds (#2454). Wait for the row, grant, and wait for "Allowed".
        grantNotifications(app)
        finish.tap()
        XCTAssertTrue(waitGone(finish, 10))

        let newChat = app.navigationBars.buttons["New chat"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 20))
        XCTAssertTrue(waitOnline(app, 20), "connected to the computer")
        // Same protocol on both sides (IO-32): no banner.
        XCTAssertFalse(app.descendants(matching: .any)["protocol-banner"].exists)
        attach(app, "\(theme)-2-chats")
        auditAccessibility(app, "\(theme)-chats")

        newChat.tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText("Say hello")
        attach(app, "\(theme)-3-new-chat")
        auditAccessibility(app, "\(theme)-new-chat")
        app.buttons["Start"].tap()

        XCTAssertTrue(app.staticTexts["Hello from your computer."].waitForExistence(timeout: computerWait), "the reply streamed in")
        attach(app, "\(theme)-4-reply")

        // + sits inside the message box: attachments, the chat's tools (Terminal, #4030), then
        // New chat opening into Agent, Photo and Video. A Menu's label has no hit point for XCTest (the tap failed
        // scrolling it into view, run 40562362238), so tap its centre, as the chats view menu.
        let plus = app.buttons["composer.add"]
        XCTAssertTrue(waitForFrame(plus, in: app, 10), "the + button never got a frame")
        let plusNewChat = app.buttons["composer.newChat"]
        for _ in 0..<3 where !plusNewChat.exists {
            plus.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = plusNewChat.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(plusNewChat.exists, "the + menu opens")
        XCTAssertTrue(app.buttons["composer.files"].exists, "the + menu offers files")
        // New chat sits last and opens in place into the three kinds.
        plusNewChat.tap()
        let newAgent = app.buttons["composer.newAgent"]
        XCTAssertTrue(newAgent.waitForExistence(timeout: 5), "New chat opens")
        XCTAssertTrue(app.buttons["composer.newPhoto"].exists, "the + menu offers a photo chat")
        XCTAssertTrue(app.buttons["composer.newVideo"].exists, "the + menu offers a video chat")
        XCTAssertTrue(app.buttons["composer.terminal"].exists, "the + menu offers a terminal")
        attach(app, "\(theme)-4b-plus-menu")
        // Beside the menu, not above it: opened out it reaches this high, and a tap at the screen's
        // centre landed on Add repository and left its sheet over the message box (run 48341683961).
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.25)).tap()
        XCTAssertTrue(waitGone(app.buttons["composer.newAgent"], busyWait), "the + menu closes")

        let message = app.input("chat.message")
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        message.tap()
        message.typeText("please approve a cleanup")
        app.buttons["Send"].tap()
        // The Live Activity starts in this stretch and the simulator slows down
        // with it: the card took 15 s in one pass and over 30 s in the next (#831).
        let card = app.staticTexts["Approve this tool?"]
        XCTAssertTrue(card.waitForExistence(timeout: computerWait), "the guarded tool asks the phone")
        attach(app, "\(theme)-5-approval")
        // Known, unresolved: with the card up, the audit reports the transcript's
        // "Run rm -rf …" step as clipped (approval) or low-contrast (question),
        // though the capture shows it whole and readable. Unchanged by four fixes
        // (two-line labels, scrolling after layout, a minimum-height transcript,
        // waiting for the keyboard to settle). Excluded only here; see the PR.
        auditAccessibility(app, "\(theme)-approval", ignoring: ["Run rm -rf ./nekko-itest-dist"])
        // Deny and Answer are tapped again if a busy app dropped the tap (run 40447057708).
        XCTAssertTrue(app.buttons["Deny"].tapUntil { !card.exists }, "the card closes after Deny")
        attach(app, "\(theme)-6-denied")

        // The agent asks; the phone answers.
        message.tap()
        message.typeText("ask me which platform")
        app.buttons["Send"].tap()
        let question = app.staticTexts["Which platform should I build first?"]
        XCTAssertTrue(question.waitForExistence(timeout: computerWait), "the question reaches the phone")
        attach(app, "\(theme)-6b-question")
        // Known, unresolved: with the card up, the audit reports the transcript's
        // "Run rm -rf …" step as clipped (approval) or low-contrast (question),
        // though the capture shows it whole and readable. Unchanged by four fixes
        // (two-line labels, scrolling after layout, a minimum-height transcript,
        // waiting for the keyboard to settle). Excluded only here; see the PR.
        auditAccessibility(app, "\(theme)-question", ignoring: ["Run rm -rf ./nekko-itest-dist"])
        // A busy app can drop the option's tap, and Answer stays disabled until one is picked.
        let ios = app.buttons["iOS"].firstMatch
        XCTAssertTrue(ios.tapUntil { ios.isSelected }, "the option is picked")
        XCTAssertTrue(app.buttons["Send answers"].tapUntil { !question.exists }, "the question closes after sending answers")
        XCTAssertTrue(app.staticTexts["Hello from your computer."].firstMatch.waitForExistence(timeout: computerWait))

        // The agent writes a file; the phone reads the change, read only (the
        // stack turns the computer's "Let phones see changes" on). The chat has
        // no folder picked, so the write asks first and the phone allows it.
        message.tap()
        message.typeText("write a note")
        app.buttons["Send"].tap()
        XCTAssertTrue(card.waitForExistence(timeout: computerWait), "the write outside the chat's folders asks the phone")
        XCTAssertTrue(app.buttons["Allow"].tapUntil { !card.exists }, "the card closes after Allow")
        let step = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "nekko-itest-note.txt")).firstMatch
        XCTAssertTrue(step.waitForExistence(timeout: computerWait), "the write step shows in the chat")
        sleep(2)
        waitForSystemBannersToClear()
        app.buttons["More"].tap()
        // It says how many files changed, and only shows once there are some.
        app.buttons["1 file changed"].tap()
        let note = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "nekko-itest-note.txt", "new file, 2 added")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: computerWait), "the changed file reaches the phone")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Read only")).firstMatch.exists)
        XCTAssertFalse(app.buttons["Accept"].exists)
        attach(app, "\(theme)-6d-changes")
        auditAccessibility(app, "\(theme)-changes")
        // Ask about a change: the quote lands in the message box, unsent, and the sheet closes.
        let line = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Added line 2")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: busyWait), "the diff shows its lines")
        let ask = app.buttons["Ask about this change"].firstMatch
        XCTAssertTrue(contextMenuItem(ask, afterLongPressOn: line), "the line's menu offers to ask about it")
        XCTAssertTrue(ask.tapUntil { !note.exists }, "the changes sheet closes after Ask")
        XCTAssertTrue(message.waitForExistence(timeout: busyWait))
        XCTAssertTrue((message.value as? String ?? "").contains("+written by the agent"), "the quote is in the message box: \(message.value ?? "")")
        attach(app, "\(theme)-6e-asked")

        // A longer run, then Home: the Live Activity takes over in the Dynamic Island.
        // In a launch of its own with Live Activities on: on for the whole journey, every
        // run started one, and on a loaded runner the simulator then stopped answering
        // XCTest's queries for 30 s or more right after Send (the approval card, the
        // question, the slow reply; #1019). The request itself took under 0.7 s.
        app.terminate()
        app.launchArguments = defaults + ["-onboarded", "YES", "-liveActivityLevel", "standard"]
        app.launch()
        XCTAssertTrue(waitOnline(app, busyWait), "back online after the relaunch")
        expandDoneGroup(in: app)
        let chatRow = app.descendants(matching: .any).matching(identifier: "chats.row").firstMatch
        XCTAssertTrue(chatRow.waitForExistence(timeout: busyWait))
        chatRow.tap()
        XCTAssertTrue(message.waitForExistence(timeout: busyWait))
        message.tap()
        message.typeText("a slow one please")
        app.buttons["Send"].tap()
        // A slow simulator can take 15 s just to deliver the tap; the reply itself starts within seconds.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "word2")).firstMatch.waitForExistence(timeout: computerWait),
                      "the slow reply never started streaming")
        XCUIDevice.shared.press(.home)
        sleep(3)
        // The whole screen, without querying SpringBoard: on a loaded simulator finding it timed out.
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "\(theme)-6c-live-activity"
        shot.lifetime = .keepAlways
        add(shot)
        app.activate()

        let menu = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Computers and settings")).firstMatch
        let back = app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(back.waitForExistence(timeout: busyWait))
        XCTAssertTrue(back.tapUntil { menu.exists }, "back to the chats")
        attach(app, "\(theme)-7-chats-after")

        // Settings → Connection: the route, Tailscale on this phone, and what happened.
        // A coordinate tap: right after going back, XCTest can't "scroll to" the nav bar button.
        // Mid-transition the button exists with no frame yet, and asking XCTest whether it is
        // hittable then fails the test outright; wait for a real frame instead.
        XCTAssertTrue(waitForFrame(menu, in: app, 10), "the computer menu never got a frame")
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["Settings"].firstMatch.tapUntil { app.navigationBars["Settings"].exists }, "the menu opens Settings")
        let connection = app.buttons["Connection"].firstMatch
        XCTAssertTrue(reveal(connection, in: app), "Settings → Connection")
        connection.tap()
        // LabeledContent reads as one element: "Status" with the value "Online".
        let online = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Online", "Online")).firstMatch
        XCTAssertTrue(online.waitForExistence(timeout: 10), "the status reads online")
        attach(app, "\(theme)-7b-connection")
        auditAccessibility(app, "\(theme)-connection")

        // The link carries a second route (IO-20): the screen names both, and
        // Check routes looks each one up, connects and says hello (IO-21).
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Other routes")).firstMatch.exists)
        let check = app.buttons["check-routes"].firstMatch
        for _ in 0..<3 where !(check.exists && check.isHittable) { app.swipeUp() }
        check.tap()
        let answered = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "answered")).firstMatch
        XCTAssertTrue(answered.waitForExistence(timeout: computerWait), "a relay hello came back")
        attach(app, "\(theme)-7c-checks")
        // The results push Share diagnostics below the fold; a List only builds what's on screen.
        let share = app.buttons["share-diagnostics"].firstMatch
        for _ in 0..<4 where !(share.exists && share.isHittable) { app.swipeUp() }
        XCTAssertTrue(share.exists, "Share diagnostics is offered")
        attach(app, "\(theme)-7d-share")
        // Settings → Notify me about (IO-30) and Dictation (IO-28).
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let finished = app.switches["settings.notify.finished"]
        guard revealNotificationControl(finished, in: app) else {
            XCTFail("Settings → Notify me about is fully below the navigation bar")
            return
        }
        attach(app, "\(theme)-7d-notification-controls")
        let controlsTree = XCTAttachment(string: app.debugDescription)
        controlsTree.name = "\(theme)-notification-controls-AX"
        controlsTree.lifetime = .keepAlways
        add(controlsTree)
        XCTAssertEqual(finished.value as? String, "1")
        // iOS 17's SwiftUI toggle is a row-wide switch holding the real one; tapping the row does nothing.
        let knob = finished.switches.firstMatch
        (knob.exists ? knob : finished).tap()
        XCTAssertTrue(waitValue(finished, "0", 5), "finished replies switched off")
        // Through the computer and the test stack's relay, which has no Apple push key:
        // the app shows it, and says so.
        let test = app.buttons["settings.notify.test"]
        guard revealNotificationControl(test, in: app) else {
            XCTFail("Send a test notification is fully below the navigation bar")
            return
        }
        // The button is disabled while the phone isn't online, and a tap on it then does nothing.
        let enabled = expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: test)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: busyWait), .completed, "Send a test notification is enabled")
        test.tap()
        let result = app.staticTexts["settings.notify.testResult"]
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        // A slow simulator can drop the first-run prompt, and then iOS asks here instead.
        // Keep the notification's original 20-second result contract. The button is online
        // before the tap; pausing the poll avoids flooding the simulator with queries.
        // A slower result is a failure to diagnose, not a reason to lengthen this deadline.
        let deadline = Date().addingTimeInterval(20)
        while !result.exists, Date() < deadline {
            if springboard.buttons["Allow"].exists { springboard.buttons["Allow"].tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        XCTAssertTrue(result.exists, "the test reports which path it took")
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Test notification")).firstMatch
        // Check the banner immediately after the result appears: system banners auto-dismiss in
        // a few seconds, and reading result.label takes an accessibility round-trip that can
        // push the banner out of its display window on a slow runner.
        let bannerSeenEarly = banner.exists
        XCTAssertTrue(result.label.contains("shown by the app"), result.label)
        XCTAssertTrue(bannerSeenEarly || banner.waitForExistence(timeout: 10), "the test notification shows over the app")
        let bannerShot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        bannerShot.name = "\(theme)-7e-test-notification"
        bannerShot.lifetime = .keepAlways
        add(bannerShot)
        sleep(6) // the banner goes up before the audit samples the screen
        auditAccessibility(app, "\(theme)-settings-notifications")
        let hold = app.buttons["Hold to talk"].firstMatch
        XCTAssertTrue(reveal(hold, in: app), "Settings → Dictation")
        settle()
        hold.tap()
        // The section's footer can sit just below the screen, out of a lazy list's tree.
        XCTAssertTrue(reveal(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Hold the microphone while you speak")).firstMatch, in: app),
                      "the hold-to-talk hint")
        attach(app, "\(theme)-7f-settings-dictation")
        auditAccessibility(app, "\(theme)-settings-dictation")

        // Shared from another app: relaunch with what the share extension leaves
        // in the App Group. New chat opens with the text; nothing is sent.
        app.terminate()
        let shared = "Summarise https://example.com/release-notes"
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", theme == "dark" ? "dark" : "light", "-uiTestShare", shared]
        app.launch()
        let prefilled = app.input("newChat.prompt")
        XCTAssertTrue(prefilled.waitForExistence(timeout: 15), "New chat opened for the share")
        XCTAssertEqual(prefilled.value as? String, shared)
        XCTAssertTrue(app.navigationBars["New chat"].exists)
        attach(app, "\(theme)-8-shared")

        // No Start or Send: leave the composer and resume the exact same
        // local prompt from the list, first by its row and then by New chat.
        let leaveNew = app.navigationBars["New chat"].buttons.element(boundBy: 0)
        leaveNew.tap()
        // The unsent text waits in the slim bar, which opens the composer in place.
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        XCTAssertTrue(bar.label.contains(shared))
        bar.tap()
        XCTAssertTrue(prefilled.waitForExistence(timeout: 5))
        XCTAssertEqual(prefilled.value as? String, shared)
        app.buttons["newChat.minimize"].tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        app.navigationBars["Agents"].buttons["New chat"].tap()
        XCTAssertTrue(prefilled.waitForExistence(timeout: 5))
        XCTAssertEqual(prefilled.value as? String, shared)
    }

    /// The computer's QR opens `nekko-agent-pair:` from the Camera app: iOS asks
    /// "Open in Nekko Agent?", the app shows the confirmation sheet, and pairing
    /// from it connects.
    /// Offline mode (IO-18): with the relay down, a prompt is written and sent
    /// "when online"; it waits in the transcript, and once the relay is back it
    /// is delivered exactly once and answered.
    func testSendWithTheRelayDownAndSeeItDelivered() throws {
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["NEKKO_ITEST_LINK"], let link = URL(string: raw), let ctl = env["NEKKO_ITEST_RELAY_CTL"] else {
            throw XCTSkip("set NEKKO_ITEST_LINK and NEKKO_ITEST_RELAY_CTL (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        // Past the first run (IO-31), which the live journey walks; this test is about the outbox.
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-theme", "light", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        allowSystemAlerts()
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        app.buttons["Pair"].firstMatch.tap()
        tapSystemAlertIfShown()
        passCelebration(app)
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer")

        app.navigationBars.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText("Say hello")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from your computer."].waitForExistence(timeout: computerWait), "the first reply streamed in")

        // The relay goes away: the composer stays usable and says the prompt will wait.
        relay(ctl, "stop")
        let later = app.buttons["chat.sendLater"]
        XCTAssertTrue(later.waitForExistence(timeout: computerWait), "the composer offers Send when online")
        let message = app.input("chat.message")
        message.tap()
        message.typeText("written while offline")
        XCTAssertTrue(app.descendants(matching: .any)["chat.offlineNote"].exists)
        later.tap()
        let waiting = app.staticTexts["Waiting to send"]
        XCTAssertTrue(waiting.waitForExistence(timeout: 10), "the prompt waits in the transcript")
        attach(app, "offline-1-waiting")
        auditAccessibility(app, "offline-waiting")

        // Back: it goes on its own, once. (Not tapping Try now: the app often
        // reconnects and delivers first, and the row vanishes mid-tap.)
        XCTAssertTrue(app.buttons["Try now"].exists, "the waiting row offers Try now while offline")
        relay(ctl, "start")
        XCTAssertTrue(waitGone(waiting, 90), "the waiting prompt was delivered")
        // A user bubble reads as one element, "You: …".
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: written while offline"))
        XCTAssertTrue(sent.firstMatch.waitForExistence(timeout: computerWait))
        // The transcript's replies only: the suggested follow-up under the last one (#5542) says the
        // same words, because the fake model answers every request alike, but carries its own identifier.
        let replies = app.staticTexts.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Hello from your computer.", "chat.suggestionText"))
        func transcriptReplies() -> Int {
            let top = message.frame.minY
            return replies.allElementsBoundByIndex.filter { $0.exists && $0.frame.midY < top }.count
        }
        let deadline = Date().addingTimeInterval(computerWait)
        while transcriptReplies() < 2 && Date() < deadline { sleep(1) }
        sleep(2)
        XCTAssertEqual(sent.count, 1, "delivered exactly once")
        XCTAssertEqual(transcriptReplies(), 2, "answered once")
        attach(app, "offline-2-delivered")

        // Read offline and instant paint (OF-5, OF-6, on by default): the relay
        // goes away and the app starts cold. The list and the chat are on screen
        // from the phone's saved copies, marked as saved, before any answer.
        relay(ctl, "stop")
        app.terminate()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-theme", "light", "-onboarded", "YES"]
        app.launch()
        // While the phone still tries the computer, the sync pill says so in place of the note (#5611);
        // once it gives up (about 35 seconds) the note says when the list was saved.
        let marked = app.descendants(matching: .any).matching(NSPredicate(format: "identifier IN %@", ["chats.sync", "chats.savedList"])).firstMatch
        XCTAssertTrue(marked.waitForExistence(timeout: 10), "the saved list, marked as not current")
        expandDoneGroup(in: app)
        let row = app.descendants(matching: .any).matching(identifier: "chats.row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "the saved chats, before any answer")
        XCTAssertTrue(app.descendants(matching: .any)["chats.savedList"].waitForExistence(timeout: 60), "the note that the list is a saved copy")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat.savedCopy"].waitForExistence(timeout: 5), "the saved copy, marked as one")
        XCTAssertTrue(app.staticTexts["Hello from your computer."].firstMatch.exists, "what the computer said, readable offline")
        attach(app, "offline-3-saved-copy")
    }

    /// IO-22 to IO-29 in the app: edit a queued prompt while a reply runs, fork
    /// from a prompt into a new chat, Continue on the chat list, the computer's
    /// automation run from the phone, and usage. Each screen is audited.
    func testQueueForkAutomationsAndUsageFromThePhone() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        // Past the first run (IO-31): testPairStreamAndApproveFromThePhone walks it.
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-theme", "light", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        allowSystemAlerts()
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        app.buttons["Pair"].firstMatch.tap()
        tapSystemAlertIfShown()
        passCelebration(app)
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer")

        app.navigationBars.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText("Say hello")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from your computer."].waitForExistence(timeout: computerWait), "the first reply streamed in")

        // IO-22: a slow reply runs; a follow-up waits in the queue and is edited before it runs.
        let message = app.input("chat.message")
        message.tap()
        // "long run" streams for 90 s on the fake model: time for a slow simulator to type and edit.
        message.typeText("a long run please")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "word1")).firstMatch.waitForExistence(timeout: computerWait))
        message.tap()
        message.typeText("next one")
        let queue = app.buttons["Queue"]
        XCTAssertTrue(queue.waitForExistence(timeout: 10), "mid-run, Send queues")
        queue.tap()
        let edit = app.buttons["chat.queue.edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the queued prompt shows with Edit")
        attach(app, "beyond-1-queued")
        edit.tap()
        let editor = app.input("queue.editor.text")
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()
        editor.typeText(", edited")
        attach(app, "beyond-2-queue-editor")
        app.buttons["queue.editor.save"].tap()
        let edited = app.staticTexts["next one, edited"]
        XCTAssertTrue(edited.waitForExistence(timeout: computerWait), "the edit reached the computer's queue")
        attach(app, "beyond-3-queue-edited")
        auditAccessibility(app, "beyond-queue")
        // Its reply streams on, and while it does the transcript keeps scrolling to the
        // end, which cancels a long press (no menu after two presses, run 40447057708).
        XCTAssertTrue(waitGone(app.buttons["Stop"].firstMatch, computerWait), "the edited prompt's reply finished")
        // After streaming ends the transcript is static; the edited-prompt row is in the
        // accessibility tree. While streaming, view recycling can remove it (#2547).
        let ranEdited = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: next one, edited"))
        XCTAssertTrue(ranEdited.firstMatch.waitForExistence(timeout: 10), "the edited prompt ran")

        // IO-23: fork from a prompt; the new chat has it in its message box. The second prompt,
        // not the first: at the top of this transcript the first bubble is drawn but missing from
        // the accessibility tree (runs 42914771556 and 42923097159, #2547), so XCTest can't press it.
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: a long run please")).firstMatch
        // The transcript only draws what is near the screen, and the message box (taller since
        // #1250) and keyboard leave it a strip: scroll back up to the first prompt. Drag near
        // the top, where the transcript is; the middle of the screen is the message box.
        // XCTest calls the bubble hittable while it is still under the navigation bar, where a
        // long press opens nothing, so scroll until it is below the bar.
        // The queue editor's Save leaves the message box focused: put the keyboard away
        // first, or the transcript is a strip a late scroll to the end can take back
        // (run 42609313779: up at the first prompt, then back at the end).
        let hideKeyboard = app.buttons["composer.hideKeyboard"]
        if hideKeyboard.exists { hideKeyboard.tap(); settle() }
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        let barBottom = app.navigationBars.firstMatch.frame.maxY
        for _ in 0..<2 where !(first.exists && first.frame.minY > barBottom + 8) {
            for _ in 0..<12 where !(first.exists && first.frame.minY > barBottom + 8) {
                top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 160)))
            }
            settle()
        }
        XCTAssertTrue(first.waitForExistence(timeout: 10), "the prompt to fork from is on screen")
        // The menu item carries the identifier `chat.fork` (#868); XCTest matches
        // an element's identifier, not its label, once one is set.
        let fork = app.buttons["chat.fork"].firstMatch
        XCTAssertTrue(contextMenuItem(fork, afterLongPressOn: first), "the prompt's menu offers a fork")
        attach(app, "beyond-4-fork-menu")
        fork.tap()
        let forkedBox = app.input("chat.message")
        let seeded = expectation(for: NSPredicate(format: "value == %@", "a long run please"), evaluatedWith: forkedBox)
        wait(for: [seeded], timeout: computerWait)
        attach(app, "beyond-5-forked")

        // The chat list, with its view menu (group, sort, show) in place of the old Continue card.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        expandDoneGroup(in: app)
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "chats.row").firstMatch.waitForExistence(timeout: 15), "the chats")
        // A navigation-bar button: no hit point for XCTest, so tap its centre (as the computer menu).
        let viewMenu = app.buttons["chats.view"].firstMatch
        XCTAssertTrue(viewMenu.waitForExistence(timeout: 5), "the view menu")
        XCTAssertTrue(waitForFrame(viewMenu, in: app, 10), "the view menu never got a frame")
        viewMenu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(viewOptionsGroupBy(app).waitForExistence(timeout: 5), "Group by")
        attach(app, "beyond-6-view-menu")
        closeViewOptions(app)
        auditAccessibility(app, "beyond-chats")

        // IO-26: the computer's automation, run from the phone; its answer comes back.
        let menu = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Computers and settings")).firstMatch
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.openPanelCode()
        XCTAssertTrue(app.buttons["Automations"].firstMatch.tapUntil { app.navigationBars["Automations"].exists }, "the menu opens Automations")
        let run = app.buttons["Run Say hello nightly now"]
        XCTAssertTrue(run.waitForExistence(timeout: 15), "the task is listed with Run now")
        attach(app, "beyond-7-automations")
        auditAccessibility(app, "beyond-automations")
        run.tap()
        let result = app.staticTexts["Hello from your computer."]
        XCTAssertTrue(result.waitForExistence(timeout: computerWait), "the run's answer shows as the last result")
        attach(app, "beyond-8-ran")

        // IO-29: usage, read only.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        // Usage and limits sits under the account disclosure (#3681).
        let account = app.buttons["chats.menu.account"]
        XCTAssertTrue(account.waitForExistence(timeout: 10), "the menu has the account row")
        account.tap()
        XCTAssertTrue(app.buttons["Usage and limits"].firstMatch.tapUntil { app.navigationBars["Usage and limits"].exists }, "the menu opens Usage and limits")
        XCTAssertTrue(app.navigationBars["Usage and limits"].waitForExistence(timeout: 10))
        sleep(2)
        attach(app, "beyond-9-usage")
        auditAccessibility(app, "beyond-usage")

        // IO-33 FA-5: the computer's logs, read only.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.openPanelCode()
        XCTAssertTrue(app.buttons["computer.logs"].firstMatch.tapUntil { app.navigationBars["Logs"].exists }, "the menu opens Logs")
        XCTAssertTrue(app.navigationBars["Logs"].waitForExistence(timeout: 10))
        let log = app.buttons["logs.row"].firstMatch
        XCTAssertTrue(log.waitForExistence(timeout: computerWait), "the computer lists its logs")
        attach(app, "beyond-10-logs")
        log.tap()
        XCTAssertTrue(app.buttons["log.refresh"].waitForExistence(timeout: 10), "a log opens with Refresh")
        attach(app, "beyond-11-log")
    }

    /// Simple and Expert: Simple's model control alone, then Expert's effort
    /// sheet, context gauge, monitor panel and the whole monitor with the
    /// computer's real hardware.
    func testSimpleAndExpertModes() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "light", "-expertMode", "NO", "-uiTestReset", "YES"]
        app.launch()
        allowSystemAlerts()
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        app.buttons["Pair"].firstMatch.tap()
        tapSystemAlertIfShown()
        passCelebration(app)
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer")

        // Search is in the computer menu, in place of the slim row; Cancel brings the row back.
        let menu = app.buttons["chats.menu"].firstMatch
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let search = app.textFields["chats.search"]
        XCTAssertTrue(app.buttons["Search"].firstMatch.tapUntil { search.exists }, "the menu opens the search")
        attach(app, "modes-0-search")
        app.buttons["chats.search.cancel"].tap()
        XCTAssertTrue(waitGone(search, 5), "Cancel closes the search")
        XCTAssertTrue(app.buttons["chats.view"].waitForExistence(timeout: 5), "the toolbar is back")

        // Logs: this phone's, then each computer's.
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.openPanelCode()
        XCTAssertTrue(app.buttons["computer.logs"].firstMatch.tapUntil { app.navigationBars["Logs"].exists }, "the menu opens Logs")
        XCTAssertTrue(app.buttons["logs.phone"].waitForExistence(timeout: 10), "Logs leads with this phone's connection log")
        XCTAssertTrue(app.buttons["logs.row"].firstMatch.waitForExistence(timeout: 20), "then the computer's logs")
        attach(app, "modes-0b-logs")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        app.navigationBars.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText("Say hello")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from your computer."].waitForExistence(timeout: 30), "the first reply streamed in")

        // Simple: the model and effort control, the context gauge, and no monitor (no local model is loaded).
        let modelEffort = app.buttons["chat.modelEffort"]
        XCTAssertTrue(modelEffort.waitForExistence(timeout: 10), "the composer has the model control")
        XCTAssertTrue(app.buttons["chat.context"].exists, "Simple mode shows the context gauge")
        XCTAssertFalse(app.buttons["chat.monitor"].exists, "Simple mode has no monitor without a local model")
        settle()
        attach(app, "modes-1-simple")
        auditAccessibility(app, "modes-simple")

        // Advanced, from the chat's More menu: the context gauge. The hardware stays away here too until a local model runs.
        chooseMode("Advanced", in: app)
        let panel = app.buttons["chat.monitor"]
        XCTAssertFalse(panel.waitForExistence(timeout: 5), "Advanced has no monitor without a local model")
        XCTAssertTrue(app.buttons["chat.context"].exists, "Advanced shows the context gauge")

        // The chat's own model reports no effort levels, so its picker has no slider. Picking one
        // that does brings the slider up in place: its hot end is Max, and the level reads under it.
        modelEffort.tap()
        let slider = app.descendants(matching: .any)["modelEffort.slider"].firstMatch
        let effortModel = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Effort model")).firstMatch
        XCTAssertTrue(effortModel.waitForExistence(timeout: 20), "the picker lists the model with effort levels")
        XCTAssertFalse(slider.exists, "a model with no effort levels has no slider")
        effortModel.tap()
        XCTAssertTrue(slider.waitForExistence(timeout: 10), "the picker holds the effort slider")
        slider.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        wait(for: [expectation(for: NSPredicate(format: "value == %@", "Max"), evaluatedWith: slider)], timeout: 10)
        attach(app, "modes-2-model-effort")
        app.navigationBars["Model"].buttons["Done"].tap()
        XCTAssertTrue(modelEffort.waitForExistence(timeout: 5))

        // A local model loads: the minimal monitor joins the row under the title.
        app.terminate()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "light", "-expertMode", "YES", "-workingSteps", "show", "-uiTestLocalModel"]
        app.launch()
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer again")
        expandDoneGroup(in: app)
        let row = app.descendants(matching: .any).matching(identifier: "chats.row").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the chat is still in the list")
        row.tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 15), "the monitor shows while a local model runs")

        // A reading or two: the panel reads every 3 seconds.
        RunLoop.current.run(until: Date().addingTimeInterval(4))
        attach(app, "modes-3-expert")
        auditAccessibility(app, "modes-expert")
        // Touch and hold the pill, drag it to the right edge: it docks there, its gauges stacked.
        let window = app.windows.firstMatch
        panel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.4)))
        settle()
        XCTAssertGreaterThan(panel.frame.midX, window.frame.width * 0.7, "the pill docks on the right")
        XCTAssertGreaterThan(panel.frame.height, panel.frame.width, "docked at a side, the gauges stack")
        attach(app, "modes-3b-docked-right")
        // A swipe into the edge tucks it away as a slim tab; a tap on the tab brings it back.
        let tab = app.buttons["chat.pill.tab"]
        // From the narrow monitor's centre, the edge can be less than the tuck's 24 points away.
        // Start just inside its inner edge and stay horizontal, rather than opening its tap action.
        let tuckStart = panel.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5))
        let tuckEnd = tuckStart.withOffset(CGVector(dx: window.frame.maxX - 1 - tuckStart.screenPoint.x, dy: 0))
        XCTAssertGreaterThan(tuckEnd.screenPoint.x - tuckStart.screenPoint.x, 24, "the swipe crosses the tuck threshold")
        tuckStart.press(forDuration: 0.01, thenDragTo: tuckEnd, withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "a swipe into the side tucks the pill away")
        XCTAssertFalse(app.buttons["monitor.sheet"].exists, "a tuck swipe does not open the monitor details")
        XCTAssertFalse(panel.exists)
        settle()
        attach(app, "modes-3c-tucked-right")
        tab.tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5), "the tab brings the pill back")
        settle()
        // And back under the bar, across.
        panel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.7, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14)))
        settle()
        XCTAssertLessThan(panel.frame.height, panel.frame.width, "back across the top")
        // Under the bar, a swipe up tucks it into the bar.
        panel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.01, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02)), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "a swipe up tucks the pill under the bar")
        attach(app, "modes-3d-tucked-top")
        tab.tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        settle()
        // A tap opens the pill into the agent's details.
        panel.tap()
        // The pill opens into the agent's details.
        // A list section header can read in capitals, so match its identifier or its words in any case.
        let models = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@ OR label ==[c] %@", "monitor.models", "Loaded models")).firstMatch
        XCTAssertTrue(models.waitForExistence(timeout: 10), "the agent's panel lists the loaded models")
        settle()
        attach(app, "modes-4-monitor")
        app.buttons["Done"].firstMatch.tap()

        // Back to Simple: the panel stays while the local model runs.
        chooseMode("Simple", in: app)
        XCTAssertTrue(panel.waitForExistence(timeout: 10), "the monitor stays in Simple while a local model runs")
    }

    /// The plan sheet (#1474): the agent's `update_plan` shows behind the
    /// composer folded to the step being worked, and opens to the whole plan.
    func testPlanSheetBehindTheComposer() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", "light", "-uiTestReset", "YES"]
        app.launch()
        allowSystemAlerts()
        let start = app.buttons["welcome.tailscale"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        openWelcomePairing(app, choice: start)
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        app.buttons["Pair"].firstMatch.tap()
        tapSystemAlertIfShown()
        passCelebration(app)
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer")

        app.navigationBars.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        // The fake model answers "make a plan" with update_plan; the task link lands on the first step.
        prompt.typeText("Make a plan for https://linear.app/nekko/issue/NEK-412")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from your computer."].firstMatch.waitForExistence(timeout: computerWait), "the reply after the plan streamed in")

        let folded = app.buttons["chat.planFolded"]
        XCTAssertTrue(folded.waitForExistence(timeout: busyWait), "the plan shows behind the composer")
        XCTAssertTrue(folded.label.contains("Draw the plan sheet"), "the folded header names the step being worked")
        XCTAssertTrue(folded.label.contains("2 of 4"), "the folded header gives the step's position")
        XCTAssertTrue(app.staticTexts["NEK-412"].exists, "the chat's task link, from the first step, says what the work is for")
        settle()
        attach(app, "plan-1-folded")

        folded.tap()
        XCTAssertTrue(app.buttons["chat.planOpen"].waitForExistence(timeout: 10), "tapping it opens the whole plan")
        XCTAssertTrue(app.staticTexts["Open a pull request"].exists, "every step shows")
        XCTAssertTrue(app.staticTexts["Tucked behind the composer"].exists, "the step being worked shows its note")
        app.descendants(matching: .any)["chat.planCompleted"].firstMatch.tap()
        // The finished first step has no results for the user (a task link says what the work is for),
        // so it starts squeezed to its title; a tap opens its note and task link.
        XCTAssertFalse(app.staticTexts["Found the message box"].exists, "a finished step without results is squeezed")
        // A reported check is a mark on the step's bullet (the desktop's), never a chip beside it.
        XCTAssertTrue(app.descendants(matching: .any)["Verified on macOS, agent-reported"].firstMatch.exists, "a passed check marks its bullet")
        XCTAssertTrue(app.descendants(matching: .any)["Check failed, agent-reported"].firstMatch.exists, "a failed check marks its bullet")
        XCTAssertFalse(app.staticTexts["Verified on macOS"].exists, "no verification chip")
        XCTAssertFalse(app.staticTexts["Check failed"].exists, "no verification chip")
        settle()
        attach(app, "plan-2-open")
        // Its title, not the row's centre: open, the centre is the task link's chip.
        let first = app.staticTexts["Read the composer code"].firstMatch
        first.tap()
        XCTAssertTrue(app.staticTexts["Found the message box"].waitForExistence(timeout: 5), "tapping a finished step opens it")
        XCTAssertTrue(app.staticTexts["NEK-412"].exists, "the task link sits on the first step")
        settle()
        attach(app, "plan-3-step-open")
        auditAccessibility(app, "plan-open")
        first.tap()
        XCTAssertTrue(waitGone(app.staticTexts["Found the message box"], 5), "a second tap folds it again")

        app.buttons["chat.planOpen"].tap()
        XCTAssertTrue(folded.waitForExistence(timeout: 10), "the header folds it again")
    }

    func testPairFromADeepLink() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["welcome.tailscale"].waitForExistence(timeout: 10))

        XCUIDevice.shared.system.open(link)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let open = springboard.buttons["Open"]
        if open.waitForExistence(timeout: 5) { open.tap() }

        let sheet = app.navigationBars["Pair with a computer?"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "the link opens the confirmation sheet")
        attach(app, "deeplink-1-confirm")
        // The sheet is still sliding up when its bar first exists; a tap then lands
        // where the button was and is lost. Tap once it has stopped moving.
        let pair = sheet.buttons["Pair"]
        XCTAssertTrue(waitForSteadyFrame(pair, in: app, 10), "the sheet's Pair button never settled")
        pair.tap()
        tapSystemAlertIfShown()
        passCelebration(app)

        let newChat = app.navigationBars.buttons["New chat"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 20))
        XCTAssertTrue(waitOnline(app, 20), "paired from the link and connected")
        attach(app, "deeplink-2-connected")
    }

    /// One list across every place chats run (decision 0050): a paired computer
    /// and this iPhone's own provider (the fixture, which answers in the simulator).
    /// A chat on each, both in the list with where they run, Group by → Computer,
    /// the iPhone's chat itself, and Settings → Models on this iPhone.
    func testChatsOnTheComputerAndOnThisIPhoneInOneList() throws {
        guard let raw = ProcessInfo.processInfo.environment["NEKKO_ITEST_LINK"], let link = URL(string: raw) else {
            throw XCTSkip("set NEKKO_ITEST_LINK (apps/ios/scripts/itest-stack.sh)")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-theme", "light", "-onboarded", "YES", "-uiTestReset", "YES",
                               "-uiTestPhoneProvider", "-phoneCloudBeta", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        allowSystemAlerts()

        // This iPhone runs chats of its own, so the list shows before any computer is paired.
        let menu = app.buttons["chats.menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the chat list, with no computer paired")
        attach(app, "fleet-0-phone-only")
        XCTAssertTrue(waitForFrame(menu, in: app, 10))
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let settings = app.buttons["Settings"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()
        let models = app.buttons["settings.phoneModels"].firstMatch
        XCTAssertTrue(reveal(models, in: app), "Settings → Models on this iPhone")
        models.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Fixture Claude")).firstMatch
            .waitForExistence(timeout: 10), "the fixture provider")
        attach(app, "fleet-1-phone-models")
        auditAccessibility(app, "fleet-phone-models")
        app.buttons["phoneModels.add"].firstMatch.tap()
        XCTAssertTrue(app.buttons["addPhoneProvider.save"].firstMatch.waitForExistence(timeout: 5), "the Add sheet")
        attach(app, "fleet-1b-add-provider")
        auditAccessibility(app, "fleet-add-provider")
        app.buttons["Cancel"].firstMatch.tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Pair a computer from Settings → Paired computers, as a second place.
        menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        app.openPanelMore()
        app.buttons["Computers"].firstMatch.tap()
        let pair = app.buttons["Pair another computer"].firstMatch
        XCTAssertTrue(pair.waitForExistence(timeout: 5), "Pair another computer")
        pair.tap()
        let field = app.input("nekko-agent-pair:?relay=…")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tapAndType(link.absoluteString)
        app.buttons["Pair"].firstMatch.tap()
        tapSystemAlertIfShown()
        passCelebration(app)
        XCTAssertTrue(waitOnline(app, 30), "connected to the computer")

        // A chat on the computer.
        app.navigationBars.buttons["New chat"].tap()
        let prompt = app.newChatPrompt
        XCTAssertTrue(prompt.waitForExistence(timeout: 5))
        prompt.tap()
        prompt.typeText("Say hello")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from your computer."].waitForExistence(timeout: computerWait), "the computer's reply")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // A chat on this iPhone: New chat → Run on → This iPhone.
        app.navigationBars.buttons["New chat"].tap()
        let runOn = app.buttons["newChat.computer"].firstMatch
        XCTAssertTrue(runOn.waitForExistence(timeout: 5), "Run on, with this iPhone as a choice")
        runOn.tap()
        let here = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "This iPhone")).firstMatch
        XCTAssertTrue(here.waitForExistence(timeout: 5), "This iPhone in Run on")
        here.tap()
        let ask = app.input("Ask anything")
        XCTAssertTrue(ask.waitForExistence(timeout: 5), "New chat on this iPhone")
        XCTAssertTrue(app.buttons["newChat.computer"].firstMatch.label.contains("This iPhone"), "model ⟶ This iPhone on one line")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Opus 5.5")).firstMatch.waitForExistence(timeout: 10),
                      "the iPhone's model is chosen")
        attach(app, "fleet-2-new-chat-on-phone")
        ask.tap()
        ask.typeText("Plan a weekend in Kyoto")
        app.buttons["Start"].tap()
        XCTAssertTrue(app.staticTexts["Hello from this iPhone."].waitForExistence(timeout: 20), "the reply streamed from the iPhone's provider")
        XCTAssertTrue(app.descendants(matching: .any)["phoneChat.place"].exists, "the chat says where it runs")
        attach(app, "fleet-3-phone-chat")
        auditAccessibility(app, "fleet-phone-chat")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Both chats in one list, each naming where it runs.
        expandDoneGroup(in: app)
        let rows = app.descendants(matching: .any).matching(identifier: "chats.row")
        XCTAssertTrue(rows.element(boundBy: 1).waitForExistence(timeout: 15), "both chats in the list")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "On This iPhone")).firstMatch.exists,
                      "the iPhone's chat names its place")
        attach(app, "fleet-4-one-list")
        auditAccessibility(app, "fleet-one-list")

        // Group by → Computer: a heading per place.
        let viewMenu = app.buttons["chats.view"].firstMatch
        XCTAssertTrue(waitForFrame(viewMenu, in: app, 10))
        viewMenu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let groupBy = viewOptionsGroupBy(app)
        XCTAssertTrue(groupBy.waitForExistence(timeout: 5), "Group by")
        let byComputer = app.buttons["Computer"].firstMatch
        XCTAssertTrue(groupBy.tapUntil { byComputer.exists }, "Group by opens its choices")
        XCTAssertTrue(byComputer.waitForExistence(timeout: 5), "Group by → Computer")
        byComputer.tap()
        closeViewOptions(app)
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "This iPhone")).firstMatch
            .waitForExistence(timeout: 5), "a heading for this iPhone")
        attach(app, "fleet-5-by-computer")
        auditAccessibility(app, "fleet-by-computer")

        // Show chats from → This iPhone: only its chat. It is in the filter menu now (2026-12-07).
        let filters = app.buttons["chats.view"].firstMatch
        XCTAssertTrue(waitForFrame(filters, in: app, 10))
        filters.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let from = app.buttons["Show chats from"].firstMatch
        XCTAssertTrue(from.tapUntil { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "This iPhone")).firstMatch.exists }, "the filter menu has Show chats from")
        let onlyHere = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "This iPhone")).firstMatch
        XCTAssertTrue(onlyHere.waitForExistence(timeout: 5), "This iPhone in Show chats from")
        onlyHere.tap()
        XCTAssertTrue(waitGone(rows.element(boundBy: 1), 10), "only the iPhone's chat")
        attach(app, "fleet-6-only-this-iphone")
    }

    /// Fresh lists fold status groups, including after an online or offline relaunch.
    /// Open the archived chats as a user would; still assert their rows and contents below.
    private func expandDoneGroup(in app: XCUIApplication) {
        let done = app.buttons["chats.group.status:done"].firstMatch
        guard done.waitForExistence(timeout: busyWait) else {
            XCTFail("the archived chats have a Done group")
            return
        }
        // SwiftUI can append the status icon's Selected trait to the disclosure value.
        if (done.value as? String ?? "").hasPrefix("Collapsed") { done.tap() }
        let open = expectation(for: NSPredicate(format: "value BEGINSWITH %@", "Expanded"), evaluatedWith: done)
        wait(for: [open], timeout: busyWait)
    }

    private func allowSystemAlerts() {
        addUIInterruptionMonitor(withDescription: "system alerts") { alert in
            // firstMatch: on some simulators the camera alert lists its Allow button twice.
            for label in ["Allow", "OK", "Allow While Using App"] where alert.buttons[label].exists {
                alert.buttons[label].firstMatch.tap()
                return true
            }
            return false
        }
    }

    /// The attention notifications the run raises show as banners over the app for a few seconds. A tap that lands
    /// while one is up makes XCTest look the banner up to get past it, and when the banner leaves in between, the
    /// lookup fails the test ("No matches found for BannerNotification", pairing shard, run 48924538125).
    private func waitForSystemBannersToClear(timeout: TimeInterval = 15) {
        let banners = XCUIApplication(bundleIdentifier: "com.apple.springboard").descendants(matching: .any)
            .matching(identifier: "NotificationShortLookView").firstMatch
        let deadline = Date().addingTimeInterval(timeout)
        while banners.exists, Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.5)) }
    }

    /// Notification permission is asked right after pairing.
    private func tapSystemAlertIfShown() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 4) { allow.tap() }
    }

    /// Notification permission is asked right after pairing, from the checklist's Alerts row.
    /// Ends only when that row reads "Allowed", answering the system prompt whenever it shows.
    private func grantNotifications(_ app: XCUIApplication) {
        let row = app.buttons["permissions.row.notifications"]
        let action = app.buttons["permissions.action.notifications"]
        let allowed = NSPredicate(format: "value == %@", "Allowed")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        var tapped = false
        // The notification center on a freshly booted simulator answered the first request only
        // after two to three minutes (the prompt is absent until then), so wait for it, not a beat.
        let deadline = Date().addingTimeInterval(240)
        while Date() < deadline {
            if row.exists, allowed.evaluate(with: row) { return }
            if !tapped, action.exists, action.isHittable {
                action.tap()
                tapped = true
            }
            let allow = springboard.buttons["Allow"].firstMatch
            if allow.exists { allow.tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        XCTFail("the checklist never showed notifications as Allowed (offered: \(action.exists), tapped: \(tapped))")
    }

    /// Scrolls a long form until `e` can be tapped: down first, then back up
    /// (a form loads its rows lazily, so an off-screen row may not exist yet).
    private func reveal(_ e: XCUIElement, in app: XCUIApplication) -> Bool {
        if e.waitForExistence(timeout: 3), e.isHittable { return true }
        for up in [true, false] {
            for _ in 0..<8 {
                if up { app.swipeUp() } else { app.swipeDown() }
                if e.exists, e.isHittable { return true }
            }
        }
        return false
    }

    /// A lazy Settings row can be hittable underneath the navigation bar. In native
    /// run 42779029268 its switch tap scrolled to the top instead of changing value.
    /// Require the whole row inside the viewport and recheck after deceleration.
    private func revealNotificationControl(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        func insideContent() -> Bool {
            guard element.exists else { return false }
            let frame = element.frame
            let navigation = app.navigationBars.firstMatch
            let top = navigation.exists ? navigation.frame.maxY : app.frame.minY
            // Only the vertical edges matter. Settings is a plain list since #2947, so its
            // rows (and the row-wide switch in them) are the full width of the screen; a
            // side margin here made every row "outside" and the reveal fail after 16 drags.
            let viewport = CGRect(x: app.frame.minX, y: top + 8,
                                  width: app.frame.width, height: app.frame.maxY - top - 16)
            return !frame.isEmpty && viewport.contains(frame) && element.isHittable
        }
        for upward in [true, false] {
            for _ in 0..<8 {
                if insideContent() {
                    let frame = element.frame
                    settle()
                    if insideContent(), element.frame == frame { return true }
                    continue
                }
                if element.exists {
                    // Short content-only drags avoid overshooting the clipped row.
                    let navigation = app.navigationBars.firstMatch
                    let top = navigation.exists ? navigation.frame.maxY : app.frame.minY
                    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
                    let delta: CGFloat = element.frame.minY < top + 8 ? 120 : -120
                    start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: delta)))
                } else if upward {
                    app.swipeUp()
                } else {
                    app.swipeDown()
                }
                settle()
            }
        }
        return false
    }

    /// A tap while a swipe is still decelerating only stops the scroll; let it finish.
    private func settle() { RunLoop.current.run(until: Date().addingTimeInterval(1.2)) }

    /// Simple or Advanced, from the open chat's More menu (the floating pill's switch until 2026-11-05).
    private func chooseMode(_ name: String, in app: XCUIApplication) {
        let more = app.buttons["chat.more"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 5), "the chat has its More menu")
        more.tap()
        let item = app.buttons[name].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5), "the More menu offers \(name)")
        item.tap()
    }

    private func waitValue(_ e: XCUIElement, _ value: String, _ seconds: TimeInterval) -> Bool {
        let p = expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: e)
        return XCTWaiter.wait(for: [p], timeout: seconds) == .completed
    }

    /// Connected to the computer, as the computer menu says (New chat works offline too).
    private func waitOnline(_ app: XCUIApplication, _ seconds: TimeInterval) -> Bool {
        connectionMenu(app, "online").waitForExistence(timeout: seconds)
    }

    /// The computer pill reads "Computers and settings, <state>", where the state
    /// is the localized `stateName` ("Online", "Computer offline"), so match the
    /// end of the label without regard to case (#831).
    private func connectionMenu(_ app: XCUIApplication, _ state: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label ENDSWITH[c] %@", "Computers and settings", state)).firstMatch
    }

    /// `GET <NEKKO_ITEST_RELAY_CTL>/stop` or `/start` (apps/ios/scripts/relay-ctl.mjs): kill or restart the relay.
    private func relay(_ ctl: String, _ action: String) {
        let done = expectation(description: "relay \(action)")
        // Written once by the callback, read after the wait below has seen it fulfilled.
        nonisolated(unsafe) var status = 0
        URLSession.shared.dataTask(with: URL(string: "\(ctl)/\(action)")!) { _, response, _ in
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 20)
        XCTAssertEqual(status, 200, "relay \(action)")
    }

    /// Polls until the element has a non-empty frame inside the app's window.
    private func waitForFrame(_ e: XCUIElement, in app: XCUIApplication, _ seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        repeat {
            let f = e.frame
            if e.exists, !f.isEmpty, app.frame.contains(CGPoint(x: f.midX, y: f.midY)) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return false
    }

    /// Like `waitForFrame`, and the frame is the same on two reads half a second apart.
    private func waitForSteadyFrame(_ e: XCUIElement, in app: XCUIApplication, _ seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        var last: CGRect?
        repeat {
            if waitForFrame(e, in: app, max(0.5, deadline.timeIntervalSinceNow)) {
                let f = e.frame
                if f == last { return true }
                last = f
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        } while Date() < deadline
        return false
    }

    /// Long-presses `target` for its context menu and waits for `item` to show.
    /// On a loaded simulator the first press sometimes lands while the app is
    /// still busy and no menu opens (the fork step in run 40140666823, the
    /// "Ask about this change" step in run 40154800339); the item is given
    /// 10 s, and the press is made once more if it never showed (#1048).
    private func contextMenuItem(_ item: XCUIElement, afterLongPressOn target: XCUIElement) -> Bool {
        for attempt in 1...2 {
            target.press(forDuration: 1.0)
            if item.waitForExistence(timeout: 10) { return true }
            if attempt == 1 { _ = target.waitForExistence(timeout: 5) }
        }
        return false
    }

    /// The pairing celebration covers the app for a few seconds; Let's go closes it early.
    private func passCelebration(_ app: XCUIApplication, attachAs name: String? = nil) {
        let done = app.buttons["pairSuccess.done"]
        guard done.waitForExistence(timeout: 5) else { return }
        if let name { attach(app, name) }
        // It also closes by itself 3.4 s after it plays (without VoiceOver), so a tap
        // can find Let's go already gone (seen in the live relay pairing tests). Let it
        // close; tap only if it is still up after that. On a loaded runner the 3.4 s
        // timer fired between a 6 s wait giving up and the tap resolving the button
        // ("No matches found for pairSuccess.done", run 45404241625), so wait longer
        // for the timer and tap only a button that is still there.
        if !waitGone(done, 12), done.exists {
            done.tap()
            _ = waitGone(done, 5)
        }
    }

    private func waitGone(_ e: XCUIElement, _ seconds: TimeInterval) -> Bool {
        let p = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter.wait(for: [p], timeout: seconds) == .completed
    }

    /// The simulator's screen rather than the app's own screenshot: the app
    /// cannot answer a screenshot request while it is busy starting a Live
    /// Activity, and that timeout failed the test, not the journey (#831).
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
