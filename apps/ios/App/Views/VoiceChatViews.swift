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
            .composerLineText(open: false)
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
        let choices = convert ? (options?.converting ?? []) : (options?.speaking ?? [])
        let chosen = choices.first { $0.id == params.voiceId }
        let name = chosen?.name ?? (convert ? String(localized: "Choose a voice") : String(localized: "This computer’s default voice"))
        return VStack(alignment: .leading, spacing: 6) {
            Menu {
                if !convert { Button("This computer’s default voice") { params.voiceId = nil } }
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
                        Text(name).foregroundStyle(palette.ink).lineLimit(1)
                        Text("Voice").font(.footnote).foregroundStyle(palette.inkSoft)
                    }
                    Spacer(minLength: 4)
                    if options == nil && optionsError == nil { ProgressView() } else { Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(palette.inkFaint) }
                }
                .frame(minHeight: 56).contentShape(Rectangle())
            }
            .disabled(options == nil)
            .accessibilityIdentifier("voicechat.persona")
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
            speedRow
            choice("Style", VoiceChatParams.styles, $params.style) { styleName($0) }
            choice("File type", VoiceChatParams.formats, $params.format) { Text($0.uppercased()) }
            Toggle("Skip code blocks", isOn: $params.skipCode)
            Toggle("Pause at headings", isOn: $params.pauseAtHeadings)
        case .voiceover:
            choice("Script", VoiceChatParams.scripts, $params.script) { scriptName($0) }
            choice("Original sound", VoiceChatParams.originalSounds, $params.originalSound) { originalName($0) }
            Toggle("Subtitles", isOn: $params.subtitles)
            speedRow
            choice("Style", VoiceChatParams.styles, $params.style) { styleName($0) }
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
/// screen of text), never at open.
struct VoiceReplyCard: View {
    let chat: ChatModel
    let messageId: String
    let reply: VoiceReply
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var partsOpen = false
    @State private var transcriptOpen = true

    var body: some View {
        let voiceName = reply.voiceId.map { id in store.voiceChoices?.voices.first { $0.id == id }?.name ?? String(id.split(separator: ":").last ?? Substring(id)) }
        VStack(alignment: .leading, spacing: 8) {
            if let player = reply.player { VoicePlayerRow(chat: chat, messageId: messageId, file: player) }
            let line = [voiceName, reply.detail.isEmpty ? nil : reply.detail].compactMap { $0 }.joined(separator: " · ")
            if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(palette.inkSoft) }
            ForEach(reply.files.filter { $0 != reply.player && $0.kind != "saved" }, id: \.key) { file in
                VoiceSaveRow(chat: chat, messageId: messageId, file: file)
            }
            if reply.parts.count > 1 {
                DisclosureGroup(isExpanded: $partsOpen) {
                    ForEach(reply.parts) { part in
                        VStack(alignment: .leading, spacing: 2) {
                            if let title = part.title { Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink) }
                            if let start = part.start {
                                Text("Starts at \(VoiceReply.clock(start))").font(.caption2).foregroundStyle(palette.inkFaint)
                            }
                            Text(part.text).font(.callout).foregroundStyle(palette.ink)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                    }
                } label: {
                    Text("Script · \(reply.parts.count) parts").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44)
                }
                .accessibilityIdentifier("voicechat.parts")
            }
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
                }
                .accessibilityIdentifier("voicechat.transcript")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("voicechat.reply")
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

    init(chat: ChatModel, store: ComputersStore, messageId: String, file: VoiceFile) {
        self.chat = chat; self.store = store; self.messageId = messageId; self.file = file
    }

    func ensure() async -> URL? {
        if let url, FileManager.default.fileExists(atPath: url.path) { return url }
        busy = true; error = nil
        defer { busy = false }
        let safe = String(file.name.map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_" ? $0 : "_" })
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("voice", isDirectory: true)
        let target = dir.appendingPathComponent("\(chat.sessionId)-\(messageId)-\(file.kind)\(file.index)-\(safe)")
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

    init(chat: ChatModel, messageId: String, file: VoiceFile) {
        _fetched = State(initialValue: FetchedFile(chat: chat, store: chat.computers, messageId: messageId, file: file))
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

    init(chat: ChatModel, messageId: String, file: VoiceFile) {
        _fetched = State(initialValue: FetchedFile(chat: chat, store: chat.computers, messageId: messageId, file: file))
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
