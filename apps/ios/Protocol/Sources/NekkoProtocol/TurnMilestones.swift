import Foundation

/// One thing a larger turn got done, said in a line of its own under the turn's status (#5606).
public struct TurnMilestone: Equatable, Sendable, Identifiable {
    public enum State: Sendable, Equatable { case done, running, failed }
    public let id: String
    public let text: String
    public let detail: String
    public let state: State

    public init(id: String, text: String, detail: String, state: State) {
        self.id = id
        self.text = text
        self.detail = detail
        self.state = state
    }
}

/// Which turns say more than one line while folded, and what they say. A question or a small
/// task stays one line; a larger one lists what changed: files edited, checks run, commits and
/// pull requests, delegated work, research. Reading the code and planning are never milestones.
public enum TurnMilestones {
    /// A run of calls with one purpose, in the turn's order.
    public struct Work: Sendable {
        public let id: String
        public let purpose: ToolPurpose
        public let calls: [PurposeCall]
        public let running: Bool

        public init(id: String, purpose: ToolPurpose, calls: [PurposeCall], running: Bool) {
            self.id = id
            self.purpose = purpose
            self.calls = calls
            self.running = running
        }
    }

    /// A turn with this many calls is larger, whatever they were.
    public static let largeSteps = 6
    /// At most this many lines; the newest stay.
    public static let limit = 5

    public static func of(_ work: [Work]) -> [TurnMilestone] {
        // Neighbours once the reading between them is left out: "Edited 3 files", not three edits.
        var merged: [Work] = []
        for w in work where counts(w) {
            if let last = merged.last, last.purpose == w.purpose, w.purpose != .run {
                merged[merged.count - 1] = Work(id: last.id, purpose: w.purpose, calls: last.calls + w.calls, running: w.running)
            } else {
                merged.append(w)
            }
        }
        let steps = work.reduce(0) { $0 + $1.calls.count }
        let changed = merged.contains { [.edit, .git, .delegate].contains($0.purpose) }
        guard steps >= largeSteps || (changed && merged.count > 1) else { return [] }
        return merged.suffix(limit).map { w in
            let h = Purpose.headline(w.purpose, w.calls, running: w.running)
            let failed = h.failed > 0 && !w.running
            return TurnMilestone(id: "milestone-" + w.id, text: h.headline,
                                 detail: failed ? "\(h.failed) failed" : w.purpose == .edit ? h.detail : "",
                                 state: w.running ? .running : failed ? .failed : .done)
        }
    }

    private static func counts(_ w: Work) -> Bool {
        switch w.purpose {
        case .edit, .check, .delegate, .web: return true
        case .git: return Purpose.gitActionList(w.calls).contains { !Purpose.minorGit.contains($0) }
        // A command counts when it says what it was for; "Ran 3 commands" tells nobody anything.
        case .run: return w.calls.contains { !Purpose.goal(name: $0.name, input: $0.input).isEmpty }
        case .guidance, .explore, .plan, .other: return false
        }
    }
}
