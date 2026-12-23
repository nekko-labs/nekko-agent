import XCTest
import NekkoKit
@testable import NekkoNative

@MainActor
final class SyncPillTests: XCTestCase {
    private func sync(_ phases: [ListSync.Phase]) -> ListSync {
        ListSync(places: phases.enumerated().map { .init(id: "\($0)", name: "Mac \($0)", phase: $1, readAt: 1) })
    }

    func testAQuickCheckSaysNothing() async {
        let state = SyncPillState()
        await state.follow(.syncing) { _ in throw CancellationError() }
        XCTAssertNil(state.look)
        await state.follow(.synced) { _ in }
        XCTAssertNil(state.look, "nothing to celebrate when nothing was said")
    }

    func testItGivesUpOnceAndStaysAwayUntilTheAppReturns() async {
        let state = SyncPillState()
        var looks: [SyncPillState.Look?] = []
        await state.follow(.syncing) { _ in looks.append(state.look) }
        XCTAssertEqual(looks, [nil, .syncing, .late, .away])
        XCTAssertNil(state.look)
        XCTAssertTrue(state.gaveUp)
        await state.follow(.syncing) { _ in XCTFail("a redial must not bring it back") }
        state.returned()
        XCTAssertFalse(state.gaveUp)
    }

    func testCaughtUpShowsAfterSyncing() async {
        let state = SyncPillState()
        var waits = 0
        await state.follow(.syncing) { _ in waits += 1; if waits == 2 { throw CancellationError() } }
        XCTAssertEqual(state.look, .syncing)
        var during: SyncPillState.Look?
        await state.follow(.synced) { _ in during = state.look }
        XCTAssertEqual(during, .done)
        XCTAssertNil(state.look)
    }

    func testTheWords() {
        XCTAssertEqual(SyncPill.text(sync([.syncing]), look: .syncing), "Catching up with Mac 0")
        XCTAssertNil(SyncPill.detail(sync([.syncing]), look: .syncing))
        XCTAssertEqual(SyncPill.detail(sync([.synced, .syncing]), look: .syncing), "1 of 2")
        XCTAssertEqual(SyncPill.text(sync([.synced, .unreachable]), look: .away), "Can’t reach Mac 1")
    }
}
