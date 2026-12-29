import XCTest

/// A video from the photo library goes into New chat's message box, and shows there. Needs a video as the newest item
/// in the simulator's library (`xcrun simctl addmedia <udid> clip.mp4`), so it runs only when asked:
/// `TEST_RUNNER_NEKKO_VIDEO_IN_LIBRARY=1`.
@MainActor
final class NewChatVideoTests: XCTestCase {
    func testAPickedVideoShowsInTheMessageBox() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["NEKKO_VIDEO_IN_LIBRARY"] == "1", "no video in this library")
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestNewChat", "-uiTestDraftSelection", "-uiTestManyChats", "8", "-uiTestReset", "YES", "-splash", "NO",
                               "-appLock", "NO", "-onboarded", "YES", "-AppleLanguages", "(en)"]
        app.launch()
        let bar = app.buttons["agents.compose"]
        XCTAssertTrue(bar.waitForExistence(timeout: 30))
        bar.tap()
        let add = app.buttons["newChat.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        let photos = app.buttons["newChat.photos"]
        XCTAssertTrue(photos.waitForExistence(timeout: 5))
        attach(app, "video-add-menu")
        photos.tap()
        let video = app.images.matching(NSPredicate(format: "label CONTAINS[c] 'video'")).firstMatch
        let found = video.waitForExistence(timeout: 20)
        attach(app, "video-picker")
        XCTAssertTrue(found, "the picker offers videos")
        video.tap()
        // The picker's checkmark. The message box's own + is labelled Add, behind it.
        let done = app.buttons.matching(NSPredicate(format: "identifier == 'Add'")).firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        done.tap()
        let chip = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH[c] '.mp4' OR label ENDSWITH[c] '.mov'")).firstMatch
        XCTAssertTrue(chip.waitForExistence(timeout: 20), "the video is in the message box")
        Thread.sleep(forTimeInterval: 1)
        attach(app, "video-in-new-chat")
        XCTAssertTrue(app.buttons["composer.photo.0"].exists, "the photo already in the box stays")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove ' AND (label ENDSWITH[c] '.mp4' OR label ENDSWITH[c] '.mov')")).firstMatch.tap()
        XCTAssertTrue(chip.waitForNonExistence(timeout: 5))
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
