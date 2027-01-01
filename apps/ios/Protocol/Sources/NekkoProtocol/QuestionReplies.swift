import Foundation

/// Display-only replies, projected after saved/live reconciliation so they never
/// become prompt anchors, duplicate model messages, or change a running turn.
public enum QuestionReplies {
    public static func body(name: String, output: String?) -> String? {
        let prefix = "The user answered:\n\n"
        let suffix = "\n\nWork to these answers. Do not ask again about anything settled here."
        guard name == "ask_user", let output, output.hasPrefix(prefix), output.hasSuffix(suffix) else { return nil }
        let body = String(output.dropFirst(prefix.count).dropLast(suffix.count))
        return body.hasPrefix("Q: ") && body.contains("\nA: ") ? body : nil
    }

    /// Results that mean nobody answered (`ASK_CANCELLED`, `ASK_UNATTENDED`, Claude Code's own), and what the bubble says.
    static let unanswered = [
        "The user did not answer. Do not ask again: pick the most reasonable option, say which one you picked and why, and carry on.": "(skipped / not answered)",
        "Nobody answered within the unattended time limit. Do not ask again: choose the most reasonable, least destructive option yourself, state the assumption plainly in your reply, and carry on.": "(not answered: unattended time limit)",
        "The user did not answer the questions.": "(skipped / not answered)",
    ]

    /// The bubble for a question call's result: each question with its answer. Covers Nekko's
    /// `ask_user` and Claude Code's `AskUserQuestion`, whose result reads `"question"="answer", ...`
    /// (two wordings so far), so the questions come from the call's input to find each answer.
    public static func reply(name: String, output: String?, input: [String: JSONValue]) -> String? {
        if let b = body(name: name, output: output) { return b }
        guard name == "ask_user" || name == "AskUserQuestion", let output else { return nil }
        let questions = (input["questions"]?.array ?? []).compactMap { $0.str("question") }
        guard !questions.isEmpty else { return nil }
        var answers: [String] = []
        if let state = unanswered[output] {
            answers = questions.map { _ in state }
        } else if name == "AskUserQuestion" {
            for (i, q) in questions.enumerated() {
                guard let open = output.range(of: "\"\(q)\"=\"") else { return nil }
                let rest = output[open.upperBound...]
                // The answer runs to the next question, or to the last quote (the closing sentence has none).
                let end = i + 1 < questions.count ? rest.range(of: "\", \"\(questions[i + 1])\"=\"")?.lowerBound : rest.lastIndex(of: "\"")
                guard let end else { return nil }
                let a = rest[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
                answers.append(a.isEmpty ? "(not answered)" : a)
            }
        } else {
            return nil
        }
        return zip(questions, answers).map { "Q: \($0)\nA: \($1)" }.joined(separator: "\n\n")
    }

    public static func project(_ blocks: [Block]) -> [Block] {
        var out: [Block] = []
        var seen = Set<String>()
        for block in blocks {
            out.append(block)
            if case .tool(let id, let name, _, .ok, let output, let input) = block,
               seen.insert(id).inserted, let text = reply(name: name, output: output, input: input) {
                out.append(.user(id: "ask-answer:\(id)", text: text, at: nil, images: 0))
            }
        }
        return out
    }
}
