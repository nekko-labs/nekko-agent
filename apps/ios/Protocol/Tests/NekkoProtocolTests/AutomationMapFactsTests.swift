import XCTest
@testable import NekkoProtocol

/// What a stopped automation needs, and a step in full (flow-map.md), as the computer sends them.
final class AutomationMapFactsTests: XCTestCase {
    private func row(_ why: [String], enabled: Bool = true, status: String = "failure") -> (FlowState, FlowNote) {
        FlowItems.state(ListedAutomation(id: "a", name: "A", enabled: enabled, lastRunAt: 5, lastStatus: status, why: why))
    }

    func testAListSaysWhyInItsRow() {
        XCTAssertEqual(row(["paused"], enabled: false).1, .pausedItself)
        XCTAssertEqual(row([], enabled: false).0, .off)
        let (state, note) = row(["needs:hypergate", "needs:connector:gmail", "needs:model", "needs:other"], status: "success")
        XCTAssertEqual(state, .needs)
        XCTAssertEqual(note, .needs([FlowNeed(kind: .hypergate), FlowNeed(kind: .connector, app: "gmail"), FlowNeed(kind: .model)]))
        XCTAssertEqual(row(["run:network"]).0, .ready, "the next run tries again")
        XCTAssertEqual(row(["run:signIn"]).0, .needs)
        XCTAssertEqual(row([]).1, .stopped(at: 5), "a computer that does not say why")
    }

    func testRowsKeptBeforeWhyStillOpen() throws {
        let old = #"{"id":"a","name":"A","source":"workflow","enabled":true}"#
        XCTAssertNil(try JSONDecoder().decode(ListedAutomation.self, from: Data(old.utf8)).why)
    }

    private func flow(_ more: [String: JSONValue] = [:], run: JSONValue? = nil) throws -> FlowDetail {
        let w: [String: JSONValue] = ["id": "a", "name": "A", "enabled": true, "modelId": "usual", "toolAccess": "workspace", "triggers": [], "steps": [
            ["id": "read", "kind": "prompt", "name": "Read it", "run": "Read {{trigger.body}}", "retries": 2, "timeoutSec": 90, "onFailure": ["goto": "next"], "modelId": "own"],
            ["id": "post", "kind": "action", "name": "Post it", "run": "slack.postMessage", "params": ["channel": "#news", "text": ["hidden": true]]],
            ["id": "ask", "kind": "approve", "name": "Ask", "run": "{{steps.read.output}}", "onFailure": ["goto": "step", "stepId": "read"]]]]
        return try XCTUnwrap(FlowDetail.from(["workflow": .object(w.merging(more) { _, b in b }), "runs": run.map { [["id": "q", "status": "queued", "steps": []], $0] } ?? []]))
    }

    func testAStepInFullLeavesNothingOut() throws {
        let d = try flow()
        func facts(_ id: String) -> [FlowFact] { d.facts(ofStep: id, shows: { "<\($0)>" }) }
        XCTAssertEqual(facts("read"), [
            FlowFact(.instructions, .text("Read {{trigger.body}}")), FlowFact(.model, .text("own")), FlowFact(.mayDo, .access(.workspaceAsks)),
            FlowFact(.retries, .count(2)), FlowFact(.givesUpAfter, .seconds(90)), FlowFact(.ifItFails, .failure(.goOn))])
        XCTAssertEqual(facts("post"), [
            FlowFact(.action, .text("slack.postMessage")), FlowFact(.field("channel"), .text("#news")), FlowFact(.field("text"), .hidden(host: nil))])
        XCTAssertEqual(facts("ask"), [FlowFact(.showsYou, .text("<Read it>")), FlowFact(.ifYouSayNo, .failure(.back("Read it")))])
        XCTAssertEqual(facts("gone"), [])
    }

    func testTheLastTryOfAStepIsTheOneTold() throws {
        let d = try flow(run: ["id": "r", "status": "failure", "steps": [
            ["stepId": "read", "status": "failure", "attempt": 1, "startedAt": 0],
            ["stepId": "read", "status": "success", "attempt": 2, "startedAt": 1000, "endedAt": 62_000, "output": "Done. ⟦PASS⟧", "sessionId": "c"],
            ["stepId": "post", "status": "failure", "attempt": 1, "error": "no"]]])
        XCTAssertEqual(d.ran(step: "read"), FlowStepRun(status: .success, startedAt: 1000, seconds: 61, attempt: 2, output: "Done.", error: nil, sessionId: "c"))
        XCTAssertNil(d.ran(step: "ask"))
        XCTAssertEqual(d.problems, [.stopped(nil, step: .text("Post it"), need: nil, restDidNotRun: true)])
        XCTAssertEqual(d.stops.filter { $0.did == .failed }.map(\.stepId), ["post"], "not the try that failed first")
    }

    func testWhatItNeedsIsNamed() throws {
        let needs: JSONValue = [["kind": "hypergate", "label": "mail-key", "stepIds": ["post"]], ["kind": "new", "label": "x"]]
        let d = try flow(["needs": needs])
        XCTAssertEqual(d.problems, [.needs([FlowNeed(kind: .hypergate, label: "mail-key", stepIds: ["post"])])])
        XCTAssertEqual(d.needs(ofStep: "post").count, 1)
        XCTAssertTrue(d.needs(ofStep: "read").isEmpty)
        let p = try flow(["enabled": false, "autoPaused": ["at": 9, "failures": 3, "since": 4]], run: ["id": "r", "status": "success", "steps": []])
        XCTAssertEqual(p.problems, [.pausedItself(failures: 3, since: 4, worked: true)])
        XCTAssertTrue(try flow(["enabled": false]).problems.isEmpty, "off is off")
        let s = try flow(run: ["id": "r", "status": "failure", "steps": [], "reason": ["kind": "signIn", "need": ["kind": "connector", "label": "Gmail", "app": "gmail", "stepIds": []]]])
        XCTAssertEqual(s.problems, [.stopped(.signIn, step: nil, need: FlowNeed(kind: .connector, label: "Gmail", app: "gmail"), restDidNotRun: false)])
    }
}
