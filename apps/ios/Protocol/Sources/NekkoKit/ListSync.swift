import Foundation
import NekkoProtocol

/// How a computer's chat list was last read on its present connection.
public enum ListRead: Sendable, Equatable { case fresh, failed }

/// Whether the chat list says what the computers say now, or what they last said (#5606).
/// Only computers this phone keeps connected count: one switched off here or that refused
/// this phone is not being waited for, and the connection row already says so.
public struct ListSync: Equatable, Sendable {
    public enum Phase: Sendable, Equatable { case synced, syncing, unreachable }

    public struct Place: Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let phase: Phase
        /// When its list was last read; nil when it never was.
        public let readAt: Int64?

        public init(id: String, name: String, phase: Phase, readAt: Int64?) {
            self.id = id
            self.name = name
            self.phase = phase
            self.readAt = readAt
        }
    }

    public let places: [Place]
    public init(places: [Place]) { self.places = places }

    /// Syncing while any computer is still being read; then unreachable while any could not be.
    public var phase: Phase {
        if places.contains(where: { $0.phase == .syncing }) { return .syncing }
        return places.contains { $0.phase == .unreachable } ? .unreachable : .synced
    }

    /// The computers behind `phase`, in pairing order.
    public var waiting: [Place] { phase == .synced ? [] : places.filter { $0.phase == phase } }
    public var syncedCount: Int { places.filter { $0.phase == .synced }.count }
    /// The oldest reading still on screen.
    public var oldestReadAt: Int64? { waiting.compactMap(\.readAt).min() }

    /// One computer's phase. A dropped socket redials by itself, so not being online yet is syncing;
    /// `offline` is the relay's word that the computer itself is away.
    static func phase(conn: RelayState, read: ListRead?, suspended: Bool) -> Phase {
        switch conn {
        case .online: return read == .fresh ? .synced : read == .failed ? .unreachable : .syncing
        case .connecting: return .syncing
        case .idle: return suspended ? .syncing : .unreachable
        case .offline, .denied: return .unreachable
        }
    }
}

extension ComputersStore {
    /// The sync state of the computers a list shows: one, or every paired one (nil).
    public func listSync(on computerId: String?) -> ListSync {
        ListSync(places: computers.compactMap { c in
            guard computerId == nil || computerId == c.id, connectionEnabled(c.id), stayConnected || c.id == activeId else { return nil }
            let conn = state(of: c.id)
            guard conn != .denied else { return nil }
            let away = c.id == activeId ? suspended : links[c.id]?.suspended == true
            return .init(id: c.id, name: c.name, phase: ListSync.phase(conn: conn, read: listReads[c.id], suspended: away), readAt: listReadAt[c.id])
        })
    }

    /// The computer has said so on its present connection; otherwise a chat's state is the last one known.
    public func confirms(_ computerId: String?) -> Bool {
        computerId.map { state(of: $0) == .online && listReads[$0] == .fresh } ?? false
    }

    func noteListRead(_ id: String, _ read: ListRead) {
        listReads[id] = read
        if read == .fresh { listReadAt[id] = now() }
    }
}
