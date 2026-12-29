import Foundation
import Observation

/// Listening and Talk belong to a chat, not to the view that draws their buttons (#6077). Turning a large
/// iPhone swaps the navigation stack for the panes (and back), which rebuilds the composer: whatever it held in
/// `@State` is gone, and its `onDisappear` used to end the session. The microphone, the words captured so far and
/// a Talk turn live here instead, under the chat's key, so the rebuilt view picks them up again.
///
/// A view that leaves does not stop its session at once. It `leave`s, and the session ends after a short grace
/// unless a view for the same key `attach`es first. A rotation rebuilds within a frame or two; a chat really
/// closed, another computer, a lock or the app leaving the foreground end it as they always did (those paths
/// call `stop` themselves, and the grace only covers the view going away).
@MainActor
final class VoiceSessions {
    /// Long enough for the old view to go and the new one to appear (one layout pass), short enough that
    /// leaving a chat does not leave the microphone open.
    static let grace: Duration = .milliseconds(700)

    static func newChat() -> String { "newChat" }
    static func chat(_ id: String) -> String { "chat:\(id)" }

    private var dictations: [String: Dictation] = [:]
    private var runners: [String: VoiceRunner] = [:]
    private var talks: [String: Talk] = [:]
    private var leaving: [String: Task<Void, Never>] = [:]
    private var views: [String: Int] = [:]

    func dictation(for key: String) -> Dictation {
        if let found = dictations[key] { return found }
        let made = Dictation()
        dictations[key] = made
        return made
    }

    func runner(for key: String) -> VoiceRunner {
        if let found = runners[key] { return found }
        let made = VoiceRunner()
        runners[key] = made
        return made
    }

    func talk(for key: String) -> Talk {
        if let found = talks[key] { return found }
        let made = Talk()
        talks[key] = made
        return made
    }

    /// Screens that are being swapped for another layout right now (see `handOver`).
    private var handing: Set<String> = []

    /// The layout under `key` is about to be swapped for another one that shows the same chat (a rotation that
    /// turns the phone's one column into panes): the old screen is told it is closing (its box is "disabled")
    /// a moment before the new one appears, and that must not end what is going on. Clears itself after the grace.
    func handOver(_ key: String) {
        handing.insert(key)
        Task { [weak self] in
            try? await Task.sleep(for: Self.grace)
            self?.handing.remove(key)
        }
    }

    func isHandingOver(_ key: String) -> Bool { handing.contains(key) }

    /// A view that draws `what` of `key` (the mic, the Talk bar, the composer) is on screen. Calls pair with `leave`:
    /// a rebuild may show the new view before it removes the old one, so views are counted.
    func attach(_ key: String, _ what: String) {
        let slot = "\(what):\(key)"
        views[slot, default: 0] += 1
        leaving[slot]?.cancel()
        leaving[slot] = nil
    }

    /// The view that drew `what` of `key` went away. `stop` runs after the grace if no other view for it is on screen then.
    /// `now` runs at once, only when it was the last view: it hands the session over to nobody for a moment.
    func leave(_ key: String, _ what: String, now: @MainActor () -> Void = {}, stop: @escaping @MainActor () -> Void) {
        let slot = "\(what):\(key)"
        views[slot] = max(0, (views[slot] ?? 0) - 1)
        guard views[slot] == 0 else { return }
        now()
        leaving[slot]?.cancel()
        leaving[slot] = Task { [weak self] in
            try? await Task.sleep(for: Self.grace)
            guard !Task.isCancelled, let self, (views[slot] ?? 0) == 0 else { return }
            leaving[slot] = nil
            stop()
            prune(key)
        }
    }

    /// Drops what has nothing running, so chats opened once do not pile up.
    private func prune(_ key: String) {
        if let d = dictations[key], !d.recording, !d.starting, !d.transcribing { dictations[key] = nil }
        if let t = talks[key], !t.open { talks[key] = nil }
        if leaving.keys.contains(where: { $0.hasSuffix(":\(key)") }) { return }
        if dictations[key] == nil { runners[key] = nil }
    }
}
