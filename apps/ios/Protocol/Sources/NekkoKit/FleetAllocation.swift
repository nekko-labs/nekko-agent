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
    @ObservationIgnored private var selection: Int?
    @ObservationIgnored private var turning: [String: Task<Void, Never>] = [:]
    /// Turning a time wheel is many choices and one change.
    @ObservationIgnored private let settle: Duration

    public init(store: ComputersStore, settle: Duration = .milliseconds(600)) { self.store = store; self.settle = settle }

    public var activeName: String { store.active?.name ?? "your computer" }

    public func load() async {
        let from = store.selectionRevision
        if selection != from {
            turning.values.forEach { $0.cancel() }
            turning.removeAll()
            selection = from
            allocation = nil
            notice = nil
        }
        guard store.conn == .online, sending == 0, turning.isEmpty else { return }
        let at = changes
        do {
            let reply = try await store.remote().call(Channels.fleetAllocation, [])
            guard at == changes, from == store.selectionRevision else { return }
            allocation = FleetAllocation.from(reply)
        } catch {
            guard at == changes, from == store.selectionRevision else { return }
            // A computer from before this refuses it. Any other failure keeps what was read last.
            if PhoneRefusal((error as? RelayError)?.message ?? "")?.code == "channel-denied" { allocation = nil }
        }
    }

    public func change(_ change: FleetAllocation.Change) {
        let from = store.selectionRevision
        guard selection == from, let now = allocation else { return }
        guard store.conn == .online else { notice = .offline; return }
        notice = nil
        changes += 1
        allocation = now.applying(change)
        guard case .hours(let id, _) = change else {
            // Hours still being turned would come back over a later choice of when it takes work.
            if case .when(let id, _) = change { turning.removeValue(forKey: id)?.cancel() }
            Task { await send(change, from: from) }
            return
        }
        turning[id]?.cancel()
        turning[id] = Task { [settle] in
            try? await Task.sleep(for: settle)
            guard !Task.isCancelled else { return }
            turning[id] = nil
            await send(change, from: from)
        }
    }

    private func send(_ change: FleetAllocation.Change, from: Int) async {
        // Resolve the connection only while the selection made at edit time is still active.
        guard from == store.selectionRevision else { return }
        sending += 1
        do {
            _ = try await store.remote().call(Channels.fleetSetAllocation, [change.json])
        } catch {
            if from == store.selectionRevision {
                let refusal = PhoneRefusal((error as? RelayError)?.message ?? "")
                notice = refusal?.message(computer: activeName).map(Notice.refused) ?? .notSaved
            }
        }
        sending -= 1
        await load()
    }
}
