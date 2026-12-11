import XCTest

/// The Library page (#4388) over synthetic entries (`-uiTestLibrary`): the list, a viewer, the kind filter,
/// and what the page says when there is nothing to read from.
@MainActor
final class LibraryTests: XCTestCase {
    private func launch(theme: String = "light", _ extra: String...) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-uiTestLibrary", "-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-theme", theme,
                               "-AppleLanguages", "(en)"] + extra
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func row(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'library.row' AND label BEGINSWITH %@", title)).firstMatch
    }

    func testTheListOpensAFileAndFiltersByKind() {
        let app = launch()
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15), "the list")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "library.row").count, 5, "every synced file")
        XCTAssertFalse(app.buttons["library.action"].exists, "no needs page while there is something to read")
        sleep(1)
        attach(app, "library-list")
        auditAccessibility(app, "library-list")

        // The kind filter offers the kinds the list holds.
        app.buttons["library.kind"].tap()
        app.buttons["Documents"].firstMatch.tap()
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 5))
        XCTAssertFalse(row(app, "Quarter numbers").exists, "only documents")
        app.buttons["library.kind"].tap()
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(row(app, "Quarter numbers").waitForExistence(timeout: 5))

        // A document opens in the Markdown renderer, read-only, with Share.
        row(app, "Launch notes").tap()
        XCTAssertTrue(app.descendants(matching: .any)["library.item.markdown"].waitForExistence(timeout: 10), "the document opens")
        XCTAssertTrue(app.staticTexts["Ship on Tuesday."].exists, "its text")
        XCTAssertTrue(app.buttons["library.item.share"].exists, "Share")
        sleep(1)
        attach(app, "library-document")
        app.buttons["library.item.done"].tap()

        // A page opens in the isolated web view.
        row(app, "Checkout design").tap()
        XCTAssertTrue(app.descendants(matching: .any)["library.item.web"].waitForExistence(timeout: 15), "the page opens")
        XCTAssertTrue(app.webViews.staticTexts["Checkout"].waitForExistence(timeout: 20), "the page's own text renders")
        sleep(1)
        attach(app, "library-page")
        app.buttons["library.item.done"].tap()

        // A file whose contents were not synced says where it is.
        row(app, "Pitch deck").tap()
        XCTAssertTrue(app.descendants(matching: .any)["library.item.note"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Studio Mac'")).firstMatch.exists, "names its computer")
        XCTAssertFalse(app.buttons["library.item.share"].exists, "nothing to share")
        attach(app, "library-thumbnail-only")
    }

    /// The list and a document in dark (the journey above runs in light).
    func testTheListAndADocumentInDark() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark")
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15), "the list")
        sleep(1)
        attach(app, "library-list-dark")
        row(app, "Launch notes").tap()
        XCTAssertTrue(app.descendants(matching: .any)["library.item.markdown"].waitForExistence(timeout: 10), "the document opens")
        sleep(1)
        attach(app, "library-document-dark")
    }

    /// The side panel's Library row in the real app, no fixture: it opened the computer's files before #4388
    /// and opens this page now, which on a fresh install names both ways to fill it. Runs on both revisions
    /// for the PR's before/after pair, so it uses only what main's UI tests already have.
    func testThePanelLibraryRowEvidence() {
        for theme in uiTestThemes {
            let app = XCUIApplication()
            app.launchArguments = ["-splash", "NO", "-appLock", "NO", "-onboarded", "YES", "-uiTestReset", "YES",
                                   "-theme", theme, "-AppleLanguages", "(en)", "-uiTestChatSearch"]
            app.launch()
            let menu = app.buttons["chats.menu"].firstMatch
            XCTAssertTrue(menu.waitForExistence(timeout: 15), "the chat list")
            let deadline = Date().addingTimeInterval(10)
            while Date() < deadline, !(menu.isHittable && app.frame.contains(CGPoint(x: menu.frame.midX, y: menu.frame.midY))) {
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            }
            menu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            let library = app.buttons["panel.library"].firstMatch
            XCTAssertTrue(library.waitForExistence(timeout: 5), "the panel opens")
            library.tap()
            sleep(2)
            attach(app, "panel-library-\(theme)")
            app.terminate()
        }
    }

    func testWithoutNekkoCloudThePageNamesBothWays() {
        let app = launch("-uiTestLibraryNeeds")
        XCTAssertTrue(app.buttons["library.action"].waitForExistence(timeout: 15), "the needs page")
        XCTAssertEqual(app.buttons["library.action"].label, "Sign in to Nekko Cloud")
        XCTAssertTrue(app.buttons["library.run"].exists, "your own server")
        XCTAssertTrue(app.staticTexts["Everything your agents make, on your iPhone"].exists, "Nekko Cloud leads")
        XCTAssertTrue(app.staticTexts["Run your own server"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["library.row"].exists, "no list")
        sleep(1)
        attach(app, "library-needs")
        auditAccessibility(app, "library-needs")
    }

    // MARK: A share link (#4729)

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id] }

    /// The link's card over Library (Downloading, Unlocking on this iPhone, Opening in Library), then the file
    /// read-only in the page viewer, then its row as Shared with you. The stand-in Nekko Cloud answers the
    /// share-format vector, so the bytes on screen are the ones the desktop and the website open.
    func testASharedLinkOpensInLibraryAndIsListed() {
        let app = launch("-uiTestSharedLink")
        XCTAssertTrue(any(app, "library.shared.card").waitForExistence(timeout: 15), "the loader card")
        XCTAssertTrue(app.staticTexts["Shared with you · from Nekko Cloud"].exists)
        for step in ["download", "unlock", "open"] {
            XCTAssertTrue(any(app, "library.shared.step.\(step)").exists, "the \(step) step")
        }
        attach(app, "shared-link-loading")
        // The card names the file once it is unlocked (its last step is held for 10 s in the fixture).
        let named = app.staticTexts.matching(NSPredicate(format: "identifier == 'library.shared.title' AND label CONTAINS 'checkout-design.html'")).firstMatch
        XCTAssertTrue(named.waitForExistence(timeout: 20), "named once it is unlocked")
        attach(app, "shared-link-opening")

        XCTAssertTrue(any(app, "library.item.web").waitForExistence(timeout: 15), "the page opens")
        XCTAssertTrue(app.webViews.staticTexts["Checkout"].waitForExistence(timeout: 20), "the unlocked page's own text")
        let sharedLabel = NSPredicate(format: "label CONTAINS 'Shared with you'")
        XCTAssertTrue(app.descendants(matching: .any).matching(sharedLabel).firstMatch.exists, "says it was shared with you")
        XCTAssertFalse(app.buttons["library.item.share"].exists, "read-only: no Share of the copy")
        XCTAssertTrue(app.buttons["library.item.more"].exists, "View on the web and Remove from Library")
        sleep(1)
        attach(app, "shared-link-opened")
        app.buttons["library.item.more"].tap()
        XCTAssertTrue(app.buttons["Remove from Library"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["View on the web"].exists)
        attach(app, "shared-link-menu")
        // Dismiss the menu without choosing, then close the file.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
        app.buttons["library.item.done"].tap()

        XCTAssertTrue(row(app, "checkout-design.html").waitForExistence(timeout: 10), "listed in Library")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "library.row").count, 6, "beside the synced files")
        XCTAssertTrue(row(app, "checkout-design.html").label.contains("Shared with you"))
        sleep(1)
        attach(app, "shared-link-listed")
    }

    /// A share for certain people, opened signed out: the card asks to sign in, offers the web, and keeps nothing.
    func testASharedLinkForCertainPeopleAsksToSignIn() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkSignIn")
        let heading = app.staticTexts["library.shared.problem"]
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "the problem card")
        XCTAssertEqual(heading.label, "Sign in to open this file")
        XCTAssertTrue(app.buttons["library.shared.signin"].exists)
        XCTAssertTrue(app.buttons["library.shared.web"].exists, "View on the web")
        sleep(1)
        attach(app, "shared-link-sign-in")
        app.buttons["library.shared.close"].tap()
        XCTAssertTrue(heading.waitForNonExistence(timeout: 5), "Close takes the card away")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "library.row").count, 5, "nothing kept")
    }

    /// A changed byte: the key no longer opens the file, and the card says so with no way to the web.
    func testASharedLinkWithAChangedByteIsRefused() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkDamaged")
        let heading = app.staticTexts["library.shared.problem"]
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "the problem card")
        XCTAssertEqual(heading.label, "This file can’t be opened")
        XCTAssertFalse(app.buttons["library.shared.web"].exists)
        sleep(1)
        attach(app, "shared-link-damaged")
    }

    func testAPlanThatDoesNotSyncShowsNoOfferOutsideTheUnitedStates() {
        let app = launch("-uiTestLibraryPlan")
        XCTAssertTrue(app.buttons["library.action"].waitForExistence(timeout: 15))
        XCTAssertEqual(app.buttons["library.action"].label, "Manage your account at nekkoagent.com", "the Account screen's neutral link")
        XCTAssertTrue(app.buttons["library.run"].exists, "your own server stays named")
        let offer = NSPredicate(format: "label CONTAINS[c] 'free for' OR label CONTAINS '$' OR label CONTAINS '14'")
        XCTAssertEqual(app.staticTexts.matching(offer).count, 0, "no trial, no price")
        XCTAssertEqual(app.buttons.matching(offer).count, 0, "no call to buy")
        attach(app, "library-needs-plan")
    }
}
