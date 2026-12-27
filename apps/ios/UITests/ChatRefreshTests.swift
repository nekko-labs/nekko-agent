import XCTest

@MainActor
final class ChatRefreshTests: XCTestCase {
    func testChatEvidence() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        XCTAssertTrue(app.staticTexts["You are at the latest message."].waitForExistence(timeout: 15))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "chat-header"
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Opening a chat whose transcript comes in after the empty chat is laid out: its end
    /// shows at once, without the reader having to scroll for the rows to appear.
    func testALateTranscriptShowsItsEndWithoutScrolling() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-refreshLongChat", "-refreshSlowFirstRead",
                               "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        let latest = app.staticTexts["You are at the latest message."]
        XCTAssertTrue(latest.waitForExistence(timeout: 15), "the last row is built")
        // Past the settle after layout (under 0.2 s), with no touch from the test.
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertTrue(latest.isHittable, "the end of the transcript is on screen")
        // User rows combine their children and announce the author prefix.
        let before = app.descendants(matching: .any).matching(NSPredicate(
            format: "label == %@", "You: Message 29: let’s check the refresh at the end of this chat.")).firstMatch
        XCTAssertTrue(before.exists && before.isHittable, "the rows above the end are drawn too")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "late-transcript"
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testPullUpFromShortChatAndGreeting() {
        checkPull(long: false)
    }

    func testPullUpFromLongChatAndHistoryDoesNotRefresh() {
        checkPull(long: true)
    }

    private func checkPull(long: Bool) {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-refreshCountReloads", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        if long { app.launchArguments.append("-refreshLongChat") }
        app.launch()
        let latest = app.staticTexts["You are at the latest message."]
        XCTAssertTrue(latest.waitForExistence(timeout: 15))
        let mascot = app.buttons["chats.mascot"]
        XCTAssertTrue(mascot.exists)
        XCTAssertLessThan(mascot.frame.maxX, app.staticTexts["Refresh from the latest"].frame.minX)
        XCTAssertGreaterThanOrEqual(mascot.frame.width, 44)
        mascot.tap()
        XCTAssertEqual(mascot.value as? String, "Hello!")
        XCTAssertTrue(waitValue(mascot, "Idle", timeout: 4))
        // A chat opens at its end. Read its place before any swipe, which can stop just short of it.
        let rest = latest.frame.maxY
        if long {
            app.swipeDown()
            XCTAssertEqual(mascot.value as? String, "Idle", "pulling down/history is not a refresh")
            app.swipeUp()
            // A fling to the end does not count: pull again from the settled end.
            if mascot.value as? String == "Refreshing" { XCTAssertTrue(waitValue(mascot, "Idle", timeout: 8)) }
        }
        let before = reloads(app)
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        from.press(forDuration: 0.1, thenDragTo: to)
        XCTAssertTrue(reloaded(app, after: before), "upward bottom overscroll starts reload")
        let loading = XCTAttachment(screenshot: app.screenshot())
        loading.name = long ? "long-chat-loading" : "short-chat-loading"
        loading.lifetime = .keepAlways
        add(loading)
        XCTAssertTrue(waitValue(mascot, "Idle", timeout: 10))
        XCTAssertTrue(latest.isHittable, "the latest message remains visible after refresh")
        XCTAssertEqual(latest.frame.maxY, rest, accuracy: 4, "the page is back where it was")
        XCTAssertFalse(app.buttons["Scroll to latest"].exists, "the end is not somewhere to scroll to")
    }

    /// Where the last row is reported in a chat that opens at `rest`: the end of a long one, the top of a short one.
    private func restingPlace(_ flags: [String]) -> CGRect {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"] + flags
        app.launch()
        defer { app.terminate() }
        let latest = app.staticTexts["You are at the latest message."]
        XCTAssertTrue(latest.waitForExistence(timeout: 15))
        return latest.frame
    }

    /// A chat that goes from long to short on reload, and one that grows past the screen after fitting, end where a
    /// chat of that length opens: nothing stranded off screen, and the reported place is where the row sits (#5963).
    func testAChatThatShrinksToFitAndOneThatGrowsPastItEndInPlace() {
        let short = restingPlace([]), long = restingPlace(["-refreshLongChat"])
        for (flag, expected) in [("-refreshShrinkOnReload", short), ("-refreshGrowOnReload", long)] {
            let app = XCUIApplication()
            app.launchArguments = ["-uiTestChatRefresh", "-refreshCountReloads", flag, "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
            app.launch()
            let latest = app.staticTexts["You are at the latest message."]
            XCTAssertTrue(latest.waitForExistence(timeout: 15), flag)
            let mascot = app.buttons["chats.mascot"]
            XCTAssertTrue(waitValue(mascot, "Idle", timeout: 6), flag)
            let before = reloads(app)
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
                .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)))
            XCTAssertTrue(reloaded(app, after: before), "\(flag): upward bottom overscroll starts reload")
            XCTAssertTrue(waitValue(mascot, "Idle", timeout: 12), flag)
            Thread.sleep(forTimeInterval: 1)
            XCTAssertTrue(latest.isHittable, "\(flag): the last row is on screen")
            XCTAssertEqual(latest.frame.maxY, expected.maxY, accuracy: 4, "\(flag): the last row ends where a fresh chat of that length puts it")
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "after-reload\(flag)"
            shot.lifetime = .keepAlways
            add(shot)
            app.terminate()
        }
    }

    func testShortPullDoesNotRefreshAndReducedMotionStillReloads() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-uiTestReduceMotion", "-refreshCountReloads", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        XCTAssertTrue(app.staticTexts["You are at the latest message."].waitForExistence(timeout: 15))
        let mascot = app.buttons["chats.mascot"]
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.58)))
        XCTAssertEqual(mascot.value as? String, "Idle", "an insufficient bottom pull cancels")
        XCTAssertEqual(reloads(app), 0, "an insufficient bottom pull does not reload")
        from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)))
        XCTAssertTrue(reloaded(app, after: 0), "a long pull reloads with reduced motion")
        XCTAssertTrue(waitValue(mascot, "Idle", timeout: 10))
    }

    /// The fixture's count of reloads the chat asked for (#2966).
    private func reloads(_ app: XCUIApplication) -> Int {
        Int(app.descendants(matching: .any)["refresh.reloads"].firstMatch.value as? String ?? "") ?? -1
    }

    /// A reload started by the pull. The count stays after the reload ends, so a reload
    /// that came and went while the drag was still being synthesized (seconds on CI) counts.
    private func reloaded(_ app: XCUIApplication, after before: Int) -> Bool {
        let counter = app.descendants(matching: .any)["refresh.reloads"].firstMatch
        let more = NSPredicate(format: "value != %@", String(before))
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: more, object: counter)], timeout: 4) == .completed
            && reloads(app) == before + 1
    }

    private func waitValue(_ element: XCUIElement, _ value: String, timeout: TimeInterval) -> Bool {
        XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: element)], timeout: timeout) == .completed
    }

    func testListEvidence() {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatStatus", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["chats.mascot"].waitForExistence(timeout: 10))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "list-header"
        shot.lifetime = .keepAlways
        add(shot)
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.28))
        let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.80))
        from.press(forDuration: 0.1, thenDragTo: to)
        Thread.sleep(forTimeInterval: 3)
    }
}
