import AppIntents
import Foundation
import NekkoKit
import NekkoProtocol

/// "Ask my computer" for Shortcuts, Siri and Spotlight: starts a chat on the
/// active computer with its default model, without opening the app; the Lock
/// Screen card shows how it goes. iOS asks for an unlocked iPhone first, which
/// stands in for the app lock here: nothing from a chat is shown or read aloud.
struct AskComputerIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask my computer"
    static let description = IntentDescription("Start a chat with Nekko Agent on your computer.")
    static let openAppWhenRun = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Message", requestValueDialog: "What should your computer do?")
    var message: String

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let app = AppModel.shared
        let time = BackgroundTime("nekko.ask")
        defer { time.end() }
        app.start(force: true)
        app.store.resume()
        do {
            guard try await app.startChat(message) != nil else {
                return .result(dialog: "Pair a computer in Nekko Agent first.")
            }
        } catch {
            // Said, not thrown: Siri replaces a thrown error with words of its own.
            return .result(dialog: "\(error.localizedDescription)")
        }
        return .result(dialog: "Started on \(app.store.active?.name ?? "your computer").")
    }
}

/// "What needs me?": how many chats wait on you and how many are working,
/// answered from the widget's counts-only snapshot without opening the app,
/// so it says nothing the Home Screen widget wouldn't.
struct NeedsYouIntent: AppIntent {
    static let title: LocalizedStringResource = "What needs me?"
    static let description = IntentDescription("Hear how many chats on your computer need you or are working. Counts only.")
    static let openAppWhenRun = false

    init() {}

    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: "\(StatusSnapshot.load().spoken())")
    }
}

/// The Side button in Japan (iOS 26.2): people there can hold it to open this app
/// instead of Siri. Apple asks for the app in front with the microphone on, so it
/// opens a new chat in Talk. Needs the Side Button Access entitlement.
@available(iOS 26.2, *)
@AppIntent(schema: .assistant.activate)
struct TalkFromSideButtonIntent {
    static let supportedModes: IntentModes = .foreground

    @MainActor
    func perform() async throws -> some IntentResult {
        await AppModel.shared.talkInNewChat()
        return .result()
    }
}

/// `applicationName` is "Nekko Agent" or a short name from Info.plist (`INAlternativeAppNames`), so "Hey Nekko" works.
/// A phrase can't carry the message itself: Apple allows only an `AppEntity` or `AppEnum` in one, so Siri asks for it.
struct NekkoShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskComputerIntent(),
                    phrases: ["Ask \(.applicationName)", "\(.applicationName)", "Hey \(.applicationName)", "Hi \(.applicationName)", "Hello \(.applicationName)",
                              "Yo \(.applicationName)", "OK \(.applicationName)", "Tell \(.applicationName)", "Talk to \(.applicationName)",
                              "Ask my computer with \(.applicationName)", "Start a \(.applicationName) chat"],
                    shortTitle: "Ask my computer",
                    systemImageName: "desktopcomputer")
        AppShortcut(intent: NeedsYouIntent(),
                    phrases: ["What needs me in \(.applicationName)", "Check \(.applicationName)"],
                    shortTitle: "What needs me?",
                    systemImageName: "hand.raised")
    }
}

extension AppModel {
    /// Waits for the app lock to be passed. The lock screen may already be asking, so this
    /// watches the lock itself instead of the answer to one prompt. False after a minute.
    func passAppLock(within seconds: TimeInterval = 60) async -> Bool {
        guard prefs.appLock, lock.locked else { return true }
        let deadline = Date().addingTimeInterval(seconds)
        await lock.unlock()
        while lock.locked, Date() < deadline {
            do { try await Task.sleep(nanoseconds: 200_000_000) } catch { return false }
        }
        return !lock.locked
    }

    /// A new chat, already listening, once the app lock is passed. With no chat to
    /// make, open New chat, or pairing guidance if no chats can run yet.
    func talkInNewChat() async {
        backgroundReturn.cancel()
        guard await passAppLock() else { return }
        start(force: true)
        store.resume()
        guard let id = (try? await makeChat()) ?? nil else {
            sideButtonFallbackRequested = true
            return
        }
        talkIn = id
        openChat = id
    }

    /// A new chat on the active computer with its default model and `text` as
    /// the first message. Nil when no computer is paired.
    func startChat(_ text: String) async throws -> String? {
        guard let id = try await makeChat() else { return nil }
        let chat = ChatModel(sessionId: id, store: store)
        await chat.reload()
        try await chat.send(text)
        Haptics.tap()
        return id
    }

    /// An empty chat on the active computer with the model last picked for it, else
    /// its default. Nil when no computer is paired.
    private func makeChat() async throws -> String? {
        guard !store.computers.isEmpty else { return nil }
        let deadline = Date().addingTimeInterval(12)
        while store.conn != .online {
            if store.conn == .denied { throw RelayError("This phone is no longer paired.") }
            if Date() > deadline { throw RelayError("Couldn’t reach \(store.active?.name ?? "your computer").") }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        // The defaults arrive with the first refresh after connecting.
        if store.defaults.defaultModelId == nil { await store.refresh() }
        var provider = store.defaults.defaultProviderId
        var model = store.defaults.defaultModelId
        if let id = store.activeId, let last = prefs.lastModel[id], let r = last.range(of: "::") {
            provider = String(last[..<r.lowerBound])
            model = String(last[r.upperBound...])
        }
        guard let provider, let model, model != autoModelId else { throw RelayError("Choose a default model on your computer first.") }
        return try await store.createChat(providerId: provider, modelId: model, workspaceId: nil, mode: nil)
    }
}
