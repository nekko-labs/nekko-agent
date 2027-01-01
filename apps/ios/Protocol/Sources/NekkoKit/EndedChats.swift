/// A computer's chats that ended while the app was out of sight: each counts once, as it
/// last ended, for the one notification that names how many (the relay's `Tally`).
public struct EndedChats: Equatable, Sendable {
    public private(set) var finished: Set<String> = []
    public private(set) var failed: Set<String> = []
    public var count: Int { finished.count + failed.count }

    public init() {}

    public mutating func add(_ chat: String, failed didFail: Bool) {
        finished.remove(chat)
        failed.remove(chat)
        if didFail { failed.insert(chat) } else { finished.insert(chat) }
    }
}
