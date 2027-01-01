import Foundation
import NekkoProtocol
import Observation

/// Fleet's Allocation on the connected computer: read while it is looked at, and changed one choice at a time. A change
/// shows at once and is sent once, never later; when the computer does not take it, what is saved shows again.
@MainActor
@Observable
public final class FleetAllocationModel {
    public enum Notice: Equatable, Sendable { case offline, notSaved, refused(String) }

    /// Nil when there is none to show: Fleet is off there, the computer is older, or it was not read yet.
    public private(set) var allocation: FleetAllocation?
    public private(set) var notice: Notice?

    private let store: ComputersStore
    /// What was read is thrown away when a change was made meanwhile: it is from before it.
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var sending = 0
    @ObservationIgnored private var computer: String?
    @ObservationIgnored private var turning: [String: Task<Void, Never>] = [:]
    /// Turning a time wheel is many choices and one change.
    @ObservationIgnored private let settle: Duration

    public init(store: ComputersStore, settle: Duration = .milliseconds(600)) { self.store = store; self.settle = settle }

    public var activeName: String { store.active?.name ?? "your computer" }

    public func load() async {
        if computer != store.activeId {
            computer = store.activeId; allocation = nil; notice = nil
            turning.values.forEach { $0.cancel() }
            turning = [:]
        }
        guard store.conn == .online, sending == 0, turning.isEmpty else { return }
        let (at, from) = (changes, store.activeId)
        do {
            let reply = try await store.remote().call(Channels.fleetAllocation, [])
            guard at == changes, from == store.activeId else { return }
            allocation = FleetAllocation.from(reply)
        } catch {
            // A computer from before this refuses it. Any other failure keeps what was read last.
            if PhoneRefusal((error as? RelayError)?.message ?? "")?.code == "channel-denied" { allocation = nil }
        }
    }

    public func change(_ change: FleetAllocation.Change) {
        guard let now = allocation else { return }
        // The one it was read from: `here` is another computer once another is chosen.
        guard computer == store.activeId, store.conn == .online else { notice = .offline; return }
        notice = nil
        changes += 1
        allocation = now.applying(change)
        guard case .hours(let id, _) = change else {
            // Hours still being turned would come back over a later choice of when it takes work.
            if case .when(let id, _) = change { turning.removeValue(forKey: id)?.cancel() }
            Task { [from = computer] in await send(now.request(change), for: from) }
            return
        }
        turning[id]?.cancel()
        turning[id] = Task { [settle, from = computer] in
            try? await Task.sleep(for: settle)
            guard !Task.isCancelled else { return }
            turning[id] = nil
            await send(now.request(change), for: from)
        }
    }

    private func send(_ change: JSONValue, for from: String?) async {
        // Another computer was chosen before it was sent: its `here` is not the one this was for.
        guard from == store.activeId else { return await load() }
        sending += 1
        do {
            _ = try await store.remote().call(Channels.fleetSetAllocation, [change])
        } catch {
            let refusal = PhoneRefusal((error as? RelayError)?.message ?? "")
            if from == store.activeId { notice = refusal?.message(computer: activeName).map(Notice.refused) ?? .notSaved }
        }
        sending -= 1
        await load()
    }
}
