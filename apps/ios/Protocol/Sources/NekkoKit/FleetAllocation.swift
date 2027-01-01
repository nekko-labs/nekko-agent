import Foundation
import NekkoProtocol
import Observation

/// Fleet's Allocation on the connected computer: read while it is looked at, and changed one choice at a time. A change
/// shows at once and is sent once, never later; when the computer does not take it, it is taken back, read or not.
@MainActor
@Observable
public final class FleetAllocationModel {
    public enum Notice: Equatable, Sendable { case offline, notSaved, refused(String) }

    /// Nil when there is none to show: Fleet is off there, the computer is older, or it was not read yet.
    public private(set) var allocation: FleetAllocation?
    public private(set) var notice: Notice?

    private let store: ComputersStore
    /// What the computer is known to have. What shows is this with the changes it has not answered yet.
    @ObservationIgnored private var saved: FleetAllocation?
    @ObservationIgnored private var unanswered: [(number: Int, change: FleetAllocation.Change)] = []
    /// What was read is thrown away when a change was made meanwhile: it is from before it.
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var computer: String?
    @ObservationIgnored private var writing: Task<Void, Never>?
    @ObservationIgnored private var turning: [String: (number: Int, task: Task<Void, Never>)] = [:]
    /// Turning a time wheel is many choices and one change.
    @ObservationIgnored private let settle: Duration

    public init(store: ComputersStore, settle: Duration = .milliseconds(600)) { self.store = store; self.settle = settle }

    public var activeName: String { store.active?.name ?? "your computer" }

    public func load() async {
        if computer != store.activeId {
            computer = store.activeId; notice = nil
            turning.values.forEach { $0.task.cancel() }
            (turning, unanswered, saved) = ([:], [], nil)
            show()
        }
        guard store.conn == .online, unanswered.isEmpty else { return }
        let (at, from) = (changes, store.activeId)
        do {
            let reply = try await store.remote().call(Channels.fleetAllocation, [])
            guard at == changes, from == store.activeId else { return }
            saved = FleetAllocation.from(reply)
            show()
        } catch {
            // A computer from before this refuses it. Any other failure keeps what was read last.
            if PhoneRefusal((error as? RelayError)?.message ?? "")?.code == "channel-denied" { saved = nil; show() }
        }
    }

    public func change(_ change: FleetAllocation.Change) {
        guard let now = allocation else { return }
        // The one it was read from: `here` is another computer once another is chosen.
        guard computer == store.activeId, store.conn == .online else { notice = .offline; return }
        notice = nil
        changes += 1
        let number = changes
        // Hours still being turned would come back over a later choice of when it takes work.
        switch change {
        case .hours(let id, _), .when(let id, _):
            if let before = turning.removeValue(forKey: id) { before.task.cancel(); unanswered.removeAll { $0.number == before.number } }
        default: break
        }
        unanswered.append((number, change))
        show()
        let request = now.request(change), epoch = store.linkEpoch
        guard case .hours(let id, _) = change else {
            enqueue(request, change, number, epoch: epoch, for: computer)
            return
        }
        turning[id] = (number, Task { [settle, from = computer] in
            try? await Task.sleep(for: settle)
            guard !Task.isCancelled else { return }
            turning[id] = nil
            enqueue(request, change, number, epoch: epoch, for: from)
        })
    }

    private func enqueue(_ request: JSONValue, _ change: FleetAllocation.Change, _ number: Int, epoch: Int, for from: String?) {
        writing = Task { [previous = writing] in
            await previous?.value
            guard unanswered.contains(where: { $0.number == number }) else { return }
            guard store.conn == .online, store.linkEpoch == epoch else {
                unanswered.removeAll { $0.number == number }
                notice = .offline
                show()
                return
            }
            await send(request, change, number, for: from)
        }
    }

    private func show() {
        allocation = unanswered.reduce(saved) { $0?.applying($1.change) }
    }

    private func send(_ request: JSONValue, _ change: FleetAllocation.Change, _ number: Int, for from: String?) async {
        // Another computer was chosen before it was sent: its `here` is not the one this was for.
        guard from == store.activeId else { return await load() }
        var refused: Notice?
        do {
            _ = try await store.remote().call(Channels.fleetSetAllocation, [request])
        } catch {
            refused = PhoneRefusal((error as? RelayError)?.message ?? "")?.message(computer: activeName).map(Notice.refused) ?? .notSaved
        }
        if from == store.activeId, from == computer {
            unanswered.removeAll { $0.number == number }
            if let refused { notice = refused } else { saved = saved?.applying(change) }
            show()
        }
        await load()
    }
}
