import XCTest

/// CI only (#3696). On a GitHub-hosted runner the first notification-permission request after
/// the simulator boots took 2 to 12 minutes to show its prompt, so the live pairing journey,
/// which waits 4 minutes for it, failed its first try; the second try's prompt came at once.
/// The pairing leg runs this first: it asks once and waits for the prompt however long it
/// takes, then dismisses it. The app is uninstalled afterwards, so the journey still sees its
/// own prompt. Skipped unless the workflow sets NEKKO_WARM_NOTIFICATIONS=1.
@MainActor
final class NotificationWarmUpTests: XCTestCase {
    func testWaitForTheFirstNotificationPrompt() throws {
        guard ProcessInfo.processInfo.environment["NEKKO_WARM_NOTIFICATIONS"] == "1" else {
            throw XCTSkip("Only for the pairing leg's warm-up")
        }
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestWarmNotifications", "-splash", "NO", "-appLock", "NO"]
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let dismiss = springboard.buttons["Don’t Allow"].firstMatch
        let started = Date()
        let shown = dismiss.waitForExistence(timeout: 900)
        print("Notification prompt \(shown ? "shown" : "not shown") after \(Int(Date().timeIntervalSince(started))) s")
        XCTAssertTrue(shown, "the first notification prompt shows")
        if shown { dismiss.tap() }
        app.terminate()
    }
}
