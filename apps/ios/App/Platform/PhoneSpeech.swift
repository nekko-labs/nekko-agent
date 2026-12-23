import AVFoundation
import NaturalLanguage
import NekkoKit
import NekkoProtocol
import Observation
import Speech

/// Apple's on-device speech by language: whether this phone has it, fetching it when it doesn't
/// (iOS 26 and later), and hearing one recording in two languages for live translation.
/// The twin of crates/nekkod/speech/nekko-speech.swift. Nothing here sends audio off the phone.
@MainActor
@Observable
final class PhoneSpeech {
    enum State: Equatable { case ready, download, unavailable }

    static let shared = PhoneSpeech()
    /// The languages being fetched ("Japanese") and how far along, for whoever is waiting on it.
    private(set) var downloading: (name: String, fraction: Double)?

    /// The worst of `languages` ("ja"); nil is the phone's own language.
    static func state(_ languages: [String?]) async -> State {
        var worst = State.ready
        for language in languages {
            if dictation(language)?.supportsOnDeviceRecognition == true { continue }
            guard #available(iOS 26, *), SpeechTranscriber.isAvailable,
                  let locale = pick(language, from: await SpeechTranscriber.supportedLocales) else { return .unavailable }
            if await !SpeechTranscriber.installedLocales.contains(where: { tag($0) == tag(locale) }) { worst = .download }
        }
        return worst
    }

    /// Fetches what is missing. False when this phone can't have one of them.
    func fetch(_ languages: [String?]) async throws -> Bool {
        switch await Self.state(languages) {
        case .ready: return true
        case .unavailable: return false
        case .download: break
        }
        guard #available(iOS 26, *) else { return false }
        let supported = await SpeechTranscriber.supportedLocales
        let installed = await SpeechTranscriber.installedLocales
        let missing = languages.filter { Self.dictation($0)?.supportsOnDeviceRecognition != true }
            .compactMap { Self.pick($0, from: supported) }
            .filter { locale in !installed.contains { Self.tag($0) == Self.tag(locale) } }
        let modules = missing.map { SpeechTranscriber(locale: $0, preset: .transcription) }
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: modules) else { return true }
        let name = missing.compactMap { $0.language.languageCode.flatMap { Locale.current.localizedString(forLanguageCode: $0.identifier) } }
            .formatted(.list(type: .and))
        downloading = (name, 0)
        let progress = request.progress
        let watch = Task { [weak self] in
            while !Task.isCancelled {
                self?.downloading = (name, progress.fractionCompleted)
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
        defer { watch.cancel(); downloading = nil }
        try await request.downloadAndInstall()
        return true
    }

    /// One recording heard in each of `languages`: the text of the one surest of its words, nil when none heard any.
    /// Two that both understood it ("OK") tie, and either is right.
    static func transcribe(_ wav: Data, _ languages: [String?], hints: [String]) async throws -> String? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dictation-\(UUID().uuidString).wav")
        try wav.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        // The recognizer dictation uses, when it has every language: it takes the user's words as hints.
        let known = languages.compactMap(dictation).filter { $0.supportsOnDeviceRecognition && $0.isAvailable }
        if known.count == languages.count {
            var best: Heard?
            for recognizer in known {
                let request = SFSpeechURLRecognitionRequest(url: url)
                request.shouldReportPartialResults = false
                request.contextualStrings = hints
                request.requiresOnDeviceRecognition = true
                if let heard = try await recognizer.heard(request), heard.sure > best?.sure ?? -1 { best = heard }
            }
            return best?.text
        }
        guard #available(iOS 26, *), try await shared.fetch(languages) else { throw missing(languages) }
        let supported = await SpeechTranscriber.supportedLocales
        return try await analyze(AVAudioFile(forReading: url), languages.compactMap { pick($0, from: supported) })
    }

    @available(iOS 26, *)
    private nonisolated static func analyze(_ file: AVAudioFile, _ locales: [Locale]) async throws -> String? {
        let modules = locales.map { SpeechTranscriber(locale: $0, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.transcriptionConfidence]) }
        let analyzer = SpeechAnalyzer(modules: modules)
        let results = modules.map { module in
            Task { () -> Heard in
                var text = "", sum = 0.0, weight = 0.0
                for try await result in module.results where result.isFinal {
                    text += String(result.text.characters)
                    for run in result.text.runs {
                        guard let sure = run.transcriptionConfidence else { continue }
                        let n = Double(result.text[run.range].characters.count)
                        sum += sure * n
                        weight += n
                    }
                }
                return Heard(text: text.trimmingCharacters(in: .whitespacesAndNewlines), sure: weight == 0 ? 0 : sum / weight)
            }
        }
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        var best: Heard?
        for task in results {
            let heard = try await task.value
            if !heard.text.isEmpty, heard.sure > best?.sure ?? -1 { best = heard }
        }
        return best?.text
    }

    struct Heard: Sendable, Equatable { let text: String; let sure: Double }

    static func missing(_ languages: [String?]) -> DictationError {
        let code = languages.first { dictation($0)?.supportsOnDeviceRecognition != true } ?? nil
        return .noOnDevice(language: Locale.current.localizedString(forLanguageCode: code ?? Locale.current.language.languageCode?.identifier ?? "en") ?? "")
    }

    private static func dictation(_ language: String?) -> SFSpeechRecognizer? {
        guard let language else { return SFSpeechRecognizer() }
        return pick(language, from: Array(SFSpeechRecognizer.supportedLocales())).flatMap { SFSpeechRecognizer(locale: $0) }
    }

    nonisolated static func tag(_ locale: Locale) -> String { locale.identifier(.bcp47).lowercased() }

    /// "ja" as one of `known`: the phone's own region when it speaks that language, else the region it is mostly
    /// spoken in, else any. nil is the phone's language.
    nonisolated static func pick(_ language: String?, from known: [Locale], current: Locale = .current) -> Locale? {
        let code = language ?? current.language.languageCode?.identifier ?? "en"
        let same = known.filter { $0.language.languageCode?.identifier == code }
        let homes = ["en": "en-us", "ja": "ja-jp", "zh": "zh-cn", "ko": "ko-kr", "ar": "ar-sa", "hi": "hi-in", "pt": "pt-br"]
        let wanted = [current.language.languageCode?.identifier == code ? tag(current) : nil, homes[code] ?? "\(code)-\(code)"]
        for tagged in wanted.compactMap({ $0 }) {
            if let match = same.first(where: { tag($0) == tagged }) { return match }
        }
        return same.min { tag($0) < tag($1) }
    }
}

extension Interpret {
    /// Which of the two a text is in, for the voice that reads it.
    func language(of text: String) -> String {
        let recognizer = NLLanguageRecognizer()
        let codes = [a, b].map { ($0, NLLanguage(rawValue: $0 == "zh" ? "zh-Hans" : $0)) }
        // Traditional and simplified are both the pair's Chinese.
        recognizer.languageConstraints = codes.map(\.1) + (a == "zh" || b == "zh" ? [.traditionalChinese] : [])
        recognizer.processString(text)
        guard let found = recognizer.dominantLanguage else { return b }
        return codes.first { $0.1 == found }?.0 ?? (found == .traditionalChinese ? "zh" : b)
    }
}
