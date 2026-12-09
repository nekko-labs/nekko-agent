import XCTest
@testable import NekkoProtocol

/// Smart, Always show and Always fold, as the desktop's `stepsFolded` decides them.
final class WorkingStepsTests: XCTestCase {
    func testSmartFoldsConversationsAndShowsProjects() {
        XCTAssertEqual(WorkingSteps.parse(nil), .smart)
        XCTAssertEqual(WorkingSteps.parse("nonsense"), .smart)
        XCTAssertEqual(WorkingSteps.parse("fold"), .fold)
        XCTAssertFalse(WorkingSteps.isProject(repo: false, changedFiles: 0, prs: 0))
        XCTAssertTrue(WorkingSteps.isProject(repo: true, changedFiles: 0, prs: 0))
        XCTAssertTrue(WorkingSteps.isProject(repo: false, changedFiles: 2, prs: 0))
        XCTAssertTrue(WorkingSteps.isProject(repo: false, changedFiles: 0, prs: 1))
        XCTAssertTrue(WorkingSteps.smart.folded(project: false))
        XCTAssertFalse(WorkingSteps.smart.folded(project: true))
        XCTAssertFalse(WorkingSteps.show.folded(project: false))
        XCTAssertTrue(WorkingSteps.fold.folded(project: true))
    }
}
