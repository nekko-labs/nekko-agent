import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Putting a chat in a saved mode and changing the list (#5140): apply is plain unless the
/// computer asks for a proof, every edit is signed, and the reply's list replaces the phone's.
@MainActor
final class SavedModesCallsTests: XCTestCase {
    func testApplyIsPlainAndEditsAreSignedAndReplaceTheList() async throws {
        let computer = ProofComputer(deviceId: "id-1")
        computer.now = Int64(Date().timeIntervalSince1970 * 1000)
        computer.replies[Channels.savedModesApply] = ["session": ["id": "s1", "savedModeId": "risky-business"], "needsComputer": "sandbox"]
        computer.replies[Channels.savedModesEdit] = [
            "savedModes": [["id": "phils", "name": "Phil's", "icon": "bolt", "options": ["mode": "yolo"]]],
            "defaultSavedModeId": "phils",
        ]
        let store = await StoreChangeTests.pairedStore(computer)
        let signer = SoftwareChangeSigner()
        store.changeSigner = signer

        let applied = try await store.applySavedMode(sessionId: "s1", modeId: "risky-business")
        XCTAssertEqual(applied.session?.savedModeId, "risky-business")
        XCTAssertEqual(applied.needsComputer, "sandbox")
        XCTAssertEqual(computer.proofs(Channels.savedModesApply), [false])
        XCTAssertEqual(signer.signatures, 0)

        try await store.editSavedModes(SavedModes.star(modeId: "phils"))
        XCTAssertEqual(computer.proofs(Channels.savedModesEdit), [true])
        XCTAssertEqual(store.pcSettings.savedModes?.map { $0.name }, ["Phil's"])
        XCTAssertEqual(store.pcSettings.defaultSavedModeId, "phils")

        // A settings reply without the list keeps it.
        try await store.updatePcSettings(PcSettings.patch(mode: .ask))
        XCTAssertEqual(store.pcSettings.savedModes?.map { $0.id }, ["phils"])
    }

    func testConfigurationWritesAreSignedAndTheReplyReplacesTheSavedList() async throws {
        let computer = ProofComputer(deviceId: "id-1")
        computer.now = Int64(Date().timeIntervalSince1970 * 1000)
        let reply: JSONValue = ["mediaConfigurations": [["id": "warm", "name": "Warm", "mode": "voice", "params": ["speed": 1.25]]],
                                "defaultMediaConfigurations": ["voice": "warm"]]
        for c in Channels.mediaConfigurationsWrite { computer.replies[c] = reply }
        let store = await StoreChangeTests.pairedStore(computer)
        store.changeSigner = SoftwareChangeSigner()

        try await store.writeMediaConfigurations(Channels.mediaConfigurationsSave, MediaConfiguration.saveArgs(chatId: "s1", mode: .voice, name: "Warm"))
        XCTAssertEqual(computer.proofs(Channels.mediaConfigurationsSave), [true])
        XCTAssertEqual(store.pcSettings.mediaConfigurations.map(\.id), ["warm"])
        XCTAssertEqual(store.pcSettings.defaultMediaConfigurations, [.voice: "warm"])
        XCTAssertTrue(store.pcSettings.mediaConfigurationsKnown)

        computer.replies[Channels.mediaConfigurationsDelete] = ["mediaConfigurations": [], "defaultMediaConfigurations": [:]]
        try await store.writeMediaConfigurations(Channels.mediaConfigurationsDelete, MediaConfiguration.deleteArgs(configId: "warm"))
        XCTAssertEqual(computer.proofs(Channels.mediaConfigurationsDelete), [true])
        XCTAssertEqual(store.pcSettings.mediaConfigurations, [])
        XCTAssertEqual(store.pcSettings.defaultMediaConfigurations, [:])

        // A name or id the gate would refuse is never sent, and a reply without the list is not taken as success.
        let before = computer.channels().count
        do { try await store.writeMediaConfigurations(Channels.mediaConfigurationsSave, MediaConfiguration.saveArgs(chatId: "s1", mode: .voice, name: "  ")); XCTFail("refused") } catch {}
        XCTAssertEqual(computer.channels().count, before)
        computer.replies[Channels.mediaConfigurationsSetDefault] = ["ok": true]
        do { try await store.writeMediaConfigurations(Channels.mediaConfigurationsSetDefault, MediaConfiguration.setDefaultArgs(mode: .voice, configId: nil)); XCTFail("older computer") } catch {}
    }
}
