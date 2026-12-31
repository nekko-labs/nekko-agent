import XCTest
@testable import NekkoProtocol

/// The cases of the desktop's `flowModel.test.ts`, for the phone's port.
final class AutomationMapTests: XCTestCase {
    private func j(_ s: String) -> JSONValue { try! JSONValue.parse(s) }

    private let triggers = [JSONValue.object(["id": "t", "kind": "schedule", "cron": "7 9 * * *"])]
    private var steps: [JSONValue] {
        [j(#"{"id":"check","name":"Check the brief","kind":"prompt","run":"SECRET words"}"#),
         j(#"{"id":"draft","name":"Write the email","kind":"action","run":"gmail.createDraft"}"#),
         j(#"{"id":"ask","name":"Review it","kind":"approve","run":"{{steps.check.output}}"}"#),
         j(#"{"id":"tell","name":"Tell the team","kind":"action","run":"slack.postMessage"}"#)]
    }
    private func detail(updatedAt: Int64? = 5) -> FlowDetail {
        FlowDetail(id: "report", name: "Monthly report", enabled: true, updatedAt: updatedAt, steps: steps, triggers: triggers, lastRun: nil)
    }

    // MARK: An automation as stops

    func testStopsSayWhatEachIsAndWhichAppItUses() {
        let stops = Flow.stops(triggers: triggers, steps: steps)
        XCTAssertEqual(stops.map(\.role), [.start, .agent, .app, .ask, .app])
        XCTAssertEqual(stops.map(\.app), [nil, nil, "gmail", nil, "slack"])
        XCTAssertEqual(FlowStop.apps(of: stops), ["gmail", "slack"])
        XCTAssertEqual(stops[0].name, .words(.daily(hour: 9, minute: 7)))
    }

    func testItStartsByHandWhenNothingElseStartsItAndLeavesAStartThatIsOffOut() {
        XCTAssertEqual(Flow.stops(triggers: [], steps: steps)[0].name, .words(.whenYouStartIt))
        let off = j(#"{"id":"g","kind":"connector","connector":"gmail","event":"message","enabled":false}"#)
        XCTAssertEqual(Flow.stops(triggers: [off], steps: []).filter { $0.role == .start }.count, 1)
        let on = j(#"{"id":"g","kind":"connector","connector":"gmail","event":"message"}"#)
        let s = Flow.stops(triggers: [on], steps: [])[0]
        XCTAssertEqual(s.app, "gmail")
        XCTAssertEqual(s.name, .words(.somethingNewIn(app: "gmail")))
    }

    func testWhereTheLastRunStoppedOrAsks() {
        let failed = j(#"{"status":"failure","steps":[{"stepId":"check","status":"success"},{"stepId":"draft","status":"failure"}]}"#)
        let stop = Flow.stops(triggers: triggers, steps: steps, run: failed).first { $0.did != nil }
        XCTAssertEqual(stop?.stepId, "draft")
        XCTAssertEqual(stop?.did, .failed)
        let asks = j(#"{"status":"waiting","steps":[{"stepId":"ask","status":"running"}]}"#)
        XCTAssertEqual(Flow.stops(triggers: triggers, steps: steps, run: asks).first { $0.did == .asks }?.stepId, "ask")
    }

    func testAValueThatStaysOnTheComputerSaysSo() {
        let hidden = j(#"{"id":"x","kind":"shell","name":{"hidden":true},"run":{"hidden":true,"hint":"example.com"}}"#)
        let s = Flow.stepStop(hidden)
        XCTAssertEqual(s.name, .hidden)
        XCTAssertEqual(s.detail, .hidden(host: "example.com"))
        XCTAssertEqual(Flow.stepStop(steps[0]).detail, .text("SECRET words"))
    }

    // MARK: Another computer's automation

    func testShapeIsDrawnFromItsFixedWordsAlone() {
        let shape = ["start:schedule", "prompt", "action:gmail", "approve", "action:slack"]
        let item = FlowItems.item(ListedAutomation(id: "x", name: "Listed", lastStatus: "success", shape: shape), computer: "tower", remote: true)
        XCTAssertEqual(item.kind, .scheduled)
        XCTAssertEqual(item.apps, ["gmail", "slack"])
        XCTAssertTrue(item.remote)
    }

    func testWordsThisBuildDoesNotKnowAreIgnoredAndNoShapeStillLives() {
        let stops = Flow.stops(shape: ["start:telepathy", "dance", "action:not-an-app", "constructor", "", "start:", "::"])
        XCTAssertEqual(stops.count, 1)
        XCTAssertEqual(stops[0].role, .app)
        XCTAssertNil(stops[0].app)
        XCTAssertEqual(Flow.stops(shape: []), [])
        let old = FlowItems.item(ListedAutomation(id: "x", name: "Old", nextRunAt: 1), computer: "tower", remote: true)
        XCTAssertEqual(old.kind, .scheduled)
        XCTAssertTrue(old.stops.isEmpty && old.apps.isEmpty && old.shapeless)
    }

    func testSlackStartsAndGitStartsNameTheirApp() {
        let stops = Flow.stops(shape: ["start:connector:gmail", "action:slack", "start:slack", "start:git:github"])
        XCTAssertEqual(stops.map(\.app), ["gmail", "slack", "slack", "github"])
        let ci = FlowItems.item(ListedAutomation(id: "c", name: "Checks", shape: ["start:git:github", "shell"]), computer: "c")
        XCTAssertEqual(ci.kind, .ci)
    }

    // MARK: State

    func testItNeedsThePersonOnlyWhenAPersonCanDoSomething() {
        func state(_ l: ListedAutomation) -> FlowState { FlowItems.state(l).0 }
        XCTAssertEqual(state(ListedAutomation(id: "a", name: "a", lastStatus: "success")), .ready)
        XCTAssertEqual(state(ListedAutomation(id: "a", name: "a", lastStatus: "failure")), .needs)
        XCTAssertEqual(state(ListedAutomation(id: "a", name: "a", lastStatus: "waiting")), .needs)
        XCTAssertEqual(state(ListedAutomation(id: "a", name: "a", enabled: false)), .off)
        XCTAssertEqual(state(ListedAutomation(id: "a", name: "a", lastStatus: "running")), .running)
        XCTAssertEqual(state(ListedAutomation(id: "t", name: "t", source: .task, nextRunAt: 9, waitingSince: 1, taskStatus: "active")), .waiting)
        XCTAssertEqual(state(ListedAutomation(id: "t", name: "t", source: .task, taskStatus: "error")), .needs)
    }

    func testOneAutomationIsListedOnceThoughATaskNamesItToo() {
        let rows = ListedAutomation.list(
            workflows: j(#"[{"id":"report","name":"Monthly report","enabled":true}]"#),
            tasks: j(#"[{"id":"report","title":"Monthly report","status":"active"},{"id":"day","title":"Day","status":"active","nextRunAt":5}]"#))
        XCTAssertEqual(rows.map(\.id), ["report", "day"])
        XCTAssertEqual(rows.map(\.source), [.workflow, .task])
    }

    // MARK: A draft on the line

    private func change(_ patch: String, updatedAt: Int64? = 5) -> Proposal {
        Proposal(kind: .change(workflowId: "report", name: "Monthly report", updatedAt: updatedAt, patch: j(patch)), at: 1, refused: nil, atComputer: false, callId: "c1", sessionId: "s1")
    }

    func testADraftMarksWhatIsNewChangedAndTakenOutWithTheOldWords() {
        let p = change(#"""
        {"triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * 1-5"}],
         "steps":[{"keep":"check","set":{"name":"Read the brief"}},{"keep":"draft"},
                  {"add":{"id":"new","name":"File it","kind":"action","run":"linear.createIssue"}},{"keep":"ask"}]}
        """#)
        let stops = Flow.stops(with: p, saved: detail())
        XCTAssertEqual(stops.map(\.change), [.changed, .changed, nil, .new, nil, .removed])
        XCTAssertNotNil(stops[0].was)
        XCTAssertEqual(stops[1].was, .text("Check the brief"))
        XCTAssertEqual(FlowStop.apps(of: stops), ["gmail", "linear"])
        XCTAssertEqual(stops.last?.change, .removed)
    }

    func testOnlyTheTimeChangesLeavesTheStepsAlone() {
        let p = change(#"{"triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * *"}]}"#)
        XCTAssertEqual(Flow.stops(with: p, saved: detail()).filter { $0.change != nil }.count, 1)
    }

    func testANewAutomationIsDrawnAllNew() {
        let draft = j(#"{"name":"Digest","triggers":[{"id":"n","kind":"schedule","cron":"0 8 * * *"}],"steps":[{"id":"a","kind":"prompt","name":"Summarise","run":"x"}]}"#)
        let p = Proposal(kind: .new(draft: draft), at: 1, refused: nil, atComputer: false, callId: "c", sessionId: "s")
        XCTAssertEqual(Flow.stops(with: p, saved: nil).map(\.change), [.new, .new])
    }

    // MARK: Keep

    func testKeepLaysOnlyTheChangeOverWhatIsSavedAndSendsHiddenMarkersBackUntouched() throws {
        var live = detail()
        live.steps[0] = j(#"{"id":"check","name":"Check the brief","kind":"prompt","run":{"hidden":true},"retries":2}"#)
        live.triggers = [triggers[0], j(#"{"id":"w","kind":"webhook","hasSecret":true}"#)]
        let p = change(#"""
        {"name":"Monthly report v2","triggers":[{"id":"n","kind":"schedule","cron":"0 10 * * *"}],
         "steps":[{"keep":"check","set":{"name":"Read it"}},{"keep":"draft","unset":["name"]},{"add":{"id":"z","name":"Z","kind":"prompt","run":"go"}}]}
        """#)
        let (id, patch) = try Flow.keepPatch(p, live: live)
        XCTAssertEqual(id, "report")
        XCTAssertEqual(patch.str("name"), "Monthly report v2")
        XCTAssertNil(patch["enabled"], "only the fields that change")
        let sent = try XCTUnwrap(patch["steps"]?.array)
        XCTAssertEqual(sent.count, 3)
        XCTAssertEqual(sent[0]["run"], j(#"{"hidden":true}"#), "the marker goes back as it came")
        XCTAssertEqual(sent[0].str("name"), "Read it")
        XCTAssertEqual(sent[0].long("retries"), 2)
        XCTAssertNil(sent[1]["name"])
        XCTAssertEqual(sent[1].str("run"), "gmail.createDraft")
        let starts = try XCTUnwrap(patch["triggers"]?.array)
        XCTAssertEqual(starts.map { $0.str("id") }, ["w", "n"], "the schedule is replaced, the webhook stays")
    }

    func testKeepStopsWhenItWasChangedAfterItWasProposed() {
        XCTAssertThrowsError(try Flow.keepPatch(change("{}"), live: detail(updatedAt: 6))) { XCTAssertEqual($0 as? Flow.KeepError, .changed) }
        XCTAssertThrowsError(try Flow.keepPatch(change("{}", updatedAt: nil), live: detail(updatedAt: 6))) { XCTAssertEqual($0 as? Flow.KeepError, .changed) }
        XCTAssertNoThrow(try Flow.keepPatch(change("{}", updatedAt: nil), live: detail(updatedAt: nil)))
    }

    func testKeepStopsWhenTheAutomationOrAKeptStepIsGone() {
        XCTAssertThrowsError(try Flow.keepPatch(change("{}"), live: nil)) { XCTAssertEqual($0 as? Flow.KeepError, .gone) }
        XCTAssertThrowsError(try Flow.keepPatch(change(#"{"steps":[{"keep":"vanished"}]}"#), live: detail())) { XCTAssertEqual($0 as? Flow.KeepError, .changed) }
    }

    func testTurnOnIsTheDraftOn() {
        XCTAssertEqual(Flow.turnOn(j(#"{"name":"x"}"#)), j(#"{"name":"x","enabled":true}"#))
    }

    func testAProposalComesFromAToolResultAndAnUnknownKindIsIgnored() {
        let v = j(#"{"kind":"change","at":3,"workflowId":"report","name":"Monthly report","updatedAt":5,"patch":{},"atComputer":true}"#)
        let p = Proposal.from(v, callId: "c", sessionId: "s")
        XCTAssertEqual(p?.rowKey, "report")
        XCTAssertEqual(p?.atComputer, true)
        XCTAssertNil(Proposal.from(j(#"{"kind":"other"}"#), callId: "c", sessionId: "s"))
        XCTAssertNil(Proposal.from(nil, callId: "c", sessionId: "s"))
        let result = ToolResult.from(j(#"{"toolCallId":"c","output":"ok","automation":{"kind":"new","draft":{"name":"x"}}}"#))
        XCTAssertNotNil(Proposal.from(result?.automation, callId: "c", sessionId: "s"))
    }

    // MARK: Tapping

    private func item(_ key: String, computer: String = "here", state: FlowState = .ready, kind: FlowKind = .scheduled, apps: [String] = []) -> FlowItem {
        FlowItem(key: key, id: key, kind: kind, title: key, computer: computer, state: state, note: .notRun, apps: apps)
    }
    private var items: [FlowItem] {
        [item("Mail", apps: ["gmail"]), item("Weekly brief", computer: "mini", apps: ["gmail", "gcal"]), item("Checks", computer: "mini", state: .running, kind: .ci, apps: ["github"])]
    }

    func testTappingNarrowsWhileSomethingMatchesAndStartsAgainWhenNothingWould() {
        let app = FlowTags().tapped(.app, "gmail", items: items)
        XCTAssertEqual(app.tapped(.computer, "mini", items: items), FlowTags(computer: "mini", app: "gmail"))
        XCTAssertEqual(FlowTags(computer: "mini", app: "gmail").tapped(.state, "running", items: items), FlowTags(state: .running))
        XCTAssertEqual(app.tapped(.app, "gmail", items: items), FlowTags())
    }

    func testOneAppAcrossComputers() {
        XCTAssertEqual(items.filter(FlowTags(app: "gmail").hits).map(\.computer), ["here", "mini"])
    }

    func testTheTagsAreInAFixedOrderForTheChips() {
        let t = FlowTags(computer: "mini", app: "gmail", state: .running, kind: .ci)
        XCTAssertEqual(t.list.map(\.value), ["mini", "ci", "gmail", "running"])
    }

    // MARK: The rail and the groups

    func testTheRailCountsWhatUsesEachApp() {
        let rail = FlowItems.rail(items)
        XCTAssertEqual(rail.map(\.app), ["gmail", "gcal", "github"])
        XCTAssertEqual(rail.map(\.uses), [2, 1, 1])
    }

    func testFleetGroupsByComputerAndAutomationsByKind() {
        XCTAssertEqual(FlowItems.groups(items, page: .fleet, computers: ["mini", "here", "empty"]).map(\.head), [.computer("mini"), .computer("here")])
        XCTAssertEqual(FlowItems.groups(items, page: .automations, computers: []).map(\.head), [.kind(.scheduled), .kind(.ci)])
        XCTAssertEqual(FlowItems.counts(items)[.running], 1)
    }

    // MARK: A message about what is in view

    func testAMessageSaysWhatIsInView() {
        let names: (String) -> String? = { $0 == "mini" ? "Build mini" : nil }
        XCTAssertEqual(withScope("hi", tags: FlowTags(), item: nil, step: nil, computerName: names), "On my automations map:\n\nhi")
        XCTAssertEqual(withScope("hi", tags: FlowTags(computer: "mini", app: "gmail", state: .running), item: nil, step: nil, computerName: names),
                       "Looking at Build mini, Gmail, Running on my automations map:\n\nhi")
        let open = items[0]
        XCTAssertEqual(withScope("hi", tags: FlowTags(), item: open, step: nil, computerName: names), "About my automation \"Mail\" (Mail):\n\nhi")
        XCTAssertEqual(withScope("hi", tags: FlowTags(), item: open, step: "Send", computerName: names), "About my automation \"Mail\" (Mail), at \"Send\":\n\nhi")
    }

    func testStartWordsForTimes() {
        XCTAssertEqual(Flow.cronWords("0 8 * * 1-5"), .weekdays(hour: 8, minute: 0))
        XCTAssertEqual(Flow.cronWords("30 7 * * 1,3"), .onDays([1, 3], hour: 7, minute: 30))
        // Days that follow each other read as a range, Monday first.
        XCTAssertEqual(Flow.cronWords("0 9 * * 1,2,3,4,5,6"), .dayRange(first: 1, last: 6, hour: 9, minute: 0))
        XCTAssertEqual(Flow.cronWords("0 9 * * 0,1,2,3,4,5,6"), .daily(hour: 9, minute: 0))
        XCTAssertEqual(Flow.cronWords("0 9 * * 6,0"), .onDays([6, 7], hour: 9, minute: 0))
        XCTAssertEqual(Flow.cronWords("0 9 15 * *"), .monthDay(15, hour: 9, minute: 0))
        XCTAssertNil(Flow.cronWords("*/5 * * * *"))
    }
}
