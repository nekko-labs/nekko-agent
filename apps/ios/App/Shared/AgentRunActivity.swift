import ActivityKit
import AppIntents
import Foundation
import NekkoProtocol

/// The one Live Activity for all of the computer's chats, on the Lock Screen
/// and in the Dynamic Island. Shared by the app (which starts and updates it,
/// `RunActivities`) and the widget extension (which draws it, `LiveCardView`).
/// The state and its rules, including the tolerant decoder for relay pushes,
/// are `LiveCardState` in NekkoProtocol.
struct NekkoCardAttributes: ActivityAttributes, Equatable {
    typealias ContentState = LiveCardState

    var computerId: String
    var computerName: String
    /// What the card draws (no titles at Minimal, the reply line at Detailed).
    /// Fixed for the card's life: a level change ends the card and starts a new one.
    var level: LiveLevel
}

/// Where the intents below hand their work in the app's process. Nil in the
/// widget extension, where the buttons are drawn but never run.
@MainActor
enum IntentRouter {
    static var approve: (@MainActor @Sendable (_ sessionId: String, _ callId: String, _ allow: Bool) async -> Void)?
    static var review: (@MainActor @Sendable (_ sessionId: String, _ callId: String) async -> Void)?
    static var stop: (@MainActor @Sendable (_ sessionId: String) async -> Void)?
    // The card's buttons.
    static var focus: (@MainActor @Sendable (_ sessionId: String) async -> Void)?
    static var dismiss: (@MainActor @Sendable (_ sessionId: String) async -> Void)?
    static var talk: (@MainActor @Sendable (_ sessionId: String) async -> Void)?
    /// App-wide voice is explicitly scoped to the computer on the tapped card.
    static var talkToNekko: (@MainActor @Sendable (_ computerId: String) async -> Void)?
    static var finishTalk: (@MainActor @Sendable () async -> Void)?
    static var cancelTalk: (@MainActor @Sendable () async -> Void)?
}

/// Allow or deny the waiting tool call from the Lock Screen or the Dynamic
/// Island. A `LiveActivityIntent` runs in the app's process (iOS launches it in
/// the background if needed), which holds the relay connection.
struct AnswerApprovalIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Answer a tool approval"
    static let description = IntentDescription("Allow or deny the tool call your computer is waiting on.")
    static let isDiscoverable = false

    @Parameter(title: "Chat") var sessionId: String
    @Parameter(title: "Tool call") var callId: String
    @Parameter(title: "Allow") var allow: Bool

    init() {}

    init(sessionId: String, callId: String, allow: Bool) {
        self.sessionId = sessionId
        self.callId = callId
        self.allow = allow
    }

    func perform() async throws -> some IntentResult {
        await IntentRouter.approve?(sessionId, callId, allow)
        return .result()
    }
}

/// Allow from the Lock Screen: iOS asks for Face ID or the passcode first,
/// since allowing a tool runs it on the computer. (Deny and Stop only stop
/// something, so they stay one tap.) Before this, Allow on a locked phone
/// quietly did nothing.
struct AllowToolIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Allow a tool call"
    static let description = IntentDescription("Allow the tool call your computer is waiting on.")
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Chat") var sessionId: String
    @Parameter(title: "Tool call") var callId: String

    init() {}

    init(sessionId: String, callId: String) {
        self.sessionId = sessionId
        self.callId = callId
    }

    func perform() async throws -> some IntentResult {
        await IntentRouter.approve?(sessionId, callId, true)
        return .result()
    }
}

/// The card's first step: read the waiting call from the computer over the
/// encrypted connection and put it on the card, so Allow answers something the
/// user could read. Face ID or the passcode first, since it shows the command.
struct ReviewToolIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Review a tool call"
    static let description = IntentDescription("Show the tool call your computer is waiting on.")
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Chat") var sessionId: String
    @Parameter(title: "Tool call") var callId: String

    init() {}

    init(sessionId: String, callId: String) {
        self.sessionId = sessionId
        self.callId = callId
    }

    func perform() async throws -> some IntentResult {
        await IntentRouter.review?(sessionId, callId)
        return .result()
    }
}

struct StopRunIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop a running chat"
    static let isDiscoverable = false

    @Parameter(title: "Chat") var sessionId: String

    init() {}

    init(sessionId: String) { self.sessionId = sessionId }

    func perform() async throws -> some IntentResult {
        await IntentRouter.stop?(sessionId)
        return .result()
    }
}

/// Bring that chat into focus on the card. The card no longer has a button for it (a chip opens the chat, #1912).
struct FocusChatIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Show a chat on the card"
    static let isDiscoverable = false

    @Parameter(title: "Chat") var sessionId: String

    init() {}

    init(sessionId: String) { self.sessionId = sessionId }

    func perform() async throws -> some IntentResult {
        await IntentRouter.focus?(sessionId)
        return .result()
    }
}

/// The close button under a finished chat: take it off the card.
struct DismissChatIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Remove a finished chat from the card"
    static let isDiscoverable = false

    @Parameter(title: "Chat") var sessionId: String

    init() {}

    init(sessionId: String) { self.sessionId = sessionId }

    func perform() async throws -> some IntentResult {
        await IntentRouter.dismiss?(sessionId)
        return .result()
    }
}

/// The mic (Detailed), and "Send to" while listening (a second tap sends now):
/// listens until the first pause and sends the words to the chat (`TalkRunner`).
/// Face ID or the passcode first, since what is said is sent to the computer.
/// On iOS 17, without `AudioRecordingIntent`, the card's mic is a link that opens
/// the chat listening instead (`LiveCardView.listenURL`).
struct TalkToChatIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Talk to a chat"
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Chat") var sessionId: String

    init() {}

    init(sessionId: String) { self.sessionId = sessionId }

    func perform() async throws -> some IntentResult {
        await IntentRouter.talk?(sessionId)
        return .result()
    }
}

/// iOS 18 lets this intent start recording while the app is in the background; iOS
/// stops the recording unless a Live Activity is up, and the card it was tapped on is.
@available(iOS 18, *)
extension TalkToChatIntent: AudioRecordingIntent {}

/// App-wide voice from the card. Authentication precedes all microphone access.
struct TalkToNekkoIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Talk to Nekko"
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Computer") var computerId: String
    init() {}
    init(computerId: String) { self.computerId = computerId }
    func perform() async throws -> some IntentResult {
        await IntentRouter.talkToNekko?(computerId)
        return .result()
    }
}

@available(iOS 18, *)
extension TalkToNekkoIntent: AudioRecordingIntent {}

struct FinishTalkIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Finish listening"
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    init() {}
    func perform() async throws -> some IntentResult {
        await IntentRouter.finishTalk?()
        return .result()
    }
}

/// Cancel while listening: nothing is sent.
struct CancelTalkIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop listening"
    static let isDiscoverable = false

    init() {}

    func perform() async throws -> some IntentResult {
        await IntentRouter.cancelTalk?()
        return .result()
    }
}
