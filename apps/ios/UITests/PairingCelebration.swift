import XCTest

/// The pairing celebration covers the app and closes by itself 3.4 s after it plays. A tap on Let's go can
/// find it already gone on a busy Mac, so let it close, and tap only if it stays.
@MainActor
func passPairingCelebration(_ app: XCUIApplication) {
    let done = app.buttons["pairSuccess.done"]
    guard done.waitForExistence(timeout: 5) else { return }
    if !done.waitForNonExistence(timeout: 12), done.exists { done.tap() }
    // Its fade-out still swallows taps after it leaves the accessibility tree.
    RunLoop.current.run(until: Date().addingTimeInterval(0.6))
}
