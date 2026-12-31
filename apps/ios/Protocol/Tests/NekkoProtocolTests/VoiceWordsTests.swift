import Foundation
import XCTest
@testable import NekkoProtocol

final class VoiceWordsTests: XCTestCase {
    func testPersonalAliasesSurviveReloadWithoutChangingOtherDictionaries() throws {
        var lists = VoiceLists()
        lists.add(word: "Nekko")
        lists.setHeard("Nekko", "echo, neck oh")
        let patch = try XCTUnwrap(lists.patch(from: VoiceLists()))
        let saved = VoiceLists.from(patch["voice"])
        XCTAssertEqual(VoiceWords.fix("Echo and neck oh", own: saved.words), "Nekko and Nekko")
        XCTAssertEqual(VoiceWords.fix("an echo", own: []), "an echo")
    }

    private func fixture(_ name: String) throws -> JSONValue {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try JSONValue.parse(Data(contentsOf: root.appendingPathComponent("packages/shared/fixtures/\(name).json")))
    }

    func testSharedCorrections() throws {
        let cases = try XCTUnwrap(fixture("voice-words")["cases"]?.array)
        XCTAssertGreaterThanOrEqual(cases.count, 16)
        for c in cases {
            let own = VoiceLists.from(.object(["words": c["own"] ?? .array([])])).words
            XCTAssertEqual(VoiceWords.fix(c.str("text") ?? "", own: own, learned: (c["learned"]?.array ?? []).compactMap(\.string)), c.str("out"), c.str("name") ?? "")
        }
    }

    func testTheListsStayInsideWhatTheComputerAccepts() {
        var lists = VoiceLists()
        lists.add(word: "  trail\n mix ")
        lists.add(word: "TRAIL MIX")
        lists.add(word: " ")
        XCTAssertEqual(lists.words, [VoiceWord(text: "trail mix")])
        lists.setHeard("trail mix", "trail max, , trail max, trailing mix")
        XCTAssertEqual(lists.words[0].heard, ["trail max", "trailing mix"])
        XCTAssertTrue(lists.save(say: "standup", text: "Old"))
        XCTAssertTrue(lists.save(say: "notes", text: "Notes"))
        let id = lists.commands[0].id
        XCTAssertTrue(lists.save(say: "standup", text: String(repeating: "x", count: 5000)))
        XCTAssertEqual(lists.commands.map(\.say), ["notes", "standup"])
        XCTAssertEqual(lists.commands[1].id, id)
        XCTAssertEqual(lists.commands[1].text.count, 4000)
        lists.commands = (0..<100).map { VoiceCommand(id: "\($0)", say: "c\($0)", text: "x") }
        XCTAssertFalse(lists.save(say: "one more", text: "x"))
        XCTAssertTrue(lists.save(say: "c5", text: "y"))
    }

    func testAPatchCarriesOnlyWhatChanged() {
        let old = VoiceLists(words: [VoiceWord(text: "trailmix")], ignored: ["Juniper"])
        var new = old
        XCTAssertNil(new.patch(from: old))
        new.setHeard("trailmix", "trail max")
        XCTAssertEqual(new.patch(from: old), .object(["voice": .object(["words": .array([.object(["text": .string("trailmix"), "heard": .array([.string("trail max")])])])])]))
    }

    func testThePhonesOwnJoinTheComputers() {
        let computer = VoiceLists(words: [VoiceWord(text: "Kalaris")], commands: [VoiceCommand(id: "a", say: "standup", text: "Computer")])
        let phone = VoiceLists(words: [VoiceWord(text: "kalaris"), VoiceWord(text: "tidewater")], commands: [VoiceCommand(id: "b", say: "standup", text: "Phone")])
        let both = computer.adding(phone)
        XCTAssertEqual(both.words.map(\.text), ["Kalaris", "tidewater"])
        XCTAssertEqual(both.commands.map(\.text), ["Computer"])
    }

    func testOfferedLeavesOutListedAndIgnored() {
        let learned = LearnedWord.list(.object(["learned": .array([.object(["text": .string("Orchard"), "from": .string("project")]), .object(["text": .string("Kalaris"), "from": .string("chats"), "chats": .int(4)]), .object(["text": .string("Juniper"), "from": .string("project")])])]))
        XCTAssertEqual(learned.map(\.chats), [nil, 4, nil])
        XCTAssertEqual(VoiceLists(words: [VoiceWord(text: "kalaris")], ignored: ["juniper"]).offered(learned).map(\.text), ["Orchard"])
    }

    /// Word for word what the computer sends its models (crates/nekko-js/src/interpret.rs).
    func testTheTranslatorsWordsAreTheComputers() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let rust = try String(contentsOf: root.appendingPathComponent("crates/nekko-js/src/interpret.rs"), encoding: .utf8)
        let start = try XCTUnwrap(rust.range(of: "format!(\n        \"")), end = try XCTUnwrap(rust.range(of: "</said>\"", range: start.upperBound..<rust.endIndex))
        let theirs = (rust[start.upperBound..<end.lowerBound] + "</said>").replacingOccurrences(of: "\\n\\\n", with: "\n").replacingOccurrences(of: " \\\n", with: " ")
            .replacingOccurrences(of: "\\n", with: "\n").replacingOccurrences(of: "{a}", with: "English").replacingOccurrences(of: "{b}", with: "Japanese").replacingOccurrences(of: "{said}", with: "駅は？")
        XCTAssertEqual(Interpret("en", "ja")?.framed("駅は？"), theirs)
        XCTAssertNil(Interpret("en", "en"))
        XCTAssertNil(Interpret("en", "xx"))
        for (code, name) in Interpret.languages { XCTAssertTrue(rust.contains("(\"\(code)\", \"\(name)\")"), code) }
    }
}
