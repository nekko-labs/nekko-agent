import XCTest
@testable import NekkoProtocol

/// The plan sheet's logic, the same cases as the desktop's
/// `claudeAgentPlan.test.ts` and `planStepLinks.test.ts`.
final class PlanTests: XCTestCase {
    private func msg(_ id: String, _ role: String, _ content: String = "", at: Int64, calls: [ToolCall] = [],
                     result: ToolResult? = nil, interrupted: Bool = false) -> ChatMessage {
        ChatMessage(id: id, role: role, content: content, reasoning: nil, createdAt: at, imageCount: 0, skill: nil,
                    toolCalls: calls, toolResult: result, interrupted: interrupted)
    }

    private func bash(_ id: String, _ command: String) -> ToolCall { ToolCall(id: id, name: "Bash", input: ["command": .string(command)]) }

    private func result(_ id: String, _ output: String, error: Bool = false) -> ToolResult {
        ToolResult(toolCallId: id, output: output, isError: error, outputChars: nil, omittedImages: 0)
    }

    private func plan(_ steps: [(String, String)]) -> JSONValue {
        .object(["steps": .array(steps.map { .object(["title": .string($0.0), "status": .string($0.1)]) })])
    }

    func testParsesTheChatsPlan() throws {
        let raw = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
        {"id":"s1","title":"Chat","messages":[],"agentPlan":[
          {"id":"step_1","title":"Read the parser","status":"done","kind":"explore","createdAt":1,"updatedAt":2},
          {"id":"step_2","title":"Wire the CSV parser","status":"active","kind":"build","pass":2,"note":"Second try",
           "verification":{"status":"passed","device":"macOS","detail":"All 40 tests","evidenceUrl":"https://ci.example/1"},"createdAt":1,"updatedAt":3},
          {"id":"step_3","title":"Ship","status":"weird"}
        ]}
        """#.utf8))
        let s = try XCTUnwrap(Session.from(raw))
        XCTAssertEqual(s.agentPlan.map(\.id), ["step_1", "step_2", "step_3"])
        let two = s.agentPlan[1]
        XCTAssertEqual(two.kind, .build)
        XCTAssertEqual(two.pass, 2)
        XCTAssertEqual(two.verification?.label, "Verified on macOS")
        XCTAssertEqual(two.detail, "All 40 tests")
        XCTAssertEqual(two.verification?.safeEvidence?.absoluteString, "https://ci.example/1")
        XCTAssertEqual(s.agentPlan[2].status, .pending)
        XCTAssertEqual(AgentPlan.current(s.agentPlan)?.id, "step_2")
        XCTAssertEqual(AgentPlan.finished(s.agentPlan), 1)
        XCTAssertEqual(AgentPlan.sheet(s, claudeCode: false)?.count, 3)
    }

    func testUnsafeEvidenceIsNotALink() {
        let v = PlanStep.Verification(status: .passed, evidenceUrl: "file:///etc/passwd")
        XCTAssertNil(v.safeEvidence)
        XCTAssertEqual(PlanStep.Verification(status: .failed).label, "Check failed")
    }

    func testNoPlanOutsideClaudeCodeOrWithoutPlanCalls() {
        let s = Session(id: "s", title: "", providerId: "p", modelId: nil, workspaceId: nil, mode: nil,
                        messages: [msg("u", "user", "hi", at: 1), msg("a", "assistant", "", at: 2, calls: [bash("c1", "ls")])],
                        omittedMessages: 0, queue: [], updatedAt: 0)
        XCTAssertNil(AgentPlan.sheet(s, claudeCode: false))
        // A Claude Agent chat whose Claude Code wrote no plan shows none: no placeholder from its tool calls.
        XCTAssertNil(AgentPlan.sheet(s, claudeCode: true))
    }

    func testClaudeAgentChatShowsClaudeCodesOwnPlan() throws {
        let todo = ToolCall(id: "t1", name: "TodoWrite", input: ["todos": .array([
            .object(["content": .string("Port it"), "status": .string("in_progress")]),
            .object(["content": .string("Test it"), "status": .string("pending")]),
        ])])
        let s = Session(id: "s", title: "", providerId: "p", modelId: nil, workspaceId: nil, mode: nil,
                        messages: [msg("u", "user", "go", at: 1), msg("a", "assistant", "", at: 2, calls: [todo]),
                                   msg("r", "tool", at: 3, result: result("t1", "ok"))],
                        omittedMessages: 0, queue: [], updatedAt: 0)
        XCTAssertEqual(AgentPlan.sheet(s, claudeCode: true)?.map(\.title), ["Port it", "Test it"])
    }

    func testClaudeCodesOwnPlanFromTasks() throws {
        let create = ToolCall(id: "t1", name: "TaskCreate", input: ["subject": .string("Port the sheet"), "description": .string("To Swift\nmore")])
        let create2 = ToolCall(id: "t2", name: "TaskCreate", input: ["subject": .string("Test it")])
        let update = ToolCall(id: "t3", name: "TaskUpdate", input: ["taskId": .string("1"), "status": .string("in_progress")])
        let failed = ToolCall(id: "t4", name: "TaskUpdate", input: ["taskId": .string("2"), "status": .string("completed")])
        let messages = [
            msg("a", "assistant", at: 1, calls: [create, create2]),
            msg("r1", "tool", at: 2, result: result("t1", "Task #1 created successfully")),
            msg("r2", "tool", at: 3, result: result("t2", "Task #2 created successfully")),
            msg("b", "assistant", at: 4, calls: [update, failed]),
            msg("r3", "tool", at: 5, result: result("t3", "ok")),
            msg("r4", "tool", at: 6, result: result("t4", "nope", error: true)),
        ]
        let plan = try XCTUnwrap(AgentPlan.claudeCodeOwnPlan(messages))
        XCTAssertEqual(plan.map(\.id), ["task_1", "task_2"])
        XCTAssertEqual(plan.map(\.status), [.active, .pending])
        XCTAssertEqual(plan[0].note, "To Swift")
    }

    func testClaudeCodesOwnPlanFromTodos() throws {
        let todo = ToolCall(id: "w", name: "TodoWrite", input: ["todos": .array([
            .object(["content": .string("Read"), "status": .string("completed")]),
            .object(["content": .string("Write"), "status": .string("in_progress")]),
        ])])
        let plan = try XCTUnwrap(AgentPlan.claudeCodeOwnPlan([msg("a", "assistant", at: 1, calls: [todo]), msg("r", "tool", at: 2, result: result("w", "ok"))]))
        XCTAssertEqual(plan.map(\.title), ["Read", "Write"])
        XCTAssertEqual(plan.map(\.status), [.done, .active])
    }

    func testProjectLinks() {
        let links = AgentPlan.projectLinks("See https://linear.app/nekko/issue/nek-412/title, and https://github.com/nekko-labs/nekko-agent/issues/12. Also https://example.com/x")
        XCTAssertEqual(links.map(\.label), ["NEK-412", "nekko-labs/nekko-agent#12"])
        XCTAssertEqual(links[1].url, "https://github.com/nekko-labs/nekko-agent/issues/12")
    }

    func testChipsLandOnTheStepActiveAtTheTime() {
        let live = [
            PlanStep(id: "s1", title: "Explore", status: .done),
            PlanStep(id: "s2", title: "Build it", status: .done),
            PlanStep(id: "s3", title: "Ship it", status: .active),
        ]
        let pr = "https://github.com/o/r/pull/7"
        let messages = [
            msg("u", "user", "Do https://linear.app/x/issue/NEK-1", at: 1),
            msg("a1", "assistant", at: 2, calls: [ToolCall(id: "p1", name: "update_plan", input: plan([("Explore", "active"), ("Build it", "pending"), ("Ship it", "pending")]).object!)]),
            msg("a2", "assistant", at: 3, calls: [ToolCall(id: "p2", name: "update_plan", input: plan([("Explore", "done"), ("Build it", "active")]).object!)]),
            msg("a3", "assistant", at: 5, calls: [ToolCall(id: "p3", name: "update_plan", input: plan([("Build it", "done"), ("Ship it", "active")]).object!)]),
            msg("a4", "assistant", at: 6, calls: [bash("g", "gh pr create")]),
            msg("r", "tool", at: 7, result: result("g", pr + "\nhttps://github.com/o/r/pull/99")),
        ]
        let child = SessionSummary(id: "kid", title: "Sub", updatedAt: 9, modelId: nil, lastReplyText: nil, firstUserText: nil,
                                   archived: false, parentSessionId: "s", taskId: nil, trainingRunId: nil, providerId: nil,
                                   workspaceId: nil, archivedAt: nil, order: nil, pinned: false, activeWatchCount: 0, createdAt: 4)
        let links = AgentPlan.links(messages, plan: live, prs: [pr], children: [child])
        XCTAssertEqual(links["s1"]?.projects.map(\.label), ["NEK-1"])
        XCTAssertEqual(links["s2"]?.subagents, ["kid"])
        // Only the chat's own PRs count.
        XCTAssertEqual(links["s3"]?.prs, [pr])
    }

    func testTheLastFinishedStepWithResultsStartsOpen() {
        let evidence = PlanStep.Verification(status: .passed, evidenceUrl: "https://ci.example/2")
        let plan = [
            PlanStep(id: "s1", title: "Explore", status: .done),
            PlanStep(id: "s2", title: "Build", status: .done),
            PlanStep(id: "s3", title: "Verify", status: .done, verification: evidence),
            PlanStep(id: "s4", title: "Ship", status: .done),
            PlanStep(id: "s5", title: "Next", status: .active),
        ]
        let pr = PlanStepLinks(prs: ["https://github.com/o/r/pull/7"])
        // A task link says what the work is for; it is not a result.
        let task = PlanStepLinks(projects: [ProjectLink(url: "https://linear.app/x/issue/NEK-1", label: "NEK-1")])
        XCTAssertEqual(AgentPlan.openByDefault(plan, links: ["s1": task, "s2": pr]), "s3")
        XCTAssertEqual(AgentPlan.openByDefault(plan, links: ["s4": pr, "s2": pr]), "s4")
        // The step being worked is open anyway; only finished steps count.
        XCTAssertEqual(AgentPlan.openByDefault(plan, links: ["s5": pr]), "s3")
        XCTAssertNil(AgentPlan.openByDefault(Array(plan.prefix(2)), links: ["s1": task]))
    }

    private func ending(interrupted: Bool = false) -> TurnDetails? {
        TurnDetails(message: ChatMessage.from(["id": "a", "role": "assistant", "content": "Done.", "interrupted": .bool(interrupted),
            "turnStats": ["providerId": "p", "modelId": "m", "inputTokens": 1, "outputTokens": 1, "wallMs": 1000, "calls": 1, "stop": "complete"]])!)
    }

    func testTheLineSaysWhatTheChatIsDoing() {
        XCTAssertEqual(AgentPlan.moment(running: true, held: false, ended: nil), .working)
        XCTAssertEqual(AgentPlan.moment(running: true, held: true, ended: nil), .held)
        XCTAssertEqual(AgentPlan.moment(running: true, held: false, ended: ending()), .working, "a turn that runs is never done")
        XCTAssertEqual(AgentPlan.moment(running: false, held: false, ended: ending()), .done)
        XCTAssertEqual(AgentPlan.moment(running: false, held: false, ended: ending(interrupted: true)), .idle, "stopped is not done")
        XCTAssertEqual(AgentPlan.moment(running: false, held: false, ended: nil), .idle)
    }

    func testOnlyAStepMarkedActiveIsNamedAndOnlyWhileATurnRuns() {
        let plan = [PlanStep(id: "1", title: "Read", status: .done), PlanStep(id: "2", title: "Check", status: .active), PlanStep(id: "3", title: "Ship", status: .pending)]
        XCTAssertEqual(AgentPlan.named(plan, .working)?.id, "2")
        XCTAssertEqual(AgentPlan.named(plan, .held)?.id, "2")
        XCTAssertNil(AgentPlan.named(plan, .done))
        XCTAssertNil(AgentPlan.named(plan, .idle))
        XCTAssertNil(AgentPlan.named([plan[0], plan[2]], .working), "a pending step is not guessed at")
    }

    func testTheEndingBelongsToTheLastBlock() {
        let reply = Block.assistant(id: "a", text: "Done.", reasoning: nil, streaming: false, interrupted: false)
        let footers = ["a": ending()!]
        XCTAssertEqual(AgentPlan.ending([reply], footers)?.id, "a")
        XCTAssertNil(AgentPlan.ending([reply, .user(id: "u2", text: "And now?", at: nil, images: 0)], footers), "a new prompt takes Done away")
        XCTAssertNil(AgentPlan.ending([], footers))
    }

    func testPausedAfterAnInterruptedReply() {
        let messages = [msg("u", "user", "go", at: 1), msg("a", "assistant", "", at: 2, interrupted: true)]
        XCTAssertTrue(AgentPlan.paused(messages, running: false))
        XCTAssertFalse(AgentPlan.paused(messages, running: true))
    }
}
