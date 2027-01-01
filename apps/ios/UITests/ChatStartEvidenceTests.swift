import XCTest

/// A chat's first message goes from the message box to the top, then the reply fades in under it (#5186), and the
/// newest text rests just past the middle (#5613).
@MainActor
final class ChatStartEvidenceTests: XCTestCase {
    private let typed = "Plan a quiet weekend in Kyoto"

    func testNewChatGlow() {
        let app = launch(["-uiTestNewChat", "-uiTestReusableNewChat", "-uiTestChatStart", "-uiTestReduceMotion", "-theme", "nekko-plum"])
        XCTAssertTrue(app.textViews["newChat.prompt"].waitForExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 1)
        attach(app, "new-chat-glow")
    }

    func testTheFirstMessageLandsAtTheTop() { start([], name: "chat-start") }

    func testReduceMotionEndsInTheSamePlace() { start(["-uiTestReduceMotion"], name: "chat-start-reduced") }

    private func start(_ extra: [String], name: String) {
        let app = launch(["-uiTestNewChat", "-uiTestReusableNewChat", "-uiTestChatStart"] + extra)
        let field = app.textViews["newChat.prompt"]
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText(typed)
        attach(app, "\(name)-typed")
        app.buttons["newChat.start"].tap()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Higashiyama'")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        Thread.sleep(forTimeInterval: 1.5)
        attach(app, "\(name)-landed")
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "You: \(typed)"))
        XCTAssertEqual(sent.count, 1, "the stand-in is gone")
        XCTAssertLessThan(sent.firstMatch.frame.maxY, app.frame.height * 0.35, "the message is at the top")
        XCTAssertGreaterThan(reply.frame.minY, sent.firstMatch.frame.maxY, "the reply is under it")
        app.terminate()
    }

    func testTheNewestTextRestsPastTheMiddle() {
        for theme in ["light", "dark"] {
            let short = launch(["-uiTestChatRefresh", "-theme", theme])
            let latest = short.staticTexts["You are at the latest message."]
            XCTAssertTrue(latest.waitForExistence(timeout: 15))
            Thread.sleep(forTimeInterval: 1)
            attach(short, "reading-short-\(theme)")
            short.terminate()

            let long = launch(["-uiTestChatRefresh", "-refreshLongChat", "-theme", theme])
            XCTAssertTrue(long.staticTexts["You are at the latest message."].waitForExistence(timeout: 15))
            Thread.sleep(forTimeInterval: 1)
            attach(long, "reading-long-\(theme)")
            long.terminate()

            let streaming = launch(["-uiTestChatRefresh", "-refreshStream", "-theme", theme])
            XCTAssertTrue(streaming.staticTexts["You are at the latest message."].waitForExistence(timeout: 15))
            Thread.sleep(forTimeInterval: 25)
            attach(streaming, "reading-streaming-\(theme)")
            streaming.terminate()
        }
    }

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestReset", "YES", "-onboarded", "YES", "-onboardingDone", "YES", "-splash", "NO", "-appLock", "NO",
                               "-firstPromptIntroSeen", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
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
