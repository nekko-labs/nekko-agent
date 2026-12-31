import Foundation
import NekkoProtocol
import Observation

/// The active computer's automations that wait for the owner's yes (#5806), and the answer.
/// Followed while a screen shows it: an answer given anywhere takes the question away here too.
@MainActor
@Observable
public final class WaitingAutomationsModel {
    public private(set) var runs: [WaitingAutomation] = []
    public private(set) var loaded = false
    /// False on a computer that can't be answered from a phone yet: the question is answered there.
    public private(set) var supported = true
    public private(set) var error: String?
    /// Whose questions these are: an answer never goes to another computer.
    public private(set) var computerId: String?

    private let store: ComputersStore
    @ObservationIgnored private var following: UUID?
    @ObservationIgnored private var reads = 0

    public init(store: ComputersStore) { self.store = store }

    public func load() async {
        reads += 1
        let read = reads
        let asked = store.activeId
        do {
            let list = WaitingAutomation.list(try await store.call(read: Channels.automationsWaiting))
            // A slow, older read must not bring back a question that is gone, nor show another computer's.
            guard read == reads, asked == store.activeId else { return }
            runs = list
            computerId = asked
            supported = true
            error = nil
        } catch {
            guard read == reads, asked == store.activeId else { return }
            if (error as? ChangeRefused)?.code == "channel-denied" {
                supported = false
                runs = []
                self.error = nil
            } else {
                self.error = error.localizedDescription
            }
        }
        loaded = true
    }

    public func follow() {
        guard following == nil else { return }
        following = store.subscribeAutomations { [weak self] in Task { await self?.load() } }
    }

    public func unfollow() {
        if let following { store.unsubscribeAutomations(following) }
        following = nil
    }

    /// Send the owner's answer to exactly `question`: signed (Face ID or the passcode), never queued for later.
    public func answer(_ question: WaitingAutomation, yes: Bool, text: String? = nil) async throws -> WaitingAutomation.Reply {
        guard store.conn == .online else { throw RelayError("Reconnect to answer. An answer is never sent later.") }
        guard computerId == store.activeId else { throw RelayError("This question is from another computer. Open it again.") }
        if yes && question.block != nil {
            throw RelayError("This phone can’t show all of it. Answer it on \(store.active?.name ?? "your computer").")
        }
        let reply = WaitingAutomation.Reply.from(
            try await store.call(guarded: Channels.workflowAnswer, [question.answer(yes: yes, edited: text)]))
        await load()
        return reply
    }

    /// Reads for the preview window: only this question's own files, by the path `link` gives them.
    public func files(of question: WaitingAutomation) -> PreviewLoader {
        let store = store
        let from = computerId
        let index = Dictionary(uniqueKeysWithValues: question.files.map { (Self.path($0), $0.id) })
        return PreviewLoader(read: { [weak store] request in
            guard let store, store.activeId == from else { throw RelayError("Not connected to a computer.") }
            // A page in the question can't pull in another file: that one was never asked about.
            guard request.channel == PreviewRequest.artifactChannel, let path = request.args.last?.string, let i = index[path] else {
                throw RelayError("Only the files in this question open here.")
            }
            return try await store.call(read: Channels.automationsFile, [.string(question.runId), .string(question.hash), .int(Int64(i))])
        })
    }

    private static func path(_ file: WaitingAutomation.File) -> String { "/\(file.id)/\(file.name)" }

    public static func link(_ file: WaitingAutomation.File) -> ChatPreviewLink {
        ChatPreviewLink(target: .artifact(path(file)), title: file.name,
                        detail: ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file), kind: ArtifactKind(path: file.name))
    }
}

extension ComputersStore {
    /// The questions waiting on one connected computer; none when it can't say.
    public func waitingAutomations(on computer: String) async -> [WaitingAutomation] {
        guard let caller = try? caller(computer), let v = try? await caller.call(Channels.automationsWaiting) else { return [] }
        return WaitingAutomation.list(v)
    }

    /// The question a notification's opaque tag stands for, on whichever connected computer has it.
    public func waitingAutomation(tag: String) async -> (computerId: String, runId: String)? {
        let others = computers.map(\.id).filter { $0 != activeId }
        for id in [activeId].compactMap({ $0 }) + others {
            if let run = await waitingAutomations(on: id).first(where: { E2E.activityTag("run:" + $0.runId) == tag }) { return (id, run.runId) }
        }
        return nil
    }
}
