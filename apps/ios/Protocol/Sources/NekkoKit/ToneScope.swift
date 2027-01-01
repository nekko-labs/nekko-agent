import Foundation
import NekkoProtocol

/// Who hears a tone picked on this phone, and so what the page says and whether it may be picked at all.
/// Android keeps the same rule in ToneScope.kt.
public enum ToneScope: Equatable, Sendable {
    /// The connected computer's agents, and chats that run on this phone when it has them.
    case computer(String, phone: Bool)
    /// A computer from before it took a tone from a phone.
    case outdated(String, phone: Bool)
    /// Paired, but not connected: its tone can be neither read nor changed.
    case offline(String, phone: Bool)
    /// No computer.
    case none(phone: Bool)

    public static func of(computer: String?, online: Bool, settings: PcSettings, phoneChats: Bool) -> ToneScope {
        guard let computer else { return .none(phone: phoneChats) }
        guard online, settings.known else { return .offline(computer, phone: phoneChats) }
        return settings.agentTone == nil ? .outdated(computer, phone: phoneChats) : .computer(computer, phone: phoneChats)
    }

    /// The computer takes the pick.
    public var reachesComputer: Bool { if case .computer = self { true } else { false } }
    /// Someone hears it: the computer, or chats on this phone.
    public var canPick: Bool {
        switch self {
        case .computer: true
        case .outdated(_, let phone), .offline(_, let phone), .none(let phone): phone
        }
    }
}
