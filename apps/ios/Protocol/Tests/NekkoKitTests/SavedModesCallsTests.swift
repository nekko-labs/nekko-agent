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
}
