import XCTest

/// A chat's header: text scrolled under it blurs and fades, with no line, and the first
/// message is clear of the fade. The same steps run on the base for the before shots.
@MainActor
final class ChatHeaderFadeEvidenceTests: XCTestCase {
    override func setUp() async throws { continueAfterFailure = false }

    func testDark() { walk("dark") }
    func testLight() { walk("light") }

    private func walk(_ theme: String) {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestTurnDetails", "-turnDetailsLong", "-uiTestReset", "-onboarded", "YES", "-splash", "NO", "-appLock", "NO",
                               "-theme", theme, "-workingSteps", "fold", "-expertMode", "YES", "-simpleChoices", "{}",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let transcript = app.scrollViews["chat.transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 60))
        capture(app, "header-\(theme)-end")
        for step in 1...3 {
            drag(transcript, by: 0.09)
            capture(app, "header-\(theme)-scrolled-\(step)")
        }
        XCUIDevice.shared.press(.home)
        app.activate()
        capture(app, "header-\(theme)-returned")
        for _ in 0..<8 { transcript.swipeDown() }
        capture(app, "header-\(theme)-top")
        // The bar's buttons still take taps through the fade.
        let more = app.buttons["chat.more"]
        XCTAssertTrue(more.isHittable)
        more.tap()
        XCTAssertTrue(app.buttons["chat.files"].waitForExistence(timeout: 5))
    }

    private func drag(_ view: XCUIElement, by share: CGFloat) {
        let from = view.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        let to = view.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45 + share))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.3)
    }

    private func capture(_ app: XCUIApplication, _ name: String) {
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
