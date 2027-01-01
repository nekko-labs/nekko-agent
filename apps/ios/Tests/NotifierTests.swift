import NekkoProtocol
import UserNotifications
import XCTest
@testable import NekkoNative

@MainActor
final class NotifierTests: XCTestCase {
    final class Delivery: NotificationDelivery {
        var status = NotificationPermission(allowed: true, badges: true, sound: true)
        var requests: [UNNotificationRequest] = []
        var delivered: [String: UNNotificationRequest] = [:]
        var postOperations: [String] = []
        var badges: [Int] = []
        var holdBadge = false
        var gate: CheckedContinuation<Void, Never>?
        var inFlight = 0
        var maximumInFlight = 0
        func permission() async -> NotificationPermission { status }
        var refuses = false
        func add(_ request: UNNotificationRequest) async throws {
            if refuses { throw UNError(.notificationsNotAllowed) }
            requests.append(request)
            delivered[request.identifier] = request
            postOperations.append("add")
        }
        func removeDelivered(where matches: (UNNotificationRequest) -> Bool) async {
            postOperations.append("lookup")
            let ids = delivered.values.filter(matches).map(\.identifier)
            // The system lookup suspends; the next add must not interleave with removal.
            await Task.yield()
            for id in ids { delivered.removeValue(forKey: id) }
            postOperations.append("remove")
        }
        func setBadge(_ count: Int) async throws {
            inFlight += 1
            maximumInFlight = max(maximumInFlight, inFlight)
            badges.append(count)
            if holdBadge { await withCheckedContinuation { gate = $0 } }
            inFlight -= 1
        }
    }

    func testForegroundAttentionPresentsEvenWithoutAnOpenedChatTracker() {
        let notifier = Notifier(delivery: Delivery())
        XCTAssertTrue(notifier.presentation(.init(["kind": "needs-you"]), remote: false).contains(.banner))
        XCTAssertEqual(notifier.presentation(.init(["kind": "finished"]), remote: false), [])
        notifier.wants = { $0 != .needsYou }
        XCTAssertEqual(notifier.presentation(.init(["kind": "needs-you"]), remote: false), [])
        XCTAssertTrue(notifier.presentation(.init(["kind": "test"]), remote: false).contains(.banner))
        XCTAssertTrue(notifier.presentation(.init(["unsent": true]), remote: false).contains(.banner))
    }

    func testBadgesAreSerialAndClearAnAuthoritativeZero() async {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        var count: Int? = 2
        notifier.badgeCount = { count }
        delivery.holdBadge = true
        notifier.reconcileBadge()
        for _ in 0..<100 where delivery.gate == nil { await Task.yield() }
        XCTAssertNotNil(delivery.gate)
        count = 0
        notifier.reconcileBadge()
        XCTAssertEqual(delivery.badges, [2])
        delivery.holdBadge = false
        delivery.gate?.resume()
        delivery.gate = nil
        await notifier.finishBadgeWrites()
        XCTAssertEqual(delivery.badges, [2, 0])
        XCTAssertEqual(delivery.maximumInFlight, 1)
        count = nil
        notifier.reconcileBadge()
        await notifier.finishBadgeWrites()
        XCTAssertEqual(delivery.badges, [2, 0], "unknown never writes a partial count or a fabricated zero")
    }

    func testAPNsArrivalWithdrawsLocalAuthorityBeforeQueuedWrites() async {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        var count: Int? = 3
        notifier.badgeCount = { count }
        notifier.onRemote = { _ in count = nil }
        notifier.reconcileBadge()
        _ = notifier.presentation(.init(["kind": "needs-you", "tag": E2E.activityTag("s")]), remote: true)
        await notifier.finishBadgeWrites()
        XCTAssertTrue(delivery.badges.isEmpty)
    }

    func testAWaitingAutomationIsToldOnceWithoutSayingWhatItAsks() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        func run(_ id: String, _ asked: Int64) throws -> WaitingAutomation {
            try XCTUnwrap(WaitingAutomation.from(["runId": .string(id), "name": "Pay Dana", "step": "Send ¥1?", "hash": .string("h-" + id), "text": "Private",
                                                  "askedAt": .int(asked), "files": []]))
        }
        let now = Date(timeIntervalSince1970: 1_000_000)
        let runs = [try run("new", 999_990_000), try run("old", 999_000_000)]
        notifier.postWaiting(runs, computerId: "mac", now: now)
        notifier.postWaiting(runs, computerId: "mac", now: now)
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.count, 1)
        let note = try XCTUnwrap(delivery.requests.first?.content)
        for private_ in ["Dana", "¥1", "Private"] { XCTAssertFalse((note.title + note.body + "\(note.userInfo)").contains(private_)) }
        XCTAssertEqual(note.categoryIdentifier, "", "no answer from the lock screen")
        XCTAssertEqual(note.userInfo["kind"] as? String, PushKind.needsYou.rawValue)
        XCTAssertEqual(note.userInfo["tag"] as? String, E2E.activityTag("run:new"))
        XCTAssertEqual(note.userInfo["computerId"] as? String, "mac")
        XCTAssertNil(note.userInfo["sessionId"])
    }

    func testAutomationAndChatWaitsShareOneNotificationAndRetargetQuietly() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        let now = Date(timeIntervalSince1970: 1_000_000)
        func run(_ id: String, _ asked: Int64) throws -> WaitingAutomation {
            try XCTUnwrap(WaitingAutomation.from(["runId": .string(id), "hash": .string("h-" + id), "askedAt": .int(asked)]))
        }
        notifier.postWaiting([try run("first", 999_990_000), try run("second", 999_995_000)],
                             computerId: "mac", needsYouId: "entry", now: now)
        try postQuestion("chat", using: notifier)
        notifier.answered(tag: E2E.activityTag("chat"))
        notifier.answered(tag: E2E.activityTag("run:second"))
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.map(\.identifier), ["entry", "entry", "entry", "entry"])
        XCTAssertEqual(delivery.requests.map(\.content.subtitle), ["1 more waiting", "2 more waiting", "1 more waiting", ""])
        XCTAssertEqual(delivery.requests.map { $0.content.userInfo["tag"] as? String },
                       ["run:second", "chat", "run:second", "run:first"].map { Optional(E2E.activityTag($0)) })
        XCTAssertEqual(delivery.requests.map { $0.content.sound != nil }, [true, true, false, false])
        XCTAssertEqual(Set(delivery.delivered.keys), ["entry"])
        notifier.answered(tag: E2E.activityTag("run:first"))
        await notifier.finishPosts()
        XCTAssertTrue(delivery.delivered.isEmpty)
    }

    func testPermissionsPrefsAndPrivacyApplyToLocalDeliveryWithoutCapturedBadges() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        let event = try XCTUnwrap(AgentEvent.from(["type": "question", "sessionId": "s",
                                                  "request": ["callId": "q", "questions": [["question": "Private question", "options": []]]]]))
        notifier.post(event, chatTitle: "Private chat", computer: "Work Mac", hideContent: true, computerId: "fleet")
        await notifier.finishPosts()
        let note = try XCTUnwrap(delivery.requests.last?.content)
        XCTAssertEqual(note.title, "Work Mac")
        XCTAssertEqual(note.body, "Your computer has a question.")
        XCTAssertEqual(note.userInfo["computerId"] as? String, "fleet")
        XCTAssertNil(note.badge, "only the serialized badge writer owns a local badge")
        delivery.status = .init(allowed: false, badges: false, sound: false)
        notifier.post(.done(sessionId: "denied", messageId: nil), chatTitle: "Denied", computer: "Mac", hideContent: false)
        notifier.badgeCount = { 7 }
        notifier.reconcileBadge()
        await notifier.finishPosts()
        await notifier.finishBadgeWrites()
        XCTAssertEqual(delivery.requests.count, 1)
        XCTAssertTrue(delivery.badges.isEmpty)
        delivery.status = .init(allowed: true, badges: false, sound: false)
        notifier.wants = { $0 != .needsYou }
        notifier.post(event, chatTitle: "No", computer: "Mac", hideContent: false, computerId: "other")
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.count, 1)
        notifier.post(.done(sessionId: "quiet", messageId: nil), chatTitle: "Quiet", computer: "Mac", hideContent: false)
        await notifier.finishPosts()
        XCTAssertNil(delivery.requests.last?.content.sound)
    }

    /// 19 finished chats are one entry, under the id the relay's pushes use.
    func testFinishedChatsShareOneQuietNotificationPerComputer() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        func end(_ chat: String, failed: Bool = false, on computer: String = "mac") {
            let e: AgentEvent = failed ? .error(sessionId: chat, message: "rate limited") : .done(sessionId: chat, messageId: nil)
            notifier.post(e, chatTitle: "Chat \(chat)", computer: "Studio Mac", hideContent: false, computerId: computer, finishedId: "entry-\(computer)")
        }
        end("a"); end("b"); end("b"); end("c", failed: true); end("a", on: "pc")
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.map(\.identifier), ["entry-mac", "entry-mac", "entry-mac", "entry-pc"])
        XCTAssertEqual(delivery.requests.map(\.content.body), ["Finished on Studio Mac.", "2 chats finished", "2 chats finished, 1 stopped with an error", "Finished on Studio Mac."])
        XCTAssertTrue(delivery.requests.allSatisfy { $0.content.sound == nil })
        XCTAssertEqual(delivery.requests.map(\.content.interruptionLevel), [.passive, .passive, .active, .passive])
        XCTAssertEqual(delivery.requests[0].content.userInfo["sessionId"] as? String, "a", "one chat: a tap opens it")
        XCTAssertNil(delivery.requests[1].content.userInfo["sessionId"], "several: a tap opens the list")
        notifier.clearFinished()
        end("d")
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.last?.content.body, "Finished on Studio Mac.", "opening the app starts the count again")
    }

    /// Three waiting chats are one entry, under the id the relay's pushes use; an answer moves it on quietly.
    func testWaitingChatsShareOneNotificationThatAlwaysOpensOneThatWaits() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        func ask(_ chat: String) throws {
            let e = try XCTUnwrap(AgentEvent.from(["type": "question", "sessionId": .string(chat),
                                                   "request": ["callId": .string("q-" + chat), "questions": [["question": "Which?", "options": []]]]]))
            notifier.post(e, chatTitle: chat, computer: "Mac", hideContent: false, computerId: "mac", needsYouId: "entry")
        }
        try ask("a"); try ask("b"); try ask("c")
        notifier.answered(tag: E2E.activityTag("c"))
        notifier.answered(tag: E2E.activityTag("unknown"))
        notifier.answered(tag: E2E.activityTag("a"))
        notifier.answered(tag: E2E.activityTag("b"))
        await notifier.finishPosts()
        let posts = delivery.requests
        XCTAssertEqual(Set(posts.map(\.identifier)), ["entry"])
        XCTAssertEqual(posts.map(\.content.title), ["a", "b", "c", "b", "b"])
        XCTAssertEqual(posts.map(\.content.subtitle), ["", "1 more waiting", "2 more waiting", "1 more waiting", ""])
        XCTAssertEqual(posts.map { $0.content.sound != nil }, [true, true, true, false, false])
        XCTAssertEqual(posts.last?.content.userInfo["sessionId"] as? String, "b", "a tap opens one that waits")
        XCTAssertEqual(notifier.presentation(.init(try XCTUnwrap(posts.last).content.userInfo), remote: false), [.list])
    }

    private func postQuestion(_ chat: String, using notifier: Notifier) throws {
        let event = try XCTUnwrap(AgentEvent.from(["type": "question", "sessionId": .string(chat),
                                                  "request": ["callId": "q", "questions": [["question": "Which?", "options": []]]]]))
        notifier.post(event, chatTitle: chat, computer: "Mac", hideContent: false, computerId: "mac", needsYouId: "entry")
    }

    func testReplacementBeforeDismissalKeepsTheStillWaitingChat() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        try postQuestion("still waiting", using: notifier)
        try postQuestion("answered", using: notifier)
        await notifier.finishPosts()
        delivery.postOperations = []
        notifier.answered(tag: E2E.activityTag("answered"))
        await notifier.finishPosts()
        XCTAssertEqual(delivery.postOperations, ["add", "lookup", "remove"])
        XCTAssertEqual(delivery.delivered["entry"]?.content.title, "still waiting")
        XCTAssertEqual(delivery.delivered["entry"]?.content.userInfo[Notifier.quietKey] as? Bool, true)
    }

    func testSnapshotRemovalBeforeReplacementKeepsTheNewNotification() async throws {
        let delivery = Delivery()
        // An earlier push is delivered but absent from the app's local waiting list.
        let notifier = Notifier(delivery: delivery)
        // Seed the delivered entry directly so there are no pending local submissions.
        let stale = UNMutableNotificationContent()
        stale.userInfo = ["tag": E2E.activityTag("answered")]
        delivery.delivered["entry"] = UNNotificationRequest(identifier: "entry", content: stale, trigger: nil)
        notifier.keepWaiting("mac", id: "entry", tags: [E2E.activityTag("still waiting")])
        try postQuestion("still waiting", using: notifier)
        await notifier.finishPosts()
        XCTAssertEqual(delivery.postOperations, ["lookup", "remove", "add"])
        XCTAssertEqual(delivery.delivered["entry"]?.content.title, "still waiting")
    }

    /// iOS refused a timed request just after install, and the app still said it was shown (#4581).
    func testTheTestNotificationGoesOutAtOnceAndSaysWhenIOSRefusesIt() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        let shown = await notifier.postTest(computer: "Work Mac")
        XCTAssertTrue(shown)
        XCTAssertNil(try XCTUnwrap(delivery.requests.last).trigger)
        delivery.refuses = true
        let refused = await notifier.postTest(computer: "Work Mac")
        XCTAssertFalse(refused)
    }

    /// Only an MCP tool's approval offers "Always allow this tool", and that action
    /// opens the app (its save is signed with Face ID or the passcode).
    func testOnlyAnMcpApprovalOffersAlwaysAllow() async throws {
        let delivery = Delivery()
        let notifier = Notifier(delivery: delivery)
        func approval(_ id: String, _ name: String) throws -> AgentEvent {
            try XCTUnwrap(AgentEvent.from(["type": "tool_approval_required", "sessionId": .string("s_\(id)"),
                                           "call": ["id": .string(id), "name": .string(name), "input": [:]], "reason": "r", "severity": "high"]))
        }
        notifier.post(try approval("c1", "mcp__slack__post_message"), chatTitle: "Chat", computer: "Mac", hideContent: false)
        notifier.post(try approval("c2", "bash"), chatTitle: "Chat", computer: "Mac", hideContent: false)
        await notifier.finishPosts()
        XCTAssertEqual(delivery.requests.map(\.content.categoryIdentifier), [Notifier.mcpApprovalCategory, Notifier.approvalCategory])
        XCTAssertEqual(delivery.requests.map { $0.content.userInfo["callId"] as? String }, ["c1", "c2"])
        let categories = Notifier.categories()
        let mcp = try XCTUnwrap(categories.first { $0.identifier == Notifier.mcpApprovalCategory })
        XCTAssertEqual(mcp.actions.map(\.identifier), [Notifier.allowAction, Notifier.alwaysAllowAction, Notifier.denyAction])
        let always = try XCTUnwrap(mcp.actions.first { $0.identifier == Notifier.alwaysAllowAction })
        XCTAssertTrue(always.options.contains(.foreground), "opens the app, where Face ID can sign the save")
        XCTAssertTrue(always.options.contains(.authenticationRequired))
        let plain = try XCTUnwrap(categories.first { $0.identifier == Notifier.approvalCategory })
        XCTAssertEqual(plain.actions.map(\.identifier), [Notifier.allowAction, Notifier.denyAction])
    }

    func testFixtureUsesOnlyRecorderAndOpeningDoesNotResolvePending() async {
        let model = AttentionNotificationsFixtureModel()
        await model.seed()
        XCTAssertEqual(model.count, 2)
        XCTAssertEqual(model.delivery.badges.last, 2)
        model.opened = "Release plan"
        XCTAssertEqual(model.count, 2)
        model.answerActive()
        await model.notifier.finishBadgeWrites()
        XCTAssertEqual(model.delivery.badges.last, 1)
        model.remoteDismiss()
        await model.notifier.finishBadgeWrites()
        XCTAssertEqual(model.delivery.badges.last, 0)
        model.unknownPeer()
        await model.notifier.finishBadgeWrites()
        XCTAssertNil(model.count)
        XCTAssertEqual(model.delivery.badges.last, 0)
    }
}
