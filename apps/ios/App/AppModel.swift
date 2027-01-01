import Foundation
import NekkoKit
import NekkoProtocol
import Observation
import UIKit
import UserNotifications
import WidgetKit

/// The app's root object: the computers store plus the iOS glue around it
/// (Keychain, lifecycle, network changes, haptics, notifications, Live
/// Activities, push, deep links, the app lock). One per process.
@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    let keychain: KeychainStore
    let prefs: Prefs
    let store: ComputersStore
    /// The user's words and voice commands, the computer's or this phone's own.
    let voice: VoiceListsModel
    /// Files and loopback pages the agent linked, read for the preview window and cards (#1095).
    let previews: PreviewLoader
    /// Nekko Cloud sign-in and end-to-end encrypted sync (its own Keychain service).
    let cloud: CloudSync
    /// Files opened from a Nekko Cloud share link, kept one per share and listed in Library (#4729).
    let shared: SharedWithYou
    /// Changing shared files, and others' edits to this iPhone's own (#5733).
    let sharedEdits: SharedEdits
    /// This iPhone as a place chats run, on its own cloud providers (decision 0050).
    let phone: PhoneChats
    /// GitHub, Linear, Jira and the rest, connected on this iPhone itself (decision 0058).
    let connectors: ConnectorsModel
    private let connectorKeychain: KeychainStore
    private let cloudKeychain: KeychainStore
    private let cloudKey: CloudDeviceKey
    let lock: AppLock
    let notifier = Notifier()
    let chatLists = ChatListFiles()
    /// The recent chats kept to read offline (OF-5).
    let transcriptFiles = TranscriptFiles()
    /// Drafts and the outbox, per computer.
    let offlineFiles: OfflineFileStore
    private let activities = RunActivities()
    /// Listening and Talk per chat, kept while a rotation rebuilds the screen that shows them (#6077).
    let voices = VoiceSessions()
    /// The card's mic: its own microphone use, apart from any composer's (they share one microphone).
    private let cardDictation = Dictation()
    /// Nekko in CarPlay (`CarPlaySceneDelegate`): what the driver's words do, and the Results list.
    @ObservationIgnored private(set) lazy var car: CarSession = makeCar()
    /// The car's microphone, apart from the composer's and the card's: phone-first.
    @ObservationIgnored let carDictation = Dictation()
    private let talker = NekkoVoiceRunner()
    private let voiceDispatcher = NekkoVoiceDispatcher()
    private var voiceComputerId: String?
    /// Background time for a card voice capture and its delivery after the intent returns.
    private var talkTime: UIBackgroundTaskIdentifier = .invalid
    /// Made in `start()`, with its handlers.
    private var network: NetworkWatcher?
    private var started = false
    /// The repeating Nekko Cloud sync that keeps the account's computers current.
    private var reachSync: Task<Void, Never>?
    private var foreground = true
    /// Computers whose needs-you notification was not compared with what waits since the app was opened.
    private var uncheckedWaits: Set<String> = []
    var backgroundReturn = BackgroundReturn()
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    /// A pairing link opened from a QR / deep link, waiting for the user's confirmation.
    var pendingLink: PairingLink?
    /// A chat to open (notification tap, Live Activity tap, `nekko-agent://chat/<id>`).
    var openChat: String? { didSet { if openChat != nil { backgroundReturn.cancel() } } }
    /// A computer's page to open (a CI runner alert's tap).
    var openComputer: String? { didSet { if openComputer != nil { backgroundReturn.cancel() } } }
    /// A waiting run whose question to open (its notification's tap).
    var openQuestion: String? { didSet { if openQuestion != nil { backgroundReturn.cancel() } } }
    /// The latest notification tap still looking for what it is about.
    private var tagLookup: Task<Void, Never>?
    /// `nekko-agent://chat/<id>?listen=1` (the card's mic on iOS 17): that chat's composer starts listening once.
    var listenIn: String?
    /// New chat just made this chat to talk in: its message box starts Talk as it appears.
    var talkIn: String?
    /// `nekko-agent://chat/<id>?alwaysAllow=<call id>` (the notification's or the
    /// Live Activity's "Always allow this tool"): that chat's approval card runs
    /// its own "Always allow" once, for that call only.
    var alwaysAllowIn: AlwaysAllowRequest?
    struct AlwaysAllowRequest: Equatable { var chatId: String; var callId: String }
    /// The first message typed on New chat, scoped to the computer and chat that will send it.
    struct FirstMessageKey: Hashable { var computerId: String; var sessionId: String }
    var firstMessages: [FirstMessageKey: UnsentPrompt] = [:]
    /// The chat New chat has just made, until its first message has settled at the top (`ChatStartStage`).
    var chatStart: ChatStart?
    /// Text shared from another app (the share extension), waiting for New chat to take it.
    var sharedText: String?
    /// The last crash, written up and waiting for an answer (`CrashOffer`). Kept on disk: iOS hands it
    /// over once, and that can be a launch in the background that nobody sees.
    var crashNote = UserDefaults.standard.string(forKey: "crashNote") { didSet { UserDefaults.standard.set(crashNote, forKey: "crashNote") } }
    /// `nekko-agent://library/shared?id=&k=` (a share page's Open in Nekko Agent): show Library once, where the
    /// shared file's card and then the file itself show.
    var openLibrary = false
    /// `nekko-agent://new` (the Control Center control): open New chat once.
    var newChatRequested = false
    /// The Side button could not start Talk; show New chat or pairing guidance once.
    var sideButtonFallbackRequested = false
    enum ComposerEntry { case text, photos }
    /// One-shot intent on the existing new-chat route; never a second draft.
    var composerEntry: ComposerEntry?
    /// Files attached in New chat. Kept here, not in its screen, so turning the phone or minimizing keeps them.
    var newChatFiles = FileTray()
    /// What the requested New chat starts as (a photo or video chat from a chat's + menu); nil is an agent.
    /// Taken by New chat when it opens, like `newChatRequested`.
    var newChatKind: NewChatKind?

    /// Open New chat once, as `kind`.
    func requestNewChat(_ kind: NewChatKind = .agent) {
        newChatKind = kind == .agent ? nil : kind
        newChatRequested = true
    }
    /// "Nekko, open settings" from a chat's dictation: show Settings once.
    var openSettings = false
    /// A tap on the banner's *Pair again* when the pairing key no longer
    /// matches: push PairView once so the user can rescan the code without
    /// digging through Settings.
    var openPair = false
    /// First run, step 3 (IO-31): shown right after the first pairing, where
    /// notification permission is asked.
    var showNotificationStep = false
    /// The computer that was just paired: the celebration shows over everything
    /// until it is dismissed (PairSuccessView), then the first run goes on.
    var justPaired: String?
    /// A computer just paired over Tailscale: after the celebration, the
    /// remaining Tailscale steps are checked live (TailscaleSetupView).
    var tailscaleSetup: String?
    /// The step-up sheet's question (SK-6), while the store waits for the owner's answer.
    private(set) var stepUpRequest: StepUpRequest?
    private var stepUpAnswer: CheckedContinuation<StepUpProof?, Never>?
    /// A safety exit waiting for its confirmation (SK-8).
    var safetyAsk: SafetyAsk?
    /// What a safety exit did, said once.
    var safetyNotice: String?
    private let shareInbox = ShareInbox(defaults: UserDefaults(suiteName: StatusSnapshot.appGroup) ?? .standard)

    init() {
        // Streamed text is folded into the chat once per display frame (#3387).
        ChatModel.defaultDeltaInterval = 1 / Double(max(30, min(120, UIScreen.main.maximumFramesPerSecond)))
        let keychain = KeychainStore()
        #if DEBUG
        // UI tests start from a fresh install; the Keychain outlives uninstalling the app.
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset"), !NativeFixtureRoute.isolated { keychain.wipe() }
        #endif
        let prefs = Prefs()
        let deviceName = UIDevice.current.name
        let offlineFiles = OfflineFileStore()
        #if DEBUG
        // UI tests start without drafts, waiting prompts or saved chats left from an earlier run.
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") {
            offlineFiles.removeAll()
            ChatListFiles().removeAll()
            TranscriptFiles().removeAll()
        }
        #endif
        self.keychain = keychain
        self.prefs = prefs
        self.offlineFiles = offlineFiles
        let computers = ComputersStore(
            store: keychain,
            makeConnection: { RelayClient(config: $0, transport: URLSessionTransport(), prober: HealthProber(), presence: HTTPRoomPresence()) },
            deviceName: { deviceName },
            app: Bundle.main.bundleIdentifier,
            offlineFiles: offlineFiles,
            // Every paired computer stays connected, for the chat list across all of them (2026-11-04).
            stayConnected: true)
        // Change actions (IO-33) are signed in the Secure Enclave behind Face ID or the passcode.
        computers.changeSigner = SecureEnclaveChangeSigner(store: keychain)
        // Every relay HELLO is signed with this iPhone's device key (decision 0036), without asking.
        computers.helloSigner = SecureEnclaveHelloSigner(store: keychain)
        store = computers
        voice = VoiceListsModel(store: computers, defaults: .standard)
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { voice.forget() }
        previews = ProcessInfo.processInfo.arguments.contains("-uiTestPreviews")
            ? PreviewLoader(read: PreviewEvidenceFixture.read)
            : PreviewLoader(store: computers)
        #else
        previews = PreviewLoader(store: computers)
        #endif
        let cloudKeychain = KeychainStore(service: "dev.nekkolabs.nekkoagent.cloud")
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { cloudKeychain.wipe() }
        if ProcessInfo.processInfo.arguments.contains("-uiTestCloudAccount") {
            cloudKeychain.set("cloud.token", "fixture-token")
            cloudKeychain.set("cloud.state", """
            {"account":{"id":"fixture-account","email":"alex@example.com","plan":"pro","canSync":false},"keysAccount":"fixture-account","deviceId":null,"keyId":null,"recoveryPublic":null,"accountRecord":null,"cursor":0,"revisions":{},"waiting":false,"zReady":null,"zCatchup":null,"machines":false}
            """)
        }
        #endif
        let key = CloudDeviceKey(store: cloudKeychain)
        self.cloudKeychain = cloudKeychain
        cloudKey = key
        let libraryFiles = LibraryFileStore()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { libraryFiles.removeAll() }
        #endif
        cloud = CloudSync(api: Self.cloudURL, secrets: cloudKeychain, files: offlineFiles, deviceLabel: deviceName,
                          libraryFiles: libraryFiles, key: { try key.get() })
        // Not the account's: a copy opened from a link stays through sign-out, until Remove from Library.
        let sharedFiles = LibraryFileStore(folder: "SharedWithYou")
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { sharedFiles.removeAll() }
        #endif
        shared = SharedWithYou(files: sharedFiles, index: offlineFiles)
        sharedEdits = SharedEdits(cloud: cloud, copies: shared)
        sharedEdits.live = URLSessionTransport()
        // Its keys have a Keychain service of their own, apart from the pairing keys.
        let phoneKeychain = KeychainStore(service: "dev.nekkolabs.nekkoagent.phone-providers")
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { phoneKeychain.wipe() }
        #endif
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestPhoneProvider") {
            // A provider that answers inside the simulator, with no network or real key.
            let fixture = PhoneChats(secrets: phoneKeychain, files: offlineFiles, http: FixturePhoneHTTP())
            if fixture.providers.isEmpty { _ = try? fixture.add(kind: "anthropic", label: "Fixture Claude", baseUrl: nil, key: "fixture-key") }
            phone = fixture
        } else {
            phone = PhoneChats(secrets: phoneKeychain, files: offlineFiles, http: URLSessionPhoneHTTP())
        }
        #else
        phone = PhoneChats(secrets: phoneKeychain, files: offlineFiles, http: URLSessionPhoneHTTP())
        #endif
        // Connector tokens have a Keychain service of their own too (decision 0058).
        let connectorKeychain = KeychainStore(service: "dev.nekkolabs.nekkoagent.phone-connectors")
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReset") { connectorKeychain.wipe() }
        #endif
        self.connectorKeychain = connectorKeychain
        connectors = ConnectorsModel(secrets: connectorKeychain, files: offlineFiles, http: URLSessionPhoneHTTP())
        lock = AppLock(enabled: prefs.appLock)
        #if DEBUG
        // What the share extension leaves behind, without driving another app's share sheet.
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-uiTestShare"), i + 1 < args.count { shareInbox.offer(args[i + 1]) }
        // First run's step 3 without pairing a computer first.
        if args.contains("-uiTestNotificationStep") { showNotificationStep = true }
        // The pairing celebration without pairing a computer first.
        if args.contains("-uiTestPairSuccess") { justPaired = "ui-test" }
        if args.contains("-uiTestTailscaleSetup") { tailscaleSetup = "ui-test" }
        #endif
        // The beta setting: off for a new install, on for one that already used chats on this iPhone.
        let phoneBeta = PhoneProviders.betaOn(stored: prefs.phoneCloudBeta, hasAnything: phone.hasAnything)
        if prefs.phoneCloudBeta == nil && phoneBeta { prefs.phoneCloudBeta = true }
        phone.available = phoneBeta
        // A file the computer can't give right now opens from the copy Nekko Cloud synced here.
        previews.synced = { [weak self] path in
            guard let self, let computer = self.store.active,
                  let entry = LibraryMatch.ownCopy(for: path, in: self.cloud.libraryEntries, computerId: computer.id, computerName: computer.name),
                  let url = self.cloud.libraryURL(entry) else { return nil }
            return try? Data(contentsOf: url)
        }
        if NativeFixtureRoute.isolated { return }
        store.outbox.canConfirm = { [weak self] in
            guard let self else { return false }
            return self.foreground && UIApplication.shared.applicationState != .background && !(self.prefs.appLock && self.lock.locked)
        }
        // Here, not in `start()`: a tap on the card can launch the app in the
        // background, locked, and the card needs no connection to answer it.
        activities.level = { [weak self] in self?.prefs.liveActivityLevel ?? .none }
        // The counts cover every chat the chat list shows (each paired computer's and this
        // iPhone's), so the card agrees with the list; the card stays the active computer's.
        activities.source = { [weak self] in
            guard let self, self.store.summariesLoaded, let c = self.store.active else { return nil }
            let phoneChats = self.phone.available ? self.phone.summaries : []
            return .init(summaries: self.store.chats(on: nil) + phoneChats,
                         activity: self.store.activity(on: nil).merging(self.phone.activity) { a, _ in a },
                         computerId: c.id, computerName: c.name,
                         scope: cardScope(computerName: c.name, computers: self.store.computers.count, phoneChats: !phoneChats.isEmpty))
        }
        // The computer builds the same card for the relay to push: it hears these too.
        IntentRouter.focus = { [weak self] sid in await self?.focusCard(sid) }
        IntentRouter.dismiss = { [weak self] sid in
            self?.activities.dismiss(sid)
            await self?.tellCard(dismiss: sid)
        }
        wireTalk()
        activities.onCardToken = { [weak self] token in self?.cardTokenArrived(token) }
        SystemCard.watch(adopt: { [weak self] card in self?.activities.adopt(card) },
                         startToken: { [weak self] token in self?.store.cardStartToken = token })
        #if DEBUG
        // Once on screen: ActivityKit starts a card only from the foreground.
        if ProcessInfo.processInfo.arguments.contains("-uiTestLiveCard") {
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                self?.activities.showSample(.sample)
            }
        }
        #endif
        watchCard()
        watchCardLevel()
    }

    /// The relay connection opens only after the first unlock (when the lock is
    /// on), or when the user acted on a system surface (notification action,
    /// Live Activity button): `force`.
    func start(force: Bool = false) {
        guard !NativeFixtureRoute.isolated else { return }
        guard !started, force || !(prefs.appLock && lock.locked) else { return }
        started = true
        Task { await sharedEdits.sendUnsent() }
        notifier.install()
        notifier.onApprove = { [weak self] sid, callId, allow in await self?.answerApproval(sid, callId, allow) }
        notifier.onOpen = { [weak self] sid in self?.openChat = sid }
        notifier.onAlwaysAllow = { [weak self] sid, callId in self?.handle(url: LiveCardView.alwaysAllowURL(sid, callId: callId)) }
        IntentRouter.approve = { [weak self] sid, callId, allow in await self?.answerApproval(sid, callId, allow) }
        IntentRouter.review = { [weak self] sid, callId in await self?.reviewCall(sid, callId) }
        IntentRouter.stop = { [weak self] sid in await self?.stopChat(sid) }
        phone.onAcceptedSend = { [weak self] in
            if self?.foreground == true { Haptics.tap() }
        }
        phone.onReplyCompleted = { [weak self] in self?.replyCompleted() }
        store.onComputerEvent = { [weak self] id, e in self?.onEvent(e, computerId: id) }
        // Out of sight only, like a finished reply: the computer page shows the runners.
        store.onRunnerAlert = { [weak self] computerId, id, title, body in
            guard let self, !self.foreground, self.prefs.wants(.runner) else { return }
            self.notifier.postRunner(id: id, title: title, body: body, computerId: computerId, hideContent: self.prefs.appLock)
        }
        notifier.onFocusComputer = { [weak self] id in
            guard let self, id != self.store.activeId, self.store.computers.contains(where: { $0.id == id }) else { return }
            self.store.connect(id)
        }
        notifier.onOpenTag = { [weak self] tag in
            guard let self else { return }
            self.tagLookup?.cancel()
            if !self.openChat(tag: tag) { self.tagLookup = Task { await self.openQuestion(tag: tag) } }
        }
        // Out of sight only: in the app, the Automations list shows it.
        store.onAutomationWaiting = { [weak self] computerId in
            guard let self, !self.foreground, self.prefs.wants(.needsYou) else { return }
            Task {
                let runs = await self.store.waitingAutomations(on: computerId)
                self.notifier.postWaiting(runs, computerId: computerId, needsYouId: self.store.needsYouNotificationId(computerId))
            }
        }
        notifier.onOpenComputer = { [weak self] id in
            guard let self else { return }
            let known = id.flatMap { id in self.store.computers.first { $0.id == id } }
            if let known, known.id != self.store.activeId { self.store.connect(known.id) }
            self.openComputer = known?.id ?? self.store.activeId
        }
        notifier.onRemote = { [weak self] info in self?.receivedRemoteNotification(info) }
        notifier.wants = { [weak self] kind in kind == .test || self?.prefs.wants(kind) == true }
        notifier.badgeCount = { [weak self] in
            guard let self else { return nil }
            return self.prefs.notifyNeedsYou ? self.store.attentionCount : 0
        }
        watchBadge()
        publishVoiceReadiness()
        Task { await refreshNotificationPermission() }
        // A mode raise the computer wants a security key or a code for (SK-6).
        store.stepUpPrompt = { [weak self] request in await self?.askStepUp(request) }
        store.pushKinds = [] // Permission is reconciled asynchronously before enrollment.
        store.onAttentionRead = { [weak self] id in self?.checkWaits(on: id) }
        store.onDismiss = { [weak self] tag in self?.notifier.answered(tag: tag) }
        WatchBridge.shared.start()
        watchWidget()
        let network = NetworkWatcher(
            onFirst: { [weak self] path in Task { @MainActor in self?.store.networkKnown(path) } },
            onChange: { [weak self] path in Task { @MainActor in self?.store.networkChanged(path) } })
        network.start()
        self.network = network
        if prefs.keepChatList { store.chatListCache = chatLists }
        if prefs.keepTranscripts { store.transcriptCache = transcriptFiles }
        store.load(preferredId: prefs.defaultComputer)
        watchAccountComputers()
        if !store.computers.isEmpty { registerForPush() }
        // Paired but never onboarded: closed on the first run's last step (iOS hasn't
        // asked yet: show it again), or paired before the first run existed (done).
        if !prefs.onboarded && !store.computers.isEmpty {
            Task {
                let asked = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus != .notDetermined
                if asked { prefs.onboarded = true } else { showNotificationStep = true }
            }
        }
    }

    /// Once per opening: take down a needs-you notification that was answered elsewhere.
    private func checkWaits(on id: String) {
        guard foreground, uncheckedWaits.remove(id) != nil else { return }
        Task {
            guard let tags = await store.waitingTags(on: id) else { return }
            notifier.keepWaiting(id, id: store.needsYouNotificationId(id), tags: tags)
        }
    }

    private func openChat(tag: String) -> Bool {
        guard let id = store.chat(tag: tag) else { return false }
        store.focus(chat: id)
        openChat = id
        return true
    }

    /// The tag names no known chat: a waiting automation's question, or a chat not listed yet. Looked for once
    /// the app is unlocked and a computer answers, for a short while.
    private func openQuestion(tag: String) async {
        var tries = 0
        while tries < 30, !Task.isCancelled {
            if !(prefs.appLock && lock.locked) {
                tries += 1
                if openChat(tag: tag) { return }
                if store.conn == .online, let found = await store.waitingAutomation(tag: tag), !Task.isCancelled {
                    if found.computerId != store.activeId { store.connect(found.computerId) }
                    openQuestion = found.runId
                    return
                }
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    // MARK: The account's computers (decision 0128)

    /// Computers of this iPhone's Nekko Cloud account connect with no pairing: their `reach` records come from sync,
    /// which runs here, on launch, on foreground and every few minutes while the app is open, not only from the Cloud screens.
    private func watchAccountComputers() {
        store.accountLink = { [weak self] in self?.cloud.accountLink() }
        store.accountCatchUp = { [weak self] in await self?.cloud.syncQuietly() }
        cloud.onReachChange = { [weak self] records in Task { await self?.store.applyReach(records) } }
        // What was kept from the last sync shows at once; the sync below refreshes it.
        Task { await store.applyReach(cloud.reach) }
        reachSync?.cancel()
        reachSync = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if self.foreground { await self.cloud.syncQuietly() }
                try? await Task.sleep(for: .seconds(CloudSync.backgroundEvery))
            }
        }
    }

    // MARK: Lifecycle

    func didBecomeActive() {
        guard !NativeFixtureRoute.isolated else { return }
        backgroundReturn.activate()
        foreground = true
        notifier.clearFinished()
        uncheckedWaits = Set(store.computers.map(\.id))
        endBackgroundTask()
        OutboxRefresh.cancel()
        if started {
            store.nudge()
            // A chat waiting for Face ID could not ask for it in the background.
            if !store.outbox.unconfirmed.isEmpty { store.flushOutbox() }
            Task { await cloud.syncQuietly() }
            // Edits to shared files that an earlier run could not send: made offline, or cut short.
            Task { await sharedEdits.sendUnsent() }
            publishVoiceReadiness()
            Task { await refreshNotificationPermission() }
        }
        takeShare()
    }

    /// Moves a share from the extension to New chat. It waits while no computer
    /// is paired (it expires on its own); once read it is gone from the App Group.
    func takeShare() {
        guard store.ready, !store.computers.isEmpty, let text = shareInbox.take() else { return }
        backgroundReturn.cancel()
        sharedText = text
    }

    func didEnterBackground() {
        guard !NativeFixtureRoute.isolated else { return }
        backgroundReturn.depart()
        foreground = false
        // A `?listen=1` not taken by now is stale: listening never starts later by itself.
        listenIn = nil
        talkIn = nil
        // Nor does an "Always allow" left untaken run later by itself.
        alwaysAllowIn = nil
        // Whoever was in the app has seen what stopped: the card moves on, here and in the computer's pushes.
        if !(prefs.appLock && lock.locked), activities.markSeen() { Task { await store.cardAction(seen: true) } }
        lock.didEnterBackground(enabled: prefs.appLock)
        // What is typed is on disk before iOS may end the app.
        store.drafts.flush()
        if !store.outbox.items.isEmpty { OutboxRefresh.schedule() }
        // A little time to deliver an approval or a finished turn as a notification:
        // a healthy socket stays open for the grace (IO-20), then closes before
        // iOS would suspend it; the same background task covers it, no new mode.
        // UIKit calls the expiration handler on the main thread and needs the task
        // ended before it returns, or it ends the app: no hop, no Task.
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "nekko.relay") { [weak self] in
            MainActor.assumeIsolated {
                Log.background.notice("Background time ran out: suspending the relay connection")
                self?.store.suspend()
                self?.endBackgroundTask()
            }
        }
        store.enterBackground(grace: Self.backgroundGrace)
    }

    /// How long a healthy socket outlives an app switch (Orca keeps about as long).
    static let backgroundGrace: TimeInterval = 30

    /// A background refresh: connect, deliver what waits, and ask for another
    /// try if anything is left. True when the outbox is empty.
    func deliverInBackground() async -> Bool {
        // Delivering what the user already wrote is not reading chats: the app lock doesn't hold it.
        start(force: true)
        guard !store.outbox.items.isEmpty else { return true }
        let waiting = store.outbox.items.count
        if store.conn != .online { store.reconnect() }
        let online = await waitOnline(seconds: 20)
        if online { await store.outbox.flush() }
        // One that waits for Face ID can only go once the app is open.
        let done = store.outbox.items.allSatisfy { store.outbox.unconfirmed.contains($0.id) }
        Log.background.info("Background delivery: \(waiting, privacy: .public) waiting, online \(online, privacy: .public), \(self.store.outbox.items.count, privacy: .public) left")
        if !done { OutboxRefresh.schedule() }
        return done
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    // MARK: Home Screen widget

    /// Keeps the widget's snapshot (counts only) in step with the store.
    private func watchWidget() {
        withObservationTracking {
            publishWidget()
        } onChange: { [weak self] in
            Task { @MainActor in self?.watchWidget() }
        }
    }

    private func publishWidget() {
        let snapshot = StatusSnapshot(
            computer: store.active?.name, online: store.conn == .online,
            needsYou: store.needsYouCount, running: store.runningCount, at: .now,
            waiting: store.outbox.count
        )
        if snapshot.save() {
            WidgetCenter.shared.reloadTimelines(ofKind: StatusSnapshot.kind)
            WatchBridge.shared.send(snapshot)
        }
    }

    // MARK: Live Activity card

    /// Rebuilds the card whenever the chat list, who is running, the computer or the level changes.
    private func focusCard(_ sid: String) async {
        activities.focus(sid)
        await tellCard(focus: sid)
    }

    /// A tap on the card, from a phone that may be suspended or locked: wait for
    /// the connection (as `stopChat` does), so the next push does not undo it.
    private func tellCard(focus: String? = nil, dismiss: String? = nil) async {
        start(force: true)
        store.resume()
        guard await waitOnline(seconds: 10) else { return }
        await store.cardAction(focus: focus, dismiss: dismiss)
    }

    private func voiceScopeAllowed(_ id: String) -> Bool {
        activities.card?.attributes.computerId == id &&
        NekkoVoiceScope.permits(computerId: id, activeId: store.activeId, state: store.state(of: id))
    }

    /// Authenticated app-wide voice. Never routes plain speech to focusId and never
    /// publishes the captured transcript. Delivery is distinct from completion.
    private func wireTalk() {
        talker.capture = { [weak self] in
            guard let self, let id = self.voiceComputerId,
                  self.voiceScopeAllowed(id) else { throw CancellationError() }
            self.start(force: true)
            self.store.resume()
            // Away from the app iOS holds a permission prompt until it opens: refuse instead of waiting.
            self.cardDictation.promptsAllowed = UIApplication.shared.applicationState == .active
            self.cardDictation.onCaptureState = { [weak self] open in
                if open { self?.talker.captureOpened() } else { self?.talker.captureClosed() }
            }
            self.cardDictation.onSpeech = { [weak self] in self?.talker.heardSpeech() }
            return try await self.cardDictation.captureOnce(store: self.store, computerId: id)
        }
        talker.describe = { [weak self] error in
            guard (error as? DictationError) == .needsPermission else { return nil }
            self?.publishVoiceReadiness()
            return LiveCardVoice.micNeeded
        }
        talker.finish = { [weak self] in self?.cardDictation.stopListening() }
        talker.discard = { [weak self] in self?.cardDictation.discard() }
        talker.onCancel = { [weak self] in self?.voiceDispatcher.cancel() }
        talker.routeWithCommit = { [weak self] text, permit in
            guard let self, let id = self.voiceComputerId, permit.isCurrent,
                  self.voiceScopeAllowed(id),
                  let card = self.activities.card, card.attributes.computerId == id else {
                return "Not sent. Card scope changed. Open app."
            }
            let loaded = id == self.store.activeId ? self.store.summariesLoaded : self.store.peers[id]?.loaded == true
            let context = NekkoVoiceDispatcher.Context(
                computerId: id, computerName: card.state.scope ?? card.attributes.computerName,
                online: self.store.state(of: id) == .online, loaded: loaded,
                card: card.state,
                targets: self.store.chats(on: id).filter { !$0.archived }.map { .init(id: $0.id, name: $0.title) })
            switch self.voiceDispatcher.dispatch(text, context: context) {
            case .message(let reply): return reply
            case .send(let computerId, let sid, let message):
                // Outbox is active-computer scoped. Do not change the user's selection
                // or accidentally enqueue to another computer during a suspension.
                guard self.store.activeId == computerId else {
                    return "Not sent. Open app on this computer to send."
                }
                let confirmedName = context.targets.first { $0.id == sid }?.name
                let delivered = try await CardVoiceDelivery.send(
                    outbox: self.store.outbox, sessionId: sid, text: message, permit: permit,
                    waitOnline: { await self.waitOnline(seconds: 10) },
                    allowed: {
                        NekkoVoiceScope.permitsDelivery(
                            computerId: computerId, activeId: self.store.activeId,
                            cardComputerId: self.activities.card?.attributes.computerId,
                            state: self.store.state(of: computerId),
                            targets: self.store.chats(on: computerId).map {
                                .init(id: $0.id, name: $0.title, archived: $0.archived)
                            }, sessionId: sid, confirmedName: confirmedName)
                    })
                guard self.store.activeId == computerId else {
                    return "Delivery not confirmed. Computer changed. Open app to review the original computer's outbox."
                }
                return delivered ? "Sent to the confirmed chat. Not completed. Open app for progress." : "Queued, not sent yet. Open app to review delivery."
            }
        }
        talker.show = { [weak self] listening, reply in self?.activities.talk(listening: listening, heard: reply) }
        IntentRouter.talkToNekko = { [weak self] computerId in
            guard let self else { return }
            // This path is invoked only by authenticated recording intents.
            guard UIApplication.shared.isProtectedDataAvailable,
                  self.activities.card?.attributes.computerId == computerId else {
                self.voiceDispatcher.cancel()
                self.activities.talk(listening: false, heard: "Not sent. Unlock iPhone and open app to try voice.")
                return
            }
            // Do not mutate the scope of a capture already in flight.
            if self.voiceComputerId != nil {
                if self.voiceComputerId == computerId { self.talker.finishListening() }
                return
            }
            // A Lock Screen tap can't show the microphone prompt (iOS holds it until the app
            // opens, and the tap would seem dead): say so; the card's button then opens the app to ask.
            let foreground = UIApplication.shared.applicationState == .active
            if !foreground, !Dictation.micGranted {
                self.publishVoiceReadiness()
                self.activities.talk(listening: false, heard: LiveCardVoice.micNeeded)
                return
            }
            self.voiceComputerId = computerId
            self.beginTalkTime()
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.talker.talk()
                self.voiceComputerId = nil
                self.endTalkTime()
            }
            // Return once the microphone is open (or the attempt ended), not after the whole
            // capture and delivery: the card's Finish speaking and Cancel are intents of their
            // own and must not wait behind this one. A start that never opens the mic gives up.
            let deadline = Date().addingTimeInterval(foreground ? 60 : 15)
            while self.voiceComputerId == computerId,
                  !self.talker.busy || self.talker.isStarting {
                if Date() >= deadline {
                    self.talker.cancel(message: "Not sent. The microphone didn’t start. Open app to try again.")
                    break
                }
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        // Compatibility with a card drawn before this update: ignore its chat id.
        IntentRouter.talk = { [weak self] _ in
            guard let id = self?.activities.card?.attributes.computerId else { return }
            await IntentRouter.talkToNekko?(id)
        }
        IntentRouter.finishTalk = { [weak self] in self?.talker.finishListening() }
        IntentRouter.cancelTalk = { [weak self] in self?.talker.cancel() }
    }

    /// Keeps the app running through a card capture and its delivery after the
    /// intent returns. UIKit needs the task ended before its expiration handler returns.
    private func beginTalkTime() {
        endTalkTime()
        talkTime = UIApplication.shared.beginBackgroundTask(withName: "nekko.talk") { [weak self] in
            MainActor.assumeIsolated {
                self?.talker.cancel(message: "Not sent. iOS ended listening. Open app to try again.")
                self?.endTalkTime()
            }
        }
    }

    private func endTalkTime() {
        guard talkTime != .invalid else { return }
        UIApplication.shared.endBackgroundTask(talkTime)
        talkTime = .invalid
    }

    /// Tells the card whether Talk to Nekko can open the microphone without a prompt
    /// (`VoiceReadiness`), and redraws it when that changed.
    private func publishVoiceReadiness() {
        if VoiceReadiness.save(micGranted: Dictation.micGranted) { activities.redraw() }
    }

    /// The card's **Allow microphone** (`nekko-agent://voice`): ask for the microphone
    /// (and speech recognition, used when the computer can't transcribe) now, in the
    /// app, where iOS shows the prompts; open Settings when it was turned off there.
    func setUpCardVoice() async {
        // The link can arrive just before the scene is active; a prompt needs it active.
        for _ in 0..<20 where UIApplication.shared.applicationState != .active {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        let result = await Dictation.requestCardVoicePermissions()
        publishVoiceReadiness()
        switch result {
        case .ready:
            activities.talk(listening: false, heard: "Microphone on. Tap Talk to Nekko on the card.")
        case .openedSettings:
            activities.talk(listening: false, heard: "Microphone is off for Nekko Agent. Turn it on in Settings.")
        case .refused:
            activities.talk(listening: false, heard: "Microphone not allowed. Nothing recorded.")
        }
    }

    /// The composer of `chatId` takes a waiting `?listen=1` once: only for a chat the
    /// phone's list has, and never behind the app lock.
    func takeListen(_ chatId: String) -> Bool {
        guard let id = listenIn, id == chatId, !(prefs.appLock && lock.locked) else { return false }
        guard store.summaries.contains(where: { $0.id == id }) else {
            if store.summariesLoaded { listenIn = nil }
            return false
        }
        listenIn = nil
        return true
    }

    func takeTalk(_ chatId: String) -> Bool {
        guard talkIn == chatId, !(prefs.appLock && lock.locked) else { return false }
        talkIn = nil
        return true
    }

    /// The approval card of `chatId` takes a waiting "Always allow" once, for the
    /// call it was asked for only, and never behind the app lock. The card then
    /// does what its own button does: the save asks for Face ID or the passcode,
    /// and nothing is allowed unless the save went through.
    func takeAlwaysAllow(_ chatId: String, callId: String) -> Bool {
        guard let want = alwaysAllowIn, want.chatId == chatId, want.callId == callId, !(prefs.appLock && lock.locked) else { return false }
        alwaysAllowIn = nil
        return true
    }

    /// The card's push token. A card the relay started can wake the app in the
    /// background (locked, so `start` never ran): connect just to register the
    /// token, as `deliverInBackground` does, and let the connection close as that does.
    private func cardTokenArrived(_ token: String?) {
        Log.push.info("Live Activity push token \(token == nil ? "cleared" : "arrived", privacy: .public), connection \(String(describing: self.store.conn), privacy: .public)")
        store.cardToken = token
        guard token != nil, store.conn != .online else { return }
        Task {
            // Registering a token is not reading chats: the app lock doesn't hold it.
            start(force: true)
            if store.conn != .online { store.reconnect() }
            _ = await waitOnline(seconds: 20)
        }
    }

    /// The level goes to the relay and the computer (`ComputersStore.cardLevel`).
    private func watchCardLevel() {
        store.cardLevel = withObservationTracking { prefs.liveActivityLevel } onChange: { [weak self] in
            Task { @MainActor in self?.watchCardLevel() }
        }
    }

    private func watchCard() {
        withObservationTracking {
            activities.refresh()
        } onChange: { [weak self] in
            Task { @MainActor in self?.watchCard() }
        }
    }

    // MARK: Events → haptics, notifications, Live Activities

    private func replyCompleted() {
        if foreground, prefs.hapticDone { Haptics.done() }
    }

    private func onEvent(_ e: AgentEvent, computerId: String) {
        let computer = store.computers.first { $0.id == computerId }
        // Every computer's runs: the card counts the whole chat list.
        activities.onEvent(e)
        switch e {
        case .approvalRequired, .question:
            if foreground, prefs.hapticNeedsYou { Haptics.needsYou() }
        case .done:
            replyCompleted()
        default:
            break
        }
        // Only currently listed chats and enabled kinds. Attention also reaches an unrelated foreground chat.
        guard let kind = PushKind.of(e), (!foreground || kind == .needsYou), prefs.wants(kind),
              let chat = store.chatForNotification(e.sessionId, kind: kind, on: computerId) else { return }
        notifier.post(e, chatTitle: chat.title.isEmpty ? "Chat" : chat.title, computer: computer?.name ?? "Your computer",
                      hideContent: prefs.appLock, computerId: computerId, finishedId: store.finishedNotificationId(computerId),
                      needsYouId: store.needsYouNotificationId(computerId))
    }

    /// From a notification action or a Live Activity button: wait for the
    /// connection (the app may have just been woken), then answer. Callers
    /// await it, and it holds background time until the answer is sent, so iOS
    /// does not suspend the app mid-answer. A failure is posted as a
    /// notification rather than dropped: the user believes they answered.
    func answerApproval(_ sessionId: String, _ callId: String, _ allow: Bool) async {
        // Allowing a tool from outside the app needs an unlocked phone (the
        // notification action asks for it; a Lock Screen button may not).
        Log.approval.info("\(allow ? "Allow" : "Deny", privacy: .public) from outside the app for chat \(sessionId, privacy: .private(mask: .hash))")
        if allow && !UIApplication.shared.isProtectedDataAvailable {
            Log.approval.notice("Allow not sent: the phone is locked")
            notifier.postUnsent(sessionId: sessionId, allow: allow, why: "Allowing a tool needs your iPhone unlocked.")
            return
        }
        let time = BackgroundTime("nekko.approval")
        defer { time.end() }
        start(force: true)
        store.focus(chat: sessionId)
        store.resume()
        guard await waitOnline(seconds: 10), let r = try? store.remote() else {
            Log.approval.error("Answer not sent: no connection within 10 s (\(String(describing: self.store.conn), privacy: .public))")
            notifier.postUnsent(sessionId: sessionId, allow: allow, why: "Couldn’t reach \(store.active?.name ?? "your computer").")
            return
        }
        do {
            _ = try await r.call(Channels.toolApprove, [.string(sessionId), .string(callId), .bool(allow)])
        } catch {
            Log.approval.error("Answer not sent: \(error.localizedDescription)")
            notifier.postUnsent(sessionId: sessionId, allow: allow, why: "\(store.active?.name ?? "Your computer") didn’t take it: \(error.localizedDescription)")
            return
        }
        Log.approval.info("Answer delivered")
        notifier.clear(sessionId: sessionId)
        await store.refreshAttention()
        activities.answered(sessionId, callId)
    }

    /// **Review** on the card: read the waiting call from the computer and draw it on
    /// the card, which then offers Allow for that call only. The card's own pushes
    /// never carry it, since they pass the relay and Apple in the clear (decision 0065).
    func reviewCall(_ sessionId: String, _ callId: String) async {
        func failed(_ why: String) {
            Log.approval.notice("Review not shown: \(why, privacy: .public)")
            activities.review(nil, in: sessionId)
            notifier.postUnsent(sessionId: sessionId, allow: true, why: why)
        }
        guard UIApplication.shared.isProtectedDataAvailable else { return failed("Reviewing a tool needs your iPhone unlocked.") }
        let time = BackgroundTime("nekko.review")
        defer { time.end() }
        activities.review(CardReview(callId: callId, phase: .reading), in: sessionId)
        start(force: true)
        store.focus(chat: sessionId)
        store.resume()
        guard await waitOnline(seconds: 10), let r = try? store.remote(),
              let pending = try? await r.call(Channels.chatPending, [], timeout: 10)
        else { return failed("Couldn’t reach \(store.active?.name ?? "your computer").") }
        await store.refreshAttention()
        guard let approval = PendingInput.map(pending)[sessionId]?.approval else {
            // Answered meanwhile, on the computer or another phone.
            return activities.answered(sessionId, callId)
        }
        activities.waiting(sessionId, on: approval)
        // The computer rates it: a high-risk call is answered in the app, whatever the card said.
        let review: CardReview? = approval.severity == .high ? nil
            : approval.call.id == callId ? CardReview.of(approval.call) : CardReview(callId: approval.call.id, phase: .changed)
        activities.review(review, in: sessionId)
        activities.refresh(urgent: true)
    }

    func stopChat(_ sessionId: String) async {
        start(force: true)
        store.resume()
        guard await waitOnline(seconds: 10), let r = try? store.remote() else { return }
        _ = try? await r.call(Channels.chatAbort, [.string(sessionId)])
    }

    private func waitOnline(seconds: Double) async -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while store.conn != .online {
            if store.conn == .denied || Date() > deadline { return false }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return true
    }

    // MARK: Pairing, links, push

    /// `nekko-agent-pair:?relay=…` (QR / camera), `https://…/?relay=…` (web
    /// edition link), `nekko-agent://chat/<id>` (`?listen=1` starts listening, `?alwaysAllow=<call id>`
    /// runs that call's "Always allow this tool"), `nekko-agent://new`, `nekko-agent://chats`, or a share link
    /// `nekko-agent://library/shared?id=<id>&k=<key>` (with the share page's `&ticket=` when it had one).
    func handle(url: URL) {
        backgroundReturn.cancel()
        if url.scheme == "nekko-agent", url.host == "chat" {
            openChat = url.pathComponents.dropFirst().first
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let listen = items.contains { $0.name == "listen" && $0.value == "1" }
            listenIn = listen ? openChat : nil
            let always = items.first { $0.name == "alwaysAllow" }?.value.flatMap { $0.isEmpty ? nil : $0 }
            alwaysAllowIn = openChat.flatMap { chat in always.map { AlwaysAllowRequest(chatId: chat, callId: $0) } }
            return
        }
        if url.scheme == "nekko-agent", url.host == "new" {
            newChatRequested = true
            return
        }
        // A share link (#4729): Library, its loader card, then the file. Anything but a well-formed link does nothing.
        if url.scheme == "nekko-agent", url.host == "library" {
            guard let link = SharedLink.parse(url) else { return }
            openLibrary = true
            Task {
                await shared.open(link, here: sharedEdits.here(link)) { id in
                    let file = try await cloud.fetchShare(id, ticket: link.ticket)
                    sharedEdits.fetched(id)
                    return file
                }
            }
            return
        }
        // The card with no one chat to open: opening the app is the point.
        if url.scheme == "nekko-agent", url.host == "chats" { return }
        // The card's Allow microphone: ask at once.
        if url.scheme == "nekko-agent", url.host == "voice" {
            Task { await setUpCardVoice() }
            return
        }
        if let link = Pairing.parse(url.absoluteString) { pendingLink = link }
    }

    /// Validate, then pair. Returns why the link can't be used, or nil.
    func pair(_ link: PairingLink) async -> String? {
        #if targetEnvironment(simulator)
        let simulator = true
        #else
        let simulator = false
        #endif
        if let p = RelayRoute.problem(link.relayUrl, simulator: simulator) {
            return RelayRoute.message(p, computer: "Your computer")
        }
        start()
        let id: String
        do { id = try await store.pair(link) } catch { return error.localizedDescription }
        if prefs.defaultComputer == nil { prefs.defaultComputer = id }
        justPaired = id
        if RelayRoute.of(link.relayUrl) == .tailscale { tailscaleSetup = id }
        if prefs.onboarded {
            if await notifier.requestPermission() { registerForPush() }
        } else {
            // The first run's last step explains notifications before iOS asks.
            showNotificationStep = true
        }
        return nil
    }

    /// Finish the permission checklist without requiring optional grants.
    func finishOnboarding(allowNotifications: Bool) async {
        showNotificationStep = false
        prefs.onboarded = true
        if allowNotifications, await notifier.requestPermission() { registerForPush() }
        await permissionChecklistChanged()
    }

    /// Reconcile a deliberate checklist change, including first-pair APNs enrollment.
    func permissionChecklistChanged() async {
        guard !NativeFixtureRoute.isolated else { return }
        await refreshNotificationPermission()
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if [.authorized, .provisional, .ephemeral].contains(status), !store.computers.isEmpty {
            registerForPush()
        }
    }

    /// Settings → Notifications: one kind on or off, and the relay asked for only the kinds on.
    func setNotify(_ kind: PushKind, _ on: Bool) {
        switch kind {
        case .needsYou: prefs.notifyNeedsYou = on
        case .finished: prefs.notifyFinished = on
        case .failed: prefs.notifyFailed = on
        case .runner: prefs.notifyRunners = on
        case .test: return
        }
        Task { await refreshNotificationPermission() }
        notifier.reconcileBadge()
    }

    /// *Send a test notification* (IO-30): through the computer and its relay,
    /// or shown by the app when the relay can't push. Returns what to show under the button.
    func sendTestNotification() async -> (text: String, ok: Bool) {
        guard await notifier.ensurePermission() else {
            return ("Notifications are off for Nekko Agent. Turn them on in the iPhone’s Settings → Notifications.", false)
        }
        registerForPush()
        let name = store.active?.name ?? "Your computer"
        do {
            let result = try await store.sendTestNotification()
            if case .local = result, !(await notifier.postTest(computer: name)) {
                return ("\(name) answered, but iOS didn’t show the notification. Try again.", false)
            }
            return (result.message(computer: name, relayHost: store.active?.relayHost ?? "the relay"), true)
        } catch {
            return ("Couldn’t reach \(name): \(error.localizedDescription)", false)
        }
    }

    func registerForPush() {
        UIApplication.shared.registerForRemoteNotifications()
    }

    private func watchBadge() {
        withObservationTracking {
            _ = store.attentionCount
            _ = prefs.notifyNeedsYou
            notifier.reconcileBadge()
        } onChange: { [weak self] in
            Task { @MainActor in self?.watchBadge() }
        }
    }

    private func refreshNotificationPermission() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
        store.pushKinds = allowed ? prefs.pushKinds : []
        notifier.reconcileBadge()
    }

    func receivedRemoteNotification(_ info: NativeNotificationInfo) {
        // Invalidate synchronously before any queued local badge write resumes.
        store.withdrawAttentionAuthority()
        if let tag = info.dismiss { notifier.answered(tag: tag) }
        if started { Task { await store.reconcileAttention() } }
    }

    func didRegister(deviceToken: Data) {
        Log.push.info("Registered for push")
        store.setPushToken(deviceToken.map { String(format: "%02x", $0) }.joined())
        Task { await refreshNotificationPermission() }
    }

    // MARK: Step-up and safety exits (SK-6, SK-8)

    /// Show the step-up sheet and wait for the owner: an answer, or nil on
    /// Cancel. A question still open is cancelled first.
    func askStepUp(_ request: StepUpRequest) async -> StepUpProof? {
        answerStepUp(nil)
        return await withCheckedContinuation { (cont: CheckedContinuation<StepUpProof?, Never>) in
            stepUpAnswer = cont
            stepUpRequest = request
        }
    }

    func answerStepUp(_ proof: StepUpProof?) {
        let cont = stepUpAnswer
        stepUpAnswer = nil
        stepUpRequest = nil
        cont?.resume(returning: proof)
    }

    /// *Stop remote access on the computer*: the banner says what happened.
    func stopRemoteAccess() async {
        do {
            try await store.stopRemoteAccess()
        } catch {
            safetyNotice = error.localizedDescription
        }
    }

    /// *Quit Nekko Agent on the computer*, after its confirm sheet.
    func quitComputer() async {
        do {
            try await store.quitComputer()
        } catch {
            safetyNotice = error.localizedDescription
        }
    }

    /// *Sign out this phone*: the computer is told now or on the next
    /// connection, and this iPhone forgets it as *Forget* does.
    func signOutThisPhone(_ id: String) async {
        let name = store.computers.first { $0.id == id }?.name ?? "your computer"
        let heard = await store.signOut(id)
        forgotten(id)
        safetyNotice = heard
            ? "Signed out of \(name). To use it from this iPhone again, pair with a new code from the computer."
            : "Signed out of \(name) on this iPhone. \(name) is told the next time this iPhone reaches it."
    }

    func forget(_ id: String) {
        store.forget(id)
        forgotten(id)
    }

    /// The app's own state for a computer that is gone from the list.
    private func forgotten(_ id: String) {
        if prefs.defaultComputer == id { prefs.defaultComputer = store.activeId }
        if prefs.chatsFilter == id { prefs.chatsFilter = nil }
        prefs.lastModel[id] = nil
        prefs.modelEfforts[id] = nil
        prefs.lastEffort[id] = nil
        prefs.lastTools[id] = nil
        prefs.lastFolder[id] = nil
        if store.computers.isEmpty { activities.endAll() }
    }

    /// Settings → Keep the chat list when offline. Off deletes every saved list.
    func setKeepChatList(_ on: Bool) {
        prefs.keepChatList = on
        store.chatListCache = on ? chatLists : nil
        if !on { chatLists.removeAll() }
    }

    /// Settings → Keep recent chats to read offline. Off deletes every saved chat.
    func setKeepTranscripts(_ on: Bool) {
        prefs.keepTranscripts = on
        store.transcriptCache = on ? transcriptFiles : nil
        if !on { transcriptFiles.removeAll() }
    }

    /// Settings → Forget everything on this iPhone.
    /// Settings → Beta: turn chats on this iPhone's own providers on or off. Off hides them,
    /// stops a reply that is coming in, and leaves the providers, keys and chats as they are.
    func setPhoneCloudBeta(_ on: Bool) {
        prefs.phoneCloudBeta = on
        phone.available = on
        if !on && prefs.chatsFilter == PhoneProviders.computerId { prefs.chatsFilter = nil }
    }

    func forgetEverything() {
        for c in store.computers { store.forget(c.id) }
        cloud.forgetAll()
        cloudKey.forget()
        cloudKeychain.wipe()
        phone.forgetAll()
        connectors.forgetAll()
        connectorKeychain.wipe()
        chatLists.removeAll()
        transcriptFiles.removeAll()
        offlineFiles.removeAll()
        OutboxRefresh.cancel()
        keychain.wipe()
        activities.endAll()
        voice.forget()
        prefs.defaultComputer = nil
        prefs.chatsFilter = nil
        prefs.lastModel = [:]
        prefs.modelEfforts = [:]
        prefs.lastEffort = [:]
        prefs.lastTools = [:]
        prefs.lastFolder = [:]
    }

    /// Nekko Cloud: `NekkoCloudURL` in Info.plist, or `-cloudAPI <url>` (debug builds, for the local dev stack).
    static var cloudURL: URL {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-cloudAPI"), i + 1 < args.count, let u = URL(string: args[i + 1]) { return u }
        #endif
        let configured = Bundle.main.object(forInfoDictionaryKey: "NekkoCloudURL") as? String
        return URL(string: configured ?? "") ?? URL(string: "https://nekko-agent-api.fly.dev")!
    }

    /// *Send feedback → Quick note* (#1004): to Nekko Cloud, never through a
    /// computer, and with no credentials (not the Cloud sign-in, not a pairing key).
    /// `info` is nil unless *Include app info* is on.
    func sendFeedback(_ message: String, info: Feedback.AppInfo?) async -> Feedback.Outcome {
        await Feedback.send(message: message, info: info, api: Self.cloudURL)
    }

    /// The Tailscale app, or its App Store page when it isn’t installed.
    func openTailscale() {
        Self.openTailscale(canOpen: { UIApplication.shared.canOpenURL($0) }, open: { UIApplication.shared.open($0) })
    }

    /// What *Open Tailscale* opens; the app tests drive it with the real `canOpenURL`.
    @discardableResult
    nonisolated static func openTailscale(canOpen: (URL) -> Bool, open: (URL) -> Void) -> URL {
        TailscaleApp.open(canOpen: canOpen, open: open)
    }
}

/// Injectable preparation for the app's real outbox path, without app lifecycle IO.
@MainActor
enum CardVoiceDelivery {
    static func send(outbox: Outbox, sessionId: String, text: String, permit: NekkoVoiceCommit,
                     waitOnline: () async -> Bool, allowed: @escaping () -> Bool) async throws -> Bool {
        guard permit.isCurrent, allowed() else { throw CancellationError() }
        let online = await waitOnline()
        return try await outbox.sendWaiting(chatId: sessionId, text: text, wait: online ? 10 : 0,
                                            beforeEnqueue: { permit.commit(if: allowed) })
    }
}

// MARK: CarPlay

extension AppModel {
    /// What the car lists: the chats the Lock Screen card is built from (every computer
    /// and this iPhone), before its level trims them, with what the car speaks.
    func carChats(now: Date = Date()) -> [CarChat] {
        let summaries = Dictionary((store.chats(on: nil) + phone.summaries).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return activities.currentChats(now: now).map { c in
            let computerId = store.computerId(ofChat: c.id)
            let name = computerId.flatMap { id in store.computers.first { $0.id == id }?.name } ?? String(localized: "This iPhone")
            let reply = MarkdownParser.plainText(summaries[c.id]?.lastReplyText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return CarChat(id: c.id, title: c.title.isEmpty ? c.short : c.title, state: c.state, step: c.step, callId: c.callId,
                           severity: c.severity, computerId: computerId ?? "phone", computerName: name, reply: reply,
                           startedAt: c.startedAt,
                           // The outbox and approvals reach the active computer only.
                           actionable: computerId != nil && computerId == store.activeId)
        }
    }

    /// The car's screen connected: open the relay as a tap on a system surface does
    /// (the car is one), so the list is current without the phone being unlocked.
    func carConnected() {
        start(force: true)
        store.resume()
        car.startDrive()
    }

    func carDisconnected() {
        carDictation.discard()
        car.reset()
    }

    /// One utterance from the car's microphone, phone-first (`Dictation.carMode`).
    func carCapture() async throws -> String {
        start(force: true)
        store.resume()
        carDictation.carMode = true
        // Off screen iOS holds a permission prompt until the app opens: refuse instead of waiting.
        carDictation.promptsAllowed = UIApplication.shared.applicationState == .active
        return try await carDictation.captureOnce(store: store, computerId: store.activeId)
    }

    /// A chat's answer to what the driver just sent from its Talk: its new reply once it
    /// stops working, what it needs when it stops for you, nil when it is still working
    /// after `CarSession.replyWait`.
    func carAwaitReply(_ chatId: String, before: String) async throws -> String? {
        let deadline = Date().addingTimeInterval(CarSession.replyWait)
        var sawWork = false
        while Date() < deadline {
            try Task.checkCancellation()
            if let c = carChats().first(where: { $0.id == chatId }) {
                if c.state == .working { sawWork = true }
                if sawWork, c.state == .needsYou {
                    return c.callId != nil ? "\(c.title) needs you, to allow \(c.step)." : "\(c.title) has a question for you. \(c.step)"
                }
                if c.state != .working, c.state != .needsYou, !c.reply.isEmpty, c.reply != before { return c.reply }
            }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        return nil
    }

    fileprivate func makeCar() -> CarSession {
        let car = CarSession(actions: CarActions(
            send: { [weak self] id, text in
                guard let self else { throw CancellationError() }
                self.start(force: true)
                self.store.resume()
                let online = await self.waitOnline(seconds: 10)
                // The outbox, as the card's voice: saved before it is sent, so an offline computer gets it later.
                return try await self.store.outbox.sendWaiting(chatId: id, text: text, wait: online ? 10 : 0) ? .delivered : .queued
            },
            newChat: { [weak self] text in
                guard let self else { throw CancellationError() }
                guard let provider = self.store.defaults.defaultProviderId, let model = self.store.defaults.defaultModelId else {
                    throw RelayError("\(self.store.active?.name ?? "Your computer") has no default model yet")
                }
                self.start(force: true)
                self.store.resume()
                let online = await self.waitOnline(seconds: 10)
                let item = self.store.outbox.add(chatId: nil, text: text, newChat: NewChatSpec(providerId: provider, modelId: model))
                self.store.flushOutbox()
                let deadline = Date().addingTimeInterval(online ? 10 : 0)
                while self.store.outbox.items.contains(where: { $0.id == item.id }), Date() < deadline {
                    try await Task.sleep(nanoseconds: 200_000_000)
                }
                return self.store.outbox.items.contains(where: { $0.id == item.id }) ? .queued : .delivered
            },
            answer: { [weak self] id, callId, allow in try await self?.carCall(Channels.toolApprove, [.string(id), .string(callId), .bool(allow)], chat: id) },
            stop: { [weak self] id in try await self?.carCall(Channels.chatAbort, [.string(id)], chat: id) },
            unlocked: { UIApplication.shared.isProtectedDataAvailable },
            computerName: { [weak self] in self?.store.active?.name }
        ))
        car.chats = { [weak self] in self?.carChats() ?? [] }
        return car
    }

    /// An approval answer or a stop from the car, on the active computer, holding
    /// background time until it is sent. Throws so the car's Results can say it failed.
    private func carCall(_ channel: String, _ args: [JSONValue], chat sessionId: String) async throws {
        let time = BackgroundTime("nekko.car")
        defer { time.end() }
        start(force: true)
        store.resume()
        guard await waitOnline(seconds: 10), let r = try? store.remote() else {
            throw RelayError("Couldn't reach \(store.active?.name ?? "your computer")")
        }
        _ = try await r.call(channel, args)
        if channel == Channels.toolApprove { notifier.clear(sessionId: sessionId) }
        await store.refreshAttention()
    }
}
