import Foundation
import NekkoProtocol

/// What the connection strip says about one paired computer: a dot, at most one
/// word, and (behind a tap) one line and its fixes.
/// Replaces the connection, fleet and protocol banners on the chat list.
public struct ConnectionNote: Equatable, Sendable, Identifiable {
    public enum Tone: Equatable, Sendable {
        /// Online.
        case ok
        /// Dialing, or waiting on something else (Tailscale): a hollow ring, no word.
        case waiting
        /// Not connected by choice (the computer's connection switch is off).
        case off
        case warning
        case danger
    }

    public enum Action: Equatable, Sendable {
        /// Dial now (the link keeps trying on its own anyway).
        case retry
        /// Remote access was turned back on at the computer after a safety exit: connect again.
        case tryAgain
        case pairAgain
        case openTailscale
        /// The Connection screen, with the full diagnosis (the active computer only).
        case details
    }

    /// The computer's id.
    public let id: String
    public let name: String?
    public let tone: Tone
    /// The one word beside the name when something is wrong ("offline").
    public let word: String?
    /// The colour of `word`; the dot's colour is `tone`.
    public let wordTone: Tone
    /// The one sentence shown when the item is opened; nil means there is nothing to open.
    public let line: String?
    /// A quieter second half of the sentence (how to fix it, what waits to send).
    public let tail: String?
    public let actions: [Action]
    /// Offer the safety exits (SK-8) beside the actions: the active computer only.
    public let more: Bool

    public var opens: Bool { line != nil }
}

/// One paired computer's connection, as the strip needs it.
public struct ConnectionFacts: Equatable, Sendable {
    public var id: String
    public var name: String
    public var route: RelayRoute
    public var relayHost: String
    public var state: RelayState
    public var detail: String?
    public var denied: DenyReason?
    /// The computer the phone's screens act on: it gets Details and the safety exits.
    public var active: Bool
    /// The connection switch is off (#2053): not a problem, the user chose it.
    public var disabled: Bool
    /// The active computer's protocol comparison (IO-32); `.same` for the others.
    public var protocolCheck: ProtocolCheck
    /// A safety exit this phone used on the computer (SK-8), and when (ms since the epoch).
    public var exit: SafetyExit.Kind?
    public var exitAt: Int64?
    /// Prompts written here that go when the computer is back.
    public var waiting: Int
    /// This phone may also reach the computer without Tailscale (a Nekko Cloud Relay or
    /// other internet route it is allowed to use, decision 0116), so Tailscale being
    /// off is not what keeps it away. The per-computer route choice is already applied.
    public var offTailnet: Bool

    public init(id: String, name: String, route: RelayRoute = .internet, relayHost: String = "", state: RelayState,
                detail: String? = nil, denied: DenyReason? = nil, active: Bool = false, disabled: Bool = false,
                protocolCheck: ProtocolCheck = .same, exit: SafetyExit.Kind? = nil, exitAt: Int64? = nil, waiting: Int = 0,
                offTailnet: Bool = false) {
        self.id = id; self.name = name; self.route = route; self.relayHost = relayHost; self.state = state
        self.detail = detail; self.denied = denied; self.active = active; self.disabled = disabled
        self.protocolCheck = protocolCheck; self.exit = exit; self.exitAt = exitAt; self.waiting = waiting
        self.offTailnet = offTailnet
    }

    /// Only Tailscale reaches this computer: when Tailscale is off, it is the thing to fix.
    public var tailnetOnly: Bool { route == .tailscale && !offTailnet }
}

public enum ConnectionNotes {
    /// The strip's items: every computer in order, each saying its own problem.
    /// A computer only Tailscale reaches is "offline" like any other when Tailscale is off on this phone (the phone
    /// can't tell which of the two is off); opened, it offers Tailscale. One this phone may also reach through Nekko
    /// Cloud Relay never mentions it.
    /// `time` formats a safety exit's moment (the app passes the locale's short time).
    public static func make(_ computers: [ConnectionFacts], tailscaleOn: Bool,
                            time: (Int64) -> String = { _ in "" }) -> [ConnectionNote] {
        computers.map { note($0, tailscaleOn: tailscaleOn, time: time) }
    }

    /// Only the items that have something to say: Files, Monitors.
    public static func problems(_ notes: [ConnectionNote]) -> [ConnectionNote] { notes.filter(\.opens) }

    private static func quiet(_ c: ConnectionFacts, _ tone: ConnectionNote.Tone) -> ConnectionNote {
        ConnectionNote(id: c.id, name: c.name, tone: tone, word: nil, wordTone: tone, line: nil, tail: nil, actions: [], more: false)
    }

    private static func waitingTail(_ n: Int) -> String? {
        n == 0 ? nil : n == 1 ? "1 prompt waits to send." : "\(n) prompts wait to send."
    }

    /// Joins a fix and what waits to send into the quieter half of the line.
    private static func tail(_ fix: String?, _ c: ConnectionFacts) -> String? {
        let parts = [fix, c.active ? waitingTail(c.waiting) : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    static func note(_ c: ConnectionFacts, tailscaleOn: Bool = true, time: (Int64) -> String) -> ConnectionNote {
        let name = c.name
        func problem(_ tone: ConnectionNote.Tone, _ word: String, _ line: String, _ fix: String?, _ actions: [ConnectionNote.Action]) -> ConnectionNote {
            ConnectionNote(id: c.id, name: name, tone: tone, word: word, wordTone: tone, line: line, tail: tail(fix, c),
                           actions: actions + (c.active ? [.details] : []), more: c.active)
        }
        if c.disabled { return quiet(c, .off) }
        // This iPhone ended the connection itself (SK-8): say so, not "offline".
        if let exit = c.exit, c.state != .online {
            let at = c.exitAt.map(time) ?? ""
            switch exit {
            case .stoppedRemote:
                return problem(.warning, "stopped", "You stopped remote access here\(at.isEmpty ? "" : " at \(at)").",
                               "Turn it on at \(name), then try again.", [.tryAgain])
            case .quit:
                return problem(.warning, "quit", "You quit Nekko Agent on \(name)\(at.isEmpty ? "" : " at \(at)").",
                               "Open it there; this phone keeps trying.", [])
            }
        }
        // Only Tailscale reaches it and Tailscale is off here: offline, with Tailscale as the thing to try behind the tap.
        if !c.offTailnet, TailscaleApp.shouldOffer(route: c.route, tailscaleOn: tailscaleOn, state: c.state) {
            return problem(.warning, "offline", "\(name) is offline.", "If it’s on, turn on Tailscale to reach it.", [.openTailscale])
        }
        if c.detail == RelayStatus.badPairingKey || (c.state == .denied && (c.denied == .badKey || c.denied == .badCode)) {
            return problem(.danger, "key changed", "The pairing key no longer matches \(name).", "Pair again with a fresh code.", [.pairAgain])
        }
        switch c.state {
        case .online:
            switch c.protocolCheck {
            case .same: return quiet(c, .ok)
            case .updateComputer:
                return ConnectionNote(id: c.id, name: name, tone: .ok, word: "update", wordTone: .warning,
                                      line: "\(name) runs an older Nekko Agent.", tail: "Update it there to use everything here.",
                                      actions: [], more: false)
            case .updatePhone:
                return ConnectionNote(id: c.id, name: name, tone: .ok, word: "update", wordTone: .warning,
                                      line: "This app is older than Nekko Agent on \(name).", tail: "Update it from the App Store.",
                                      actions: [], more: false)
            }
        case .idle:
            return quiet(c, .off)
        case .connecting:
            if c.detail == RelayStatus.hostNotFound {
                return problem(.danger, "not found", "Can’t find \(c.relayHost.isEmpty ? "the relay" : c.relayHost).",
                               "Change how phones connect on \(name), then pair again.", [])
            }
            // Still dialing for the first time: nothing to say until it fails.
            guard c.detail != nil else { return quiet(c, .waiting) }
            if c.tailnetOnly {
                return problem(.warning, "no answer", "\(name) doesn’t answer on your tailnet.",
                               "Is it awake and signed in to the same tailnet?", [.retry, .openTailscale])
            }
            return problem(.warning, "no answer", "Can’t reach \(name) right now.", "This phone keeps trying.", [.retry])
        case .offline:
            return problem(.warning, "offline", "\(name) is offline.", "Open Nekko Agent on it, with Remote access on.", [.retry])
        case .denied:
            switch c.denied {
            case .updateRequired?:
                return problem(.danger, "update", "\(name) no longer accepts this app.", "Update it from the App Store.", [])
            case .route?:
                return problem(.warning, "refused", "\(name) only lets this iPhone in through another route.",
                               "Pair again, or change it on \(name).", [.pairAgain])
            case .fleetOff?:
                return problem(.warning, "refused", FleetLink.refusalText(.fleetOff, computer: name) ?? "",
                               "Turn it back on in Remote access there, or pair this iPhone.", [.pairAgain])
            case .fleetLocked?, .fleetAccount?:
                return problem(.warning, "refused", FleetLink.refusalText(c.denied ?? .fleetLocked, computer: name) ?? "",
                               c.denied == .fleetLocked ? "Open Nekko Agent there and sign in to Nekko Cloud." : "Sign in to the same account on both.", [.retry])
            case .fleetDevice?, .fleetEpoch?:
                return problem(.warning, "syncing", FleetLink.refusalText(c.denied ?? .fleetDevice, computer: name) ?? "",
                               "This iPhone tries again after it syncs.", [.retry])
            case .revoked?, .kicked?:
                return problem(.danger, "refused", "\(name) removed this iPhone.", nil, [.pairAgain])
            default:
                return problem(.danger, "refused", "\(name) doesn’t know this iPhone any more.", nil, [.pairAgain])
            }
        }
    }
}

extension ComputersStore {
    /// Every paired computer's connection, in the store's order, for the strip.
    public var connectionFacts: [ConnectionFacts] {
        computers.map { c in
            let active = c.id == activeId
            let peer = peers[c.id]
            let exit = active ? safetyExit.flatMap { $0.computerId == c.id ? $0 : nil } : nil
            return ConnectionFacts(id: c.id, name: c.name, route: c.route, relayHost: c.relayHost,
                                   state: active ? conn : peer?.conn ?? .idle,
                                   detail: active ? connDetail : peer?.detail,
                                   denied: active ? denied : peer?.denied,
                                   active: active, disabled: c.connectionDisabled == true,
                                   protocolCheck: active ? protocolCheck : .same,
                                   exit: exit?.kind, exitAt: exit?.at, waiting: active ? outbox.count : 0,
                                   offTailnet: c.reachableOffTailnet)
        }
    }
}
