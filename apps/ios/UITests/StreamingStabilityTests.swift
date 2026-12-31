import XCTest

/// Real ChatView and NewChatView over an in-memory connection. No provider or real data.
@MainActor
final class StreamingStabilityTests: XCTestCase {
    private var baseline: Bool { ProcessInfo.processInfo.environment["NEKKO_STREAM_BASELINE"] == "1" }

    private func launch(_ flags: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestChatRefresh", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES"] + flags
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testEarlierPageOnScroll() {
        let app = launch(["-refreshPages", "-refreshOnline"])
        let transcript = app.scrollViews["chat.transcript"]
        let latest = app.staticTexts["Project update 40: reviewing the next steps."]
        XCTAssertTrue(latest.waitForExistence(timeout: 15))
        let first = app.staticTexts["Project update 1: reviewing the next steps."]
        for _ in 0..<12 {
            if first.exists && first.isHittable { break }
            transcript.swipeDown()
        }
        XCTAssertTrue(first.exists && first.isHittable)
        transcript.swipeDown()
        attach(app, "paging-top")
        guard !baseline else { return }
        let earlier = app.staticTexts["Earlier stop"]
        XCTAssertTrue(earlier.waitForExistence(timeout: 8))
        transcript.swipeDown()
        XCTAssertTrue(earlier.isHittable)
        attach(app, "paging-earlier")
    }

    /// Long turns fold to a line, so a page can add almost nothing: scrolling alone still reaches the first prompt (#6223).
    func testScrollingBackThroughLongTurnsReachesTheFirstPrompt() {
        let app = launch(["-refreshLongTurns", "-refreshOnline"])
        let transcript = app.scrollViews["chat.transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Result 5.12'")).firstMatch.waitForExistence(timeout: 15))
        let first = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Request 1:'")).firstMatch
        var swipes = 0
        while swipes < 40 && !(first.exists && first.isHittable) {
            transcript.swipeDown()
            swipes += 1
            if swipes == 3 { attach(app, "long-turns-scrolling") }
        }
        attach(app, "long-turns-first")
        guard !baseline else { return }
        XCTAssertTrue(first.exists && first.isHittable, "after \(swipes) swipes, with no button pressed")
    }

    func testScrollToLatestInAnIdleChat() {
        let app = launch(["-refreshLongChat"])
        let latest = app.staticTexts["You are at the latest message."]
        XCTAssertTrue(latest.waitForExistence(timeout: 15))
        let chip = app.buttons["Scroll to latest"]
        XCTAssertFalse(chip.exists)
        let rest = latest.frame.maxY
        let transcript = app.scrollViews["chat.transcript"]
        transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            .press(forDuration: 0.1, thenDragTo: transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)))
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        XCTAssertEqual(chip.frame.midX, transcript.frame.midX, accuracy: 2)
        XCTAssertGreaterThanOrEqual(chip.frame.height, 44)
        chip.tap()
        XCTAssertTrue(chip.waitForNonExistence(timeout: 5))
        XCTAssertTrue(latest.waitForExistence(timeout: 5) && latest.isHittable)
        Thread.sleep(forTimeInterval: 1) // The scroll to the end is animated.
        XCTAssertEqual(latest.frame.maxY, rest, accuracy: 4, "back on the reading line, not down at the message box")
    }

    func testStreamingFollowsGrowthAndLetsTheReaderScrollBack() {
        let app = launch(["-refreshLongChat", "-refreshStream"])
        XCTAssertTrue(app.scrollViews["chat.transcript"].waitForExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 8)
        let metric = app.descendants(matching: .any)["stream.maxBackward"].firstMatch
        let sampled = NSPredicate { _, _ in
            Double(metric.value as? String ?? "") != nil
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: sampled, object: nil)], timeout: 30), .completed)
        let heights = metric.label.components(separatedBy: "; ").compactMap { sample -> Double? in
            guard let field = sample.components(separatedBy: " ").first(where: { $0.hasPrefix("height=") }) else { return nil }
            return Double(field.dropFirst(7))
        }
        XCTAssertGreaterThan((heights.max() ?? 0) - (heights.min() ?? 0), 100, "sampling must cover real streaming content growth")
        let trace = XCTAttachment(string: metric.label)
        trace.name = "stream-offset-and-content-size-trace"
        trace.lifetime = .keepAlways
        add(trace)
        print("STREAM_GEOMETRY_TRACE \(metric.label)")
        let regression = Double(metric.value as? String ?? "")
        XCTAssertNotNil(regression, "the fixture collected offset samples: \(metric.value ?? "nil")")
        if !baseline, let regression { XCTAssertLessThanOrEqual(regression, 1, "append-only streaming must not jump backward") }
        attach(app, "streaming-follow")
        // The stream is still growing. Scroll into history and make sure incoming tokens
        // do not force the reader back to the end.
        let transcript = app.scrollViews["chat.transcript"]
        // Stay clear of navigation and bottom overlays on iPad's full-height scroll frame.
        transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            .press(forDuration: 0.1, thenDragTo: transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)))
        Thread.sleep(forTimeInterval: 1)
        attach(app, "streaming-history")
        let jump = app.buttons["Scroll to latest"]
        if !baseline { XCTAssertTrue(jump.waitForExistence(timeout: 5), "the reader can leave the end while streaming") }
        let intent = XCTAttachment(string: metric.label)
        intent.name = "reader-follow-intent-trace"
        intent.lifetime = .keepAlways
        add(intent)
        print("READER_FOLLOW_TRACE \(metric.label)")
        if jump.exists { jump.tap() }
        Thread.sleep(forTimeInterval: 2)
        attach(app, "streaming-resumed")
        if !baseline { XCTAssertFalse(jump.exists, "Scroll to latest resumes following") }
        app.terminate()
    }

    func testReconnectNoticeHasStableGeometryAndDraftCopy() {
        let app = launch(["-refreshReconnect"])
        let note = app.descendants(matching: .any)["newChat.offlineNote"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 15))
        let before = note.frame
        attach(app, "reconnect-notice")
        Thread.sleep(forTimeInterval: 1.2)
        if !baseline {
            let title = app.descendants(matching: .any)["reconnect.title"].firstMatch
            if !title.exists {
                let hierarchy = XCTAttachment(string: app.debugDescription)
                hierarchy.name = "reconnect-accessibility-hierarchy"
                hierarchy.lifetime = .keepAlways
                add(hierarchy)
                print("RECONNECT_ACCESSIBILITY \(app.debugDescription)")
            }
            XCTAssertTrue(title.exists)
            XCTAssertEqual(title.label, "Gomi is reconnecting...")
            XCTAssertTrue(app.staticTexts["Prompts you send wait on this iPhone."].exists)
            XCTAssertEqual(note.frame.width, before.width, accuracy: 0.5)
            XCTAssertEqual(note.frame.height, before.height, accuracy: 0.5)
        }
        attach(app, "reconnect-dots-later")
        app.terminate()
    }
}
