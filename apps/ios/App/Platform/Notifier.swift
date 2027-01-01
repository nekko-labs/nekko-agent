import Foundation
import NekkoKit
import NekkoProtocol
import UIKit
import UserNotifications

/// Local notifications for events that arrive while the app is in the
/// background but still connected, with Allow / Deny right on an approval.
/// Remote pushes from the relay are content-free ("a run finished") by design;
/// these local ones are built on the phone from the decrypted event, and say
/// less when the app lock is on. Every one, local or pushed, carries its kind
/// (`PushKind`) and the chat's opaque tag, so a needs-you notification can be
/// removed once it was handled anywhere (IO-30 dismissal sync).
@MainActor
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    nonisolated static let approvalCategory = "nekko.approval"
    /// An MCP tool's approval: Allow, Always allow this tool, Deny (decision 0054).
    nonisolated static let mcpApprovalCategory = "nekko.approval.mcp"
    nonisolated static let allowAction = "nekko.allow"
    nonisolated static let alwaysAllowAction = "nekko.alwaysAllow"
    nonisolated static let denyAction = "nekko.deny"
    /// `userInfo` key on the note that says an answer did not reach the computer.
    nonisolated static let unsentKey = "unsent"
    /// `userInfo` key on a needs-you notification that only moved on to the next chat: no banner.
    nonisolated static let quietKey = "quiet"

    var onApprove: ((_ sessionId: String, _ callId: String, _ allow: Bool) async -> Void)?
    /// "Always allow this tool": opens the chat, whose card saves the tool and allows the call.
    var onAlwaysAllow: ((_ sessionId: String, _ callId: String) -> Void)?
    var onOpen: ((_ sessionId: String) -> Void)?
    var onFocusComputer: ((String) -> Void)?
    var onOpenTag: ((String) -> Void)?
    /// A runner alert's tap: that computer's page (nil: the active computer's).
    var onOpenComputer: ((String?) -> Void)?
    var onRemote: ((NativeNotificationInfo) -> Void)?
    var wants: (PushKind) -> Bool = { _ in true }
    /// Read at submission time, never an enqueued per-computer count. Nil leaves APNs alone.
    var badgeCount: () -> Int? = { nil }
    private let delivery: NotificationDelivery
    private var badgeWrite: Task<Void, Never>?

    init(delivery: NotificationDelivery? = nil) {
        self.delivery = delivery ?? SystemNotificationDelivery()
        super.init()
    }

    func reconcileBadge() {
        let previous = badgeWrite
        badgeWrite = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            let permission = await self.delivery.permission()
            guard permission.badges, let count = self.badgeCount() else { return }
            do { try await self.delivery.setBadge(count) }
            catch { Log.push.error("Badge update failed: \(error.localizedDescription, privacy: .public)") }
        }
    }

    /// Test seam: wait for serialized badge submissions, not APNs device delivery.
    func finishBadgeWrites() async { await badgeWrite?.value }

    private var postWrite: Task<Bool, Never>?
    func finishPosts() async { _ = await postWrite?.value }

    @discardableResult
    private func enqueuePost(_ operation: @escaping @MainActor () async -> Bool) -> Task<Bool, Never> {
        let previous = postWrite
        let write = Task {
            _ = await previous?.value
            return await operation()
        }
        postWrite = write
        return write
    }

    /// The task's value is whether iOS took the notification.
    @discardableResult
    private func submit(_ content: UNMutableNotificationContent, identifier: String) -> Task<Bool, Never> {
        enqueuePost {
            let permission = await self.delivery.permission()
            let kind = (content.userInfo["kind"] as? String).flatMap(PushKind.init(rawValue:))
            guard permission.allowed, kind.map({ self.wants($0) }) ?? true else { return false }
            if !permission.sound { content.sound = nil }
            // Local notifications never carry a captured badge. One serial writer owns local counts.
            content.badge = nil
            do {
                // Never a timed trigger: iOS can refuse one just after the app is installed (#4581).
                try await self.delivery.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
                return true
            } catch {
                Log.push.error("Notification refused: \(error.localizedDescription, privacy: .public)")
                return false
            }
        }
    }

    /// Keep the lookup and removal together: an identifier can be reused by the next post.
    private func enqueueRemoval(where matches: @escaping (UNNotificationRequest) -> Bool) {
        enqueuePost {
            await self.delivery.removeDelivered(where: matches)
            return true
        }
    }

    private var lastPosted: [String: Date] = [:]

    func install() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(Self.categories())
    }

    /// Allow / Deny on an approval; an MCP tool's adds "Always allow this tool".
    nonisolated static func categories() -> Set<UNNotificationCategory> {
        let allow = UNNotificationAction(identifier: Self.allowAction, title: "Allow", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: Self.denyAction, title: "Deny", options: [.destructive])
        // Opens the app: saving the tool for the chat is signed with Face ID or the
        // passcode (a guarded option), which can't run behind a notification.
        let always = UNNotificationAction(identifier: Self.alwaysAllowAction, title: String(localized: "Always allow this tool"),
                                          options: [.foreground, .authenticationRequired])
        return [
            UNNotificationCategory(identifier: Self.approvalCategory, actions: [allow, deny], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: Self.mcpApprovalCategory, actions: [allow, always, deny], intentIdentifiers: [], options: []),
        ]
    }

    /// Asked after the first pairing, never at launch.
    func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /// Chats that ended since the app was last open, by computer.
    private var ended: [String: EndedChats] = [:]

    /// Chats and automations awaiting an answer, by computer, oldest first.
    private var waiting: [String: [(tag: String, content: UNMutableNotificationContent)]] = [:]
    private var waitingIds: [String: String] = [:]

    private func recordWaiting(_ content: UNMutableNotificationContent, tag: String, computerId: String, needsYouId: String?) {
        waiting[computerId, default: []].removeAll { $0.tag == tag }
        waiting[computerId, default: []].append((tag, content))
        if let needsYouId { waitingIds[computerId] = needsYouId }
    }

    private func showWaiting(_ computerId: String, quiet: Bool) {
        guard let all = waiting[computerId], let newest = all.last,
              let content = newest.content.mutableCopy() as? UNMutableNotificationContent else { return }
        let id = waitingIds[computerId] ?? "nekko.needs-you.\(computerId)"
        content.threadIdentifier = id
        if all.count > 1 { content.subtitle = String(localized: "\(all.count - 1) more waiting") }
        if quiet {
            content.sound = nil
            content.interruptionLevel = .passive
            content.userInfo[Self.quietKey] = true
        }
        submit(content, identifier: id)
    }

    /// The approval or question for this chat was handled (here, on the computer or on another
    /// device). Its notification goes, or moves on to a chat that still waits, without a sound.
    func answered(tag: String) {
        for (computerId, all) in waiting where all.contains(where: { $0.tag == tag }) {
            waiting[computerId] = all.filter { $0.tag != tag }
            showWaiting(computerId, quiet: true)
        }
        enqueueRemoval {
            $0.content.userInfo["tag"] as? String == tag && $0.content.userInfo["kind"] as? String == PushKind.needsYou.rawValue
        }
    }

    /// This computer said what waits (`tags`): its notification about anything else is out of date.
    /// A dismissal is a silent push, which iOS may hold back or drop.
    func keepWaiting(_ computerId: String, id: String?, tags: Set<String>) {
        for entry in waiting[computerId] ?? [] where !tags.contains(entry.tag) { answered(tag: entry.tag) }
        guard let id else { return }
        enqueueRemoval {
            $0.identifier == id && !(($0.content.userInfo["tag"] as? String).map(tags.contains) ?? false)
        }
    }

    /// `finishedId` and `needsYouId`: the relay's names for this computer's notifications about finished and waiting chats.
    func post(_ e: AgentEvent, chatTitle: String, computer: String, hideContent: Bool, computerId: String = "", finishedId: String? = nil,
              needsYouId: String? = nil) {
        guard let kind = PushKind.of(e) else { return }
        let content = UNMutableNotificationContent()
        content.threadIdentifier = e.sessionId
        content.userInfo = ["sessionId": e.sessionId, "kind": kind.rawValue, "tag": E2E.activityTag(e.sessionId), "computerId": computerId]
        content.title = hideContent ? computer : chatTitle
        switch e {
        case .approvalRequired(_, let a):
            content.body = hideContent ? "A tool needs your approval." : "Approve? \(Transcript.toolLabel(a.call))"
            content.categoryIdentifier = ChatModel.offersAlwaysAllow(a.call) ? Self.mcpApprovalCategory : Self.approvalCategory
            content.userInfo["callId"] = a.call.id
            content.interruptionLevel = .timeSensitive
            content.sound = .default
        case .question(_, let q):
            content.body = hideContent ? "Your computer has a question." : (q.questions.first?.question ?? "A question for you.")
            content.interruptionLevel = .timeSensitive
            content.sound = .default
        case .done:
            content.body = "Finished on \(computer)."
            content.interruptionLevel = .passive
        case .error(_, let message):
            if ["stopped", "aborted"].contains(message.lowercased()) { return }
            content.body = hideContent ? "Stopped with an error." : message
        default:
            return
        }
        // One notification per chat and kind at most every few seconds.
        let key = "\(computerId):\(e.sessionId):\(content.categoryIdentifier):\(content.body)"
        if let last = lastPosted[key], Date().timeIntervalSince(last) < 5 { return }
        lastPosted[key] = Date()
        guard kind == .finished || kind == .failed else {
            guard wants(kind) else { return }
            recordWaiting(content, tag: E2E.activityTag(e.sessionId), computerId: computerId, needsYouId: needsYouId)
            showWaiting(computerId, quiet: false)
            return
        }
        // One entry per computer, replaced each time and by the relay's pushes. It names a
        // chat while there is only one; with more it counts them, and a tap opens the list.
        let id = finishedId ?? "nekko.finished.\(computerId)"
        ended[computerId, default: EndedChats()].add(e.sessionId, failed: kind == .failed)
        content.threadIdentifier = id
        if let all = ended[computerId], all.count > 1 {
            content.title = computer
            content.body = Self.endedBody(all)
            content.userInfo = ["kind": kind.rawValue, "computerId": computerId]
        }
        submit(content, identifier: id)
    }

    /// "7 chats finished, 1 stopped with an error": the relay's words, for more than one chat.
    nonisolated static func endedBody(_ ended: EndedChats) -> String {
        let (done, failed) = (ended.finished.count, ended.failed.count)
        if failed == 0 { return String(localized: "\(done) chats finished") }
        if done == 0 { return String(localized: "\(failed) chats stopped with an error") }
        return done == 1 ? String(localized: "1 chat finished, \(failed) stopped with an error")
            : String(localized: "\(done) chats finished, \(failed) stopped with an error")
    }

    /// The app is open: its chat list says what finished, and the next count starts at one.
    func clearFinished() {
        ended = [:]
        Task { await Self.removeDelivered { [PushKind.finished.rawValue, PushKind.failed.rawValue].contains($0["kind"] as? String) } }
    }

    private nonisolated static func removeDelivered(_ matches: @Sendable ([AnyHashable: Any]) -> Bool) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().filter { matches($0.request.content.userInfo) }.map(\.request.identifier)
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    /// A fleet runner alert while connected out of sight. Every Mac in the organization sends
    /// the same one, so its identifier is the alert's tag and a second copy replaces the first.
    /// A tap opens the computer's page, where its CI runners are.
    func postRunner(id: String, title: String, body: String, computerId: String, hideContent: Bool) {
        let tag = E2E.runnerTag(id)
        let content = UNMutableNotificationContent()
        content.threadIdentifier = "nekko.runners"
        content.title = hideContent || title.isEmpty ? String(localized: "CI runner alert") : title
        content.body = hideContent || body.isEmpty ? String(localized: "A Mac in your organization needs a look.") : body
        content.sound = .default
        content.userInfo = ["kind": PushKind.runner.rawValue, "tag": tag, "computerId": computerId]
        submit(content, identifier: "nekko.runner.\(tag)")
    }

    /// Questions already told, so a list that changes again does not repeat them.
    private var toldQuestions: Set<String> = []

    /// Automations that wait for a yes, while connected out of sight (#5806). It names neither the automation nor
    /// what it asks, and has no buttons: a yes is only given in the app, below the whole question.
    func postWaiting(_ runs: [WaitingAutomation], computerId: String, needsYouId: String? = nil, now: Date = Date()) {
        guard wants(.needsYou) else { return }
        var added = false
        for run in runs where !toldQuestions.contains(run.hash) {
            toldQuestions.insert(run.hash)
            // One from before the app was connected was told by the computer's push.
            guard now.timeIntervalSince1970 * 1000 - Double(run.askedAt) < 120_000 else { continue }
            let tag = E2E.activityTag("run:" + run.runId)
            let content = UNMutableNotificationContent()
            content.title = String(localized: "An automation needs your yes")
            content.body = String(localized: "Open Nekko Agent to see what it asks.")
            content.sound = .default
            content.interruptionLevel = .timeSensitive
            content.userInfo = ["kind": PushKind.needsYou.rawValue, "tag": tag, "computerId": computerId]
            recordWaiting(content, tag: tag, computerId: computerId, needsYouId: needsYouId)
            added = true
        }
        if added { showWaiting(computerId, quiet: false) }
    }

    /// *Send a test notification* when the relay can't push: shown by the app. False when iOS refused it.
    func postTest(computer: String) async -> Bool {
        let content = UNMutableNotificationContent()
        content.title = "Nekko Agent"
        content.body = "Test notification: \(computer) reached this iPhone."
        content.sound = .default
        content.userInfo = ["kind": PushKind.test.rawValue]
        return await submit(content, identifier: "nekko.test.\(UUID().uuidString)").value
    }

    /// An Allow or Deny from outside the app did not reach the computer: say so,
    /// so the tool does not wait on an answer the user believes they gave. A tap
    /// opens the chat, where the approval card still waits.
    func postUnsent(sessionId: String, allow: Bool, why: String) {
        let content = UNMutableNotificationContent()
        content.threadIdentifier = sessionId
        content.title = allow ? "Allow not sent" : "Deny not sent"
        content.body = "\(why) Open the chat to answer again."
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        content.userInfo = ["sessionId": sessionId, Self.unsentKey: true]
        submit(content, identifier: "\(sessionId).unsent.\(UUID().uuidString)")
    }

    /// Whether notifications are allowed; asks when it was never asked (only after pairing).
    func ensurePermission() async -> Bool {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined: return await requestPermission()
        default: return false
        }
    }

    /// The approval or question for this chat was handled (here, on the computer
    /// or on another device): its needs-you notifications go, local or pushed.
    nonisolated static func dismissNeedsYou(tag: String) async {
        await removeDelivered { $0["tag"] as? String == tag && $0["kind"] as? String == PushKind.needsYou.rawValue }
    }

    func clear(sessionId: String) {
        answered(tag: E2E.activityTag(sessionId))
        Task {
            let center = UNUserNotificationCenter.current()
            let ids = await center.deliveredNotifications().filter { $0.request.content.threadIdentifier == sessionId }.map(\.request.identifier)
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions {
        let info = NativeNotificationInfo(notification.request.content.userInfo)
        return await presentation(info, remote: notification.request.trigger is UNPushNotificationTrigger)
    }


    func presentation(_ info: NativeNotificationInfo, remote: Bool) -> UNNotificationPresentationOptions {
        if remote { onRemote?(info) }
        let kind = info.kind.flatMap(PushKind.init(rawValue:))
        guard kind.map({ wants($0) }) ?? true else { return [] }
        // There is no opened-chat tracker. Attention must still reach someone
        // viewing an unrelated chat. Finished replies remain quiet in foreground.
        if info.quiet { return [.list] }
        let shown = kind == .needsYou || kind == .test || info.unsent
        return shown ? [.banner, .list, .sound] : []
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = NativeNotificationInfo(response.notification.request.content.userInfo)
        if response.notification.request.trigger is UNPushNotificationTrigger { await remoteReceived(info) }
        if info.kind == PushKind.runner.rawValue {
            // A pushed one has no computer: the one in use, whose page lists the fleet too.
            await openComputer(info.computerId)
            return
        }
        guard let sid = info.sessionId else {
            if let computerId = info.computerId { await focusComputer(computerId) }
            if let tag = info.tag { await openTag(tag) }
            return
        }
        if let computerId = info.computerId { await focusComputer(computerId) }
        let callId = info.callId
        let action = response.actionIdentifier
        if let callId, action == Self.alwaysAllowAction {
            await alwaysAllow(sid, callId)
        } else if let callId, action == Self.allowAction || action == Self.denyAction {
            // Awaited, not detached: returning tells iOS the action is handled, and
            // a backgrounded app may be suspended right after, mid-answer.
            await answer(sid, callId, allow: action == Self.allowAction)
        } else {
            await open(sid)
        }
    }

    private func remoteReceived(_ info: NativeNotificationInfo) { onRemote?(info) }
    private func focusComputer(_ id: String) { onFocusComputer?(id) }
    private func openTag(_ tag: String) { onOpenTag?(tag) }
    private func openComputer(_ id: String?) { onOpenComputer?(id) }

    private func answer(_ sessionId: String, _ callId: String, allow: Bool) async {
        await onApprove?(sessionId, callId, allow)
    }

    private func open(_ sessionId: String) { onOpen?(sessionId) }
    private func alwaysAllow(_ sessionId: String, _ callId: String) { onAlwaysAllow?(sessionId, callId) }
}

enum Haptics {
    @MainActor static func needsYou() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    @MainActor static func done() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    @MainActor static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
}
