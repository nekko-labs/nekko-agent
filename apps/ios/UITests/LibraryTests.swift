import XCTest

/// The Library page (#4388) over synthetic entries (`-uiTestLibrary`): the cards in groups (Library v2), a viewer,
/// the chips that jump between kinds, the first visit's welcome and tour, and what the page says when there is
/// nothing to read from.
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

    func testTheCardsOpenAFileAndTheChipsJumpToAKind() {
        let app = launch()
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 15), "the cards")
        XCTAssertTrue(any(app, "library.group.design").exists, "Designs comes first, as a group")
        XCTAssertTrue(row(app, "Launch notes").exists, "Documents next")
        XCTAssertFalse(app.buttons["library.action"].exists, "no needs page while there is something to read")
        XCTAssertFalse(any(app, "library.welcome").exists, "the welcome only on a first visit")
        sleep(1)
        attach(app, "library-list")
        auditAccessibility(app, "library-list")

        // A chip for each group; a tap brings its group to the top.
        for kind in ["design", "doc", "diagram", "data", "office"] {
            XCTAssertTrue(app.buttons["library.chip.\(kind)"].exists, "the \(kind) chip")
        }
        app.buttons["library.chip.office"].tap()
        XCTAssertTrue(row(app, "Pitch deck").waitForExistence(timeout: 5), "Office scrolled into view")
        let lit = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: app.buttons["library.chip.office"])
        XCTAssertEqual(XCTWaiter.wait(for: [lit], timeout: 5), .completed, "its chip is lit")
        app.buttons["library.chip.design"].tap()
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 5))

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
        app.buttons["library.chip.office"].tap()
        XCTAssertTrue(row(app, "Pitch deck").waitForExistence(timeout: 5))
        row(app, "Pitch deck").tap()
        XCTAssertTrue(app.descendants(matching: .any)["library.item.note"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Studio Mac'")).firstMatch.exists, "names its computer")
        XCTAssertFalse(app.buttons["library.item.share"].exists, "nothing to share")
        attach(app, "library-thumbnail-only")
    }

    /// Files whose computer sent no thumbnail still show what they look like: each card draws its picture from the
    /// file. In dark, so a picture on its white page can't be mistaken for the plain tile.
    func testCardsDrawTheirOwnPicturesWhenTheComputerSentNone() {
        let app = launch(theme: "dark", "-uiTestLibraryNoThumbs")
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 15), "the cards")
        waitForPictures(app, ["Checkout design", "Launch notes"])
        attach(app, "library-pictures-1")
        app.buttons["library.chip.data"].tap()
        waitForPictures(app, ["Site map", "Sign-in flow", "Quarter numbers"])
        attach(app, "library-pictures-2")
    }

    func testDesignsOnALargeShelfWithoutComputerPictures() {
        let app = launch(theme: "dark", "-uiTestLibraryNoThumbs", "-uiTestLibraryMany")
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 15))
        waitForPictures(app, ["Checkout design", "Checkout design v2", "Checkout design v4"])
        attach(app, "large-shelf")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -220)), withVelocity: .slow, thenHoldForDuration: 0.3)
        attach(app, "large-scrolled")
        let designs = app.buttons["library.chip.design"]
        let group = app.buttons["library.group.design"]
        let chip = designs.frame
        XCTAssertTrue(app.frame.contains(chip))
        XCTAssertLessThan(group.frame.midY, chip.minY)
        // Tap the visible chip without letting XCUI scroll the element into view on our behalf.
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: chip.midX, dy: chip.midY)).tap()
        let returned = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: group)
        XCTAssertEqual(XCTWaiter.wait(for: [returned], timeout: 5), .completed)
        XCTAssertGreaterThan(group.frame.midY, designs.frame.maxY)
        attach(app, "large-returned")
    }

    private func waitForPictures(_ app: XCUIApplication, _ titles: [String]) {
        for title in titles {
            let drawn = XCTNSPredicateExpectation(predicate: NSPredicate { [weak self] _, _ in
                MainActor.assumeIsolated { (self?.lightness(self?.row(app, title)) ?? 0) > 0.6 }
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [drawn], timeout: 60), .completed, "\(title) shows its picture")
        }
    }

    /// How light the picture half of a card is on average, 0 to 1.
    private func lightness(_ card: XCUIElement?) -> Double {
        guard let card, card.exists, let cg = card.screenshot().image.cgImage,
              let top = cg.cropping(to: CGRect(x: 0, y: 0, width: cg.width, height: cg.height / 2)) else { return 0 }
        var pixel = [UInt8](repeating: 0, count: 4)
        guard let ctx = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
        ctx.interpolationQuality = .medium
        ctx.draw(top, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Double(Int(pixel[0]) + Int(pixel[1]) + Int(pixel[2])) / (3 * 255)
    }

    /// The list and a document in dark (the journey above runs in light).
    func testTheListAndADocumentInDark() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark")
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15), "the cards")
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

    // MARK: Library v2: groups, Show more, the first visit

    /// Each group builds twelve cards; Show more says how many come next and builds them.
    func testAGroupStartsWithTwelveAndShowMoreAddsTheRest() {
        let app = launch("-uiTestLibraryMany")
        let more = app.buttons["library.more.design"]
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 15))
        XCTAssertTrue(more.waitForExistence(timeout: 5), "Designs has 41 files, so a Show more")
        // Clear of the search field: it floats over the list's foot, and a button under it still counts as hittable.
        let search = app.searchFields.firstMatch
        for _ in 0..<8 where !more.isHittable || more.frame.maxY > search.frame.minY - 12 { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(more.label.contains("29"), "says how many are coming: \(more.label)")
        XCTAssertTrue(more.label.contains("12 of 41"), "and how many are built: \(more.label)")
        sleep(1)
        attach(app, "library-show-more")
        more.tap()
        XCTAssertTrue(more.waitForNonExistence(timeout: 5), "every design built, so no more Show more")
        // The 29 new cards push Documents down, and the list builds it as it comes up.
        let documents = app.buttons["library.more.doc"]
        for _ in 0..<14 where !documents.exists { app.swipeUp() }
        XCTAssertTrue(documents.exists, "Documents still has its own")
    }

    /// The first visit: the welcome (Nekko shelves, Kitt picks one, they finish it), then the tour of steps 1 to 6
    /// and 10, one tap at a time, on a copy of the Library. Nothing real opens, and Done leaves it on the list.
    func testTheFirstVisitWelcomesThenToursOneStepAtATime() {
        let app = launch("-uiTestLibraryWelcome", "-uiTestLibraryMany")
        let start = app.buttons["library.welcome.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 15), "the welcome")
        XCTAssertTrue(app.staticTexts["Welcome to your Library"].exists)
        XCTAssertTrue(app.buttons["library.welcome.skip"].exists)
        sleep(9) // the picture plays once, about 7.6 s, then rests
        attach(app, "library-welcome")
        auditAccessibility(app, "library-welcome")
        start.tap()

        let next = app.buttons["library.tour.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 5), "the tour")
        XCTAssertEqual(next.value as? String, "1 of 7", "steps 1 to 6 and 10 until writing together is on")
        XCTAssertFalse(app.buttons["library.tour.back"].isEnabled, "no Back on the first step")
        XCTAssertEqual(app.buttons["library.tour.skip"].label, "Skip")
        sleep(4)
        attach(app, "library-tour-1-look")
        let names = ["2-more", "3-open", "4-share", "5-add", "6-send", "10-again"]
        for (i, name) in names.enumerated() {
            next.tap()
            XCTAssertEqual(next.value as? String, "\(i + 2) of 7")
            sleep(5) // Nekko does the step, then waits
            attach(app, "library-tour-\(name)")
        }
        XCTAssertEqual(app.buttons["library.tour.skip"].label, "Done", "the last step says Done")
        app.buttons["library.tour.back"].tap()
        XCTAssertEqual(next.value as? String, "6 of 7", "Back goes back a step")
        next.tap()
        next.tap()
        XCTAssertTrue(next.waitForNonExistence(timeout: 5), "Done ends the tour")
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 5), "back on the Library")
        XCTAssertFalse(row(app, "Kyoto weekend").exists, "the example left with the tour")
    }

    /// The welcome and tour in dark (the journey above runs in light), and Skip saying where the tour went.
    func testTheTourInDarkAndSkip() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark", "-uiTestLibraryWelcome", "-uiTestLibraryMany")
        let start = app.buttons["library.welcome.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        sleep(9)
        attach(app, "library-welcome-dark")
        start.tap()
        let next = app.buttons["library.tour.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        next.tap()
        next.tap()
        sleep(4)
        attach(app, "library-tour-3-open-dark")
        app.buttons["library.tour.skip"].tap()
        XCTAssertTrue(next.waitForNonExistence(timeout: 5))
        XCTAssertTrue(any(app, "library.toast").waitForExistence(timeout: 3), "one line says where the tour went")
        attach(app, "library-tour-skipped-dark")
    }

    /// With Reduce Motion the welcome starts finished and the tour cuts between places.
    func testReduceMotionStartsTheWelcomeFinished() {
        let app = launch("-uiTestLibraryWelcome", "-uiTestLibraryMany", "-uiTestReduceMotion")
        XCTAssertTrue(app.buttons["library.welcome.start"].waitForExistence(timeout: 15))
        sleep(1) // no wait for the picture: it is already in its last frame
        attach(app, "library-welcome-reduce-motion")
        app.buttons["library.welcome.start"].tap()
        let next = app.buttons["library.tour.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        next.tap()
        next.tap()
        sleep(2)
        attach(app, "library-tour-3-open-reduce-motion")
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
        XCTAssertTrue(any(app, "library.group.shared").exists, "first, as Shared with you")
        XCTAssertTrue(row(app, "Checkout design").exists, "beside the synced files")
        XCTAssertTrue(row(app, "checkout-design.html").label.contains("Shared with you"))
        sleep(1)
        attach(app, "shared-link-listed")
    }

    /// A share for certain people, opened signed out: the card asks for the invited address, offers the web, and
    /// keeps nothing.
    func testASharedLinkForCertainPeopleAsksToSignIn() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkSignIn")
        let heading = app.staticTexts["library.shared.problem"]
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "the problem card")
        XCTAssertEqual(heading.label, "Sign in to open this file")
        XCTAssertTrue(app.textFields["library.shared.email"].exists, "joining happens here, in the app")
        XCTAssertFalse(app.buttons["library.shared.signin"].isEnabled, "no code until there is a whole address")
        XCTAssertTrue(app.buttons["library.shared.web"].exists, "View on the web")
        sleep(1)
        attach(app, "shared-link-sign-in")
        auditAccessibility(app, "shared-link-sign-in")
        app.buttons["library.shared.close"].tap()
        XCTAssertTrue(heading.waitForNonExistence(timeout: 5), "Close takes the card away")
        XCTAssertFalse(any(app, "library.group.shared").exists, "nothing kept")
        XCTAssertTrue(row(app, "Checkout design").exists)
    }

    private func focused(_ field: XCUIElement) -> Bool { (field.value(forKey: "hasKeyboardFocus") as? Bool) == true }

    /// Types an address and its emailed code on the shared file's card.
    private func prove(_ app: XCUIApplication, _ email: String) {
        let field = app.textFields["library.shared.email"]
        XCTAssertTrue(field.waitForExistence(timeout: 20), "asks for the address")
        field.tap()
        field.typeText(email)
        app.buttons["library.shared.signin"].tap()
        let code = app.textFields["library.shared.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10), "asks for the code")
        if !focused(code) { code.tap() }
        code.typeText("123456")
    }

    private func says(_ app: XCUIApplication, _ heading: String) -> Bool {
        app.staticTexts.matching(NSPredicate(format: "identifier == 'library.shared.problem' AND label == %@", heading)).firstMatch
            .waitForExistence(timeout: 10)
    }

    /// Someone invited who has no account: the code, "You're invited", and the file, kept as Shared with you.
    func testAnInvitedPersonJoinsInsideTheApp() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkSignIn")
        prove(app, "mika@acme.example")
        XCTAssertTrue(says(app, "You’re invited"))
        XCTAssertTrue(app.buttons["library.shared.create"].exists)
        XCTAssertTrue(app.buttons["library.shared.guest"].exists, "an account is a choice")
        sleep(1)
        attach(app, "join-invited")
        auditAccessibility(app, "join-invited")
        app.buttons["library.shared.guest"].tap()
        XCTAssertTrue(any(app, "library.item.web").waitForExistence(timeout: 20), "the file opens")
        XCTAssertFalse(app.buttons["library.item.share"].exists, "a copy to read")
        app.buttons["library.item.done"].tap()
        XCTAssertTrue(row(app, "checkout-design.html").waitForExistence(timeout: 10), "kept in Library")
    }

    func testAnAddressThatIsNotOnTheListAndAFileNoLongerShared() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkSignIn")
        prove(app, "someone@else.example")
        XCTAssertTrue(says(app, "That address isn’t on the list"))
        XCTAssertTrue(app.buttons["library.shared.web"].exists)
        sleep(1)
        attach(app, "join-wrong-address")
        app.buttons["library.shared.another"].tap()
        let field = app.textFields["library.shared.email"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 24))
        prove(app, "gone@acme.example")
        XCTAssertTrue(says(app, "This file is no longer shared"))
        sleep(1)
        attach(app, "join-no-longer-shared")
        XCTAssertEqual(app.buttons["library.shared.close"].label, "Back to Library")
        app.buttons["library.shared.close"].tap()
        XCTAssertTrue(row(app, "Checkout design").waitForExistence(timeout: 5))
    }

    func testAnAccountThatIsNotOnTheListCanUseAnotherAddress() {
        let app = launch("-uiTestSharedLink", "-uiTestSharedLinkDenied")
        XCTAssertTrue(app.staticTexts["library.shared.problem"].waitForExistence(timeout: 20))
        XCTAssertTrue(says(app, "This account can’t open the file"))
        attach(app, "join-account-refused")
        app.buttons["library.shared.another"].tap()
        XCTAssertTrue(app.textFields["library.shared.email"].waitForExistence(timeout: 5))
    }

    // MARK: Sharing a file (#5711)

    /// Opens Launch notes and its Share sheet.
    private func share(_ app: XCUIApplication) {
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15))
        row(app, "Launch notes").tap()
        let button = app.buttons["library.item.share"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        XCTAssertTrue(app.staticTexts["library.share.title"].waitForExistence(timeout: 10), "the Share sheet")
    }

    private func type(_ app: XCUIApplication, _ text: String) {
        let field = app.textFields["library.share.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        if !focused(field) { field.tap() }
        field.typeText(text)
    }

    private func toast(_ app: XCUIApplication, _ text: String) -> Bool {
        app.staticTexts.matching(NSPredicate(format: "identifier == 'library.toast' AND label BEGINSWITH %@", text)).firstMatch
            .waitForExistence(timeout: 6)
    }

    func testInvitingSomeoneFromTheShareSheet() {
        let app = launch()
        share(app)
        XCTAssertTrue(app.buttons["library.share.link"].waitForExistence(timeout: 5), "Copy link")
        XCTAssertTrue(app.buttons["library.share.access"].label.contains("Only people you add"), "starts with nobody else")
        XCTAssertFalse(app.buttons["library.share.stop"].exists, "opening Share shares nothing")
        sleep(1)
        attach(app, "share-empty")
        auditAccessibility(app, "share-empty")

        type(app, "zz@")
        let hint = app.staticTexts["library.share.hint"]
        XCTAssertTrue(hint.waitForExistence(timeout: 5))
        XCTAssertEqual(hint.label, "Keep typing the whole address.")
        attach(app, "share-not-an-address-yet")
        type(app, String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3))
        type(app, "mik")
        let suggestion = app.buttons["library.share.suggestion"].firstMatch
        XCTAssertTrue(suggestion.waitForExistence(timeout: 5))
        attach(app, "share-suggestion")
        suggestion.tap()
        let send = app.buttons["library.share.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertEqual(send.label, "Send invite")
        attach(app, "share-added")
        send.tap()
        XCTAssertTrue(toast(app, "Invite sent to Mika Tanaka"))
        attach(app, "share-sent")
    }

    func testChangingWhoCanOpenAFileThatIsShared() {
        let app = launch("-uiTestShareInvited")
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15))
        sleep(1)
        attach(app, "share-faces-on-the-card")
        share(app)
        let role = app.buttons.matching(identifier: "library.share.role").element(boundBy: 1)
        XCTAssertTrue(role.waitForExistence(timeout: 5))
        sleep(1)
        attach(app, "share-people")
        role.tap()
        XCTAssertTrue(app.buttons["Remove"].waitForExistence(timeout: 5))
        attach(app, "share-role-menu")
        app.buttons["Remove"].tap()
        XCTAssertTrue(app.staticTexts["library.share.removed"].waitForExistence(timeout: 5), "says who can't open it now")
        attach(app, "share-removed")
        app.buttons["library.share.undo"].tap()
        XCTAssertTrue(app.staticTexts["library.share.removed"].waitForNonExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "library.share.role").count, 2, "Undo put them back")

        app.buttons["library.share.access"].tap()
        let org = app.buttons["library.share.access.org"]
        XCTAssertTrue(org.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["library.share.access.people"].isSelected)
        org.tap()
        XCTAssertTrue(org.isSelected)
        attach(app, "share-who-can-open-it")
        app.buttons["library.share.access.done"].tap()
        let access = app.buttons["library.share.access"]
        XCTAssertTrue(access.waitForExistence(timeout: 5))
        XCTAssertTrue(access.label.contains("Anyone at Acme"), access.label)

        app.buttons["library.share.stop"].tap()
        XCTAssertTrue(app.buttons["library.share.stop.confirm"].waitForExistence(timeout: 5), "the one thing that asks first")
        XCTAssertTrue(app.buttons["library.share.keep"].exists)
        sleep(1)
        attach(app, "share-stop")
        app.buttons["library.share.stop.confirm"].tap()
        XCTAssertTrue(toast(app, "No longer shared"))
        attach(app, "share-stopped")
        app.buttons["library.toast.undo"].tap()
        XCTAssertTrue(toast(app, "Shared again"))
    }

    /// The faces beside Share open Share too (#5744).
    func testTappingThePeopleFacesOpensShare() {
        let app = launch("-uiTestShareInvited")
        XCTAssertTrue(row(app, "Launch notes").waitForExistence(timeout: 15))
        row(app, "Launch notes").tap()
        let faces = any(app, "library.item.faces")
        XCTAssertTrue(faces.waitForExistence(timeout: 10), "the people it is shared with")
        faces.tap()
        XCTAssertTrue(app.staticTexts["library.share.title"].waitForExistence(timeout: 10), "the Share sheet")
    }

    func testAnInviteThatDidNotGoKeepsThePersonAndTriesAgain() {
        let app = launch("-uiTestShareOffline")
        share(app)
        type(app, "mik")
        let suggestion = app.buttons["library.share.suggestion"].firstMatch
        XCTAssertTrue(suggestion.waitForExistence(timeout: 5))
        suggestion.tap()
        let send = app.buttons["library.share.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        send.tap()
        let trouble = app.staticTexts["library.share.trouble"]
        XCTAssertTrue(trouble.waitForExistence(timeout: 10))
        XCTAssertEqual(trouble.label, "Couldn’t reach Nekko Cloud. Nothing was sent.")
        XCTAssertEqual(send.label, "Try again")
        attach(app, "share-did-not-send")
        send.tap()
        XCTAssertTrue(toast(app, "Invite sent to Mika Tanaka"), "Try again sends the same invite")
    }

    func testSigningInFromShareReturnsToTheSameFile() {
        let app = launch("-uiTestShareSignedOut")
        share(app)
        XCTAssertEqual(app.staticTexts["library.share.title"].label, "Sign in to share")
        let email = app.textFields["cloud.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        sleep(1)
        attach(app, "share-sign-in")
        email.tap()
        email.typeText("alex@example.com")
        app.buttons["cloud.sendCode"].tap()
        let code = app.textFields["cloud.code"]
        XCTAssertTrue(code.waitForExistence(timeout: 10))
        attach(app, "share-sign-in-code")
        if !focused(code) { code.tap() }
        code.typeText("123456")
        XCTAssertTrue(app.textFields["library.share.field"].waitForExistence(timeout: 10), "straight on to the people")
        XCTAssertEqual(app.staticTexts["library.share.title"].label, "Share “Launch notes”", "for the same file")
        attach(app, "share-signed-in")
    }

    func testAPlanWithoutSharingShowsNoPrice() {
        let app = launch("-uiTestSharePlan")
        share(app)
        XCTAssertTrue(app.buttons["library.share.account"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons["library.share.account"].label, "Manage your account at nekkoagent.com")
        XCTAssertTrue(app.buttons["library.share.copy-file"].exists, "a copy can still be sent")
        XCTAssertFalse(app.textFields["library.share.field"].exists)
        let offer = NSPredicate(format: "label CONTAINS[c] 'free' OR label CONTAINS '$' OR label CONTAINS[c] 'upgrade'")
        XCTAssertEqual(app.staticTexts.matching(offer).count + app.buttons.matching(offer).count, 0, "no price, no call to buy")
        sleep(1)
        attach(app, "share-plan")
    }

    func testTheShareSheetInDark() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark", "-uiTestShareInvited")
        share(app)
        XCTAssertTrue(app.buttons["library.share.stop"].waitForExistence(timeout: 5))
        sleep(1)
        attach(app, "share-people-dark")
        auditAccessibility(app, "share-people-dark")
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

    // MARK: Can edit (#5733)

    /// Opens the file someone shared, types at its start and taps Done.
    private func change(_ app: XCUIApplication, _ text: String, photograph: Bool = false) {
        XCTAssertTrue(row(app, "osaka-weekend.md").waitForExistence(timeout: 15))
        row(app, "osaka-weekend.md").tap()
        let edit = app.buttons["library.item.edit"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "Can edit")
        if photograph { sleep(1); attach(app, "edit-can-edit") }
        edit.tap()
        let field = app.textViews["library.edit.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        if !focused(field) { field.tap() }
        field.typeText(text)
        if photograph { attach(app, "edit-typing") }
        app.buttons["library.edit.done"].tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5), "back to reading")
    }

    private func line(_ app: XCUIApplication, _ text: String) -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 10)
    }

    func testChangingAFileSomeoneShared() {
        let app = launch("-uiTestCanEdit")
        change(app, "Hotel is booked.\n", photograph: true)
        XCTAssertTrue(line(app, "Saved. Everyone with access sees it"))
        attach(app, "edit-saved")
        auditAccessibility(app, "edit-saved")
    }

    func testAnEditToAnotherLineIsMerged() {
        let app = launch("-uiTestCanEditMerged")
        change(app, "Hotel is booked.\n")
        XCTAssertTrue(line(app, "Aquarium on Sunday"), "theirs")
        XCTAssertTrue(line(app, "Hotel is booked."), "and mine")
        attach(app, "edit-merged")
    }

    func testTheSameLineChangedTwiceIsAskedAbout() {
        let app = launch("-uiTestCanEditConflict")
        change(app, "Our ")
        XCTAssertTrue(app.buttons["library.edit.mine"].waitForExistence(timeout: 10))
        XCTAssertTrue(line(app, "Not sent"))
        attach(app, "edit-conflict")
        auditAccessibility(app, "edit-conflict")
        app.buttons["library.edit.theirs"].tap()
        XCTAssertTrue(toast(app, "You have their version now."))
        XCTAssertTrue(line(app, "9 to 11 May"))
        attach(app, "edit-theirs")
        app.buttons["library.toast.undo"].tap()
        XCTAssertTrue(toast(app, "Your version is back."))
    }

    func testCanEditTakenAwayKeepsWhatWasTyped() {
        let app = launch("-uiTestCanEditRefused")
        change(app, "Hotel is booked.\n")
        XCTAssertTrue(app.staticTexts["library.edit.held"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["library.item.edit"].exists)
        XCTAssertTrue(line(app, "Hotel is booked."), "still here")
        attach(app, "edit-refused")
        app.buttons["library.item.more"].tap()
        app.buttons["Remove from Library"].tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5), "asks before losing it")
        attach(app, "edit-remove-unsent")
        app.alerts.buttons["Keep"].tap()
        XCTAssertTrue(app.staticTexts["library.edit.held"].exists)
    }

    func testOfflineAnEditIsKept() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark", "-uiTestCanEditOffline")
        change(app, "Hotel is booked.\n")
        XCTAssertTrue(app.staticTexts["library.edit.held"].waitForExistence(timeout: 10))
        attach(app, "edit-offline-dark")
        auditAccessibility(app, "edit-offline-dark")
    }

    /// Opening Share looks for what people changed; their edit shows on the file.
    private func shareBringsTheEdit(_ app: XCUIApplication) {
        share(app)
        XCTAssertTrue(app.buttons["library.share.link"].waitForExistence(timeout: 10))
        app.buttons["library.share.close"].tap()
        XCTAssertTrue(app.staticTexts["library.edit.own"].waitForExistence(timeout: 10))
    }

    func testTheOwnerSeesAnEditAndCanGoBackToTheComputersFile() {
        let app = launch("-uiTestCanEditOwner")
        shareBringsTheEdit(app)
        XCTAssertTrue(line(app, "Tell the team, and Ren"))
        attach(app, "edit-owner")
        app.buttons["library.edit.computers"].tap()
        XCTAssertTrue(toast(app, "Everyone has the computer’s file now."))
        XCTAssertTrue(app.staticTexts["library.edit.own"].waitForNonExistence(timeout: 5))
        app.buttons["library.toast.undo"].tap()
        XCTAssertTrue(toast(app, "Their edits are back."))
    }

    func testTheOwnerIsAskedWhenTheComputerChangedTheSameLine() {
        let app = launch("-uiTestCanEditOwnerConflict")
        shareBringsTheEdit(app)
        XCTAssertTrue(app.buttons["library.edit.theirs"].exists)
        attach(app, "edit-owner-conflict")
        app.buttons["library.edit.theirs"].tap()
        XCTAssertTrue(line(app, "Ship on Thursday"))
    }

    func testGivingCanEditInTheShareSheet() {
        let app = launch("-uiTestShareInvited")
        share(app)
        let role = app.buttons.matching(identifier: "library.share.role").element(boundBy: 0)
        XCTAssertTrue(role.waitForExistence(timeout: 5))
        sleep(1)
        role.tap()
        XCTAssertTrue(app.buttons["Can edit"].waitForExistence(timeout: 5))
        attach(app, "edit-role-menu")
        app.buttons["Can edit"].tap()
        let now = app.buttons.matching(NSPredicate(format: "identifier == 'library.share.role' AND label CONTAINS 'Can edit'")).firstMatch
        XCTAssertTrue(now.waitForExistence(timeout: 5))
        app.buttons["library.share.access"].tap()
        XCTAssertTrue(app.buttons["library.share.access.link"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Edit"].exists, "people you add each have their own")
        app.buttons["library.share.access.link"].tap()
        XCTAssertTrue(app.buttons["Edit"].waitForExistence(timeout: 5))
        app.buttons["Edit"].tap()
        XCTAssertTrue(line(app, "Editing needs the app and an account"))
        attach(app, "edit-link-role")
        auditAccessibility(app, "edit-link-role")
        app.buttons["library.share.access.done"].tap()
        XCTAssertTrue(app.buttons["library.share.link"].waitForExistence(timeout: 5))
        attach(app, "edit-roles")
    }

    // MARK: Writing together (#5721)

    /// Opens `title` and waits for the others.
    private func live(_ app: XCUIApplication, _ title: String) {
        XCTAssertTrue(row(app, title).waitForExistence(timeout: 15))
        row(app, title).tap()
        XCTAssertTrue(line(app, "Live with Mika, Ren"))
        XCTAssertTrue(app.buttons["library.live.face"].waitForExistence(timeout: 5), "Mika can be followed")
        XCTAssertTrue(any(app, "library.live.viewer").exists, "Ren only views")
    }

    private func write(_ app: XCUIApplication, _ text: String) -> XCUIElement {
        app.buttons["library.item.edit"].tap()
        let field = app.textViews["library.edit.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        if !focused(field) { field.tap() }
        field.typeText(text)
        return field
    }

    private func holds(_ field: XCUIElement, _ text: String) -> Bool {
        XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", text), object: field)], timeout: 10) == .completed
    }

    func testTwoPeopleWriteInOneFileAtOnce() {
        let app = launch("-uiTestLive")
        live(app, "osaka-weekend.md")
        attach(app, "live-reading")
        auditAccessibility(app, "live-reading")
        let field = write(app, "Hotel is booked.\n")
        XCTAssertTrue(holds(field, "Okonomiyaki on Friday, then the castle"), "Mika's words arrive while the keyboard is up")
        XCTAssertTrue(holds(field, "Hotel is booked."), "and mine stay")
        attach(app, "live-writing")
        app.buttons["library.live.undo"].tap()
        XCTAssertTrue(holds(field, "Okonomiyaki on Friday, then the castle"), "Undo leaves Mika's words")
        XCTAssertTrue(app.buttons["library.live.redo"].isEnabled)
        app.buttons["library.live.redo"].tap()
        XCTAssertTrue(holds(field, "Hotel is booked."))
        app.buttons["library.edit.done"].tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(line(app, "then the castle"), "the page has it too")
    }

    func testFollowingSomeoneAndStopping() {
        let app = launch("-uiTestLive")
        live(app, "osaka-weekend.md")
        app.buttons["library.live.face"].tap()
        XCTAssertTrue(app.staticTexts["library.live.following"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["library.live.following"].label, "Following Mika")
        sleep(1)
        attach(app, "live-following")
        app.buttons["library.live.stop"].tap()
        XCTAssertTrue(app.staticTexts["library.live.following"].waitForNonExistence(timeout: 5))
    }

    func testALostConnectionKeepsWhatIsTyped() throws {
        try XCTSkipUnless(uiTestThemes.contains("dark"), "this run checks light only")
        let app = launch(theme: "dark", "-uiTestLiveOffline")
        live(app, "osaka-weekend.md")
        let field = write(app, "Hotel is booked.\n")
        XCTAssertTrue(line(app, "Reconnecting. Your changes are kept here"))
        field.typeText("Near the station.\n")
        XCTAssertTrue(holds(field, "Near the station."))
        attach(app, "live-offline-dark")
    }

    func testCanEditTakenAwayWhileLiveKeepsTheText() {
        let app = launch("-uiTestLiveRefused")
        live(app, "osaka-weekend.md")
        _ = write(app, "Hotel is booked.\n")
        XCTAssertTrue(app.buttons["library.item.edit"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.textViews["library.edit.field"].waitForNonExistence(timeout: 10), "back to reading")
        XCTAssertTrue(line(app, "Hotel is booked."), "still here")
        attach(app, "live-refused")
    }

    func testTheOwnerWatchesTheFileChange() {
        let app = launch("-uiTestLiveOwner")
        live(app, "Launch notes")
        XCTAssertFalse(app.buttons["library.item.edit"].exists, "the file is the computer's")
        XCTAssertTrue(line(app, "Tell the team, and Ren"))
        attach(app, "live-owner")
    }

    /// Steps 7 to 9 are in the tour only while writing together is on.
    func testTheTourShowsWritingTogether() {
        let app = launch("-uiTestLibraryWelcome", "-uiTestLibraryMany", "-uiTestLiveTour")
        XCTAssertTrue(app.buttons["library.welcome.start"].waitForExistence(timeout: 15))
        app.buttons["library.welcome.start"].tap()
        let next = app.buttons["library.tour.next"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertEqual(next.value as? String, "1 of 10")
        for _ in 0..<6 { next.tap() }
        XCTAssertEqual(next.value as? String, "7 of 10")
        for name in ["7-here", "8-write", "9-follow", "10-again"] {
            sleep(7)
            attach(app, "live-tour-\(name)")
            if name != "10-again" { next.tap() }
        }
        XCTAssertEqual(app.buttons["library.tour.skip"].label, "Done")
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
