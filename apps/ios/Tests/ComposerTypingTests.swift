import SwiftUI
import UIKit
import XCTest
@testable import NekkoNative

@MainActor
final class ComposerTypingTests: XCTestCase {
    private final class Draft {
        var text: String
        init(_ text: String) { self.text = text }
    }

    private func composer(_ text: String) -> (Draft, MarkdownTextView, MarkdownEditor.Coordinator) {
        let draft = Draft(text)
        let editor = MarkdownEditor(text: Binding(get: { draft.text }, set: { draft.text = $0 }),
                                    focused: .constant(false), editor: MarkdownEditorState(),
                                    placeholder: "Message", identifier: "chat.message", onPasteImages: {})
        let coordinator = editor.makeCoordinator()
        let view = MarkdownTextView()
        view.text = text
        coordinator.bound = text
        coordinator.restyle(view)
        return (draft, view, coordinator)
    }

    private func isBold(_ view: UITextView, at index: Int) -> Bool {
        let font = view.textStorage.attribute(.font, at: index, effectiveRange: nil) as? UIFont
        return font?.fontDescriptor.symbolicTraits.contains(.traitBold) == true
    }

    func testLongBurstPublishesEveryEditWithoutRestylingUntilItSettles() async throws {
        let prefix = String(repeating: "A long prompt with ordinary words.\n", count: 360)
        let (draft, view, coordinator) = composer(prefix)
        let boldIndex = prefix.utf16.count + 2
        var expected = prefix
        var lastPass: Task<Void, Never>?
        for letter in "**bold** with a 😀 selection" {
            let insertion = NSRange(location: view.textStorage.length, length: 0)
            view.textStorage.replaceCharacters(in: insertion, with: String(letter))
            view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
            coordinator.textViewDidChange(view)
            expected.append(letter)
            XCTAssertEqual(draft.text, expected)
            if let lastPass { XCTAssertTrue(lastPass.isCancelled) }
            lastPass = try XCTUnwrap(coordinator.pendingStyle)
        }
        XCTAssertFalse(isBold(view, at: boldIndex))

        // A selection made after the typing burst is the one the delayed pass must preserve.
        let selection = (expected as NSString).range(of: "😀")
        view.selectedRange = selection
        coordinator.textViewDidChangeSelection(view)
        let pass = try XCTUnwrap(lastPass)
        await pass.value
        XCTAssertTrue(isBold(view, at: boldIndex))
        XCTAssertEqual(view.selectedRange, selection)
        XCTAssertEqual(coordinator.parent.editor.selection, selection)
        XCTAssertEqual(view.text, expected)
        XCTAssertEqual(draft.text, expected)
    }

    func testStaleUpdateKeepsLocalTextAndExternalReplacementSupersedesPendingStyle() async throws {
        let (draft, view, coordinator) = composer("draft")
        view.text = "draft **typed**"
        let caret = NSRange(location: 9, length: 0)
        view.selectedRange = caret
        coordinator.textViewDidChange(view)
        let pass = try XCTUnwrap(coordinator.pendingStyle)

        XCTAssertFalse(coordinator.syncBindingText("draft", to: view))
        XCTAssertFalse(coordinator.syncBindingText(draft.text, to: view))
        XCTAssertEqual(view.text, "draft **typed**")
        XCTAssertEqual(view.selectedRange, caret)

        draft.text = "draft **dictated**"
        XCTAssertTrue(coordinator.syncBindingText(draft.text, to: view))
        coordinator.restyle(view)
        XCTAssertTrue(pass.isCancelled)
        await pass.value
        XCTAssertEqual(view.text, draft.text)
        XCTAssertTrue(isBold(view, at: 8))

        draft.text = "" // Send clears the binding even while a styling pass is pending.
        coordinator.scheduleStyle(view)
        let beforeSend = try XCTUnwrap(coordinator.pendingStyle)
        XCTAssertTrue(coordinator.syncBindingText(draft.text, to: view))
        coordinator.restyle(view)
        await beforeSend.value
        XCTAssertTrue(beforeSend.isCancelled)
        XCTAssertEqual(view.text, "")
        XCTAssertEqual(draft.text, "")
    }

    func testPlainTextPassDoesNotRewriteExistingAttributes() async throws {
        let (_, view, coordinator) = composer(String(repeating: "Plain prompt.\n", count: 900))
        let first = NSRange(location: 0, length: 1)
        view.textStorage.addAttribute(.kern, value: 1, range: first)
        view.textStorage.replaceCharacters(in: NSRange(location: view.textStorage.length, length: 0), with: "a")
        coordinator.textViewDidChange(view)
        let pass = try XCTUnwrap(coordinator.pendingStyle)
        await pass.value
        XCTAssertNotNil(view.textStorage.attribute(.kern, at: first.location, effectiveRange: nil))
    }
}
