import XCTest
@testable import NekkoProtocol

/// The shared grammar fixture (packages/shared/fixtures/voice-commands.json), the
/// same cases the TS grammar (Vitest) runs. Cases marked desktop-only are skipped.
final class VoiceCommandsTests: XCTestCase {
    private func intent(_ v: JSONValue) -> VoiceIntent {
        switch v.str("kind") {
        case "dictation": return .dictation(v.str("text") ?? "")
        case "new-session": return .newSession
        case "archive-session": return .archiveSession
        case "navigate": return .navigate(v.str("view") ?? "")
        case "erase": return .erase
        case "edit": return .edit(edit(v))
        case "clear": return .clear
        case "send": return .send
        case "status": return .status
        case "ship": return .ship
        case "open-chat": return .openChat(query: v.str("query") ?? "", text: v.str("text") ?? "")
        case "pick": return .pick(Int(v.long("n") ?? 0))
        case "yes": return .yes
        case "no": return .no
        case "unknown": return .unknown(v.str("text") ?? "")
        case "add-command": return .addCommand(say: v.str("say"), text: v.str("text"))
        case "custom": return .custom(v.str("id") ?? "")
        case "translate": return .translate(from: v.str("from"), to: v.str("to") ?? "")
        case "stop-translating": return .stopTranslating
        default:
            XCTFail("fixture intent this test does not map: \(String(describing: v))")
            return .unknown("")
        }
    }

    private func edit(_ v: JSONValue) -> VoiceEdit {
        let n = Int(v.long("n") ?? 0)
        switch v.str("op") {
        case "delete": return v.str("unit") == "word" ? .deleteWords(n) : .deleteSentences(n)
        case "replace": return .replace(from: v.str("from") ?? "", to: v.str("to") ?? "", text: v.str("text") ?? "")
        default: return .restore
        }
    }

    private func fixture() throws -> JSONValue {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("packages/shared/fixtures/voice-commands.json")
        return try JSONValue.parse(Data(contentsOf: file))
    }

    func testSharedDrafts() throws {
        let drafts = try XCTUnwrap(fixture()["drafts"]?.array)
        XCTAssertGreaterThanOrEqual(drafts.count, 10)
        for d in drafts {
            let draft = d.str("draft") ?? ""
            XCTAssertEqual(applyVoiceEdit(draft, edit(try XCTUnwrap(d["edit"]))), d.str("result"), draft)
        }
    }

    func testSharedTypedWords() throws {
        let typed = try XCTUnwrap(fixture()["typed"]?.array)
        XCTAssertGreaterThanOrEqual(typed.count, 9)
        for t in typed {
            let result = addSpoken(t.str("say") ?? "", to: t.str("draft") ?? "")
            XCTAssertEqual(result.draft, t.str("result"), t.str("say") ?? "")
            XCTAssertTrue(result.draft.hasSuffix(result.piece))
        }
    }

    func testSharedFixture() throws {
        let cases = try XCTUnwrap(fixture()["cases"]?.array)
        var ran = 0
        for c in cases {
            let platforms = c["platforms"]?.array?.compactMap(\.string)
            if let platforms, !platforms.contains("ios") { continue }
            let say = c.str("say") ?? ""
            let want = try intent(XCTUnwrap(c["intent"]))
            XCTAssertEqual(parseVoiceIntent(say), want, say)
            XCTAssertEqual(splitVoiceSegments(say), [want], "split: \(say)")
            ran += 1
        }
        XCTAssertGreaterThanOrEqual(ran, 40)
    }

    func testSavedCommandsAndTheirPhrases() throws {
        let custom = try XCTUnwrap(fixture()["custom"])
        let commands = VoiceLists.from(custom).commands
        XCTAssertEqual(commands.count, 3)
        for c in custom["cases"]?.array ?? [] {
            XCTAssertEqual(parseVoiceIntent(c.str("say") ?? "", commands: commands), try intent(XCTUnwrap(c["intent"])), c.str("say") ?? "")
        }
        for n in try XCTUnwrap(fixture()["names"]?.array) { XCTAssertEqual(commandPhrase(n.str("said") ?? ""), n.str("say"), n.str("said") ?? "") }
    }

    func testGoParsesDesktopAndScreenTargets() {
        XCTAssertEqual(parseVoiceIntent("Nekko, switch to desktop 2."), .go("desktop:2"))
        XCTAssertEqual(parseVoiceIntent("Neko go to desktop to"), .go("desktop:2"))
        XCTAssertEqual(parseVoiceIntent("Nekko switch to the previous space"), .go("desktop:-1"))
        XCTAssertEqual(parseVoiceIntent("Nekko show screen three"), .go("screen:3"))
        XCTAssertEqual(parseVoiceIntent("Nekko switch to desktop purple"), .unknown("Nekko switch to desktop purple"))
    }

    func testSplitVoiceSegments() {
        XCTAssertEqual(splitVoiceSegments("Fix the login bug. Nekko, send it."), [.dictation("Fix the login bug."), .send])
        XCTAssertEqual(splitVoiceSegments("Tell Nekko to send it."), [.dictation("Tell Nekko to send it.")])
        XCTAssertEqual(splitVoiceSegments("Fix the bug. Then add a test! Nekko ship it"), [.dictation("Fix the bug. Then add a test!"), .ship])
        XCTAssertEqual(splitVoiceSegments("Nekko. Send it."), [.send])
        XCTAssertEqual(splitVoiceSegments("Fix it. Nekko? Erase that."), [.dictation("Fix it."), .erase])
        XCTAssertEqual(splitVoiceSegments("Nekko."), [.unknown("Nekko.")])
        XCTAssertEqual(splitVoiceSegments("  "), [])
    }

    func testSpellNekko() {
        for heard in ["Neco", "Necco", "Necko", "Neko", "neco", "NECCO"] {
            XCTAssertEqual(spellNekko("\(heard), send it. Then ask \(heard)'s helper."), "Nekko, send it. Then ask Nekko's helper.")
        }
        let others = "Necklace and necktie on a neck, a nectar economy."
        XCTAssertEqual(spellNekko(others), others)
    }

    func testSplitWakeTail() {
        XCTAssertEqual(splitWakeTail("Nekko."), WakeTail(rest: "", wake: "Nekko."))
        XCTAssertEqual(splitWakeTail("Necco."), WakeTail(rest: "", wake: "Necco."))
        XCTAssertEqual(splitWakeTail("Fix the bug. Neko?"), WakeTail(rest: "Fix the bug.", wake: "Neko?"))
        XCTAssertEqual(splitWakeTail("Tell Nekko."), WakeTail(rest: "Tell Nekko.", wake: ""))
        XCTAssertEqual(splitWakeTail("Nekko, send it."), WakeTail(rest: "Nekko, send it.", wake: ""))
    }
}
