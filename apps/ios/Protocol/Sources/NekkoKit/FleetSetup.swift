import Foundation
import NekkoProtocol

/// *Set up now on my computer* (#5794): which computers can open Fleet setup, and asking one to.
/// Fleet itself is set up there, not on the phone.
public enum FleetSetup {
    /// Fleet is an experiment: only a computer that shows it offers its setup here. True at launch.
    public static let launched = false

    /// One computer on *Set up on which computer?*.
    public struct Row: Identifiable, Equatable, Sendable {
        public enum State: Equatable, Sendable {
            /// Nobody is using it: the window opens.
            case free
            /// Someone is, or it can't tell: it gets a notification.
            case inUse
            /// It answers, but didn't say whether someone is there.
            case online
            case connecting
            /// Asleep, off, or its connection is turned off here.
            case away
        }

        public let id: String
        public let state: State
        public init(id: String, state: State) {
            self.id = id
            self.state = state
        }
        public var ready: Bool { state == .free || state == .inUse || state == .online }
    }

    /// What the computer showed.
    public enum Shown: String, Sendable { case window, notice }

    static func state(_ conn: RelayState, _ use: ComputerUse?) -> Row.State {
        switch conn {
        case .online:
            guard let use else { return .online }
            return use.userActive || use.headless ? .inUse : .free
        case .connecting: return .connecting
        default: return .away
        }
    }
}

extension ComputersStore {
    /// Whether Computers offers to set up Fleet.
    public var offersFleetSetup: Bool { FleetSetup.launched || pcSettings.fleet }

    /// Every computer, the ones that can open setup first, else in their own order.
    public func fleetSetupRows(timeout: TimeInterval = 4) async -> [FleetSetup.Row] {
        let asked = computers.map { c in
            (c.id, Task { @MainActor in await self.useOf(c.id, timeout: timeout) })
        }
        var rows: [FleetSetup.Row] = []
        for (id, task) in asked {
            let use = await task.value
            rows.append(FleetSetup.Row(id: id, state: FleetSetup.state(state(of: id), use)))
        }
        return rows.filter(\.ready) + rows.filter { !$0.ready }
    }

    private func useOf(_ id: String, timeout: TimeInterval) async -> ComputerUse? {
        guard state(of: id) == .online, let c = connection(to: id) else { return nil }
        return ComputerUse.from(await orNil { try await c.call(Channels.activityState, [], timeout: timeout) })
    }

    /// Has the computer show Fleet setup on its screen, over its own link: the active computer stays
    /// as it is. Throws with words for the owner when it could not be shown.
    public func openFleetSetup(on id: String) async throws -> FleetSetup.Shown {
        let name = computers.first { $0.id == id }?.name ?? "your computer"
        guard state(of: id) == .online, let c = connection(to: id) else { throw RelayError("\(name) isn’t connected.") }
        let reply: JSONValue
        do {
            // The computer waits up to 5 seconds for its app to answer.
            reply = try await c.call(Channels.fleetOpenSetup, [], timeout: 15)
        } catch let e as RelayError {
            guard e.fromComputer, let r = PhoneRefusal(e.message), let m = r.message(computer: name) else { throw e }
            throw ChangeRefused(code: r.code, message: m)
        }
        guard let shown = reply.str("shown").flatMap(FleetSetup.Shown.init(rawValue:)) else {
            throw RelayError("\(name) didn’t say whether it opened. Look at its screen.")
        }
        return shown
    }
}
