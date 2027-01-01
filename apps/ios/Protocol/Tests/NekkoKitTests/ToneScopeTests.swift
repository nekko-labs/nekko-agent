import NekkoProtocol
import XCTest
@testable import NekkoKit

final class ToneScopeTests: XCTestCase {
    private func scope(_ computer: String? = "Studio", online: Bool = true, known: Bool = true, tone: String? = "Default", phone: Bool = true) -> ToneScope {
        var s = PcSettings(known: known)
        s.agentTone = tone
        return .of(computer: computer, online: online, settings: s, phoneChats: phone)
    }

    func testAConnectedComputerTakesTheTone() {
        for phone in [true, false] {
            let s = scope(phone: phone)
            XCTAssertEqual(s, .computer("Studio", phone: phone))
            XCTAssertTrue(s.reachesComputer && s.canPick)
        }
    }

    func testAComputerThatCannotTakeItIsNeverSaidTo() {
        XCTAssertEqual(scope(tone: nil), .outdated("Studio", phone: true))
        XCTAssertEqual(scope(online: false), .offline("Studio", phone: true))
        XCTAssertEqual(scope(known: false), .offline("Studio", phone: true), "connected, its settings not read yet")
        XCTAssertEqual(scope(nil), .none(phone: true))
        for s in [scope(tone: nil), scope(online: false), scope(nil)] {
            XCTAssertFalse(s.reachesComputer)
            XCTAssertTrue(s.canPick, "this phone's own chats still hear it")
        }
    }

    func testNothingToPickWhenNobodyHearsIt() {
        for s in [scope(tone: nil, phone: false), scope(online: false, phone: false), scope(nil, phone: false)] { XCTAssertFalse(s.canPick) }
    }

    /// The names cross the wire, so they are the computer's (`tones` in phone-access.json), texts included.
    func testTheTonesAreTheComputers() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let policy = try JSONValue.parse(String(contentsOf: root.appendingPathComponent("crates/nekko-remote/src/phone-access.json"), encoding: .utf8))
        let tones = try XCTUnwrap(policy["tones"]?.object)
        XCTAssertEqual(Set(tones.keys), Set(PhoneTone.allCases.map(\.rawValue)))
        for t in PhoneTone.allCases { XCTAssertEqual(tones[t.rawValue]?.string, t.instructions) }
        XCTAssertTrue(policy["settingsKeys"]?.array?.contains("agentTone") == true)
    }
}
