import Foundation

// Repositories in a chat's environment (#2415), as the desktop has had them since #2404:
// the connected GitHub / GitLab account's repositories (`repos:list`), cloning one onto the
// computer (`repos:clone`), and the folder actions an `ask_user` option can carry. The
// phone never touches its own file system: every folder is one on the computer.

/// Something the app does when the person answers with an option (`AskAction` in shared/ask.ts).
public enum AskAction: Equatable, Sendable, Hashable {
    /// The desktop opens a folder picker. A phone cannot browse the computer's disk, so it offers
    /// the folders saved there, or a typed path (`ChatEnvironment.pickable`).
    case pickFolder
    case addFolder(path: String)
    case connectRepo

    /// An option's action as the model wrote it, or nil when unusable (`normalizeAskAction`).
    public static func from(_ v: JSONValue?) -> AskAction? {
        guard let v, case .object = v else { return nil }
        switch v.str("kind")?.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "pickFolder": return .pickFolder
        case "connectRepo": return .connectRepo
        case "addFolder":
            let path = v.str("path")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return !path.isEmpty && path.count <= 4096 ? .addFolder(path: path) : nil
        default: return nil
        }
    }

}

public enum RepoProvider: String, Equatable, Sendable {
    case github, gitlab

    public var name: String { self == .github ? "GitHub" : "GitLab" }
}

/// The repository a saved folder was cloned from (`WorkspaceRepo` in shared/workspace.ts).
public struct WorkspaceRepo: Equatable, Sendable {
    public let provider: RepoProvider
    /// `owner/name` (GitLab: `group/sub/name`).
    public let fullName: String

    public init(provider: RepoProvider, fullName: String) {
        self.provider = provider
        self.fullName = fullName
    }

    /// Nil for a plain folder, and for a provider this app doesn't know yet.
    static func from(_ v: JSONValue?) -> WorkspaceRepo? {
        guard let provider = v?.str("provider").flatMap(RepoProvider.init(rawValue:)), let name = v?.str("fullName"), !name.isEmpty else { return nil }
        return WorkspaceRepo(provider: provider, fullName: name)
    }

    public var json: JSONValue { ["provider": .string(provider.rawValue), "fullName": .string(fullName)] }
}

/// A repository the connected account can reach (`RemoteRepo` in shared/workspace.ts).
public struct RemoteRepo: Equatable, Sendable, Identifiable, Hashable {
    public let provider: RepoProvider
    public let id: String
    public let fullName: String
    public let cloneUrl: String
    public let webUrl: String
    public let defaultBranch: String
    public let isPrivate: Bool
    public let description: String
    public let updatedAt: String

    public init(provider: RepoProvider, id: String, fullName: String, cloneUrl: String, webUrl: String = "",
                defaultBranch: String = "", isPrivate: Bool = false, description: String = "", updatedAt: String = "") {
        self.provider = provider
        self.id = id
        self.fullName = fullName
        self.cloneUrl = cloneUrl
        self.webUrl = webUrl
        self.defaultBranch = defaultBranch
        self.isPrivate = isPrivate
        self.description = description
        self.updatedAt = updatedAt
    }

    public static func from(_ v: JSONValue?) -> RemoteRepo? {
        guard let v, let kind = v.str("provider").flatMap(RepoProvider.init(rawValue:)),
              let fullName = v.str("fullName"), !fullName.isEmpty, let url = v.str("cloneUrl"), !url.isEmpty else { return nil }
        return RemoteRepo(provider: kind, id: v.str("id") ?? fullName, fullName: fullName, cloneUrl: url,
                          webUrl: v.str("webUrl") ?? "", defaultBranch: v.str("defaultBranch") ?? "",
                          isPrivate: v.flag("private"), description: v.str("description") ?? "", updatedAt: v.str("updatedAt") ?? "")
    }

    /// `repos:clone`'s first argument. The computer's gate refuses any other key, and pins
    /// the address to the connected provider itself; the desktop sends these four.
    public var cloneArgument: JSONValue {
        .object(["provider": .string(provider.rawValue), "fullName": .string(fullName),
                 "cloneUrl": .string(cloneUrl), "webUrl": .string(webUrl)])
    }
}

/// `repos:list`'s reply: the repositories, and each connected provider with its error if listing failed.
public struct RepoList: Equatable, Sendable {
    public struct Provider: Equatable, Sendable {
        public let kind: RepoProvider
        public let error: String?
        public init(kind: RepoProvider, error: String? = nil) { self.kind = kind; self.error = error }
    }

    public var repos: [RemoteRepo]
    public var providers: [Provider]

    public init(repos: [RemoteRepo] = [], providers: [Provider] = []) { self.repos = repos; self.providers = providers }

    public static func from(_ v: JSONValue?) -> RepoList {
        RepoList(repos: (v?["repos"]?.array ?? []).compactMap(RemoteRepo.from),
                 providers: (v?["providers"]?.array ?? []).compactMap { p in
                     p.str("kind").flatMap(RepoProvider.init(rawValue:)).map { Provider(kind: $0, error: p.str("error")) }
                 })
    }

    /// No GitHub or GitLab is connected on the computer: phones cannot connect one.
    public var noProvider: Bool { providers.isEmpty }
    /// Providers whose listing failed, as "GitHub: <error>".
    public var errors: [String] { providers.compactMap { p in p.error.map { "\(p.kind.name): \($0)" } } }
}

/// `repos:clone`'s reply (`RepoCloneResult` in shared/workspace.ts).
public enum RepoCloneResult: Equatable, Sendable {
    /// The repository is in the saved folders: `folderId` is nil when the computer did not register one.
    case cloned(folders: [WorkspaceFolder], folderId: String?, path: String, reused: Bool)
    /// Nothing was cloned: no repositories folder is chosen on the computer yet.
    case needsFolder(suggested: String?)
    /// A sandbox chat: recorded for its sandbox, cloned there when it is set up.
    case sandbox

    public static func from(_ v: JSONValue?) -> RepoCloneResult? {
        guard let v, case .object = v else { return nil }
        if v.flag("needsFolder") { return .needsFolder(suggested: v.str("suggested")) }
        if v.flag("sandbox") { return .sandbox }
        guard let path = v.str("path") else { return nil }
        return .cloned(folders: WorkspaceFolder.list(v["workspaces"]), folderId: v.str("folderId").flatMap { $0.isEmpty ? nil : $0 },
                       path: path, reused: v.flag("reused"))
    }
}

/// Said when no repositories folder is chosen: the phone cannot set it (decision 0136).
public struct RepoFolderNeeded: Error, LocalizedError, Equatable, Sendable {
    public let suggested: String?
    public init(suggested: String? = nil) { self.suggested = suggested }
    public var errorDescription: String? { RepoText.needsFolder }
}

/// Wording shared with Android.
public enum RepoText {
    public static let needsFolder = "Choose where repositories sync on your computer first: Settings › General › Repositories folder."
    public static let noProvider = "Connect GitHub or GitLab in Connectors on your computer."
    public static let sandboxPlace = "this chat's sandbox, cloned there when it is set up"

    public static func added(_ name: String) -> String { "Added \(name) to this chat" }
}

/// What adding a folder or repository to a chat's environment does, apart from the calls.
public enum ChatEnvironment {
    /// The line the agent reads with the answer, naming what was added and where (`environmentActions.ts`).
    public static func note(folder name: String, at path: String) -> String {
        "(Added the folder \(name) to this chat's environment at \(path). Work there by its full path.)"
    }

    public static func note(repository fullName: String, at place: String) -> String {
        "(Added the repository \(fullName) to this chat's environment at \(place). Work there by its full path.)"
    }

    /// Nekko's managed checkouts are work locations, not environment folders.
    public static func isManagedCheckout(_ path: String) -> Bool {
        let key = path.replacingOccurrences(of: "\\", with: "/")
        return key.range(of: #"(^|/)\.git/nekko-worktrees(/|$)"#, options: .regularExpression) != nil
    }

    /// The comparable form of a folder path: no trailing separator, one kind of separator,
    /// case-folded for a Windows drive or share (`folderPathKey` in shared/workspace.ts).
    public static func pathKey(_ path: String) -> String {
        var p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        let chars = Array(p)
        let drive = chars.count >= 2 && chars[0].isASCII && chars[0].isLetter && chars[1] == ":"
            && (chars.count == 2 || chars[2] == "\\" || chars[2] == "/")
        let windows = drive || p.hasPrefix("\\\\")
        if windows { p = p.replacingOccurrences(of: "\\", with: "/") }
        // A drive root keeps its separator.
        while p.count > 1, p.hasSuffix("/"), !(drive && p.count == 3) { p.removeLast() }
        return windows ? p.lowercased() : p
    }

    public static func samePath(_ a: String, _ b: String) -> Bool { pathKey(a) == pathKey(b) }

    /// Whether a folder at `path` is already one of the chat's (its primary or a supporting folder).
    public static func isInChat(path: String, primary: String?, supporting: [String], folders: [WorkspaceFolder]) -> Bool {
        let ids = Set(([primary].compactMap { $0 }) + supporting)
        return folders.contains { f in ids.contains(f.id) && f.path.map { samePath($0, path) } == true }
    }

    /// The supporting list after adding `id`: nil when the chat already has it (primary or supporting).
    /// A phone cannot change the primary, so the folder always joins the supporting list.
    public static func supporting(adding id: String, primary: String?, supporting: [String]) -> [String]? {
        if id == primary || supporting.contains(id) { return nil }
        return supporting + [id]
    }

    /// What an option's action did, to append to that question's answer.
    public struct ActionNote: Equatable, Sendable {
        public let label: String
        public let note: String
        public init(label: String, note: String) { self.label = label; self.note = note }
    }

    /// What "Choose the folder…" (`pickFolder`) offers from a phone: the computer's saved folders
    /// the chat does not have yet, managed checkouts left out, by name.
    public static func pickable(_ saved: [WorkspaceFolder], primary: String?, supporting: [String]) -> [WorkspaceFolder] {
        saved.filter { f in f.id != primary && !supporting.contains(f.id) && f.path.map(isManagedCheckout) != true }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    /// The folders and repositories in a chat, its main one first. One the computer no longer lists stays, named `unknown`.
    public static func connected(_ saved: [WorkspaceFolder], primary: String?, supporting: [String], unknown: String) -> [WorkspaceFolder] {
        ((primary.map { [$0] } ?? []) + supporting.filter { $0 != primary }).map { id in
            saved.first { $0.id == id } ?? WorkspaceFolder(id: id, name: unknown)
        }
    }

    /// The option of `q` picked whose action has not run yet (`pendingAction`).
    public static func pendingAction(_ q: AskQuestion, chosen: Set<String>, done: [String: ActionNote]) -> AskOption? {
        guard let opt = q.options.first(where: { $0.action != nil && chosen.contains($0.label) }) else { return nil }
        return done[q.id]?.label == opt.label ? nil : opt
    }

    /// Each answer with what its option's action did appended to its note (`withActionNotes`).
    public static func withActionNotes(_ answers: [AskAnswer], _ notes: [String: ActionNote]) -> [AskAnswer] {
        answers.map { a in
            guard let done = notes[a.questionId], !done.note.isEmpty, a.labels.contains(done.label) else { return a }
            let note = [a.note ?? "", done.note].filter { !$0.isEmpty }.joined(separator: " ")
            return AskAnswer(questionId: a.questionId, labels: a.labels, note: note)
        }
    }
}
