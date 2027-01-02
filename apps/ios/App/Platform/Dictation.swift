import AVFoundation
import Foundation
import NekkoKit
import NekkoProtocol
import Observation
import Speech
import SwiftUI

enum DictationError: Error, Equatable, LocalizedError {
    /// The phone has no on-device recognizer for its language, and speech never goes to a server.
    case noOnDevice(language: String)
    /// The Live Activity's mic, away from the app: iOS would hold its microphone or speech
    /// prompt until the app opens, so capture stops instead of waiting on it.
    case needsPermission

    var errorDescription: String? {
        switch self {
        case .noOnDevice(let language):
            return "This phone can't turn speech into text on the phone for \(language), so dictation is off. Turn on Nekko Voice on your computer to dictate."
        case .needsPermission:
            return LiveCardVoice.micNeeded
        }
    }
}

/// The phone's speech recognizer, as the one thing the phone path needs from it (tests stand in for it).
protocol SpeechRecognizing: AnyObject {
    var supportsOnDeviceRecognition: Bool { get }
    var isAvailable: Bool { get }
    var locale: Locale { get }
    /// The final transcript, or nil when the recognizer heard no words; a real failure throws.
    /// On the main actor, where Dictation asks: neither the recognizer nor the request is Sendable.
    @MainActor func text(for request: SFSpeechURLRecognitionRequest) async throws -> String?
}

extension SFSpeechRecognizer: SpeechRecognizing {
    @MainActor func text(for request: SFSpeechURLRecognitionRequest) async throws -> String? { try await heard(request)?.text }

    /// The words, and how sure the recognizer is of them (0 to 1, longer words count more).
    @MainActor func heard(_ request: SFSpeechURLRecognitionRequest) async throws -> PhoneSpeech.Heard? {
        try await withCheckedThrowingContinuation { c in
            let once = Once()
            Dictation.lastSpeechTask = recognitionTask(with: request) { @Sendable result, err in
                if let result, result.isFinal {
                    let best = result.bestTranscription
                    let letters = best.segments.reduce(0) { $0 + $1.substring.count }
                    let sure = best.segments.reduce(0.0) { $0 + Double($1.confidence) * Double($1.substring.count) }
                    let heard = PhoneSpeech.Heard(text: best.formattedString, sure: letters == 0 ? 0 : sure / Double(letters))
                    if once.claim() { c.resume(returning: heard) }
                } else if let err {
                    // The recognizer reports silence as an error: that one is no words, any other is a failure.
                    if once.claim() { Dictation.isNoSpeech(err) ? c.resume(returning: nil) : c.resume(throwing: err) }
                }
            }
        }
    }
}

/// The recognizer may report more than once; resume the continuation once.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// Dictation into the message box (IO-28). Tap mode keeps the microphone open
/// and cuts what is said into segments at each pause (`VoiceSegmenter`, at most
/// 30 s each so one fits a relay frame); hold mode records one segment per hold.
/// Each segment is a mono 16 kHz 16-bit WAV, transcribed one at a time, in order,
/// with Whisper on the computer (`voice:transcribe`) when Nekko Voice is installed
/// there, else with this iPhone's on-device speech recognizer, never a server.
/// The words arrive in `heard`; the Composer's `VoiceRunner` types them or runs
/// the "Nekko, ..." commands in them.
@MainActor
@Observable
final class Dictation {
    static let maxSeconds: TimeInterval = 30
    nonisolated static let sampleRate = 16_000.0
    /// The desktop's defaults: 1.2 s of quiet ends a segment, and its sensitivity 60.
    static let silenceSeconds = 1.2
    static let threshold: Float = 0.023

    /// The microphone is open.
    private(set) var recording = false
    /// Between the tap and the microphone opening (permissions, asking the computer).
    private(set) var starting = false
    /// The app left the screen while starting: the microphone must not open once the waits end.
    private var startCancelled = false
    /// Hold to talk: listening ended because the finger came up (the answer to a confirm comes in the next hold).
    private(set) var released = false
    /// A segment is being turned into words (on the computer or the phone).
    var transcribing: Bool { queued > 0 }
    private(set) var error: String?
    /// A hint that isn't an error (hold-to-talk: the microphone was just allowed, a tap too short).
    private(set) var notice: String?
    /// Every segment's words, in spoken order. Append-only: the composer applies each once.
    private(set) var heard: [Words] = []
    /// Enable before starting capture. Preview is optional even when final dictation is available.
    var previewEnabled = false { didSet { if !previewEnabled { clearPreview() } } }
    /// The uncommitted suffix only. Never delivered to the draft or command runner.
    private(set) var preview: String = ""

    struct Words: Equatable {
        let id = UUID()
        let text: String
    }
    /// The chat is translating: what is said can be in either of these.
    var pair: Interpret?
    /// Phone-only chats must never send audio to a paired computer.
    var allowComputer = true
    /// CarPlay: the phone's on-device recognizer goes first (no relay round trip, works
    /// in a tunnel); the computer's Whisper only when the phone can't recognize the
    /// language on the device. Listening pauses the car's other audio instead of mixing.
    var carMode = false
    var available: Bool { AVAudioApplication.shared.recordPermission != .denied }
    /// False for the Live Activity's mic while the app is off screen: a permission prompt
    /// can't show there (iOS holds it until the app opens), so `start` refuses instead.
    var promptsAllowed = true
    /// `start` stopped because a prompt it needed can't show (`promptsAllowed`).
    private var permissionNeeded = false
    /// `captureOnce`: speech started (once per capture), for the card's "Hearing you".
    var onCaptureState: ((Bool) -> Void)?
    var onSpeech: (() -> Void)?
    /// Talk: the microphone stays open while the phone speaks, so the session is set up for both at once.
    var conversing = false
    private var turnParts: [String] = []
    private var turnFailed = false
    var onIncompleteTurn: ((String) -> Void)?
    /// How loud the microphone hears someone, 0 to 1. Tap mode only.
    private(set) var level = 0.0
    /// Someone began to speak, or their words are all written down. With live words it takes one to begin, so a
    /// noise is nobody speaking.
    var onTalking: ((Bool) -> Void)?
    private var talking = false
    /// The words so far of what is being said, as they change.
    var onPreview: ((String) -> Void)?
    private var speechSignalled = false
    /// The microphone is allowed (no prompt needed to open it).
    static var micGranted: Bool { AVAudioApplication.shared.recordPermission == .granted }

    var status: String {
        if recording { return holding ? "Listening… let go when you’re done" : "Listening… tap send or stop when you’re done" }
        if let transcribingOn { return "Transcribing on \(transcribingOn)…" }
        return transcribing ? "Transcribing…" : ""
    }

    /// The user's words and the picked-up names, for what this phone recognizes itself.
    /// Read when needed: `AppModel` makes a Dictation while it starts.
    private var words: VoiceListsModel { AppModel.shared.voice }

    /// Stands in for the computer and the phone in tests.
    var transcribe: ((Data) async throws -> String?)?
    /// Where each segment's words go while the chat's composer is on screen.
    var sink: ((Words) -> Void)? { didSet { if sink == nil { clearPreview() } } }
    /// Words that came while the view that takes them was being rebuilt (a rotation): given to the next one.
    private var keptWords: [Words] = []

    /// The view that takes the words is going away, and may come back rebuilt (#6077): keep the words that
    /// arrive meanwhile instead of writing them into a box that is gone. Listening itself goes on.
    func detachSink() {
        guard sink != nil else { return }
        composerVisit += 1
        sink = { [weak self] words in self?.keptWords.append(words) }
    }

    /// Nobody took over: the words kept meanwhile are parked in the chat's draft, and no view takes more.
    func releaseSink() {
        composerVisit += 1
        let waiting = keptWords
        keptWords = []
        sink = nil
        waiting.forEach { park?($0.text) }
    }

    /// The rebuilt view takes over: the words kept meanwhile go first, in the order they came.
    func attach(sink next: @escaping (Words) -> Void) {
        composerVisit += 1
        let waiting = keptWords
        keptWords = []
        sink = next
        waiting.forEach(next)
    }

    /// With no composer on screen (the chat closed while words were still being transcribed),
    /// they are kept as plain text in that chat's saved draft, and no command runs.
    var park: ((String) -> Void)?

    private weak var store: ComputersStore?
    private var computerId: String?
    private var computer: NekkoVoiceComputer?
    private var audioCancelled = false
    private var captureGeneration = 0
    /// Capture and capability probing share this pinned caller. Tests can inject it.
    var makeComputer: (String, any Caller, @escaping () -> Bool) -> NekkoVoiceComputer = {
        NekkoVoiceComputer(id: $0, caller: $1, allowed: $2)
    }
    private func scopeAllowed(_ store: ComputersStore) -> Bool {
        guard !audioCancelled else { return false }
        guard let computerId else { return true }
        return NekkoVoiceScope.permits(computerId: computerId, activeId: store.activeId, state: store.state(of: computerId))
    }
    private var engine: AVAudioEngine?
    /// Route change, a call or Siri, a media services reset: each ends listening.
    private var stops: [NSObjectProtocol] = []
    private var holding = false
    private var segmenter = Dictation.newSegmenter()
    /// Hold mode: everything said while the finger is down.
    private var held: [Float] = []
    private var chain: Task<Void, Never>?
    private var queued = 0
    private var transcribingOn: String?
    /// A failed transcription is said once per failing run, not on every pause.
    private var failing = false
    /// Segments that never became words, and how often the view that takes the words changed or
    /// the app left the screen: a waiting Send checks both.
    private var lost = false
    private(set) var composerVisit = 0
    /// Send waits for the last words, and a "Nekko, send it" among them already sent.
    private var finishing = false
    private var spokenSend = false
    private var hold = HoldToTalk()
    /// The background time iOS gives to transcribe the last words after the app leaves the screen.
    private var grace = UIBackgroundTaskIdentifier.invalid
    var finishingInBackground: Bool { grace != .invalid }
    /// Auto-Lock as it was before listening kept the screen on.
    private var idleTimerBefore: Bool?
    /// The one listening Dictation: two chats on screen (panes) share one microphone.
    private static weak var current: Dictation?
    /// `captureOnce`: the first cut segment, or 30 s of audio without one, ends listening; the samples since it began.
    private var once: Int?
    /// `captureOnce`: why the words can't be turned into text on this phone.
    private var refusal: DictationError?
    var refused: Bool { refusal != nil }

    // The Speech service is shared by all captures. A canceled request still owns it until completed.
    fileprivate static var lastSpeechTask: SFSpeechRecognitionTask?
    private static var phoneFinals = 0
    private static var speechIdle: Bool {
        guard let task = lastSpeechTask else { return true }
        guard task.state == .completed else { return false }
        lastSpeechTask = nil
        return true
    }
    private static let previewFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate,
                                                     channels: 1, interleaved: false)
    private var previewRecognizer: SFSpeechRecognizer?
    private var livePreview: (id: UUID, request: SFSpeechAudioBufferRecognitionRequest, task: SFSpeechRecognitionTask)?
    private var previewAudio: [Float] = []
    private var previewFramesSent = 0
    private var previewHasSpeech = false
    private var previewEnded = false
    private var liveText = ""
    private var pendingPreview: [(id: UUID, text: String)] = []

    private static func newSegmenter() -> VoiceSegmenter {
        VoiceSegmenter(sampleRate: sampleRate, silenceSeconds: silenceSeconds, maxSeconds: maxSeconds, threshold: threshold)
    }

    /// Tap mode: listen until `stopListening`, the chat closing, or the app leaving the screen.
    func startListening(store: ComputersStore) async { await start(store: store, holding: false) }

    /// Hold to talk: the finger went down on the microphone.
    func press(store: ComputersStore) async {
        notice = nil
        let permission: HoldToTalk.Permission
        switch AVAudioApplication.shared.recordPermission {
        case .granted: permission = .granted
        case .denied: permission = .denied
        default: permission = .undetermined
        }
        switch hold.press(at: .now, permission: permission) {
        case .askPermission:
            if await AVAudioApplication.requestRecordPermission() {
                notice = "Microphone on. Hold the microphone while you speak."
            } else {
                error = "Microphone access is off. Allow it in Settings → Nekko Agent."
            }
        case .start:
            await start(store: store, holding: true)
            if recording {
                if hold.didStart(at: .now) == .discard {
                    released = true
                    discard()
                }
            } else {
                hold.failedToStart()
            }
        default:
            break
        }
    }

    /// Hold to talk: the finger came up.
    func letGo(store: ComputersStore) async {
        switch hold.release(at: .now) {
        case .finish:
            released = true
            stopListening()
        case .discard:
            // Too short, but still a release: a confirm waiting for the next hold stays.
            released = true
            discard()
            notice = "Hold the microphone while you speak, then let go."
        default:
            break
        }
    }

    func start(store: ComputersStore, holding: Bool, computerId: String? = nil) async {
        guard !recording, !starting else { return }
        starting = true
        startCancelled = false
        defer { starting = false }
        error = nil
        notice = nil
        permissionNeeded = false
        self.store = store
        audioCancelled = false
        captureGeneration += 1
        lost = false
        clearPreview()
        let generation = captureGeneration
        self.computerId = allowComputer ? (computerId ?? store.activeId) : nil
        guard scopeAllowed(store) else { error = "Voice computer unavailable."; return }
        Task { await words.refreshLearned() }
        computer = nil
        if allowComputer, let id = self.computerId, let caller = try? store.remote() {
            computer = makeComputer(id, caller, { [weak self, weak store] in
                guard let self, let store, self.allowComputer, !self.audioCancelled, self.captureGeneration == generation else { return false }
                return NekkoVoiceScope.permits(computerId: id, activeId: store.activeId, state: store.state(of: id))
            })
        }
        // When the phone will transcribe, its permission prompt and the on-device check come
        // before listening: a prompt mid-listen leaves the screen and stops it.
        // Only first use, or a phone that can't recognize on the device, pays the relay round trip to ask
        // the computer: otherwise there is nothing to prompt for or refuse, and the mic opens at once.
        if transcribe == nil, !Self.phoneReady, !(await computerHasWhisper(store)) {
            if !promptsAllowed, SFSpeechRecognizer.authorizationStatus() == .notDetermined {
                permissionNeeded = true
                return
            }
            let auth = await Self.authorizeSpeech()
            // iOS 26 can fetch the phone's language when dictation doesn't have it.
            if let refusal = Self.phoneRefusal(authorized: auth == .authorized, recognizer: SFSpeechRecognizer()) {
                let fetched = auth == .authorized ? await fetchesLanguage() : false
                guard fetched else { error = refusal; return }
            }
        }
        if !promptsAllowed, !Self.micGranted {
            permissionNeeded = true
            return
        }
        guard await AVAudioApplication.requestRecordPermission() else {
            error = "Microphone access is off. Allow it in Settings → Nekko Agent."
            return
        }
        // The waits above can outlast the screen (a lock) or the chat (closed): then nothing opens.
        guard mayOpenMicrophone, scopeAllowed(store) else { return }
        // Preview can ask even when Whisper will provide the final words. A refusal here only disables preview.
        if wantsPreview, promptsAllowed, SFSpeechRecognizer.authorizationStatus() == .notDetermined {
            _ = await Self.authorizeSpeech()
        }
        guard mayOpenMicrophone, scopeAllowed(store) else { return }
        claimMicrophone()
        let session = AVAudioSession.sharedInstance()
        do {
            // Listening for minutes must not hush other audio; a short hold may.
            // `.allowBluetooth` (HFP) is what lets AirPods' microphone work, at call quality while listening.
            // In the car the radio is ducked while the car's microphone listens (CarPlay Developer Guide, Audio handling).
            // Talk ducks it too, so a reply is heard over it.
            let options: AVAudioSession.CategoryOptions = holding || carMode || conversing ? [.duckOthers, .defaultToSpeaker, .allowBluetooth] : [.mixWithOthers, .defaultToSpeaker, .allowBluetooth]
            try session.setCategory(.playAndRecord, mode: conversing ? .voiceChat : .measurement, options: options)
            // Command haptics, which iOS mutes while recording by default.
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
            let engine = AVAudioEngine()
            try Self.tap(engine.inputNode, into: self, generation: generation, voiceProcessing: !holding)
            engine.prepare()
            try engine.start()
            self.engine = engine
            if wantsPreview, SFSpeechRecognizer.authorizationStatus() == .authorized,
               let recognizer = SFSpeechRecognizer(), recognizer.supportsOnDeviceRecognition {
                previewRecognizer = recognizer
            }
            begin(holding: holding)
            AccessibilityNotification.Announcement("Listening").post()
        } catch {
            self.error = error.localizedDescription
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func begin(holding: Bool) {
        segmenter = Self.newSegmenter()
        held = []
        self.holding = holding
        released = false
        failing = false
        recording = true
        // Speech doesn't reset the idle timer: without this Auto-Lock ends listening within a minute.
        if !holding {
            idleTimerBefore = UIApplication.shared.isIdleTimerDisabled
            UIApplication.shared.isIdleTimerDisabled = true
        }
        // Each of these leaves the microphone dead: stop listening with it, keeping what was said.
        let center = NotificationCenter.default
        let stop: @Sendable (Notification) -> Void = { [weak self] n in
            // Read here, so the notification itself never crosses to the main actor.
            let ends = Self.endsListening(n)
            MainActor.assumeIsolated { if ends { self?.stoppedUnasked() } }
        }
        stops = [center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main, using: stop),
                 center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main, using: stop),
                 center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main, using: stop)]
    }

    /// An interruption ending (the call is over) is no reason to stop; everything else watched is.
    private nonisolated static func endsListening(_ n: Notification) -> Bool {
        guard n.name == AVAudioSession.interruptionNotification else { return true }
        return (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
    }

    /// After start's waits: still wanted. A permission prompt makes the scene inactive without cancelling
    /// (`leavesScreen`), so the first tap still opens the microphone once the prompts are answered.
    var mayOpenMicrophone: Bool { starting && !startCancelled && sink != nil }

    /// Whether a scene phase ends listening. While starting, `.inactive` is the permission prompt, not a leave.
    static func leavesScreen(_ phase: ScenePhase, starting: Bool) -> Bool {
        phase == .background || (phase == .inactive && !starting)
    }

    #if DEBUG
    /// Tests: as if start were waiting on its prompts.
    func startingWithoutPrompts() {
        starting = true
        startCancelled = false
    }

    /// Tests: listening as if the microphone were open, without one.
    func listenWithoutMicrophone() {
        captureGeneration += 1
        lost = false
        claimMicrophone()
        begin(holding: false)
    }

    /// Fixtures can revise the current utterance without Speech, permissions or a microphone.
    func previewForTesting(_ text: String) {
        liveText = text
        publishPreview()
    }
    #endif

    private func fetchesLanguage() async -> Bool { (try? await PhoneSpeech.shared.fetch([nil])) == true }

    enum CardVoicePermission { case ready, openedSettings, refused }

    /// The card's **Allow microphone**, in the app where iOS can show the prompts: the
    /// microphone's (or Settings, when it was turned off there, as iOS won't ask again),
    /// then speech recognition's while still unasked, which the phone needs to transcribe
    /// when the computer can't. Never starts listening.
    static func requestCardVoicePermissions() async -> CardVoicePermission {
        switch AVAudioApplication.shared.recordPermission {
        case .denied:
            if let url = URL(string: UIApplication.openSettingsURLString) { _ = await UIApplication.shared.open(url) }
            return .openedSettings
        case .granted:
            break
        default:
            guard await AVAudioApplication.requestRecordPermission() else { return .refused }
        }
        if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
            _ = await Self.authorizeSpeech()
        }
        return .ready
    }

    /// Speech calls back on its own queue. Do not inherit the caller's main-actor isolation.
    private nonisolated static func authorizeSpeech() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }
        }
    }

    /// Speech is allowed and this phone recognizes its language on the device (both answered without waiting).
    private static var phoneReady: Bool {
        SFSpeechRecognizer.authorizationStatus() == .authorized && SFSpeechRecognizer()?.supportsOnDeviceRecognition == true
    }

    /// Why the phone can't transcribe, or nil when it can (on the device only).
    static func phoneRefusal(authorized: Bool, recognizer: SpeechRecognizing?) -> String? {
        guard authorized, let recognizer, recognizer.isAvailable else { return "Speech recognition isn’t available. Allow it in Settings → Nekko Agent." }
        guard recognizer.supportsOnDeviceRecognition else { return noOnDevice(recognizer).localizedDescription }
        return nil
    }

    private static func noOnDevice(_ recognizer: SpeechRecognizing) -> DictationError {
        .noOnDevice(language: Locale(identifier: "en").localizedString(forIdentifier: recognizer.locale.identifier) ?? recognizer.locale.identifier)
    }

    /// "No speech detected": the recognizer's way of saying it heard no words.
    nonisolated static func isNoSpeech(_ error: Error) -> Bool {
        let e = error as NSError
        return e.domain == "kAFAssistantErrorDomain" && e.code == 1110
    }

    /// The Live Activity's mic: listens like tap mode until the first cut segment (or 30 s of
    /// audio without one) and returns its words, transcribed as any segment is (the computer's
    /// Whisper, else this phone on the device only). "" when nothing was said or `discard`
    /// ended it; throws when the phone refuses (`DictationError.noOnDevice`) or the words
    /// could not be turned into text.
    func captureOnce(store: ComputersStore, computerId: String? = nil) async throws -> String {
        try await captureOnce { await self.start(store: store, holding: false, computerId: computerId) }
    }

    /// `open` opens the microphone (tests feed samples instead).
    func captureOnce(open: () async -> Void) async throws -> String {
        var words: [String] = []
        sink = { words.append($0.text) }
        once = 0
        refusal = nil
        error = nil
        speechSignalled = false
        defer {
            sink = nil
            once = nil
        }
        await open()
        onCaptureState?(recording)
        if !recording, permissionNeeded { throw DictationError.needsPermission }
        if !recording, let error { throw RelayError(error) }
        let deadline = ContinuousClock.now + .seconds(Self.maxSeconds)
        while recording, ContinuousClock.now < deadline {
            if Task.isCancelled { discard(); throw CancellationError() }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        if recording { stopListening() }
        await drain()
        if let refusal { throw refusal }
        if words.isEmpty, let error { throw RelayError(error) }
        return words.joined(separator: " ")
    }

    /// Stop listening; the words said up to now still count.
    func stopListening() {
        // Still starting (the card's Send to): the microphone must not open once the waits end.
        if starting { startCancelled = true }
        guard recording else { return }
        let tail = close()
        tail.forEach(enqueue)
        resetPreviewSegment()
    }

    /// Send was pressed while dictating: stop, and wait for the last words. False when some never became words
    /// (`error` says why), the words were dropped, or the message box went away meanwhile, so nothing partial is sent,
    /// and when the words themselves said to send: what follows them stays in the box.
    func finish(visit: Int? = nil, afterDrain: () async -> Void = {}) async -> Bool {
        let before = (captureGeneration, visit ?? composerVisit)
        finishing = true
        spokenSend = false
        defer { finishing = false }
        stopComposerListening()
        await drain()
        guard before == (captureGeneration, composerVisit) else { return false }
        // Also when words were lost: a command among the rest must run while this Send still holds it back.
        await afterDrain()
        return !lost && !spokenSend && before == (captureGeneration, composerVisit)
    }

    /// "Nekko, send it". While a Send waits this is that same send: it too refuses when words were lost. A segment
    /// after this one can still fail, and a message that went cannot be taken back, so it waits for them all.
    func sendSpoken(_ send: () async -> Bool) async -> Bool {
        if finishing {
            let before = (captureGeneration, composerVisit)
            await drain()
            guard !lost && before == (captureGeneration, composerVisit) else { return false }
        }
        let sent = await send()
        if sent && finishing { spokenSend = true }
        return sent
    }

    /// Another chat's microphone opens: this one closes first, since the audio session is shared.
    private func claimMicrophone() {
        if let other = Self.current, other !== self { other.stoppedUnasked() }
        Self.current = self
    }

    /// Listening ended without the person asking (a call, a route change, another pane, the app leaving the screen): say so.
    private func stoppedUnasked() {
        guard recording else { return }
        stopListening()
        sayStopped()
    }

    private func sayStopped() {
        notice = "Stopped listening"
        AccessibilityNotification.Announcement("Stopped listening").post()
    }

    /// The app left the screen: stop, and transcribe the last words (and finish the ones already on their way)
    /// only if iOS gives the time to.
    func abort() {
        clearPreview()
        // A Send waiting for these words must not go out behind the lock screen: they stay in the draft.
        composerVisit += 1
        if starting { startCancelled = true }
        var tail: [[Float]] = []
        if recording {
            tail = close()
            sayStopped()
        }
        guard !tail.isEmpty || queued > 0 else { return }
        endGrace()
        grace = UIApplication.shared.beginBackgroundTask { [weak self] in MainActor.assumeIsolated { self?.endGrace() } }
        guard grace != .invalid else { return }
        tail.forEach(enqueue)
        Task {
            await drain()
            endGrace()
        }
    }

    private func endGrace() {
        guard grace != .invalid else { return }
        UIApplication.shared.endBackgroundTask(grace)
        grace = .invalid
    }

    /// Stop without transcribing.
    func discard() {
        turnFailed = false
        turnParts.removeAll()
        clearPreview()
        captureGeneration += 1
        audioCancelled = true
        if starting { startCancelled = true }
        guard recording else { return }
        _ = close()
    }

    /// Closes the microphone and returns what was said and not yet cut into a segment.
    private func close() -> [[Float]] {
        cancelLivePreview()
        previewRecognizer = nil
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        stops.forEach(NotificationCenter.default.removeObserver)
        stops = []
        recording = false
        level = 0
        onCaptureState?(false)
        if Self.current === self { Self.current = nil }
        if let idleTimerBefore { UIApplication.shared.isIdleTimerDisabled = idleTimerBefore }
        idleTimerBefore = nil
        // A hold whose release never came (the 30 s cap, a call) must not swallow the next press.
        if holding { hold = HoldToTalk() }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        var tail: [[Float]] = []
        if holding {
            if !held.isEmpty { tail.append(held) }
            held = []
        } else {
            while let segment = segmenter.flush() { tail.append(segment) }
        }
        return tail
    }

    /// The input tap, 16 kHz mono float. Static, so its block (run on the audio thread) is not main-actor code.
    private nonisolated static func tap(_ input: AVAudioInputNode, into dictation: Dictation,
                                        generation: Int, voiceProcessing: Bool) throws {
        if voiceProcessing {
            // Echo cancellation: VoiceOver and what the speaker plays are not transcribed. It changes the
            // input format, so the format is read after. Other audio stays at full volume, as without it.
            try input.setVoiceProcessingEnabled(true)
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let from = input.outputFormat(forBus: 0)
        guard from.sampleRate > 0, from.channelCount > 0,
              let to = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: from, to: to) else { throw RelayError("Couldn’t start recording.") }
        input.installTap(onBus: 0, bufferSize: 4096, format: nil) { [weak dictation] buffer, _ in
            guard let samples = convert(buffer, converter, to) else { return }
            // A constant for the hop (a weak capture is a variable); the main queue keeps the buffers in order.
            let target = dictation
            DispatchQueue.main.async { MainActor.assumeIsolated {
                if let target, target.captureGeneration == generation { target.consume(samples) }
            } }
        }
    }

    private nonisolated static func convert(_ buffer: AVAudioPCMBuffer, _ converter: AVAudioConverter, _ to: AVAudioFormat) -> [Float]? {
        guard buffer.frameLength > 0, buffer.format == converter.inputFormat else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * to.sampleRate / buffer.format.sampleRate) + 1
        guard let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: capacity) else { return nil }
        var given = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return buffer
        }
        guard err == nil, let channel = out.floatChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: channel[0], count: Int(out.frameLength)))
    }

    func consume(_ samples: [Float]) {
        guard recording else { return }
        if holding {
            if previewRecognizer != nil, !samples.isEmpty {
                let rms = (samples.reduce(0) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
                feedPreview(samples, speaking: previewHasSpeech || rms > Self.threshold)
            }
            held += samples
            if Double(held.count) >= Self.maxSeconds * Self.sampleRate { stopListening() }
        } else {
            let segment = segmenter.feed(samples)
            if conversing, !samples.isEmpty {
                let rms = (samples.reduce(0) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
                level = segmenter.hearingSpeech ? min(1, Double(rms) * 6) : 0
            }
            defer { updateTalking() }
            feedPreview(samples, speaking: segmenter.hearingSpeech || segment != nil)
            if let segment {
                signalSpeech()
                enqueue(segment)
                if once != nil { stopListening() }
            } else if let heard = once {
                if segmenter.hearingSpeech { signalSpeech() }
                once = heard + samples.count
                if Double(heard + samples.count) >= Self.maxSeconds * Self.sampleRate { stopListening() }
            }
        }
    }

    private var wantsPreview: Bool { previewEnabled && !carMode && once == nil }

    private func previewInScope() -> Bool {
        guard recording, wantsPreview, sink != nil, let store else { return false }
        return scopeAllowed(store)
    }

    private func feedPreview(_ samples: [Float], speaking: Bool) {
        guard let recognizer = previewRecognizer, !samples.isEmpty else { return }
        guard previewInScope() else { clearPreview(); return }
        if !speaking {
            // Match the segmenter's lead-in, and forget speech it rejected as too short.
            if previewHasSpeech { resetPreviewSegment() }
            previewAudio += samples
            let lead = Int(VoiceSegmenter.preRollSeconds * Self.sampleRate)
            if previewAudio.count > lead { previewAudio.removeFirst(previewAudio.count - lead) }
            return
        }
        previewHasSpeech = true
        guard !previewEnded else { return }
        // Keep this utterance's samples so it can restart after a phone final takes the recognizer.
        previewAudio += samples
        guard Self.phoneFinals == 0 else { return }
        if livePreview == nil {
            guard Self.speechIdle, recognizer.isAvailable else { return }
            let id = UUID()
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            request.contextualStrings = hints
            let task = recognizer.recognitionTask(with: request) { @Sendable [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let ended = result?.isFinal == true || error != nil
                let target = self
                DispatchQueue.main.async { MainActor.assumeIsolated { target?.revisePreview(text, ended: ended, id: id) } }
            }
            livePreview = (id, request, task)
            Self.lastSpeechTask = task
        }
        guard let livePreview, let format = Self.previewFormat else { return }
        let count = previewAudio.count - previewFramesSent
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let channel = buffer.floatChannelData else { return }
        buffer.frameLength = AVAudioFrameCount(count)
        previewAudio.withUnsafeBufferPointer { audio in
            if let start = audio.baseAddress { channel[0].update(from: start + previewFramesSent, count: count) }
        }
        livePreview.request.append(buffer)
        previewFramesSent += count
    }

    private func revisePreview(_ text: String?, ended: Bool, id: UUID) {
        guard livePreview?.id == id else { return }
        guard previewInScope() else { clearPreview(); return }
        if let text {
            liveText = spelled(text.trimmingCharacters(in: .whitespacesAndNewlines))
            publishPreview()
        }
        if ended {
            // Speech's own final is still only a preview. The original segment pipeline commits the words.
            previewEnded = true
            cancelLivePreview()
            previewAudio = []
        }
    }

    private func publishPreview() {
        let text = (pendingPreview.map(\.text) + [liveText]).filter { !$0.isEmpty }.joined(separator: " ")
        guard preview != text else { return }
        preview = text
        updateTalking()
        onPreview?(text)
    }

    private func updateTalking() {
        let speaking = conversing ? segmenter.turnInProgress : (previewRecognizer == nil ? segmenter.hearingSpeech : !preview.isEmpty)
        let now = transcribing || (recording && speaking)
        // Deliver before reporting quiet so echo suppression still knows who was speaking.
        if !now, turnFailed || !turnParts.isEmpty {
            let text = turnParts.joined(separator: " ")
            turnParts.removeAll()
            let corrected = allowComputer ? text : spelled(text)
            if turnFailed {
                turnFailed = false
                onIncompleteTurn?(corrected)
            } else {
                deliver(corrected)
            }
        }
        guard now != talking else { return }
        talking = now
        onTalking?(now)
    }

    private func cancelLivePreview() {
        let task = livePreview?.task
        livePreview = nil
        previewFramesSent = 0
        if let task, task.state != .completed, task.state != .canceling { task.cancel() }
    }

    private func resetPreviewSegment() {
        cancelLivePreview()
        previewAudio = []
        previewHasSpeech = false
        previewEnded = false
        liveText = ""
        publishPreview()
    }

    private func clearPreview() {
        previewRecognizer = nil
        pendingPreview = []
        resetPreviewSegment()
    }

    private func sealPreviewSegment() -> UUID? {
        let id = liveText.isEmpty ? nil : UUID()
        if let id { pendingPreview.append((id, liveText)) }
        resetPreviewSegment()
        return id
    }

    private func resolvePreviewSegment(_ id: UUID?) {
        guard let id else { return }
        pendingPreview.removeAll { $0.id == id }
        publishPreview()
    }

    private func signalSpeech() {
        guard once != nil, !speechSignalled else { return }
        speechSignalled = true
        onSpeech?()
    }

    /// Transcribes after every earlier segment: the computer refuses a second transcription while one runs.
    func enqueue(_ samples: [Float]) {
        let previous = chain
        let generation = captureGeneration
        let previewId = sealPreviewSegment()
        queued += 1
        chain = Task {
            await previous?.value
            // Old audio must not pick up a later capture's computer/caller.
            if generation == captureGeneration { await transcribeSegment(samples, generation: generation, previewId: previewId) }
            queued -= 1
            updateTalking()
        }
    }

    /// Waits until every queued segment is transcribed.
    func drain() async {
        while let current = chain {
            await current.value
            if chain == current { return }
        }
    }

    // Whisper writes non-speech as bracketed or parenthesized tags ("[BLANK_AUDIO]", "(keyboard clicking)").
    private static let annotation = try! NSRegularExpression(pattern: #"\[[^\]\n]{1,40}]|\([^)\n]{1,40}\)"#)

    private func deliver(_ text: String) {
        let result = Words(text: text)
        heard.append(result)
        if let sink { sink(result) } else { park?(text) }
    }

    private func transcribeSegment(_ samples: [Float], generation: Int, previewId: UUID?) async {
        let wav = Self.wav(samples)
        do {
            let text: String?
            do {
                defer { resolvePreviewSegment(previewId) }
                if let transcribe { text = try await transcribe(wav) }
                else if carMode, Self.phoneReady { text = try await onPhone(wav, generation: generation) }
                else { text = try await onEngines(wav, generation: generation) }
            }
            guard generation == captureGeneration else { return }
            failing = false
            let words = spellNekko((text ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            let range = NSRange(words.startIndex..., in: words)
            guard !Self.annotation.stringByReplacingMatches(in: words, range: range, withTemplate: "")
                .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            if conversing { turnParts.append(words) } else { deliver(words) }
        } catch let e as DictationError {
            guard generation == captureGeneration else { return }
            lost = true
            if conversing { turnFailed = true }
            // Dictation is off: nothing more is recorded.
            error = e.localizedDescription
            refusal = e
            clearPreview()
            if recording { _ = close() }
        } catch {
            guard generation == captureGeneration else { return }
            lost = true
            if conversing { turnFailed = true }
            if !failing { self.error = "Couldn’t turn speech into text: \(error.localizedDescription)" }
            failing = true
        }
    }

    private func onEngines(_ wav: Data, generation: Int) async throws -> String? {
        guard let store else { return nil }
        guard scopeAllowed(store) else { throw CancellationError() }
        let pinned = computer
        let computer: ((Data) async throws -> String)? = await computerHasWhisper(store) ? { [weak self] in
            guard let self, let pinned else { throw CancellationError() }
            return try await transcribeOnComputer($0, pinned, store)
        } : nil
        // A scope change is not an offline fallback. Never upload or publish late words.
        guard scopeAllowed(store) else { throw CancellationError() }
        let words = try await Self.transcribe(wav, computer: computer, online: { store.conn == .online }, phone: { [weak self] in
            try await self?.onPhone($0, generation: generation)
        })
        guard scopeAllowed(store) else { throw CancellationError() }
        return words
    }

    /// `nekkod/src/voice.rs`: startup can take 150 * (0.5 s health check + 0.2 s sleep),
    /// then inference gets 120 s. Leave headroom for engine status and relay transport too.
    static let computerTranscriptionTimeout: TimeInterval = 300

    /// A timeout does not cancel the host's single-flight request: never retry it blindly.
    /// While still online, report its failure. Only an offline computer permits fallback
    /// to the phone's on-device recognizer, never a cloud speech service.
    static func transcribe(_ wav: Data, computer: ((Data) async throws -> String)?, online: () -> Bool,
                           phone: (Data) async throws -> String?) async throws -> String? {
        try Task.checkCancellation()
        if let computer {
            do {
                let text = try await computer(wav)
                try Task.checkCancellation()
                return text
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                try Task.checkCancellation()
                if online() { throw error }
            }
        }
        try Task.checkCancellation()
        do {
            let text = try await phone(wav)
            try Task.checkCancellation()
            return text
        } catch {
            try Task.checkCancellation()
            throw error
        }
    }

    private func computerHasWhisper(_ store: ComputersStore) async -> Bool {
        guard allowComputer, scopeAllowed(store), AppModel.shared.prefs.dictationOnComputer,
              store.conn == .online, store.pcSettings.voiceEnabled, let computer,
              let v = try? await computer.call(Channels.voiceStatus) else { return false }
        return scopeAllowed(store) && VoiceInstall.from(v).installed
    }

    /// The words ("" when none).
    private func transcribeOnComputer(_ wav: Data, _ computer: NekkoVoiceComputer, _ store: ComputersStore) async throws -> String {
        transcribingOn = store.computers.first { $0.id == computer.id }?.name ?? "your computer"
        defer { transcribingOn = nil }
        return try await Self.transcribeOnComputer(wav, pair: pair) { channel, args, timeout in
            // The pinned caller revalidates scope immediately before upload.
            try await computer.call(channel, args, timeout: timeout)
        }
    }

    /// The real request path with injectable transport so tests inspect the deadline without waiting.
    static func transcribeOnComputer(_ wav: Data, pair: Interpret? = nil,
                                    call: (String, [JSONValue], TimeInterval) async throws -> JSONValue) async throws -> String {
        try Task.checkCancellation()
        let v = try await call(Channels.voiceTranscribe, [wavArg(wav)] + (pair.map { [$0.json] } ?? []), computerTranscriptionTimeout)
        try Task.checkCancellation()
        return v.string ?? v.str("text") ?? ""
    }

    private func onPhone(_ wav: Data, generation: Int) async throws -> String? {
        let auth = await Self.authorizeSpeech()
        let recognizer = SFSpeechRecognizer()
        // Two languages, or one that only the newer recognizer has.
        let languages: [String?]? = pair.map { [$0.a, $0.b] } ?? (recognizer?.supportsOnDeviceRecognition == true ? nil : [nil])
        guard auth == .authorized, let recognizer, languages != nil || recognizer.isAvailable else {
            throw RelayError("Speech recognition isn’t available. Allow it in Settings → Nekko Agent.")
        }
        Self.phoneFinals += 1
        defer { Self.phoneFinals -= 1 }
        Self.current?.cancelLivePreview()
        let deadline = ContinuousClock.now + .seconds(3)
        while true {
            try Task.checkCancellation()
            guard generation == captureGeneration, let store, scopeAllowed(store) else { throw CancellationError() }
            if Self.speechIdle { break }
            guard ContinuousClock.now < deadline else { throw RelayError("Speech recognition is busy. Try again.") }
            try await Task.sleep(for: .milliseconds(20))
        }
        if let languages { return try await PhoneSpeech.transcribe(wav, languages, hints: hints).map(spellSegment) }
        return try await Self.transcribeOnPhone(wav, with: recognizer, hints: hints).map(spellSegment)
    }

    /// Apple reads about a hundred: the user's own words come first.
    // In phone-only Talk a saved phrase may span two recording chunks. Correct once, after assembly.
    private func spellSegment(_ text: String) -> String {
        conversing && !allowComputer ? text : spelled(text)
    }

    private var hints: [String] { Array(words.hints.prefix(100)) }
    private func spelled(_ text: String) -> String { words.fix(text) }

    /// On this phone or not at all: without an on-device recognizer the audio would go to a server, so it is refused.
    static func transcribeOnPhone(_ wav: Data, with recognizer: SpeechRecognizing, hints: [String] = []) async throws -> String? {
        guard recognizer.supportsOnDeviceRecognition else { throw noOnDevice(recognizer) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dictation-\(UUID().uuidString).wav")
        try wav.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.shouldReportPartialResults = false
        request.contextualStrings = hints
        request.requiresOnDeviceRecognition = true
        return try await recognizer.text(for: request)
    }

    /// Samples as a mono 16 kHz 16-bit PCM WAV file.
    static func wav(_ samples: [Float]) -> Data {
        var d = Data()
        d.reserveCapacity(44 + samples.count * 2)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        let rate = UInt32(sampleRate)
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes)
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        for s in samples { u16(UInt16(bitPattern: Int16(max(-1, min(1, s)) * 32_767))) }
        return d
    }
}
