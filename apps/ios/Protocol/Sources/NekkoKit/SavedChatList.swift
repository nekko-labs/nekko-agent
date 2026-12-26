import Foundation
import NekkoProtocol

/// The phone's own copy of one computer's chat list, kept while *Keep the
/// chat list when offline* is on (on by default since OF-9). It holds what
/// the list shows and nothing else: each chat's id, title, times, folder,
/// pin and synced-copy marker, whether it was running or waiting on you, and its
/// sub-agents' titles, plus the folder names and absolute paths. Never the replies, the first message, the
/// model or anything a chat contains. The app stores it in a file the system
/// encrypts while the iPhone is locked and leaves out of backups.
public struct SavedChatList: Equatable, Sendable {
    public let savedAt: Int64
    public let summaries: [SessionSummary]
    public let folders: [WorkspaceFolder]
    /// Each chat's sub-agents, by the parent's id.
    public let subagents: [String: [SessionSummary]]
    /// Chats that were waiting on the user. Which ones ran is on their summaries.
    public let needsYou: Set<String>

    public init(savedAt: Int64, summaries: [SessionSummary], folders: [WorkspaceFolder],
                subagents: [String: [SessionSummary]] = [:], activity: [String: Activity] = [:]) {
        // A run the phone heard start since the list was read counts too.
        func asOf(_ s: SessionSummary) -> SessionSummary {
            var s = s
            if activity[s.id] == .running { s.running = true }
            return s
        }
        self.savedAt = savedAt
        self.summaries = summaries.map(asOf)
        self.folders = folders
        self.subagents = subagents.mapValues { $0.map(asOf) }
        needsYou = Set(activity.filter { $0.value == .needsYou }.keys)
    }

    /// The last known state of its chats, until the computer answers.
    public var activity: [String: Activity] {
        var out: [String: Activity] = [:]
        for s in summaries + subagents.values.joined() where s.running { out[s.id] = .running }
        for id in needsYou { out[id] = .needsYou }
        return out
    }

    /// Bumped when the shape changes; an older or newer file is ignored, not misread.
    static let version: Int64 = 1

    public var json: JSONValue {
        .object([
            "v": .int(Self.version),
            "savedAt": .int(savedAt),
            "chats": .array((summaries + subagents.keys.sorted().flatMap { subagents[$0] ?? [] }).map { s in
                var o: [String: JSONValue] = ["id": .string(s.id), "title": .string(s.title), "updatedAt": .int(s.updatedAt)]
                if let home = s.homeDeviceId, !home.isEmpty { o["home"] = ["deviceId": .string(home)] }
                if let w = s.workspaceId { o["workspaceId"] = .string(w) }
                if let a = s.archivedAt { o["archivedAt"] = .int(a) }
                if let order = s.order { o["order"] = .double(order) }
                if let count = s.exchangeCount { o["exchangeCount"] = .int(count) }
                if let phase = s.phase { o["phase"] = .string(phase) }
                if s.chatType == "image" { o["chatType"] = .string("image") }
                if s.activeWatchCount > 0 { o["activeWatchCount"] = .int(s.activeWatchCount) }
                if s.backgroundWatchCount > 0 { o["backgroundWatchCount"] = .int(s.backgroundWatchCount) }
                if s.pinned { o["pinned"] = .bool(true) }
                if let parent = s.parentSessionId { o["parentSessionId"] = .string(parent) }
                if let created = s.createdAt, s.parentSessionId != nil { o["createdAt"] = .int(created) }
                if s.running { o["activeRun"] = .object([:]) }
                if needsYou.contains(s.id) { o["needsYou"] = .bool(true) }
                return .object(o)
            }),
            "folders": .array(folders.map { folder in
                var o: [String: JSONValue] = ["id": .string(folder.id), "name": .string(folder.name)]
                if let path = folder.path { o["path"] = .string(path) }
                if let repo = folder.repo { o["repo"] = repo.json }
                return .object(o)
            }),
        ])
    }

    public static func from(_ v: JSONValue?) -> SavedChatList? {
        guard let v, v.long("v") == version, let savedAt = v.long("savedAt") else { return nil }
        let waiting = (v["chats"]?.array ?? []).filter { $0.flag("needsYou") }.compactMap { $0.str("id") }
        return SavedChatList(savedAt: savedAt, summaries: SessionSummary.visible(v["chats"]), folders: WorkspaceFolder.list(v["folders"]),
                             subagents: SessionSummary.subagents(v["chats"]), activity: Dictionary(uniqueKeysWithValues: Set(waiting).map { ($0, .needsYou) }))
    }
}

/// Where saved lists live, one per paired computer. The app's is a file per
/// computer; tests use memory.
@MainActor
public protocol ChatListCache: AnyObject {
    func load(_ computerId: String) -> SavedChatList?
    func save(_ computerId: String, _ list: SavedChatList)
    func remove(_ computerId: String)
    /// Hand any write still waiting to the background queue now (the app is going to the background).
    func flush()
}

extension ChatListCache {
    public func flush() {}
}

/// The offline switches (*Keep the chat list when offline*, *Keep recent
/// chats to read offline*) are on unless the user turned them off (OF-9,
/// decided 2026-10-19). `stored` is the user's own choice: the app writes it
/// only when the switch is flipped, never at launch, so its presence is the
/// "user chose" record. A new install, or one that never touched the switch,
/// has none and gets it on; a deliberate off (before or after OF-9) stays off.
public enum OfflineSetting {
    public static func isOn(stored: Bool?) -> Bool { stored ?? true }
}
