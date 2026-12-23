import AVFoundation
import AVKit
import NekkoKit
import NekkoProtocol
import SwiftUI

extension VoiceTask {
    var title: LocalizedStringKey {
        switch self {
        case .narrate: "Narrate"
        case .voiceover: "Voice over"
        case .edit: "Edit"
        case .convert: "Convert"
        case .transcribe: "Transcribe"
        }
    }

    var hint: LocalizedStringKey {
        switch self {
        case .narrate: "Reads your words aloud."
        case .voiceover: "Puts a voice over the video or recording you attach."
        case .edit: "Cleans up a recording: noise, pauses and loudness."
        case .convert: "Changes the voice in a recording into another voice."
        case .transcribe: "Writes down what is said, by speaker."
        }
    }

    /// The same word as `title`, as plain text (the mode line, VoiceOver).
    var name: String {
        switch self {
        case .narrate: String(localized: "Narrate")
        case .voiceover: String(localized: "Voice over")
        case .edit: String(localized: "Edit")
        case .convert: String(localized: "Convert")
        case .transcribe: String(localized: "Transcribe")
        }
    }
}

/// The mode line's summary of a Voice chat, as the desktop's folded Configurations chip says it: "Heart · Narrate".
func voiceSummary(_ params: VoiceChatParams?, _ options: VoiceOptions?) -> String {
    let p = params ?? VoiceChatParams()
    let voice = p.task.hasVoice ? options?.voices.first { $0.id == p.voiceId }?.name : nil
    return [voice, p.task.name].compactMap { $0 }.joined(separator: " · ")
}

/// The quiet chip that replaces the mode and model under a Voice chat's message box. It opens the settings.
struct VoiceSettingsChip: View {
    let chat: ChatModel
    let open: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: open) {
            HStack(spacing: 4) {
                Image(systemName: "waveform").font(.footnote).foregroundStyle(palette.accent).accessibilityHidden(true)
                Text(voiceSummary(chat.session?.voiceParams, store.voiceChoices)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                ChipCaret()
            }
            .font(.footnote.weight(.medium))
            .liftedChip()
        }
        .buttonStyle(.plain)
        .disabled(chat.savedAt != nil)
        .accessibilityLabel("Voice settings")
        .accessibilityValue(voiceSummary(chat.session?.voiceParams, store.voiceChoices))
        .accessibilityIdentifier("voicechat.settings")
    }
}

/// The Configurations panel on a phone: the task row, the persona row (the voice), then only that task's
/// settings, as on the desktop. It opens by itself when a Voice chat is new. Done saves, so the chat uses what was chosen.
struct VoiceChatSettingsSheet: View {
    let chat: ChatModel
    @State private var params: VoiceChatParams
    private let initial: VoiceChatParams
    private let isNew: Bool
    @State private var options: VoiceOptions?
    @State private var optionsError: String?
    @State private var saveError: String?
    @State private var saving = false
    @State private var saved = false
    @State private var appliedConfig: String?
    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette

    init(chat: ChatModel) {
        self.chat = chat
        let start = chat.session?.voiceParams ?? VoiceChatParams()
        _params = State(initialValue: start)
        initial = start
        isNew = chat.session?.voiceParams == nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(VoiceTask.allCases, id: \.self) { task in taskChip(task) }
                        }
                        .padding(.vertical, 2)
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                    .accessibilityIdentifier("voicechat.tasks")
                    Text(params.task.hint).font(.footnote).foregroundStyle(palette.inkSoft)
                }
                if params.task.hasVoice { Section { personaRow } }
                Section { settings }
                SavedConfigurationsSection(mode: .voice, applied: $appliedConfig, error: $saveError, chat: chat,
                                           persist: { if params.valid, isNew || params != (chat.session?.voiceParams ?? initial) { try await chat.setVoiceParams(params) } }) { config in
                    try await chat.applyConfiguration(config)
                    if let next = chat.session?.voiceParams { params = next }
                }
                Section {
                    if let saveError { Text(saveError).font(.footnote).foregroundStyle(palette.danger).accessibilityIdentifier("voicechat.error") }
                    Text("Applies to this chat").font(.footnote).foregroundStyle(palette.inkFaint)
                }
            }
            .navigationTitle("Voice settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { done() }
                        .disabled(saving || !params.valid)
                        .accessibilityIdentifier("voicechat.done")
                }
            }
            .task { await loadOptions() }
            // A swipe down still saves; a failure there is not worth stopping the person from leaving.
            .onDisappear {
                guard !saved, params.valid, isNew || params != initial else { return }
                let chosen = params
                Task { try? await chat.setVoiceParams(chosen) }
            }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("voicechat.sheet")
    }

    private func done() {
        guard isNew || params != initial else { dismiss(); return }
        saving = true
        saveError = nil
        Task {
            do { try await chat.setVoiceParams(params); saved = true; dismiss() }
            catch { saveError = error.localizedDescription }
            saving = false
        }
    }

    private func loadOptions() async {
        optionsError = nil
        do { options = try await store.voiceOptions() }
        catch { optionsError = error.localizedDescription }
    }

    private func taskChip(_ task: VoiceTask) -> some View {
        let on = params.task == task
        return Button {
            // The voice is kept across tasks; Convert only takes Kokoro and made voices.
            var next = params
            next.task = task
            if task == .convert, options?.converting.contains(where: { $0.id == next.voiceId }) != true { next.voiceId = nil }
            params = next
        } label: {
            Text(task.title).font(.subheadline.weight(.medium))
                .padding(.horizontal, 14).frame(minHeight: 44)
                .background(on ? palette.accent : palette.surface2, in: Capsule())
                .foregroundStyle(on ? palette.onAccent : palette.ink)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("voicechat.task.\(task.rawValue)")
    }

    // MARK: The persona row

    private var personaRow: some View {
        let convert = params.task == .convert
        let language = VoiceLanguage.spoken(by: params)
        let fitting = VoiceLanguage.voices(convert ? (options?.converting ?? []) : (options?.speaking ?? []), for: language, kokoro: options?.kokoro == true)
        let choices = fitting.voices
        let chosen = choices.first { $0.id == params.voiceId }
        // A language other than English is read by the computer's own voice for it (Kokoro is English only).
        let defaultName = language.map { VoiceLanguage.base($0) != "en" } == true
            ? String(localized: "The computer’s \(VoiceLanguage.name(language!)) voice") : String(localized: "This computer’s default voice")
        let name = chosen?.name ?? (convert ? String(localized: "Choose a voice") : defaultName)
        return VStack(alignment: .leading, spacing: 6) {
            Menu {
                if !convert { Button(defaultName) { params.voiceId = nil } }
                ForEach(choices) { v in
                    Button { params.voiceId = v.id } label: {
                        if params.voiceId == v.id { Label(v.name, systemImage: "checkmark") } else { Text(v.name) }
                    }
                    .accessibilityIdentifier("voicechat.voice.\(v.id)")
                }
                if convert && choices.isEmpty { Text("No voice to convert to yet. Make one on the computer.") }
            } label: {
                HStack(spacing: 12) {
                    Text(String(name.prefix(1)).uppercased()).font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                        .frame(width: 36, height: 36).background(palette.accent.opacity(0.14), in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name).foregroundStyle(palette.ink).lineLimit(2).minimumScaleFactor(0.8).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Text("Voice").font(.footnote).foregroundStyle(palette.inkSoft)
                    }
                    Spacer(minLength: 4)
                    if options == nil && optionsError == nil { ProgressView() } else { Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(palette.inkFaint) }
                }
                .frame(minHeight: 56).contentShape(Rectangle())
            }
            .disabled(options == nil)
            .accessibilityIdentifier("voicechat.persona")
            if let note = fitting.note, options != nil {
                Text(languageNote(note)).font(.footnote).foregroundStyle(palette.inkSoft).accessibilityIdentifier("voicechat.languageNote")
            }
            if options == nil && optionsError == nil {
                Text("Reading the computer’s voices…").font(.footnote).foregroundStyle(palette.inkSoft)
            }
            if let optionsError {
                Text("Couldn’t read the computer’s voices. \(optionsError)").font(.footnote).foregroundStyle(palette.warning)
                Button("Try again") { Task { await loadOptions() } }.font(.footnote)
            }
        }
    }

    // MARK: Only this task's settings

    @ViewBuilder private var settings: some View {
        switch params.task {
        case .narrate:
            languagePick("Language", $params.voiceLanguage, auto: Text("From the text"), id: "voicechat.language")
            speedRow
            choice("Style", VoiceChatParams.styles, $params.style) { styleName($0) }
            choice("File type", VoiceChatParams.formats, $params.format) { Text($0.uppercased()) }
            Toggle("Skip code blocks", isOn: $params.skipCode)
            Toggle("Pause at headings", isOn: $params.pauseAtHeadings)
        case .voiceover:
            choice("Script", VoiceChatParams.scripts, $params.script) { scriptName($0) }
            if params.script == "translate" {
                languagePick("Translate to", Binding(get: { params.voiceLanguage == "auto" ? "en" : params.voiceLanguage }, set: { params.voiceLanguage = $0 }),
                             auto: nil, id: "voicechat.language")
            } else {
                languagePick("Language", $params.voiceLanguage, auto: params.script == "mine" ? Text("From the text") : Text("Same as the video"), id: "voicechat.language")
            }
            if params.script != "mine" {
                languagePick("Video speaks", $params.transcribeLanguage, auto: Text("Detect"), id: "voicechat.videoSpeaks", clearsVoice: false)
            }
            choice("Original sound", VoiceChatParams.originalSounds, $params.originalSound) { originalName($0) }
            Toggle("Subtitles", isOn: $params.subtitles)
            speedRow
            choice("Style", VoiceChatParams.styles, $params.style) { styleName($0) }
            // A menu, not segments: "Let it run over" does not fit a quarter of a phone's width.
            Picker("Runs long", selection: $params.runsLong) {
                ForEach(VoiceChatParams.runsLongChoices, id: \.self) { runsLongName($0).tag($0) }
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("voicechat.runsLong")
            if params.runsLong == "ask" {
                Text("Lines that run past their room are listed with fixes after the voice over is made.").font(.footnote).foregroundStyle(palette.inkSoft)
            }
        case .edit:
            Toggle("Remove noise", isOn: $params.denoise)
            // A strength or pause row is drawn only while its step is on.
            if params.denoise { choice("Strength", VoiceChatParams.noiseStrengths, $params.noiseStrength) { noiseName($0) } }
            Toggle("Cut low rumble", isOn: $params.highPass)
            Toggle("Shorten pauses", isOn: $params.shortenPauses)
            if params.shortenPauses {
                choice("Longest pause kept", VoiceChatParams.pauses, $params.maxPause) { Text("\(Self.number($0)) s") }
            }
            choice("Loudness", VoiceChatParams.loudnessLevels, $params.loudness) { loudnessName($0) }
            choice("File type", VoiceChatParams.formats, $params.format) { Text($0.uppercased()) }
        case .convert:
            choice("File type", VoiceChatParams.formats, $params.format) { Text($0.uppercased()) }
        case .transcribe:
            Toggle("Name the speakers", isOn: $params.speakers)
            if params.speakers {
                choice("How many", VoiceChatParams.speakerCounts, $params.speakerCount) { $0 == 0 ? Text("Auto") : Text("\($0)") }
            }
            Toggle("Timestamps", isOn: $params.timestamps)
            choice("Language", VoiceChatParams.languages, $params.transcribeLanguage) { $0 == "auto" ? Text("Auto") : Text($0.uppercased()) }
            choice("Save as", VoiceChatParams.files, $params.transcriptFiles) { filesName($0) }
        }
    }

    private var speedRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("Speed")
                Spacer()
                Text("\(Self.number(params.speed))x").foregroundStyle(palette.inkSoft)
            }
            Slider(value: Binding(get: { params.speed }, set: { params.speed = ($0 * 20).rounded() / 20 }), in: 0.5...2)
                .accessibilityIdentifier("voicechat.speed")
        }
    }

    private static func number(_ d: Double) -> String {
        d == d.rounded() ? String(Int(d)) : String(format: "%g", (d * 100).rounded() / 100)
    }

    /// A short list is a segmented control; a long one a menu.
    @ViewBuilder private func choice<T: Hashable>(_ title: LocalizedStringKey, _ values: [T], _ selection: Binding<T>, name: @escaping (T) -> some View) -> some View {
        if values.count <= 4 {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.footnote).foregroundStyle(palette.inkSoft)
                Picker(title, selection: selection) { ForEach(values, id: \.self) { name($0).tag($0) } }
                    .pickerStyle(.segmented)
            }
        } else {
            Picker(title, selection: selection) { ForEach(values, id: \.self) { name($0).tag($0) } }
                .pickerStyle(.menu)
        }
    }

    /// A language menu. A language the chosen voice does not speak clears the voice, so the computer's voice for it is used.
    private func languagePick(_ title: LocalizedStringKey, _ selection: Binding<String>, auto: Text?, id: String, clearsVoice: Bool = true) -> some View {
        Picker(title, selection: Binding(get: { selection.wrappedValue }, set: { picked in
            selection.wrappedValue = picked
            guard clearsVoice, let voiceId = params.voiceId, let language = VoiceLanguage.spoken(by: params) else { return }
            if let voice = options?.voices.first(where: { $0.id == voiceId }), !VoiceLanguage.speaks(voice, language) { params.voiceId = nil }
            else if options?.voices.contains(where: { $0.id == voiceId }) != true { params.voiceId = nil }
        })) {
            if let auto { auto.tag("auto") }
            ForEach(VoiceChatParams.languages.dropFirst(), id: \.self) { Text(VoiceLanguage.name($0)).tag($0) }
            // A language set elsewhere (`pt-BR`) stays selectable so the row never shows nothing.
            if !VoiceChatParams.languages.contains(selection.wrappedValue) { Text(VoiceLanguage.name(selection.wrappedValue)).tag(selection.wrappedValue) }
        }
        .pickerStyle(.menu)
        .accessibilityIdentifier(id)
    }

    private func languageNote(_ note: VoiceLanguage.Note) -> String {
        switch note {
        case .noVoice(let code):
            let n = VoiceLanguage.name(code)
            return String(localized: "This computer has no \(n) voice. Kokoro voices are English only, so add a \(n) voice in your system’s speech settings.")
        case .ownVoices(let code):
            let n = VoiceLanguage.name(code)
            return String(localized: "Kokoro voices are English only, so these are this computer’s own \(n) voices.")
        case .noEnglish: return String(localized: "No English voices on this computer.")
        }
    }

    private func runsLongName(_ v: String) -> Text {
        switch v { case "speed": Text("Speed up"); case "trim": Text("Trim"); case "over": Text("Let it run over"); default: Text("Ask me") }
    }

    private func styleName(_ v: String) -> Text {
        switch v { case "warm": Text("Warm"); case "bright": Text("Bright"); case "calm": Text("Calm"); default: Text("Neutral") }
    }
    private func scriptName(_ v: String) -> Text {
        switch v { case "mine": Text("My words"); case "translate": Text("Translate"); default: Text("Write it") }
    }
    private func originalName(_ v: String) -> Text {
        switch v { case "mute": Text("Mute"); case "keep": Text("Keep"); default: Text("Lower") }
    }
    private func noiseName(_ v: String) -> Text {
        switch v { case "light": Text("Light"); case "strong": Text("Strong"); default: Text("Medium") }
    }
    private func loudnessName(_ v: String) -> Text {
        switch v { case "video": Text("Video"); case "none": Text("Off"); default: Text("Podcast") }
    }
    private func filesName(_ v: String) -> Text {
        switch v { case "txt": Text("Text"); case "srt": Text("SRT"); default: Text("Text and SRT") }
    }
}

/// A voice chat's reply: the recording with Play and Save, the narration's parts folded under it, the transcript,
/// and one Save per download. Files are fetched from the computer when asked for (a reply can be much larger than a
/// screen of text), never at open. A part or line can be read again, and an earlier take switched back to.
/// In a chat's offline copy the words, parts and transcript stay and the recordings wait for the computer.
struct VoiceReplyCard: View {
    let chat: ChatModel
    let messageId: String
    let reply: VoiceReply
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var partsOpen = false
    @State private var transcriptOpen = true
    @State private var redoing: RedoTarget?
    @State private var redoAll = false
    @State private var busy = false
    @State private var error: String?

    struct RedoTarget: Identifiable {
        let index: Int
        let text: String
        var id: Int { index }
    }

    private var offline: Bool { chat.savedAt != nil || chat.computerUnreachable }
    private var isVoiceOver: Bool { reply.task == .voiceover }

    private func name(of voiceId: String?) -> String? {
        voiceId.map { id in store.voiceChoices?.voices.first { $0.id == id }?.name ?? String(id.split(separator: ":").last ?? Substring(id)) }
    }

    var body: some View {
        let voiceName = name(of: reply.voiceId)
        VStack(alignment: .leading, spacing: 8) {
            if offline {
                if reply.player != nil {
                    Label("Open on the computer to play", systemImage: "desktopcomputer")
                        .font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44, alignment: .leading)
                        .accessibilityIdentifier("voicechat.offlineNote")
                }
            } else if let player = reply.player {
                VoicePlayerRow(chat: chat, messageId: messageId, file: player, revision: reply.revision).id(reply.revision)
            }
            let line = [voiceName, reply.detail.isEmpty ? nil : reply.detail].compactMap { $0 }.joined(separator: " · ")
            if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(palette.inkSoft) }
            if !offline {
                ForEach(reply.files.filter { $0 != reply.player && $0.kind != "saved" }, id: \.key) { file in
                    VoiceSaveRow(chat: chat, messageId: messageId, file: file, revision: reply.revision)
                }
            }
            if reply.parts.count > 1 || (reply.parts.count == 1 && reply.parts[0].redoable) {
                DisclosureGroup(isExpanded: $partsOpen) {
                    if reply.parts.count > 1 && reply.parts.contains(where: \.redoable) && !offline { redoAllButton(title: "Redo all parts") }
                    ForEach(reply.parts) { part in
                        VStack(alignment: .leading, spacing: 2) {
                            if let title = part.title { Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink) }
                            if let start = part.start {
                                Text("Starts at \(VoiceReply.clock(start))").font(.caption2).foregroundStyle(palette.inkFaint)
                            }
                            Text(part.text).font(.callout).foregroundStyle(palette.ink)
                            takeControls(index: part.index, text: part.text, active: part.version, versions: part.versions)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                    }
                } label: {
                    Text("Script · \(reply.parts.count) parts").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44)
                        .accessibilityIdentifier("voicechat.parts")
                }
            }
            if !reply.lines.isEmpty {
                DisclosureGroup(isExpanded: $partsOpen) {
                    if reply.lines.count > 1 && reply.lines.contains(where: \.redoable) && !offline { redoAllButton(title: "Redo all lines") }
                    ForEach(reply.lines) { l in
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Starts at \(VoiceReply.clock(l.start))").font(.caption2).foregroundStyle(palette.inkFaint)
                            Text(l.text).font(.callout).foregroundStyle(palette.ink)
                            takeControls(index: l.index, text: l.text, active: l.version, versions: l.versions)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                    }
                } label: {
                    Text("Script · \(reply.lines.count) lines").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44)
                        .accessibilityIdentifier("voicechat.lines")
                }
            }
            runsLongList
            if let error { Text(error).font(.footnote).foregroundStyle(palette.danger).accessibilityIdentifier("voicechat.redoError") }
            if !reply.paragraphs.isEmpty {
                DisclosureGroup(isExpanded: $transcriptOpen) {
                    ForEach(reply.paragraphs) { para in
                        VStack(alignment: .leading, spacing: 2) {
                            Text([para.speaker, VoiceReply.clock(para.start)].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(palette.inkFaint)
                            Text(para.text).font(.callout).foregroundStyle(palette.ink)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                    }
                } label: {
                    Text("Transcript").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44)
                        .accessibilityIdentifier("voicechat.transcript")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voicechat.reply")
        .sheet(item: $redoing) { target in
            VoiceRedoSheet(title: isVoiceOver ? String(localized: "Read this line again") : String(localized: "Read this part again"),
                           text: target.text, options: store.voiceChoices) { voice, text, speed in
                try await redo(.redo(index: target.index, voice: voice, text: text, speedPercent: speed))
            }
        }
        .sheet(isPresented: $redoAll) {
            VoiceRedoSheet(title: isVoiceOver ? String(localized: "Read every line again") : String(localized: "Read every part again"),
                           text: nil, options: store.voiceChoices) { voice, _, speed in try await redo(.all(voice: voice, speedPercent: speed)) }
        }
    }

    private enum Redo { case redo(index: Int, voice: VoiceRedoVoice, text: String?, speedPercent: Int?), all(voice: VoiceRedoVoice, speedPercent: Int?), version(index: Int, n: Int) }

    private func redo(_ what: Redo) async throws {
        let id = chat.savedMessageId(messageId)
        let request: (channel: String, args: [JSONValue])?
        switch what {
        case .redo(let index, let voice, let text, let speed):
            request = VoiceRedo.redo(task: reply.task, session: chat.sessionId, message: id, index: index, voice: voice, text: text, speedPercent: speed)
        case .all(let voice, let speed):
            request = VoiceRedo.redoAll(task: reply.task, session: chat.sessionId, message: id, voice: voice, speedPercent: speed)
        case .version(let index, let n):
            request = VoiceRedo.version(task: reply.task, session: chat.sessionId, message: id, index: index, version: n)
        }
        try await chat.redoVoice(request)
    }

    // MARK: Lines that run long

    private func misfitNote(_ m: VoiceReply.Misfit) -> String {
        let at = VoiceReply.clock(m.start)
        if m.cut { return String(localized: "Line \(m.line) (\(at)) runs past the end of the video and is cut.") }
        let over = VoiceChatParams.secondsText(m.over)
        return String(localized: "Line \(m.line) (\(at)) runs \(over) s past its room.")
    }

    private static let fixes: [(fix: String, label: LocalizedStringKey, all: LocalizedStringKey)] = [
        ("trim", "Shorten", "Shorten all"), ("speed", "Speed up", "Speed up all"), ("over", "Let it run over", "Let all run over"),
    ]

    /// The lines that run long. When the reply was made with Runs long on Ask me, each comes with Shorten, Speed up and
    /// Let it run over, and with several, the same three for all. A reply from before Runs long lists them without buttons.
    @ViewBuilder private var runsLongList: some View {
        let long = reply.stillLong
        if isVoiceOver && (!long.isEmpty || reply.runsLongNote != nil) {
            let ask = reply.offersFixes && !offline
            VStack(alignment: .leading, spacing: 4) {
                if let note = reply.runsLongNote { Text(note).font(.footnote).foregroundStyle(palette.inkSoft).accessibilityIdentifier("voicechat.runsLongNote") }
                ForEach(long) { m in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(misfitNote(m)).font(.footnote).foregroundStyle(palette.inkSoft).accessibilityIdentifier("voicechat.misfit.\(m.line)")
                        if ask {
                            HStack(spacing: 16) {
                                ForEach(Self.fixes, id: \.fix) { f in
                                    Button { fit(f.fix, lines: [m.line - 1]) } label: {
                                        Text(f.label).font(.subheadline).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(busy || chat.sending)
                                    .accessibilityIdentifier("voicechat.fit.\(f.fix).\(m.line)")
                                }
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                }
                if ask && long.count > 1 {
                    HStack(spacing: 16) {
                        ForEach(Self.fixes, id: \.fix) { f in
                            Button { fit(f.fix, lines: nil) } label: {
                                Text(f.all).font(.subheadline).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(busy || chat.sending)
                            .accessibilityIdentifier("voicechat.fitAll.\(f.fix)")
                        }
                    }
                }
                if busy || chat.sending {
                    HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Updating voice over…").font(.footnote).foregroundStyle(palette.inkFaint) }
                }
            }
        }
    }

    /// One signed `chat:voiceOverFit`, sent the way Redo is: progress and disabled state while it runs, errors shown under the reply.
    private func fit(_ fix: String, lines: [Int]?) {
        busy = true; error = nil
        Task {
            do {
                try await chat.redoVoice(VoiceRedo.fit(session: chat.sessionId, message: chat.savedMessageId(messageId), fix: fix, lines: lines))
            } catch { self.error = error.localizedDescription }
            busy = false
        }
    }

    private func redoAllButton(title: LocalizedStringKey) -> some View {
        Button { redoAll = true } label: {
            Label(title, systemImage: "arrow.triangle.2.circlepath").font(.subheadline).foregroundStyle(palette.accent)
                .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy || chat.sending)
        .accessibilityIdentifier("voicechat.redoAll")
    }

    /// Redo, and once there are two takes the switch (`v2 · Emma · 0.9x`) that picks which one is in the recording.
    @ViewBuilder private func takeControls(index: Int, text: String, active: Int?, versions: [VoiceReply.Version]) -> some View {
        if !offline && !versions.isEmpty {
            HStack(spacing: 12) {
                Button { redoing = RedoTarget(index: index, text: text) } label: {
                    Label("Redo", systemImage: "arrow.counterclockwise").font(.subheadline).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy || chat.sending)
                .accessibilityIdentifier("voicechat.redo.\(index)")
                if versions.count > 1 {
                    Menu {
                        ForEach(versions) { v in
                            Button {
                                guard v.n != active else { return }
                                busy = true; error = nil
                                Task {
                                    do { try await redo(.version(index: index, n: v.n)) } catch { self.error = error.localizedDescription }
                                    busy = false
                                }
                            } label: {
                                if v.n == active { Label(takeLabel(v), systemImage: "checkmark") } else { Text(takeLabel(v)) }
                            }
                        }
                    } label: {
                        let current = versions.first { $0.n == active } ?? versions.last
                        Text(current.map(takeLabel) ?? "").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .disabled(busy || chat.sending)
                    .accessibilityIdentifier("voicechat.versions.\(index)")
                }
                if busy || chat.sending { ProgressView().controlSize(.small) }
            }
        }
    }

    private func takeLabel(_ v: VoiceReply.Version) -> String {
        ["v\(v.n)", name(of: v.voiceId), v.speed.map { "\($0 == $0.rounded() ? String(Int($0)) : String($0))x" }].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Words, a voice and a speed for reading a part or line again. The voice is the part's own, the computer's default or one the
/// computer lists (Narrate's choices; never a made voice, never a download). The speed is the part's own or one of the
/// desktop's five, sent as a whole percent. Read again is a signed Change.
struct VoiceRedoSheet: View {
    let title: String
    /// The words of the part or line, editable; nil when every part is read again as it is.
    let text: String?
    let options: VoiceOptions?
    let run: (VoiceRedoVoice, String?, Int?) async throws -> Void
    @State private var words: String
    @State private var voice: VoiceRedoVoice = .keep
    /// nil keeps the part's own speed.
    @State private var speedPercent: Int?
    @State private var working = false
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette

    init(title: String, text: String?, options: VoiceOptions?, run: @escaping (VoiceRedoVoice, String?, Int?) async throws -> Void) {
        self.title = title; self.text = text; self.options = options; self.run = run
        _words = State(initialValue: text ?? "")
    }

    /// 80 is "0.8x", 100 is "1x", 125 is "1.25x".
    static func speedLabel(_ percent: Int) -> String {
        let v = Double(percent) / 100
        return (v == v.rounded() ? String(Int(v)) : String(v)) + "x"
    }

    private var voiceName: String {
        switch voice {
        case .keep: String(localized: "Same voice")
        case .standard: String(localized: "This computer’s default voice")
        case .voice(let id): options?.speaking.first { $0.id == id }?.name ?? id
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if text != nil {
                    Section("Words") {
                        TextEditor(text: $words).frame(minHeight: 120).accessibilityIdentifier("voicechat.redoWords")
                    }
                }
                Section {
                    Menu {
                        Button { voice = .keep } label: { if voice == .keep { Label("Same voice", systemImage: "checkmark") } else { Text("Same voice") } }
                        Button { voice = .standard } label: { Text("This computer’s default voice") }
                        ForEach(options?.speaking ?? []) { v in
                            Button { voice = .voice(v.id) } label: {
                                if voice == .voice(v.id) { Label(v.name, systemImage: "checkmark") } else { Text(v.name) }
                            }
                        }
                    } label: {
                        HStack {
                            Text("Voice").foregroundStyle(palette.ink)
                            Spacer()
                            Text(voiceName).foregroundStyle(palette.inkSoft)
                            Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(palette.inkFaint)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("voicechat.redoVoice")
                    Menu {
                        Button { speedPercent = nil } label: { if speedPercent == nil { Label("Same speed", systemImage: "checkmark") } else { Text("Same speed") } }
                        ForEach(VoiceRedo.speedPercents, id: \.self) { pct in
                            Button { speedPercent = pct } label: {
                                if speedPercent == pct { Label(Self.speedLabel(pct), systemImage: "checkmark") } else { Text(Self.speedLabel(pct)) }
                            }
                        }
                    } label: {
                        HStack {
                            Text("Speed").foregroundStyle(palette.ink)
                            Spacer()
                            Text(speedPercent.map(Self.speedLabel) ?? String(localized: "Same speed")).foregroundStyle(palette.inkSoft)
                            Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(palette.inkFaint)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("voicechat.redoSpeed")
                } footer: {
                    Text("Same speed keeps the pace it had. Earlier takes stay, and you can switch back.")
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("voicechat.redoHelp")
                }
                if let error { Section { Text(error).font(.footnote).foregroundStyle(palette.danger) } }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(working ? "Reading again…" : "Read again") {
                        working = true; error = nil
                        Task {
                            do {
                                let changed = text.map { $0 != words ? words : nil } ?? nil
                                try await run(voice, changed, speedPercent)
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                            working = false
                        }
                    }
                    .disabled(working || (text != nil && words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                    .accessibilityIdentifier("voicechat.readAgain")
                }
            }
        }
        // Start with room for the words editor, both pickers and the wrapping footer.
        .presentationDetents([.large])
    }
}

private extension VoiceFile {
    var key: String { "\(kind)-\(index)" }
}

/// Fetch a file once and keep going with what was fetched; the state says what the buttons show.
@MainActor @Observable
private final class FetchedFile {
    var url: URL?
    var busy = false
    var error: String?
    private let chat: ChatModel
    private let store: ComputersStore
    private let messageId: String
    let file: VoiceFile
    /// What the reply held when this was asked for: a redo changes the recording under the same name.
    private let revision: String

    init(chat: ChatModel, store: ComputersStore, messageId: String, file: VoiceFile, revision: String) {
        self.chat = chat; self.store = store; self.messageId = messageId; self.file = file; self.revision = revision
    }

    func ensure() async -> URL? {
        if let url, FileManager.default.fileExists(atPath: url.path) { return url }
        busy = true; error = nil
        defer { busy = false }
        let safe = String(file.name.map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_" ? $0 : "_" })
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("voice", isDirectory: true)
        let take = String(revision.unicodeScalars.reduce(UInt32(5381)) { ($0 &* 33) &+ $1.value }, radix: 16)
        let target = dir.appendingPathComponent("\(chat.sessionId)-\(messageId)-\(file.kind)\(file.index)-\(take)-\(safe)")
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if !FileManager.default.fileExists(atPath: target.path) {
                try await store.downloadVoiceFile(chat: chat.sessionId, message: chat.savedMessageId(messageId), file: file, to: target)
            }
            url = target
            return target
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
            return nil
        }
    }
}

/// Save: fetch the file if needed, then Files asks where to keep it.
private struct SaveButton: View {
    let fetched: FetchedFile
    @State private var moving = false
    @State private var copy: URL?
    @Environment(\.palette) private var palette

    var body: some View {
        Button {
            Task {
                guard let url = await fetched.ensure() else { return }
                // The picker moves the file it is given, so it gets a copy and the player keeps its own.
                let temp = FileManager.default.temporaryDirectory.appendingPathComponent("voice-save-\(UUID().uuidString)", isDirectory: true)
                let target = temp.appendingPathComponent(fetched.file.name)
                try? FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
                if (try? FileManager.default.copyItem(at: url, to: target)) != nil { copy = target; moving = true }
            }
        } label: {
            Label(fetched.busy ? "Getting it from your computer…" : "Save", systemImage: "arrow.down.circle")
                .font(.subheadline).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(fetched.busy)
        .fileMover(isPresented: $moving, file: copy) { _ in copy = nil }
        .accessibilityIdentifier("voicechat.save")
    }
}

private struct VoiceSaveRow: View {
    @State private var fetched: FetchedFile
    @Environment(\.palette) private var palette

    init(chat: ChatModel, messageId: String, file: VoiceFile, revision: String) {
        _fetched = State(initialValue: FetchedFile(chat: chat, store: chat.computers, messageId: messageId, file: file, revision: revision))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(fetched.file.name).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                SaveButton(fetched: fetched)
            }
            if let error = fetched.error { Text("Couldn’t get that file. \(error)").font(.footnote).foregroundStyle(palette.danger) }
        }
    }
}

private struct VoicePlayerRow: View {
    @State private var fetched: FetchedFile
    @State private var player: AVPlayer?
    @State private var playing = false
    @Environment(\.palette) private var palette

    init(chat: ChatModel, messageId: String, file: VoiceFile, revision: String) {
        _fetched = State(initialValue: FetchedFile(chat: chat, store: chat.computers, messageId: messageId, file: file, revision: revision))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if fetched.file.isVideo, let player {
                VideoPlayer(player: player).frame(height: 200).clipShape(RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("voicechat.video")
            }
            HStack(spacing: 4) {
                if !(fetched.file.isVideo && player != nil) {
                    Button(action: toggle) {
                        Group {
                            if fetched.busy { ProgressView() } else {
                                Image(systemName: playing ? "pause.fill" : "play.fill").foregroundStyle(palette.accent)
                            }
                        }
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(playing ? "Pause" : "Play")
                    .accessibilityIdentifier("voicechat.play")
                }
                Text(fetched.file.name).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                SaveButton(fetched: fetched)
            }
            if fetched.busy { Text("Getting it from your computer…").font(.footnote).foregroundStyle(palette.inkSoft) }
            if let error = fetched.error { Text("Couldn’t get that file. \(error)").font(.footnote).foregroundStyle(palette.danger) }
        }
        .onDisappear { player?.pause(); playing = false }
        .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime)) { _ in playing = false }
    }

    private func toggle() {
        Task {
            if let player {
                if playing { player.pause(); playing = false } else { player.play(); playing = true }
                return
            }
            guard let url = await fetched.ensure() else { return }
            try? AVAudioSession.sharedInstance().setCategory(.playback)
            try? AVAudioSession.sharedInstance().setActive(true)
            let made = AVPlayer(url: url)
            player = made
            // A video shows its own controls once fetched; audio starts at once.
            if !fetched.file.isVideo { made.play(); playing = true }
        }
    }
}
