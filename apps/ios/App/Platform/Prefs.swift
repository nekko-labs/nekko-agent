import Foundation
import NekkoKit
import NekkoProtocol
import Observation

enum PlanDisplay: String, CaseIterable, Identifiable {
    case full, balanced, one, hidden
    var id: Self { self }
    var label: String {
        switch self {
        case .full: String(localized: "Show full plan")
        case .balanced: String(localized: "Timeline and current step (default)")
        case .one: String(localized: "Timeline only")
        case .hidden: String(localized: "Hide entirely")
        }
    }
}

/// Settings → Accessibility → Reduce motion. `system` follows the iPhone's own
/// Reduce Motion; `always` keeps Nekko still even when it is off. There is no
/// "never": the app does not undo an iPhone that asked for less motion.
enum ReduceMotionChoice: String, CaseIterable, Identifiable {
    case system, always
    var id: Self { self }
    var label: String {
        switch self {
        case .system: String(localized: "Match iPhone")
        case .always: String(localized: "Always")
        }
    }
}

/// Phone-only, non-secret preferences (UserDefaults). Each is a plain stored
/// property so SwiftUI observes it; writes persist immediately.
@MainActor
@Observable
final class Prefs {
    /// `theme` that follows the computer's preset, mode and accent, like Android.
    static let matchComputer = "computer"

    /// The preset a theme choice draws: its own, or the computer's when it matches the computer.
    static func preset(_ choice: String, computer: Appearance?) -> ThemePreset? {
        ThemePreset.find(choice == matchComputer ? computer?.preset : choice)
    }

    private let d: UserDefaults

    /// `matchComputer` or a desktop preset id (`system` follows this iPhone).
    var planDisplay: PlanDisplay { didSet { d.set(planDisplay.rawValue, forKey: "planDisplay") } }
    var reduceMotion: ReduceMotionChoice { didSet { d.set(reduceMotion.rawValue, forKey: "reduceMotion") } }
    var theme: String { didSet { d.set(theme, forKey: "theme") } }
    /// Face ID / passcode on every open and every return. On by default.
    var appLock: Bool { didSet { d.set(appLock, forKey: "appLock") } }
    /// Haptics for approvals and questions (on), and for finished turns (off).
    var hapticNeedsYou: Bool { didSet { d.set(hapticNeedsYou, forKey: "hapticNeedsYou") } }
    var hapticDone: Bool { didSet { d.set(hapticDone, forKey: "hapticDone") } }
    /// Notifications per kind (IO-30): an approval or a question, a finished
    /// reply, a failed one. Local ones while the app is in the background but
    /// still connected, and the relay pushes only these kinds.
    var notifyNeedsYou: Bool { didSet { d.set(notifyNeedsYou, forKey: "notifyNeedsYou") } }
    var notifyFinished: Bool { didSet { d.set(notifyFinished, forKey: "notifyFinished") } }
    var notifyFailed: Bool { didSet { d.set(notifyFailed, forKey: "notifyFailed") } }
    /// A Mac in your organization went offline mid-job or a CI runner went into Error (decision 0064).
    var notifyRunners: Bool { didSet { d.set(notifyRunners, forKey: "notifyRunners") } }
    /// What the Live Activity card shows on the Lock Screen and in the Dynamic Island (None starts none).
    var liveActivityLevel: LiveLevel { didSet { d.set(liveActivityLevel.rawValue, forKey: "liveActivityLevel") } }
    /// The computer to connect to at launch; nil = the one used last.
    var defaultComputer: String? { didSet { d.set(defaultComputer, forKey: "defaultComputer") } }
    /// The chat list shows one computer's chats; nil = every paired computer's (2026-11-04).
    var chatsFilter: String? { didSet { d.set(chatsFilter, forKey: "chatsFilter") } }
    /// Dictation: the computer's Whisper when installed, else this iPhone's recognizer.
    var dictationOnComputer: Bool { didSet { d.set(dictationOnComputer, forKey: "dictationOnComputer") } }
    /// Dictation: hold the microphone to talk and let go to stop (IO-28), instead of tap to start and tap to stop.
    var dictationHold: Bool { didSet { d.set(dictationHold, forKey: "dictationHold") } }
    /// The first-use sheet for voice was closed, any way; a mic's first tap opens it until then.
    /// Its own key: people who saw the video that came before it get the sheet once.
    var voiceIntroSeen: Bool { didSet { d.set(voiceIntroSeen, forKey: "voiceSheetSeen") } }
    /// "Send your first prompt" was closed, any way; it opens once over the first ever new chat until then.
    var firstPromptIntroSeen: Bool { didSet { d.set(firstPromptIntroSeen, forKey: "firstPromptIntroSeen") } }
    /// A first message was seen sent, so New chat's connect checklist gives way to the note for good (#2921).
    var firstMessageSent: Bool { didSet { d.set(firstMessageSent, forKey: "firstMessageSent") } }
    /// New chat's connect checklist and note were closed (Undo reopens them).
    var connectChecklistClosed: Bool { didSet { d.set(connectChecklistClosed, forKey: "connectChecklistClosed") } }
    /// The GitHub star ask under the 10th and 50th reply (spec/platform/github-star-ask.md):
    /// prompts counted, asks shown, stopped. On this device only, never synced or sent.
    var starAsk: StarAsk { didSet { d.set(starAsk.encoded, forKey: StarAsk.key) } }
    /// The first run (IO-31) was finished or skipped; it never shows again.
    var onboarded: Bool { didSet { d.set(onboarded, forKey: "onboarded") } }
    /// Keep each computer's chat list (titles, times, folders) on this iPhone to show
    /// while the computer is unreachable. On unless the user turned it off (OF-9).
    /// Written only when the switch is flipped: the stored value is the user's choice.
    var keepChatList: Bool { didSet { d.set(keepChatList, forKey: "keepChatList") } }
    /// Keep the last chats opened (up to 20, 5 MB per computer, no photos) to read
    /// while the computer is unreachable (OF-5). On unless the user turned it off.
    var keepTranscripts: Bool { didSet { d.set(keepTranscripts, forKey: "keepTranscripts") } }
    /// Expert mode (2026-10-24): every control; Simple (the default) hides the
    /// ones `simpleChoices` and `SimpleMode` keep to Expert. Saved on this device only.
    var expertMode: Bool { didSet { d.set(expertMode, forKey: "expertMode") } }
    /// Settings > Simple mode: per control, Show, Expert only or Hide, where it
    /// differs from the default. Saved as JSON on this device only.
    var simpleChoices: [String: SimpleVisibility] { didSet { d.set(SimpleMode.encode(simpleChoices), forKey: "simpleChoices") } }
    /// Settings > Working steps: Smart (the default), Always show or Always fold, as on the desktop. This device only.
    var workingSteps: WorkingSteps { didSet { d.set(workingSteps.rawValue, forKey: "workingSteps") } }
    /// Where the floating pill sits: across the top (the default) or wherever it was
    /// dragged, or docked at a side. Saved on this device only.
    var pillPlacement: PillPlacement { didSet { d.set(pillPlacement.encoded, forKey: "pillPlacement") } }
    /// Chats whose "getting long" note was closed in Simple, newest last (at most 200).
    var longChatDismissed: [String] { didSet { d.set(longChatDismissed, forKey: "longChatDismissed") } }
    /// Per computer, the last model chosen for a new chat: `providerId::modelId`.
    var lastModel: [String: String] { didSet { d.set(lastModel, forKey: "lastModel") } }
    /// Per computer, concrete last-used choices, never a recommendation marker.
    var modelEfforts: [String: [String: String]] { didSet { d.set(modelEfforts, forKey: "modelEfforts") } }
    var lastEffort: [String: String] { didSet { d.set(lastEffort, forKey: "lastEffort") } }
    var lastTools: [String: String] { didSet { d.set(lastTools, forKey: "lastTools") } }
    /// Per computer, the last folder selected for a new chat. No entry means No folder.
    var lastFolder: [String: String] { didSet { d.set(lastFolder, forKey: "lastFolder") } }
    /// How the chat list is grouped, sorted and what it shows (the desktop Agents panel's view menu).
    var chatListView: ChatListView { didSet { d.set(chatListView.encoded, forKey: "chatListView") } }
    /// Explicitly opened chat groups, by stable group key. New groups start folded.
    /// Kept on this device across navigation and launches, never synced to a computer.
    var openedChatGroups: Set<String> { didSet { d.set(openedChatGroups.sorted(), forKey: "openedChatGroups") } }
    /// Per computer, the project groups' order as dragged on this iPhone (folder ids and `ChatGroup.general`).
    var groupOrder: [String: [String]] { didSet { d.set(groupOrder, forKey: "groupOrder") } }
    /// Per computer, the two panes on a folding phone or iPad (`PaneLayout` JSON, FD-3). Never leaves this iPhone.
    var paneLayouts: [String: Data] { didSet { d.set(paneLayouts, forKey: "paneLayouts") } }
    /// The one-time tip offering *Chat + Chat* was shown.
    var paneTipShown: Bool { didSet { d.set(paneTipShown, forKey: "paneTipShown") } }
    /// The note that the panes were made without a foldable to test on was dismissed (on this device).
    var foldNoteDismissed: Bool { didSet { d.set(foldNoteDismissed, forKey: "foldNoteDismissed") } }
    /// "Don't warn me again" on the YOLO warning (decision 0054). On this device
    /// only, not the computer's setting; Settings > Warn before YOLO turns it back off.
    var skipYoloWarning: Bool { didSet { d.set(skipYoloWarning, forKey: YoloWarning.skipKey) } }
    /// Settings → Beta → chats on this iPhone's own cloud providers: the user's choice, nil
    /// until one is made (`PhoneProviders.betaOn` decides the first value). This device only.
    var phoneCloudBeta: Bool? { didSet { d.set(phoneCloudBeta, forKey: PhoneProviders.betaKey) } }

    init(defaults: UserDefaults = .standard) {
        d = defaults
        planDisplay = defaults.string(forKey: "planDisplay").flatMap(PlanDisplay.init(rawValue:)) ?? .balanced
        reduceMotion = defaults.string(forKey: "reduceMotion").flatMap(ReduceMotionChoice.init(rawValue:)) ?? .system
        // bool(forKey:) also reads `-key YES|NO` launch arguments (UI tests).
        func flag(_ k: String, _ fallback: Bool) -> Bool { defaults.object(forKey: k) == nil ? fallback : defaults.bool(forKey: k) }
        theme = d.string(forKey: "theme").flatMap { $0 == Self.matchComputer || ThemePreset.find($0) != nil ? $0 : nil } ?? Self.matchComputer
        appLock = flag("appLock", true)
        hapticNeedsYou = flag("hapticNeedsYou", true)
        hapticDone = flag("hapticDone", false)
        // Before per-kind switches there was one, `notify`: its value is each one's default.
        let notify = flag("notify", true)
        notifyNeedsYou = flag("notifyNeedsYou", notify)
        notifyFinished = flag("notifyFinished", notify)
        notifyFailed = flag("notifyFailed", notify)
        notifyRunners = flag("notifyRunners", notify)
        // Before levels there was one switch, and app lock kept chat text off the Lock Screen.
        // The first level is stored, so turning app lock off later doesn't change it.
        if let level = defaults.string(forKey: "liveActivityLevel").flatMap(LiveLevel.init(rawValue:)) {
            liveActivityLevel = level
        } else {
            let first: LiveLevel = !flag("liveActivities", true) ? .none : flag("appLock", true) ? .minimal : .standard
            liveActivityLevel = first
            defaults.set(first.rawValue, forKey: "liveActivityLevel")
        }
        defaultComputer = d.string(forKey: "defaultComputer")
        chatsFilter = d.string(forKey: "chatsFilter")
        dictationOnComputer = flag("dictationOnComputer", true)
        dictationHold = flag("dictationHold", false)
        voiceIntroSeen = flag("voiceSheetSeen", false)
        // UI test runs start with it seen, so it never covers a test's new chat; a test opts in with `-firstPromptIntroSeen NO`.
        firstPromptIntroSeen = flag("firstPromptIntroSeen", ProcessInfo.processInfo.arguments.contains("-uiTestReset"))
        firstMessageSent = flag("firstMessageSent", false)
        // Closed in UI test runs like the intro, so it never moves a test's new chat; opt in with `-connectChecklistClosed NO`.
        connectChecklistClosed = flag("connectChecklistClosed", ProcessInfo.processInfo.arguments.contains("-uiTestReset"))
        // UI test runs never see the star ask, whatever earlier runs counted, unless a test
        // opts in with `-starAskPrompts N` (that many prompts already counted, no ask shown yet).
        if Self.uiTestRun {
            starAsk = defaults.object(forKey: "starAskPrompts") == nil ? .never : StarAsk(prompts: max(0, defaults.integer(forKey: "starAskPrompts")))
        } else {
            starAsk = StarAsk.parse(d.string(forKey: StarAsk.key))
        }
        onboarded = flag("onboarded", false)
        expertMode = flag("expertMode", false)
        simpleChoices = SimpleMode.parse(d.string(forKey: "simpleChoices"))
        workingSteps = WorkingSteps.parse(d.string(forKey: "workingSteps"))
        pillPlacement = PillPlacement.parse(d.string(forKey: "pillPlacement"))
        longChatDismissed = d.stringArray(forKey: "longChatDismissed") ?? []
        lastModel = d.dictionary(forKey: "lastModel") as? [String: String] ?? [:]
        modelEfforts = d.dictionary(forKey: "modelEfforts") as? [String: [String: String]] ?? [:]
        lastEffort = d.dictionary(forKey: "lastEffort") as? [String: String] ?? [:]
        lastTools = d.dictionary(forKey: "lastTools") as? [String: String] ?? [:]
        lastFolder = d.dictionary(forKey: "lastFolder") as? [String: String] ?? [:]
        chatListView = ChatListView.parse(d.data(forKey: "chatListView"))
        openedChatGroups = Set(d.stringArray(forKey: "openedChatGroups") ?? [])
        groupOrder = d.dictionary(forKey: "groupOrder") as? [String: [String]] ?? [:]
        paneLayouts = d.dictionary(forKey: "paneLayouts") as? [String: Data] ?? [:]
        paneTipShown = flag("paneTipShown", false)
        foldNoteDismissed = flag("foldNoteDismissed", false)
        skipYoloWarning = flag(YoloWarning.skipKey, false)
        // Also read from `-phoneCloudBeta YES|NO` launch arguments (UI tests).
        phoneCloudBeta = defaults.object(forKey: PhoneProviders.betaKey) == nil ? nil : defaults.bool(forKey: PhoneProviders.betaKey)
        // On unless the user turned them off: an install that never touched a switch has nothing stored.
        func choice(_ k: String) -> Bool? { defaults.object(forKey: k) == nil ? nil : defaults.bool(forKey: k) }
        keepChatList = OfflineSetting.isOn(stored: choice("keepChatList"))
        keepTranscripts = OfflineSetting.isOn(stored: choice("keepTranscripts"))
    }

    /// Launched by a UI test (`-uiTestReset` or a `-uiTest…` fixture).
    private static let uiTestRun = ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("-uiTest") }

    /// A prompt sent from a chat screen got its finished reply: counts it, and says
    /// whether that reply carries the star ask. Its ask is used up now, so ignoring
    /// the card is Not now.
    func starAskAfterReply() -> Bool {
        let (next, show) = starAsk.afterReply()
        starAsk = next
        return show
    }

    /// Star on GitHub or Don't ask again: never asked again on this device.
    func stopStarAsk() { starAsk = starAsk.stop() }

    /// Whether a Simple mode control is on screen in the current mode.
    func shows(_ id: String, localModelLoaded: Bool = false, changes: Bool = false, pr: Bool = false) -> Bool {
        SimpleMode.shown(id, expert: expertMode, simpleChoices, context: SimpleContext(localModel: localModelLoaded, changes: changes, pr: pr))
    }

    func dismissLongChat(_ chatId: String) {
        guard !longChatDismissed.contains(chatId) else { return }
        longChatDismissed = Array((longChatDismissed + [chatId]).suffix(200))
    }

    func newChatEffort(computer: String?, model: String, settings: PcSettings) -> Effort {
        let saved = computer.flatMap { modelEfforts[$0]?[model] }.flatMap(Effort.init(rawValue:))
        let legacy = computer.flatMap { lastEffort[$0] }.flatMap(Effort.init(rawValue:))
        return Effort.effective(saved ?? legacy ?? settings.effort, for: model)
    }

    func newChatTools(computer: String?, settings: PcSettings) -> PcSettings.ChatMode {
        computer.flatMap { lastTools[$0] }.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? settings.effectiveMode
    }

    /// A saved draft wins, including an explicit No folder, over the fresh-chat default.
    func newChatFolder(computer: String?, draft: Draft) -> String? {
        draft.isEmpty ? computer.flatMap { lastFolder[$0] } : draft.workspaceId
    }

    func wants(_ kind: PushKind) -> Bool {
        switch kind {
        case .needsYou: return notifyNeedsYou
        case .finished: return notifyFinished
        case .failed: return notifyFailed
        case .runner: return notifyRunners
        case .test: return true
        }
    }

    /// What the relay is asked to push.
    var pushKinds: [PushKind] { PushKind.choosable.filter(wants) }

    /// The panes last used with `computerId`, else the first-open default (*Chats + Chat*).
    func paneLayout(_ computerId: String?) -> PaneLayout {
        computerId.flatMap { PaneLayout.parse(paneLayouts[$0]) } ?? .standard
    }

    func setPaneLayout(_ layout: PaneLayout, for computerId: String?) {
        guard let computerId, let data = layout.encoded, paneLayouts[computerId] != data else { return }
        paneLayouts[computerId] = data
    }
}
