import Foundation
import NekkoProtocol
import Observation

/// The user's words and voice commands on this phone: the computer's lists (`settings.voice`), kept here so they
/// work without it, or the phone's own when no computer is paired. Those join the first computer's lists.
@MainActor @Observable
public final class VoiceListsModel {
    public private(set) var lists: VoiceLists { didSet { save(lists, "voiceLists") } }
    /// Names the computer picked up from projects and chats, as it last sent them.
    public private(set) var learned: [LearnedWord] { didSet { save(learned, "voiceLearned") } }
    /// Changed with no computer paired, so a computer's lists don't have it yet.
    private var ownChanges: Bool { didSet { defaults.set(ownChanges, forKey: "voiceListsOwn") } }
    @ObservationIgnored private let store: ComputersStore
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var learnedAt: Date?
    @ObservationIgnored private var learnedFrom: String?
    /// As long as the computer keeps its own list before it reads the chats again.
    static let learnedSeconds: TimeInterval = 30 * 60

    public init(store: ComputersStore, defaults: UserDefaults = .standard) {
        self.store = store
        self.defaults = defaults
        lists = Self.load(defaults, "voiceLists") ?? VoiceLists()
        learned = Self.load(defaults, "voiceLearned") ?? []
        ownChanges = defaults.bool(forKey: "voiceListsOwn")
        store.onSettings = { [weak self] in self?.adopt($0) }
        adopt(store.pcSettings)
    }

    /// The picked-up names in use: not listed, not ignored.
    public var offered: [LearnedWord] { lists.offered(learned) }
    public var hints: [String] { VoiceWords.hints(lists.words, offered.map(\.text)) }
    /// What this phone's own recognizer wrote, with the user's words. The computer corrects its own.
    public func fix(_ text: String) -> String { VoiceWords.fix(text, own: lists.words, learned: offered.map(\.text)) }

    /// Nil when the lists can be changed now, else why not.
    public var locked: String? {
        guard let computer = store.active, store.conn != .online || !store.pcSettings.known else { return nil }
        return String(localized: "Connect to \(computer.name) to change these.")
    }

    public func change(_ edit: (inout VoiceLists) -> Void) async throws {
        var next = lists
        edit(&next)
        guard next != lists else { return }
        if let locked { throw RelayError(locked) }
        guard store.active != nil else {
            lists = next
            ownChanges = true
            return
        }
        guard let patch = next.patch(from: store.pcSettings.voice) else { return }
        // The answer comes back through `adopt`.
        try await store.updatePcSettings(patch)
    }

    /// Reads the picked-up names again when they are old, or from another computer. An older computer has none.
    public func refreshLearned(now: Date = Date()) async {
        guard store.conn == .online, let id = store.activeId, let remote = try? store.remote() else { return }
        if learnedFrom == id, let learnedAt, now.timeIntervalSince(learnedAt) < Self.learnedSeconds { return }
        guard let answer = try? await remote.call(Channels.voiceWords), store.activeId == id else { return }
        learned = LearnedWord.list(answer)
        learnedAt = now
        learnedFrom = id
    }

    public func forget() {
        lists = VoiceLists()
        learned = []
        ownChanges = false
        learnedAt = nil
    }

    #if DEBUG
    /// Made-up lists on the parity fixture's computer.
    public func seedFixture(_ store: ComputersStore) {
        store.seedParityFixture()
        lists = VoiceLists(words: [VoiceWord(text: "trailmix", heard: ["trail max"]), VoiceWord(text: "Kalaris")],
                           commands: [VoiceCommand(id: "a", say: "ship notes", text: "Write release notes for everything merged since the last tag"),
                                      VoiceCommand(id: "b", say: "stand-up", text: "Summarize what I did yesterday")])
        learned = [LearnedWord(text: "tidewater"), LearnedWord(text: "Orchard", chats: 14), LearnedWord(text: "Juniper", chats: 3)]
        learnedAt = Date()
        learnedFrom = store.activeId
    }
    #endif

    private func adopt(_ settings: PcSettings) {
        guard settings.known else { return }
        guard ownChanges else {
            if lists != settings.voice { lists = settings.voice }
            return
        }
        let both = settings.voice.adding(lists)
        lists = both
        guard let patch = both.patch(from: settings.voice) else { ownChanges = false; return }
        // Cleared first: the answer comes back through here. Put back when the computer didn't take it.
        ownChanges = false
        Task {
            do { try await store.updatePcSettings(patch) } catch {
                lists = both
                ownChanges = true
            }
        }
    }

    private func save(_ value: some Encodable, _ key: String) { defaults.set(try? JSONEncoder().encode(value), forKey: key) }
    private static func load<T: Decodable>(_ defaults: UserDefaults, _ key: String) -> T? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
}
