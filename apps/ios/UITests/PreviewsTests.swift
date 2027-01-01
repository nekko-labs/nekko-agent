import XCTest

/// Real native rendering and WebKit interaction over isolated protocol responses.
/// No paired computer, network service, real files or credentials.
@MainActor
final class PreviewsTests: XCTestCase {
    // A functional-readiness bound, not a performance budget: isolated iOS 27
    // WebKit diagnostics measured cold scheme navigation beyond 15 seconds.
    private let webReadyTimeout: TimeInterval = 30
    private func launch(large: Bool = false, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let theme = ProcessInfo.processInfo.environment["NEKKO_ITEST_THEME"] ?? "light"
        app.launchArguments = ["-uiTestPreviews", "-splash", "NO", "-AppleLanguages", "(en)", "-theme", theme] + extra
        if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
        app.launch()
        XCTAssertTrue(app.buttons["Cards"].waitForExistence(timeout: 15))
        return app
    }

    /// Same isolated route, theme and data on both revisions.
    func testMixedReplyEvidence() {
        let app = launch(extra: ["-previewMixedReply"])
        let intro = app.staticTexts["Here are the review links and a few previews."]
        XCTAssertTrue(intro.waitForExistence(timeout: 15))
        // The baseline card snapshots can still be starting WebKit. Visit a real
        // preview and return to let the same parser and data settle on both sides.
        if app.buttons.matching(identifier: "preview.card").firstMatch.exists {
            let card = app.buttons.matching(identifier: "preview.card").firstMatch
            card.tap()
            XCTAssertTrue(app.buttons["Try prototype"].waitForExistence(timeout: webReadyTimeout))
            app.buttons["preview.done"].tap()
        }
        attach(app, "ios-4535-mixed-reply")
    }

    func testLinksOpenInteractiveHTMLReloadAndReturnToReply() {
        let app = launch(extra: ["-previewObserveRoutes"])
        let design = link("Release prototype", in: app)
        XCTAssertTrue(design.waitForExistence(timeout: 10), app.debugDescription)
        // The finished reply's cards: the page's card reads its thumbnail once it is on screen, the notes card none.
        XCTAssertEqual(app.buttons.matching(identifier: "preview.card").count, 2)
        settleReads(app, expecting: 1)
        design.tap()
        let demo = app.buttons["Try prototype"]
        XCTAssertTrue(demo.waitForExistence(timeout: webReadyTimeout), app.debugDescription)
        attach(app, "preview-html-before-interaction")
        demo.tap()
        XCTAssertTrue(app.buttons["Prototype confirmed"].waitForExistence(timeout: 5))
        attach(app, "preview-html-interacted")
        app.buttons["preview.reload"].tap()
        XCTAssertTrue(demo.waitForExistence(timeout: webReadyTimeout), "reload rereads the source and resets the prototype")
        app.buttons["preview.done"].tap()
        let notes = link("Release notes", in: app)
        XCTAssertTrue(notes.waitForExistence(timeout: 5), app.debugDescription)
        notes.tap()
        XCTAssertTrue(app.staticTexts["Release notes"].waitForExistence(timeout: 5))
        attach(app, "preview-markdown")
        app.buttons["preview.done"].tap()
    }

    func testMixedReplyRoutesOnlyOnTap() {
        let app = launch(extra: ["-previewMixedReply", "-previewObserveRoutes"])
        let reads = app.staticTexts["fixture.previewReads"]
        let routes = [
            ("Fix the chat layout", "https://github.com/nekko-labs/nekko-agent/pull/77"),
            ("related issue", "https://github.com/nekko-labs/nekko-agent/issues/42"),
            ("release notes · example.com", "https://example.com/releases"),
            ("companion image", "https://example.com/companion.png"),
        ]
        XCTAssertTrue(link(routes[0].0, in: app).waitForExistence(timeout: 10), app.debugDescription)
        // Two cards (the checkout design and the local demo); only the design's thumbnail reads, and only on screen.
        XCTAssertEqual(app.buttons.matching(identifier: "preview.card").count, 2)
        settleReads(app, expecting: 1)
        for (label, destination) in routes {
            let chip = link(label, in: app)
            XCTAssertTrue(chip.isHittable, app.debugDescription)
            chip.tap()
            let recorded = app.staticTexts["fixture.webRoute"]
            expectation(for: NSPredicate(format: "label == %@", destination), evaluatedWith: recorded)
            waitForExpectations(timeout: 5)
        }
        XCTAssertEqual(reads.label, "Preview reads: 1", "tapping web chips reads nothing")
        let design = link("checkout design", in: app)
        design.tap()
        XCTAssertTrue(app.buttons["Try prototype"].waitForExistence(timeout: webReadyTimeout))
        app.buttons["preview.done"].tap()
    }

    /// Chips for a code span and a relative link, cards after the paragraph that names each file, Open in Library on
    /// the card of a file Library holds, and no card for a file the reply named but never made (#5181).
    func testArtifactCardsChipsAndOpenInLibrary() {
        let app = launch(extra: ["-previewLibrary", "-previewObserveRoutes"])
        let artifacts = app.buttons["Artifacts"]
        XCTAssertTrue(artifacts.waitForExistence(timeout: 15))
        artifacts.tap()
        XCTAssertTrue(app.staticTexts["Checkout redesign"].waitForExistence(timeout: 10))
        XCTAssertTrue(link("release.html", in: app).waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(link("Pricing", in: app).exists, "a relative Markdown link is a chip")
        XCTAssertTrue(link("hero.png", in: app).exists, "so is a named picture in a code span")
        XCTAssertTrue(link("never-made.html", in: app).exists, "naming a file chips it, made or not")
        // The named picture's card waits for the computer to say the file is there; the missing one never gets a card.
        let missing = app.staticTexts["fixture.missingChecks"]
        expectation(for: NSPredicate(format: "label == %@", "Missing checks: 1"), evaluatedWith: missing)
        waitForExpectations(timeout: 15)
        let cards = app.buttons.matching(identifier: "preview.card")
        expectation(for: NSPredicate(format: "count == 5"), evaluatedWith: cards)
        waitForExpectations(timeout: 15)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Never made")).firstMatch.exists)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "Release prototype, HTML page, release.html")).firstMatch.exists
                      || app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "HTML page, release.html")).firstMatch.exists,
                      "a card is read as title, kind and file name")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Live preview, localhost:5173")).firstMatch.exists)
        // Library holds the release design: its card offers Open in Library, the others do not.
        XCTAssertEqual(app.buttons.matching(identifier: "preview.card.library").count, 1)
        attach(app, "artifacts-reply-top")
        app.swipeUp()
        attach(app, "artifacts-reply-more")
        app.swipeDown()
        let inLibrary = app.buttons["preview.card.library"]
        XCTAssertTrue(inLibrary.waitForExistence(timeout: 5))
        inLibrary.tap()
        XCTAssertTrue(app.buttons["library.item.done"].waitForExistence(timeout: 10), app.debugDescription)
        attach(app, "artifacts-open-in-library")
        app.buttons["library.item.done"].tap()
        // A card opens the preview window; tapping the page's card reads it from the computer.
        let pricing = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Pricing, HTML page")).firstMatch
        XCTAssertTrue(pricing.waitForExistence(timeout: 5))
        pricing.tap()
        XCTAssertTrue(app.buttons["Try prototype"].waitForExistence(timeout: webReadyTimeout))
        app.buttons["preview.done"].tap()
    }

    /// Waits until the reply's cards have read `count` thumbnails, so what follows starts from a settled reply.
    private func settleReads(_ app: XCUIApplication, expecting count: Int) {
        expectation(for: NSPredicate(format: "label == %@", "Preview reads: \(count)"), evaluatedWith: app.staticTexts["fixture.previewReads"])
        waitForExpectations(timeout: 20)
        // A card draws its page in a web view for a moment, then keeps a picture and lets the view go.
        let pause = expectation(description: "thumbnails snapshot")
        pause.isInverted = true
        wait(for: [pause], timeout: 4)
    }

    func testLoopbackAndUnavailablePreviewRemainInsideTheNativeWindow() {
        let app = launch(extra: ["-previewObserveRoutes"])
        app.buttons["Server"].tap()
        let server = link("Local prototype", in: app)
        XCTAssertTrue(server.waitForExistence(timeout: 10))
        // The Cards page's thumbnail was the one read so far; the live-preview card reads nothing.
        XCTAssertEqual(app.staticTexts["fixture.previewReads"].label, "Preview reads: 1")
        XCTAssertEqual(app.buttons.matching(identifier: "preview.card").count, 1)
        server.tap()
        XCTAssertTrue(app.buttons["Try prototype"].waitForExistence(timeout: webReadyTimeout))
        app.buttons["Try prototype"].tap()
        XCTAssertTrue(app.buttons["Prototype confirmed"].exists)
        attach(app, "preview-loopback")
        app.buttons["preview.done"].tap()
        app.buttons["Unavailable"].tap()
        let missing = link("Missing notes", in: app)
        XCTAssertTrue(missing.waitForExistence(timeout: 5))
        missing.tap()
        XCTAssertTrue(app.buttons["Try again"].waitForExistence(timeout: 10))
        attach(app, "preview-unavailable")
        app.buttons["Try again"].tap()
        XCTAssertTrue(app.staticTexts["Couldn’t open the preview"].waitForExistence(timeout: 10))
        app.buttons["preview.done"].tap()
        XCTAssertTrue(app.buttons["Cards"].waitForExistence(timeout: 5))
    }

    private func link(_ label: String, in app: XCUIApplication) -> XCUIElement {
        app.links.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", label, label.replacingOccurrences(of: " ", with: "\u{00a0}"))).firstMatch
    }

    func testWideTableScrollsExpandsAndKeepsAccessibleRowsAtLargeText() {
        let app = launch(large: true)
        app.buttons["Table"].tap()
        let row = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Row 1 of 2")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.contains("Final column"))
        let expand = app.buttons["markdown.table.expand"]
        if !expand.isHittable { app.swipeUp() }
        XCTAssertTrue(expand.isHittable)
        attach(app, "preview-table-large-text")
        expand.tap()
        XCTAssertTrue(app.buttons["markdown.table.done"].waitForExistence(timeout: 5))
        attach(app, "preview-table-expanded-left")
        // The UIKit table zoom view supports panning as well as native pinch.
        app.swipeLeft()
        attach(app, "preview-table-expanded-right")
        let actions = app.buttons["Table actions"]
        actions.tap()
        XCTAssertTrue(app.buttons["Copy as Markdown"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Copy as text"].exists)
        app.buttons["Copy as Markdown"].tap()
        app.buttons["markdown.table.done"].tap()
        XCTAssertTrue(app.buttons["Cards"].waitForExistence(timeout: 5))
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
