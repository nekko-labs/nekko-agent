import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// The words and voice commands a phone keeps: the computer's, or its own until it has a computer.
@MainActor
final class VoiceListsModelTests: XCTestCase {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "voice-lists-\(UUID().uuidString)")! }

    private func computer(_ settings: JSONValue) -> ProofComputer {
        let c = ProofComputer(deviceId: "id-1")
        c.replies[Channels.settingsGet] = settings
        c.replies[Channels.voiceWords] = ["learned": [["text": "Kalaris", "from": "chats", "chats": 4], ["text": "tidewater", "from": "project"]]]
        return c
    }

    private func online(_ c: ProofComputer) async throws -> ComputersStore {
        let store = await StoreChangeTests.pairedStore(c)
        c.online()
        for _ in 0..<200 where !store.pcSettings.known || store.conn != .online { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(store.pcSettings.known)
        return store
    }

    func testAPhoneAloneKeepsItsOwnListsAndTheyJoinItsFirstComputer() async throws {
        let d = defaults()
        let alone = VoiceListsModel(store: ComputersStore(store: MemoryStore(), makeConnection: { _ in ProofComputer() }, deviceName: { "iPhone" }), defaults: d)
        XCTAssertNil(alone.locked)
        try await alone.change { $0.add(word: "trailmix") }
        XCTAssertEqual(alone.fix("open trail mix"), "open trailmix")

        let c = computer(["voice": ["enabled": true, "words": [["text": "Juniper"]]]])
        let store = try await online(c)
        let voice = VoiceListsModel(store: store, defaults: d)
        XCTAssertEqual(voice.lists.words.map(\.text), ["Juniper", "trailmix"])
        for _ in 0..<200 where !c.calls.contains(where: { $0.0 == Channels.settingsUpdate }) { try await Task.sleep(for: .milliseconds(10)) }
        let sent = c.calls.last { $0.0 == Channels.settingsUpdate }?.1.first
        XCTAssertEqual(sent, ["voice": ["words": [["text": "Juniper"], ["text": "trailmix"]]]])
    }

    func testAChangeGoesToTheComputerAndIsKeptForLater() async throws {
        let c = computer(["voice": ["enabled": true, "words": [["text": "Juniper"]]]])
        let store = try await online(c)
        let d = defaults()
        let voice = VoiceListsModel(store: store, defaults: d)
        XCTAssertNil(voice.locked)
        try await voice.change { $0.add(word: "trailmix") }
        XCTAssertEqual(voice.lists.words.map(\.text), ["trailmix", "Juniper"])
        XCTAssertEqual(store.pcSettings.voice, voice.lists)
        let later = VoiceListsModel(store: ComputersStore(store: MemoryStore(), makeConnection: { _ in ProofComputer() }, deviceName: { "iPhone" }), defaults: d)
        XCTAssertEqual(later.lists, voice.lists)
        voice.forget()
        XCTAssertEqual(voice.lists, VoiceLists())
    }

    func testPickedUpNamesAreReadOnceAndOfferedUntilListedOrIgnored() async throws {
        let c = computer(["voice": ["enabled": true, "words": [["text": "kalaris"]]]])
        let voice = VoiceListsModel(store: try await online(c), defaults: defaults())
        await voice.refreshLearned()
        await voice.refreshLearned()
        XCTAssertEqual(c.calls.filter { $0.0 == Channels.voiceWords }.count, 1)
        XCTAssertEqual(voice.offered.map(\.text), ["tidewater"])
        XCTAssertEqual(voice.hints, ["Nekko", "kalaris", "tidewater"])
        await voice.refreshLearned(now: Date().addingTimeInterval(31 * 60))
        XCTAssertEqual(c.calls.filter { $0.0 == Channels.voiceWords }.count, 2)
    }
}
