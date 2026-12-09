/// How much of a reply's working steps a chat shows (spec chat/smart-working-steps),
/// the desktop's `packages/shared/src/working-steps.ts`. Smart, the default, decides
/// per chat: work on a project (a git repository, files the agent changed, a pull
/// request) shows its steps; a conversation folds them behind the one status line.
public enum WorkingSteps: String, CaseIterable, Sendable {
    case smart, show, fold

    /// An unset or unknown value is Smart.
    public static func parse(_ raw: String?) -> WorkingSteps { raw.flatMap(WorkingSteps.init(rawValue:)) ?? .smart }

    /// Whether a chat is work on a project rather than a conversation.
    public static func isProject(repo: Bool, changedFiles: Int, prs: Int) -> Bool {
        repo || changedFiles > 0 || prs > 0
    }

    /// Whether a chat's steps start folded.
    public func folded(project: Bool) -> Bool { self == .fold || (self == .smart && !project) }
}
