import Foundation
import XCTest
@testable import NekkoProtocol

/// Profiles on the phone (spec/platform/profiles.md, slice 4; #3680) against
/// the golden the computer's gate is tested with
/// (`crates/nekko-remote/tests/golden/phone-profiles.json`, copied here as
/// `Fixtures/phone-profiles.json`; a Rust test keeps the copy identical, and
/// Android reads the same cases).
final class ProfilesTests: XCTestCase {
    func golden() throws -> JSONValue {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "phone-profiles", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONValue.parse(Data(contentsOf: url))
    }

    private func expected(_ p: JSONValue) -> PhoneProfile {
        var color: PhoneProfile.Color?
        if let hex = p.str("color") { color = .hex(hex) } else if let n = p.long("color") { color = .preset(Int(n)) }
        var icon: PhoneProfile.Icon?
        if p["icon"]?.str("kind") == "cat", let id = p["icon"]?.str("id") { icon = .cat(id) }
        if p["icon"]?.str("kind") == "image", let url = p["icon"]?.str("dataUrl") { icon = .image(dataUrl: url) }
        return PhoneProfile(id: p.str("id") ?? "", name: p.str("name") ?? "", color: color, icon: icon)
    }

    func testEveryCaseReadsAsTheComputerMeantIt() throws {
        let cases = try XCTUnwrap(try golden()["cases"]?.array)
        XCTAssertGreaterThanOrEqual(cases.count, 7)
        for c in cases {
            let name = c.str("name") ?? "?"
            let wire = try XCTUnwrap(c["wire"])
            let want = try XCTUnwrap(c["phone"])
            let profiles = PhoneProfiles.from(wire)
            XCTAssertEqual(profiles.list, try XCTUnwrap(want["profiles"]?.array).map(expected), name)
            XCTAssertEqual(profiles.activeId, want.str("active"), name)
            XCTAssertEqual(profiles.shown, profiles.list.count > 1, name)
            let chats = SessionSummary.list(c["summaries"])
            XCTAssertEqual(chats.count, c["summaries"]?.array?.count, "\(name): every chat still reads")
            for chat in chats {
                XCTAssertEqual(profiles.profileId(ofChat: chat.profileId), want["chats"]?.str(chat.id), "\(name): \(chat.id)")
            }
            // The settings a phone already read are untouched by the new keys.
            XCTAssertTrue(PcSettings.from(wire).known, name)
        }
    }

    func testAComputerThatSendsNoneIsOneList() {
        let older = PhoneProfiles.from(.object(["theme": .string("dark")]))
        XCTAssertEqual(older, PhoneProfiles.single)
        XCTAssertFalse(older.shown)
        XCTAssertNil(older.profileId(ofChat: "p_work"))
        XCTAssertEqual(PhoneProfiles.from(nil), PhoneProfiles.single)
    }

    func testANewChatNamesItsProfileOnlyWhenAsked() throws {
        for c in try XCTUnwrap(try golden()["create"]?.array) {
            let args = PhoneProfiles.createArgs(workspaceId: c.str("workspaceId"), profileId: c.str("profileId"))
            XCTAssertEqual(args, try XCTUnwrap(c["args"]?.array), c.str("name") ?? "?")
        }
    }

    func testChatsInAProfile() throws {
        let first = try XCTUnwrap(try golden()["cases"]?.array?.first)
        let profiles = PhoneProfiles.from(first["wire"])
        let chats = SessionSummary.list(first["summaries"])
        XCTAssertEqual(profiles.chats(in: "p_personal", chats).map(\.id), ["s2", "s3"])
        XCTAssertEqual(profiles.chats(in: "p_9f2c4a1b7e30", chats).map(\.id), ["s1"])
        XCTAssertEqual(profiles.active?.name, "Work")
    }
}
