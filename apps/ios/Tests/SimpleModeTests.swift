import XCTest
import UIKit
import NekkoProtocol
@testable import NekkoNative

@MainActor
final class SimpleModeTests: XCTestCase {
    func testPermissionLabelsAndIconsKeepWireValues() {
        let modes = PcSettings.ChatMode.allCases
        XCTAssertEqual(modes.map(\.rawValue), ["ask", "guardrails", "yolo"])
        XCTAssertEqual(modes.map(SimpleMode.asksName), ["Always ask", "Ask when it matters", "No restrictions"])
        XCTAssertEqual(modes.map(modeName), modes.map(SimpleMode.asksName))
        XCTAssertEqual(modes.map(ToolPolicyPicker.icon), ["permission-hand", "permission-shield-check", "permission-running"])
        for mode in modes { XCTAssertNotNil(UIImage(named: ToolPolicyPicker.icon(mode))) }
    }

    func testSimpleShowsOnlyTheEverydayControlsWhenNothingIsGoingOn() {
        let simple = SimpleMode.items.filter { SimpleMode.shown($0.id, expert: false, [:]) }.map(\.id)
        XCTAssertEqual(simple, ["model", "effort", "asks", "context"])
        let off = SimpleMode.items.filter { !SimpleMode.shown($0.id, expert: true, [:]) }.map(\.id)
        XCTAssertEqual(off, ["changes", "hardware", "pr-status", "ph-monitors"])
        let all = SimpleContext(localModel: true, changes: true, pr: true)
        XCTAssertTrue(SimpleMode.items.allSatisfy { SimpleMode.shown($0.id, expert: true, [:], context: all) })
    }

    func testChangesAndPrStatusNeedSomethingToShow() {
        XCTAssertFalse(SimpleMode.shown("changes", expert: true, [:]))
        XCTAssertTrue(SimpleMode.shown("changes", expert: false, [:], context: SimpleContext(changes: true)))
        XCTAssertFalse(SimpleMode.shown("changes", expert: false, ["changes": .expert], context: SimpleContext(changes: true)))
        XCTAssertFalse(SimpleMode.shown("pr-status", expert: false, [:]))
        XCTAssertTrue(SimpleMode.shown("pr-status", expert: false, [:], context: SimpleContext(pr: true)))
        XCTAssertFalse(SimpleMode.shown("ph-git", expert: false, [:], context: SimpleContext(pr: true)))
        XCTAssertEqual(SimpleMode.filesChanged(1), "1 file changed")
        XCTAssertEqual(SimpleMode.filesChanged(3), "3 files changed")
    }

    func testEachChoiceInEachMode() {
        XCTAssertTrue(SimpleMode.shown("thinking", expert: false, ["thinking": .show]))
        XCTAssertTrue(SimpleMode.shown("thinking", expert: true, ["thinking": .show]))
        XCTAssertFalse(SimpleMode.shown("model", expert: false, ["model": .expert]))
        XCTAssertTrue(SimpleMode.shown("model", expert: true, ["model": .expert]))
        XCTAssertFalse(SimpleMode.shown("context", expert: false, ["context": .hide]))
        XCTAssertFalse(SimpleMode.shown("context", expert: true, ["context": .hide]))
    }

    func testMonitorsWaitForALocalModelInBothModesUnlessPinned() {
        let running = SimpleContext(localModel: true)
        for id in ["hardware", "ph-monitors"] {
            for expert in [false, true] {
                XCTAssertFalse(SimpleMode.shown(id, expert: expert, [:]), id)
                XCTAssertTrue(SimpleMode.shown(id, expert: expert, [:], context: running), id)
                XCTAssertTrue(SimpleMode.shown(id, expert: expert, [id: .show]), id)
                XCTAssertFalse(SimpleMode.shown(id, expert: expert, [id: .hide], context: running), id)
            }
        }
        // Only the monitors follow the local model.
        XCTAssertFalse(SimpleMode.shown("thinking", expert: false, [:], context: running))
    }

    func testMonitorsOfferWhenRunningAndNotExpertOnly() throws {
        let hardware = try XCTUnwrap(SimpleMode.items.first { $0.id == "hardware" })
        XCTAssertEqual(SimpleMode.options(hardware), [.auto, .show, .hide])
        XCTAssertEqual(SimpleVisibility.show.label(for: hardware), "Always")
        XCTAssertEqual(SimpleMode.parse(#"{"hardware":"expert","terminal":"auto"}"#), [:])
    }

    private func usage(_ used: Int, window: Int?) throws -> ContextUsage {
        let json = #"{"usedTokens":\#(used),"contextWindow":\#(window.map(String.init) ?? "null"),"sources":{"system":4000,"conversation":112000}}"#
        return try XCTUnwrap(ContextUsage.from(JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))))
    }

    func testLongChatSavesTheConversationFrom85Percent() throws {
        XCTAssertEqual(SimpleMode.longChatSaving(try usage(170_000, window: 200_000), used: nil), 112_000)
        let short = try usage(160_000, window: 200_000)
        XCTAssertNil(SimpleMode.longChatSaving(short, used: nil))
        XCTAssertEqual(SimpleMode.longChatSaving(short, used: 171_000), 112_000, "the reply in progress counts")
        XCTAssertNil(SimpleMode.longChatSaving(try usage(190_000, window: nil), used: nil))
        XCTAssertNil(SimpleMode.longChatSaving(nil, used: 190_000))
    }

    /// #4182: the computer guessed 200k for a model the catalog lists at 1.05M; the ring's window wins.
    func testLongChatUsesTheRingsWindow() throws {
        let full = try usage(170_000, window: 200_000)
        XCTAssertNil(SimpleMode.longChatSaving(full, used: nil, window: 1_050_000))
        XCTAssertEqual(SimpleMode.longChatSaving(try usage(900_000, window: 200_000), used: nil, window: 1_050_000), 112_000)
        XCTAssertEqual(SimpleMode.longChatSaving(full, used: nil, window: nil), 112_000, "without the ring's window the computer's stands")
    }

    func testStepsSummaryText() {
        XCTAssertEqual(StepFold(steps: 1, thought: false, state: .completed).text, "Completed 1 task")
        XCTAssertEqual(StepFold(steps: 4, thought: true, state: .completed).text, "Completed 4 tasks")
        XCTAssertEqual(StepFold(steps: 4, thought: false, state: .completed, wallMs: 12000).text, "Completed 4 tasks · 12s")
        XCTAssertEqual(StepFold(steps: 4, thought: false, state: .settled, wallMs: 12000).text, "Finished 4 steps · 12s")
        XCTAssertEqual(StepFold(steps: 1, thought: false, state: .wasWorking, wallMs: 12000).text, "Was working · 1 step so far")
        XCTAssertEqual(StepFold(steps: 3, thought: false, state: .stopped).text, "Stopped after 3 steps")
        XCTAssertEqual(StepFold(steps: 0, thought: true, state: .settled).text, "Thought it through")
        XCTAssertEqual(StepFold(steps: 0, thought: false, state: .settled, note: "Reading the test first.").text, "Reading the test first.")
        XCTAssertEqual(StepFold(steps: 2, thought: false, state: .working).text, "Working · 2 steps so far")
        XCTAssertEqual(StepFold(steps: 1, thought: false, state: .working, wallMs: 5000).text, "Working · 1 step so far")
        XCTAssertEqual(StepFold(steps: 0, thought: true, state: .working).text, "Working")
        XCTAssertEqual(StepFold(steps: 1, thought: false, state: .waiting, note: "Trying a tool").text, "Needs you")
        XCTAssertEqual(StepFold(steps: 1, thought: false, state: .compacting, note: "Trying a tool").text, "Compacting context")
    }

    func testFoldingPutsOneSummaryPerTurnAndOpensInPlace() {
        func tool(_ id: String) -> TranscriptRow { .block(.tool(id: id, name: "read", label: "Read \(id)", status: .ok, output: nil, input: [:])) }
        let rows: [TranscriptRow] = [
            .block(.user(id: "u1", text: "Fix it", at: nil, images: 0)),
            .block(.assistant(id: "a1", text: "", reasoning: "Thinking", streaming: false, interrupted: false)),
            tool("t1"), tool("t2"),
            .block(.assistant(id: "a2", text: "Done.", reasoning: nil, streaming: false, interrupted: false)),
            .block(.user(id: "u2", text: "Thanks", at: nil, images: 0)),
            .block(.assistant(id: "a3", text: "You're welcome.", reasoning: nil, streaming: false, interrupted: false)),
        ]
        let folded = TranscriptRow.folded(rows, open: [])
        XCTAssertEqual(folded.map(\.id), ["u1", "steps-u1", "a1", "a2", "u2", "a3"])
        if case .summary(_, let status) = folded[1] {
            XCTAssertEqual(status.steps, 2); XCTAssertTrue(status.thought); XCTAssertEqual(status.state, .settled)
        } else { XCTFail("the summary sits where the first step was") }
        if case .row(_, let reasoning) = folded[2] { XCTAssertFalse(reasoning, "folded turns keep reasoning out of sight") }
        let open = TranscriptRow.folded(rows, open: ["u1"])
        XCTAssertEqual(open.map(\.id), ["u1", "steps-u1", "a1", "t1", "t2", "a2", "u2", "a3"])
        if case .row(_, let reasoning) = open[2] { XCTAssertTrue(reasoning) }
        let live = TranscriptRow.folded(Array(rows.prefix(4)), open: [], live: LiveTurn(running: true))
        if case .summary(_, let status) = live[1] { XCTAssertEqual(status.state, .working) } else { XCTFail() }

        // The approach line opens with the steps; a turn with nothing folded keeps it under the prompt.
        let direct = TurnStrategy.from(["tools": "list", "orchestration": "direct"])!
        let strategies = ["u1": direct, "u2": direct]
        XCTAssertEqual(TranscriptRow.folded(rows, open: [], strategies: strategies).map(\.id),
                       ["u1", "steps-u1", "a1", "a2", "u2", "turn-strategy-u2", "a3"])
        XCTAssertEqual(TranscriptRow.folded(rows, open: ["u1"], strategies: strategies).map(\.id),
                       ["u1", "steps-u1", "turn-strategy-u1", "a1", "t1", "t2", "a2", "u2", "turn-strategy-u2", "a3"])
    }

    func testProgressNotesFoldIntoTheTurnLineWhichSaysTheLatest() {
        func note(_ id: String, _ text: String) -> TranscriptRow { .block(.assistant(id: id, text: text, reasoning: nil, streaming: false, interrupted: false)) }
        let rows: [TranscriptRow] = [
            .block(.user(id: "u1", text: "Fix it", at: nil, images: 0)),
            note("n1", "Reading the test first."),
            .block(.tool(id: "t1", name: "read", label: "Read", status: .ok, output: nil, input: [:])),
            note("n2", "**Running** the suite now.\nIt takes a minute."),
        ]
        let voices: [String: Voice] = ["n1": .working, "n2": .working]
        let live = TranscriptRow.folded(rows, open: [], live: LiveTurn(running: true), voices: voices)
        XCTAssertEqual(live.map(\.id), ["u1", "steps-u1"], "no row per note: the one line holds them")
        guard case .summary(_, let liveStatus) = live[1] else { return XCTFail() }
        XCTAssertEqual(liveStatus.text, "Running the suite now.")
        let open = TranscriptRow.folded(rows, open: ["u1"], live: LiveTurn(running: true), voices: voices)
        XCTAssertEqual(open.map(\.id), ["u1", "steps-u1", "n1", "t1", "n2"], "opened, every note shows")
        let done = TranscriptRow.folded(rows, open: [], voices: voices)
        guard case .summary(_, let settledStatus) = done[1] else { return XCTFail() }
        XCTAssertEqual(settledStatus.text, "Finished 1 step")
    }

    func testAWakeUpIsAStepOfItsTurn() {
        let rows: [TranscriptRow] = [
            .block(.user(id: "u1", text: "Watch CI", at: nil, images: 0)),
            .block(.tool(id: "t1", name: "read", label: "Read", status: .ok, output: nil, input: [:])),
            .block(.user(id: "w1", text: "[Agent watch t-9]\nWatch deadline reached at 10:00", at: nil, images: 0)),
            .block(.assistant(id: "a1", text: "CI is green.", reasoning: nil, streaming: false, interrupted: false)),
        ]
        let folded = TranscriptRow.folded(rows, open: [])
        XCTAssertEqual(folded.map(\.id), ["u1", "steps-u1", "a1"])
        if case .summary(_, let status) = folded[1] { XCTAssertEqual(status.steps, 2) } else { XCTFail() }
    }

    func testUnknownIdsAlwaysShow() {
        XCTAssertTrue(SimpleMode.shown("not-a-control", expert: false, ["not-a-control": .hide]))
        XCTAssertEqual(SimpleMode.visibility("not-a-control", [:]), .show)
    }

    func testParseIgnoresBadJsonUnknownIdsBadValuesAndDefaults() {
        XCTAssertEqual(SimpleMode.parse("{not json"), [:])
        XCTAssertEqual(SimpleMode.parse("[\"effort\"]"), [:])
        XCTAssertEqual(SimpleMode.parse(nil), [:])
        XCTAssertEqual(SimpleMode.parse(#"{"effort":"expert","nope":"hide","context":"sometimes","model":"show","terminal":3}"#),
                       ["effort": .expert])
    }

    func testEncodeKeepsOnlyChangesAndRoundTripsThroughPrefs() throws {
        XCTAssertEqual(SimpleMode.encode(["effort": .expert, "model": .show, "nope": .hide]), #"{"effort":"expert"}"#)
        let suite = "simple-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let prefs = Prefs(defaults: defaults)
        XCTAssertFalse(prefs.expertMode, "a new install starts in Simple")
        XCTAssertFalse(prefs.shows("thinking"))
        prefs.simpleChoices["thinking"] = .show
        prefs.simpleChoices["model"] = .hide
        let again = Prefs(defaults: defaults)
        XCTAssertEqual(again.simpleChoices, ["thinking": .show, "model": .hide])
        XCTAssertTrue(again.shows("thinking"))
        XCTAssertFalse(again.shows("model"))
    }

    func testThePillCountsOnlineComputersFromTwo() {
        XCTAssertNil(ComputerMenu.online(0, of: 0))
        XCTAssertNil(ComputerMenu.online(1, of: 1))
        XCTAssertEqual(ComputerMenu.online(2, of: 2), "2 of 2 online")
        XCTAssertEqual(ComputerMenu.online(1, of: 5), "1 of 5 online")
    }

    func testTheEffortSliderShowsADotAtEveryOtherLevel() {
        XCTAssertEqual(EffortSlider.dots(shown: 2, count: 5), [0, 1, 3, 4], "behind the handle too")
        XCTAssertEqual(EffortSlider.dots(shown: 4, count: 5), [0, 1, 2, 3])
        XCTAssertEqual(EffortSlider.dots(shown: 1, count: 2), [0])
        XCTAssertEqual(EffortSlider.dots(shown: nil, count: 3), [0, 1, 2], "computer default has no handle")
    }

    func testAReplyWaitsForTheFirstMessageToLand() {
        XCTAssertFalse(ChatStart.showsChat(starting: true, landed: false, arrived: true), "a fast reply waits for the bubble")
        XCTAssertFalse(ChatStart.showsChat(starting: true, landed: true, arrived: false))
        XCTAssertTrue(ChatStart.showsChat(starting: true, landed: true, arrived: true))
        XCTAssertTrue(ChatStart.showsChat(starting: false, landed: false, arrived: false), "any other chat shows at once")
    }

    func testTheNewestLineRestsPastTheMiddleAndACardLeavesItThere() {
        let chat = CGRect(x: 0, y: 0, width: 400, height: 800)
        XCTAssertEqual(ReadingLine.tail(floor: 700, chat: chat), 220, accuracy: 0.01, "the line is at 480")
        XCTAssertEqual(520 - ReadingLine.tail(floor: 520, chat: chat), 480, accuracy: 0.01, "a card that fits moves nothing")
        XCTAssertEqual(ReadingLine.tail(floor: 300, chat: chat), ReadingLine.least, "the keyboard: just over the box")
        XCTAssertEqual(ReadingLine.tail(floor: 700, chat: .zero), ReadingLine.least, "not measured yet")
    }

    func testTheEffortSliderSnapsToTheNearestLevel() {
        // Four levels on a 200 pt bar: a column of 50 pt each, the stop in its middle.
        XCTAssertEqual(EffortSlider.x(0, count: 4, width: 200), 2, "the first stop is half the handle in")
        XCTAssertEqual(EffortSlider.x(3, count: 4, width: 200), 198)
        XCTAssertEqual(EffortSlider.x(0, count: 1, width: 200), 2)
        XCTAssertEqual(EffortSlider.index(at: 0, count: 4, width: 200), 0)
        XCTAssertEqual(EffortSlider.index(at: 74, count: 4, width: 200), 1)
        XCTAssertEqual(EffortSlider.index(at: 199, count: 4, width: 200), 3)
        XCTAssertEqual(EffortSlider.index(at: -40, count: 4, width: 200), 0, "a drag past the ends stays on the bar")
        XCTAssertEqual(EffortSlider.index(at: 400, count: 4, width: 200), 3)
        XCTAssertEqual(EffortSlider.index(at: 10, count: 4, width: 0), 0)
    }

    func testThePillSettlesAtAnEdgeAcrossOrBackUnderTheBar() {
        // A 400 pt wide screen; the pill's centre travels from y 30 to 630.
        func drop(_ x: CGFloat, _ y: CGFloat) -> PillPlacement { .drop(center: CGPoint(x: x, y: y), width: 400, minY: 30, maxY: 630) }
        XCTAssertEqual(drop(40, 330), PillPlacement(dock: .leading, y: 0.5))
        XCTAssertEqual(drop(380, 30), PillPlacement(dock: .trailing, y: 0))
        XCTAssertEqual(drop(200, 90), .standard, "within 72 pt of its place under the bar it snaps back")
        XCTAssertEqual(drop(200, 330), PillPlacement(dock: .across, y: 0.5))
        XCTAssertEqual(drop(200, 900), PillPlacement(dock: .across, y: 1), "below the space it stops at the bottom")
        XCTAssertEqual(drop(-50, -50), PillPlacement(dock: .leading, y: 0))
    }

    func testThePillPlacementRoundTripsAndIgnoresBadValues() {
        let p = PillPlacement(dock: .trailing, y: 0.25)
        XCTAssertEqual(PillPlacement.parse(p.encoded), p)
        XCTAssertEqual(PillPlacement.parse(nil), .standard)
        XCTAssertEqual(PillPlacement.parse("sideways:0.5"), .standard)
        XCTAssertEqual(PillPlacement.parse("leading:nan"), .standard)
        XCTAssertEqual(PillPlacement.parse("leading:7"), PillPlacement(dock: .leading, y: 1))
        XCTAssertTrue(PillPlacement.standard.isStandard)
        XCTAssertFalse(PillPlacement(dock: .across, y: 0.4).isStandard)
    }

    func testThePillTucksOnlyWhenSwipedIntoItsEdge() {
        let none = CGSize.zero
        let right = PillPlacement(dock: .trailing, y: 0.4)
        XCTAssertTrue(right.swipesIn(CGSize(width: 40, height: 6), predicted: none))
        XCTAssertTrue(right.swipesIn(CGSize(width: 10, height: 0), predicted: CGSize(width: 140, height: 0)), "a flick is enough")
        XCTAssertFalse(right.swipesIn(CGSize(width: -40, height: 0), predicted: none), "away from the edge")
        XCTAssertFalse(right.swipesIn(CGSize(width: 30, height: 60), predicted: none), "mostly down is not into the side")
        XCTAssertTrue(PillPlacement(dock: .leading, y: 1).swipesIn(CGSize(width: -40, height: 0), predicted: none))
        XCTAssertTrue(PillPlacement.standard.swipesIn(CGSize(width: 0, height: -40), predicted: none))
        XCTAssertFalse(PillPlacement.standard.swipesIn(CGSize(width: 40, height: 0), predicted: none))
        XCTAssertFalse(PillPlacement(dock: .across, y: 0.5).swipesIn(CGSize(width: 0, height: -40), predicted: none),
                       "across the middle there is no edge to tuck into")

        var tucked = right
        tucked.tucked = true
        XCTAssertEqual(PillPlacement.parse(tucked.encoded), tucked)
        XCTAssertEqual(PillPlacement.parse("across:0.5:tucked"), PillPlacement(dock: .across, y: 0.5), "only at an edge")
        XCTAssertEqual(PillPlacement.parse("trailing:0.5:folded"), .standard)
        var top = PillPlacement.standard
        top.tucked = true
        XCTAssertFalse(top.isStandard, "tucked under the bar, content takes the room back")
    }

    func testThePillScrollsAwayOnTheWayOnAndBackOnTheWayBack() {
        XCTAssertEqual(PillScrollHide.next(hidden: true, from: 40, to: 2, scrolling: false), false, "at the top it always shows")
        XCTAssertEqual(PillScrollHide.next(hidden: false, from: 100, to: 140, scrolling: true), true)
        XCTAssertEqual(PillScrollHide.next(hidden: true, from: 140, to: 100, scrolling: true), false)
        XCTAssertNil(PillScrollHide.next(hidden: false, from: 100, to: 140, scrolling: false), "streamed output moving the view leaves it")
        XCTAssertNil(PillScrollHide.next(hidden: false, from: 100, to: 103, scrolling: true), "a few points is not a scroll")
    }

    func testIdsMatchThePhoneItemsOfTheDesktopList() {
        XCTAssertEqual(SimpleMode.items.map(\.id),
                       ["changes", "hardware", "ph-subtitle", "model", "effort", "asks", "context", "run-settings", "thinking", "pr-status", "ph-git", "ph-monitors"])
    }
}
