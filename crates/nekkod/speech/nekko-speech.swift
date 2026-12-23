// nekko-speech: Apple's on-device speech recognizer (SpeechAnalyzer, macOS 26+)
// as a one-shot command for the engine daemon (crates/nekkod/src/voice.rs).
// Built by apps/desktop/scripts/stage-daemon.mjs and staged beside nekkod.
//
// One JSON object on stdout per run; a failure prints {"error": ...} and exits 1.
//   status [lang]            {"supported", "installed", "locale", "reason"?}
//   install [lang]           downloads the locale's assets  -> {"installed": true, "locale"}
//   uninstall [lang]         releases the locale            -> {"installed": false, "locale"}
//   transcribe <wav> [lang] [words]  {"text"}; `words` is a file of names to expect, one per
//                            line. "hinter": false when the recognizer that can expect names
//                            is not downloaded yet (`install` fetches it)
//                            `lang` can be two, "en,ja": both listen and the surer one is
//                            taken, for live translation. A missing language is downloaded.
// `lang` is the settings' recognition language: "en", "en-US" or "auto".
import AVFoundation
import Foundation
import Speech

func emit(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
}

func fail(_ message: String) -> Never {
    emit(["error": message])
    exit(1)
}

@available(macOS 26, *)
func tag(_ locale: Locale) -> String { locale.identifier(.bcp47) }

/// The locale the request means: an exact tag first, then the current locale
/// when its language matches, then any installed one, then any supported one.
@available(macOS 26, *)
func resolve(_ code: String) async -> (Locale, installed: Bool)? {
    let installed = await SpeechTranscriber.installedLocales
    let supported = await SpeechTranscriber.supportedLocales
    let known = installed + supported
    let isInstalled = { (l: Locale) in installed.contains { tag($0) == tag(l) } }
    let pick = { (l: Locale) in (l, installed: isInstalled(l)) }
    let wanted = code.isEmpty || code == "auto" ? Locale.current : Locale(identifier: code)
    if let exact = known.first(where: { tag($0).lowercased() == tag(wanted).lowercased() }) { return pick(exact) }
    let language = wanted.language.languageCode?.identifier
    let same = { (l: Locale) in l.language.languageCode?.identifier == language }
    if same(Locale.current), let current = known.first(where: { tag($0) == tag(Locale.current) }) { return pick(current) }
    // "fr" means fr-FR before fr-BE: the region that spells the language.
    let home = { (l: Locale) in tag(l).lowercased() == "\(language ?? "")-\(language ?? "")" }
    return (installed.first(where: same) ?? supported.first(where: home) ?? supported.first(where: same)).map(pick)
}

/// SpeechTranscriber writes the better text but ignores the names it is told to
/// expect; DictationTranscriber listens for them. Nil when it has no such language.
@available(macOS 26, *)
func nameListener(_ locale: Locale) async -> DictationTranscriber? {
    guard let known = await DictationTranscriber.supportedLocale(equivalentTo: locale) else { return nil }
    return DictationTranscriber(locale: known, preset: .longDictation)
}

/// How many of `names` stand in `text` as whole words.
func count(_ names: [String], in text: String) -> Int {
    names.filter { name in
        let word = NSRegularExpression.escapedPattern(for: name)
        return text.range(of: "(?<![\\p{L}\\p{N}])\(word)(?![\\p{L}\\p{N}])", options: [.regularExpression, .caseInsensitive]) != nil
    }.count
}

/// One recording heard in each of `codes`; the text of the one that is surest of its words.
/// Two languages that both understood it ("OK") tie, and either is right.
@available(macOS 26, *)
func transcribeEither(_ codes: [String], _ file: AVAudioFile) async throws -> [String: Any] {
    var modules: [(locale: Locale, module: SpeechTranscriber)] = []
    for code in codes {
        guard let (locale, _) = await resolve(code) else { fail("Apple speech has no on-device model for \(code).") }
        modules.append((locale, SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.transcriptionConfidence])))
    }
    if let request = try await AssetInventory.assetInstallationRequest(supporting: modules.map(\.module)) {
        try await request.downloadAndInstall()
    }
    let analyzer = SpeechAnalyzer(modules: modules.map(\.module))
    let heard = modules.map { entry in
        Task { () -> (text: String, sure: Double) in
            var text = "", sum = 0.0, weight = 0.0
            for try await result in entry.module.results where result.isFinal {
                text += String(result.text.characters)
                for run in result.text.runs {
                    guard let sure = run.transcriptionConfidence else { continue }
                    let n = Double(result.text[run.range].characters.count)
                    sum += sure * n
                    weight += n
                }
            }
            return (text.trimmingCharacters(in: .whitespacesAndNewlines), weight == 0 ? 0 : sum / weight)
        }
    }
    if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    var best: (text: String, sure: Double, locale: Locale)?
    for (entry, task) in zip(modules, heard) {
        let (text, sure) = try await task.value
        if !text.isEmpty, sure > best?.sure ?? -1 { best = (text, sure, entry.locale) }
    }
    return ["text": best?.text ?? "", "locale": best.map { tag($0.locale) } ?? ""]
}

@available(macOS 26, *)
func run(_ args: [String]) async throws {
    let command = args.first ?? "status"
    let code = command == "transcribe" ? (args.count > 2 ? args[2] : "") : (args.count > 1 ? args[1] : "")
    if command == "transcribe", args.count > 2, code.contains(",") {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: args[1]))
        return emit(try await transcribeEither(code.split(separator: ",").map(String.init), file))
    }
    guard let (locale, installed) = await resolve(code) else {
        if command == "status" { return emit(["supported": false, "installed": false, "reason": "Apple speech has no on-device model for \(code.isEmpty ? "this language" : code)."]) }
        fail("Apple speech has no on-device model for \(code).")
    }
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    switch command {
    case "status":
        emit(["supported": true, "installed": installed, "locale": tag(locale)])
    case "install":
        var modules: [any SpeechModule] = [transcriber]
        if let names = await nameListener(locale) { modules.append(names) }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
            try await request.downloadAndInstall()
        }
        emit(["installed": true, "locale": tag(locale)])
    case "uninstall":
        await AssetInventory.release(reservedLocale: locale)
        emit(["installed": false, "locale": tag(locale)])
    case "transcribe":
        guard args.count > 1 else { fail("transcribe needs a WAV path.") }
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: args[1]))
        let names = args.count > 3 ? ((try? String(contentsOfFile: args[3], encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) : []
        let wanted = names.isEmpty ? nil : await nameListener(locale)
        let known = await DictationTranscriber.installedLocales.contains { tag($0) == tag(locale) }
        let listener = known ? wanted : nil
        let analyzer = SpeechAnalyzer(modules: [transcriber as any SpeechModule] + (listener.map { [$0] } ?? []))
        if listener != nil {
            let context = AnalysisContext()
            context.contextualStrings[.general] = names
            try await analyzer.setContext(context)
        }
        async let plain: String = {
            var out = ""
            for try await result in transcriber.results where result.isFinal { out += String(result.text.characters) }
            return out
        }()
        async let named: String = {
            var out = ""
            guard let listener else { return out }
            for try await result in listener.results where result.isFinal { out += String(result.text.characters) }
            return out
        }()
        if let last = try await analyzer.analyzeSequence(from: file) {
            try await analyzer.finalizeAndFinish(through: last)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        // The names decide: only a name the better text missed is worth the other one.
        let (text, other) = (try await plain, try await named)
        let best = count(names, in: other) > count(names, in: text) ? other : text
        var reply: [String: Any] = ["text": best.trimmingCharacters(in: .whitespacesAndNewlines)]
        if wanted != nil, listener == nil { reply["hinter"] = false }
        emit(reply)
    default:
        fail("Unknown command \(command).")
    }
}

let args = Array(CommandLine.arguments.dropFirst())
if #available(macOS 26, *) {
    do { try await run(args) } catch { fail("\(error.localizedDescription)") }
} else if args.first ?? "status" == "status" {
    emit(["supported": false, "installed": false, "reason": "Apple on-device speech needs macOS 26 or newer."])
} else {
    fail("Apple on-device speech needs macOS 26 or newer.")
}
