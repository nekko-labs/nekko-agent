import XCTest
@testable import NekkoNative

@MainActor
final class ComposerMorphTests: XCTestCase {
    func testMinimizesPastAThirdOrOnAFlick() {
        XCTAssertTrue(ComposerMorph.shouldMinimize(progress: 0.6, velocity: 0))
        XCTAssertFalse(ComposerMorph.shouldMinimize(progress: 0.8, velocity: 0))
        XCTAssertTrue(ComposerMorph.shouldMinimize(progress: 0.95, velocity: 0.5))
        XCTAssertFalse(ComposerMorph.shouldMinimize(progress: 0.5, velocity: -0.5))
    }

    func testSwipeFollowsTheFingerOneToOne() {
        let morph = ComposerMorph()
        morph.finish()
        morph.p = 1
        morph.drag(dy: ComposerMorph.travel / 2)
        XCTAssertEqual(morph.p, 0.5, accuracy: 0.001)
        XCTAssertTrue(morph.held)
        morph.drag(dy: ComposerMorph.travel * 2)
        XCTAssertEqual(morph.p, 0, accuracy: 0.001)
    }
}
