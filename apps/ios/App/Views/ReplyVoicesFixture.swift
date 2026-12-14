#if DEBUG
import NekkoProtocol
import SwiftUI

/// UI-test fixture (`-uiTestReplyVoices`, Debug builds only): a working turn and
/// a plain one, drawn by the chat's real `BlockView` with the chat's own
/// padding, as evidence for spec/chat/thinking-and-replies.md.
struct ReplyVoicesFixture: View {
    @Environment(\.palette) private var palette

    private static let blocks: [Block] = [
        .user(id: "prompt", text: "The login test is flaky on CI. Fix it.", at: nil, images: 0),
        say("note", "I'll read the test and the page it waits on first."),
        tool("read1", "read_file", "tests/login.spec.ts", key: "path"),
        tool("read2", "grep", "waitForTimeout", key: "pattern"),
        say("ask", "The signup test has the same fixed timer.\n\nShould I fix it there too, or keep this change to login?"),
        tool("test1", "bash", "npm test -- login", key: "command"),
        say("reply", "**Changes**\n- The login test waits for the sign-in request instead of a fixed 500 ms timer.\n\n"
            + "**Verified**\n- `npm test -- login` passed 5 runs in a row.\n\n"
            + "**Decision**: kept the 10 s overall timeout.\n\n"
            + "**Run this**\n```bash\nnpm test -- login\n```\n\nWant me to open the PR?"),
        .user(id: "prompt2", text: "What did the old timer do?", at: nil, images: 0),
        say("plain", "It waited half a second and hoped the page had loaded. On a slow runner it often had not."),
    ]

    private static func say(_ id: String, _ text: String) -> Block {
        .assistant(id: id, text: text, reasoning: nil, streaming: false, interrupted: false)
    }

    private func tool(_ id: String, _ name: String, _ value: String, key: String) -> Block { Self.tool(id, name, value, key: key) }

    private static func tool(_ id: String, _ name: String, _ value: String, key: String) -> Block {
        .tool(id: id, name: name, label: value, status: .ok, output: "ok", input: [key: .string(value)])
    }

    /// `-uiTestRunning`: the first turn still going, its latest progress note last.
    private var running: Bool { ProcessInfo.processInfo.arguments.contains("-uiTestRunning") }
    /// Working steps as the chat reads them; the fixture's chat is a conversation (no repository).
    private var folded: Bool { WorkingSteps.parse(UserDefaults.standard.string(forKey: "workingSteps")).folded(coding: false) }
    @State private var open: Set<String> = []

    /// `-uiTestStreaming`: a web research reply still being written, growing a few characters at a time (#4676).
    private var streamingDemo: Bool { ProcessInfo.processInfo.arguments.contains("-uiTestStreaming") }
    private static let researchPrompt = "Who rents H200s by the hour right now, and roughly what does it cost?"
    private static let researchReply = "A few providers list on-demand H200 capacity today. NEAR AI Cloud offers H200 nodes billed per hour with no minimum term, and aggregators like LLM24 compare spot prices across several hosts, which currently land in a band of roughly $3 to $4.50 per GPU hour. AM Compute sells reserved H200 blocks if you need a fixed monthly rate. For short experiments, on-demand is the better fit."
    @State private var streamed = 40
    private static let researchLinks = #"Links: [{"title":"NEAR AI Cloud pricing","url":"https://cloud.near.ai/pricing"},{"title":"H200 prices compared","url":"https://www.llm24.net/h200"},{"title":"H200 rental","url":"https://www.getdeploying.com/h200"},{"title":"GPU prices","url":"https://www.runpod.io/pricing"}]"#

    private var blocks: [Block] {
        if ProcessInfo.processInfo.arguments.contains("-uiTestCompaction") {
            let marker = ChatMessage.from(.object([
                "id": .string("cut"), "role": .string("assistant"), "content": .string("Both themes passed the contrast check."),
                "compaction": .object(["summarized": .int(148), "completedAt": .int(1797257220000),
                                       "tokensBefore": .int(96840), "tokensAfter": .int(13270), "estimated": .bool(true)])
            ]))
            return [.user(id: "ask", text: "Check both themes.", at: nil, images: 0)]
                + Transcript.fromMessages([marker].compactMap { $0 })
        }
        if streamingDemo {
            let writing = streamed < Self.researchReply.count
            return [
                .user(id: "research", text: Self.researchPrompt, at: nil, images: 0),
                .tool(id: "search", name: "web_search", label: "H200 hourly rental price", status: .ok, output: Self.researchLinks,
                      input: ["query": .string("H200 hourly rental price")]),
                Self.tool("fetch", "fetch_url", "https://www.amcompute.com/h200", key: "url"),
                .assistant(id: "live-research", text: String(Self.researchReply.prefix(streamed)), reasoning: nil, streaming: writing, interrupted: false),
            ]
        }
        if running {
            return Array(Self.blocks.prefix(4)) + [Self.blocks[5], Self.say("note2", "Running the login test five times to be sure it holds.")]
        }
        if ProcessInfo.processInfo.arguments.contains("-uiTestQuietContext") {
            return [.user(id: "context", text: "Summary of the earlier conversation, compacted to save context:\n\n## Task and workspace\nThe long workspace context stays available on demand.\n\n---\n\nPlease keep the new prompt visible.", at: nil, images: 0)] + Self.blocks
        }
        return Self.blocks
    }

    var body: some View {
        let voices = Dictionary(uniqueKeysWithValues: zip(blocks.map(\.id), ReplyTopics.voices(blocks, running: running)))
        let rows = TranscriptRow.of(blocks)
        let sources = ReplySources.byReply(blocks)
        let items = folded ? TranscriptRow.folded(rows, open: open, running: running, voices: voices.compactMapValues { $0 })
            : TranscriptRow.detailed(rows, footers: [:])
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(items) { item in
                    switch item {
                    case .summary(let turn, let steps, let thought, let running, let note):
                        StepsSummaryRow(text: StepFold.summary(steps: steps, thought: thought, running: running, note: note),
                                        open: open.contains(turn), running: running) {
                            if open.contains(turn) { open.remove(turn) } else { open.insert(turn) }
                        }
                    case .row(let row, let reasoning):
                        switch row {
                        case .block(let block): BlockView(block: block, voice: voices[block.id] ?? nil, sources: sources[block.id] ?? [], reasoning: reasoning)
                        case .agents(let blocks): ForEach(blocks) { BlockView(block: $0) }
                        case .purpose(let purpose, let items, let calls):
                            PurposeGroupRow(purpose: purpose, blocks: items, calls: calls) { BlockView(block: $0) }
                        }
                    case .details, .strategy: EmptyView()
                    }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        }
        // `-scrollEnd` photographs the bottom of the transcript.
        .defaultScrollAnchor(ProcessInfo.processInfo.arguments.contains("-scrollEnd") ? .bottom : .top)
        .background(palette.paper)
        .task {
            guard streamingDemo else { return }
            while streamed < Self.researchReply.count {
                try? await Task.sleep(for: .milliseconds(45))
                streamed += 3
            }
        }
    }
}
#endif
