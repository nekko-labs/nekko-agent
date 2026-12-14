import XCTest
import NekkoProtocol
@testable import NekkoKit

final class SlashMenuTests: XCTestCase {
    private func query(_ s: String) -> String? { SlashMenu.trigger(s)?.query }

    func testEmptyDraftOpensAsBefore() {
        XCTAssertEqual(SlashMenu.trigger("/"), .init(query: "", before: ""))
        XCTAssertEqual(SlashMenu.trigger("/pl"), .init(query: "pl", before: ""))
        XCTAssertTrue(SlashMenu.trigger("/pl")!.atStart)
        XCTAssertNil(SlashMenu.trigger("/plan the work"), "a typed-out `/name rest` closes the menu")
        XCTAssertNil(SlashMenu.trigger(""))
        XCTAssertNil(SlashMenu.trigger("Help me"))
    }

    func testOpensAfterExistingText() {
        XCTAssertEqual(SlashMenu.trigger("Help me with this /"), .init(query: "", before: "Help me with this "))
        XCTAssertEqual(SlashMenu.trigger("Help me with this /pl"), .init(query: "pl", before: "Help me with this "))
        XCTAssertEqual(SlashMenu.trigger("line\n/"), .init(query: "", before: "line\n"))
        XCTAssertEqual(SlashMenu.trigger("line\n/re"), .init(query: "re", before: "line\n"))
        XCTAssertFalse(SlashMenu.trigger("Help me /")!.atStart)
    }

    func testDoesNotOpenInsideWordsOrUrls() {
        XCTAssertNil(query("a/b"))
        XCTAssertNil(query("see a/"))
        XCTAssertNil(query("https://x.com/"))
        XCTAssertNil(query("open https://x.com/pl"))
        XCTAssertNil(query("Help me / now"))
        XCTAssertNil(query("Help me /pl "))
        XCTAssertNil(query("Help me //"))
    }

    func testPickingASkillKeepsTheTextBefore() {
        XCTAssertEqual(SlashMenu.textAfterSkill("/pl"), "")
        XCTAssertEqual(SlashMenu.textAfterSkill("/"), "")
        XCTAssertEqual(SlashMenu.textAfterSkill("Help me with this /pl"), "Help me with this ")
        XCTAssertEqual(SlashMenu.textAfterSkill("line\n/"), "line\n")
        XCTAssertEqual(SlashMenu.textAfterSkill("no menu here"), "no menu here")
    }

    func testPickingAPromptLeavesEditableText() {
        let prompt = SavedPrompt(id: "fix", name: "fix", body: "  Fix the tests.  ")
        XCTAssertEqual(SlashMenu.inserting(prompt, into: "/fi", replacingSlash: true), "Fix the tests.")
        XCTAssertEqual(SlashMenu.inserting(prompt, into: "Context\n/fi", replacingSlash: true), "Context\nFix the tests.")
        XCTAssertEqual(SlashMenu.inserting(prompt, into: "a/b", replacingSlash: true), "a/b")
        XCTAssertEqual(SlashMenu.inserting(prompt, into: "Keep this note", replacingSlash: false), "Fix the tests.\n\nKeep this note")
    }
}
