import Foundation

/// What can still wake a chat, as the phone lists it above the message box and
/// in the chat list's menu, and how one is cancelled (the desktop's
/// `WatchingActions.tsx` and `ActiveWatchChips.tsx`; Android's `Watchers.kt`).
public enum Watchers {
    /// When the first of the watches with a time wakes the chat; nil when none has one.
    public static func nextWake(_ watches: [AgentWatch]) -> Int64? {
        watches.filter { $0.isTimedWakeUp && !$0.pending }.map(\.deadlineAt).min()
    }

    /// Whether the chat list offers to cancel this chat's watchers: a stopped chat, on its own computer.
    public static func canCancel(_ chat: SessionSummary, activity: Activity?) -> Bool {
        activity == nil && !chat.running && !chat.archived && !chat.isSyncedCopy && chat.watching > 0
    }

    /// Whether cancelling Nekko's own watches leaves nothing to wake the chat, so it can be marked done.
    public static func canMarkDone(_ chat: SessionSummary, activity: Activity?) -> Bool {
        canCancel(chat, activity: activity) && chat.activeWatchCount > 0 && chat.backgroundWatchCount == 0
    }

    /// The computer took the request, but the watcher is still there.
    public struct StillWatching: Error, Equatable { public init() {} }

    /// Cancel `ids` (nil: all of them) and wait until the computer no longer lists them: a Claude
    /// Code watcher goes only once Claude Code says it ended. A watch that ended by itself
    /// meanwhile counts as cancelled. Returns the watches as last read.
    @discardableResult
    @MainActor
    public static func cancel(_ ids: [String]?, list: () async throws -> [AgentWatch], cancel: (String) async throws -> Void,
                              pause: () async throws -> Void = { try await Task.sleep(nanoseconds: 500_000_000) }, tries: Int = 16) async throws -> [AgentWatch] {
        let wanted: [String]
        if let ids { wanted = ids } else { wanted = AgentRows.chips(try await list()).map(\.id) }
        var failure: (any Error)?
        for id in wanted {
            do { try await cancel(id) } catch { failure = error }
        }
        for n in 0..<max(1, tries) {
            if n > 0 { try await pause() }
            let now = try await list()
            if !AgentRows.chips(now).contains(where: { wanted.contains($0.id) }) { return now }
            if let failure { throw failure }
        }
        throw StillWatching()
    }
}
