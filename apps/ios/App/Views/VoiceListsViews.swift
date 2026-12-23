import NekkoKit
import NekkoProtocol
import SwiftUI

/// Settings → Dictation → Words: names speech should spell the user's way, and the ones picked up for them.
struct VoiceWordsView: View {
    @Environment(\.palette) private var palette
    @State private var typed = ""
    @State private var editing: VoiceWord?
    @State private var heard = ""
    @State private var error: String?
    @Environment(AppModel.self) private var app
    private var voice: VoiceListsModel { app.voice }

    var body: some View {
        List {
            Group {
                Section {
                    HStack(spacing: 12) {
                        TextField("Add a word", text: $typed)
                            .autocorrectionDisabled().submitLabel(.done).onSubmit(add)
                            .accessibilityIdentifier("voiceWords.field")
                        Button("Add", action: add).buttonStyle(.plain).foregroundStyle(blank ? palette.inkFaint : palette.accent)
                            .frame(minHeight: 44).disabled(blank)
                            .accessibilityIdentifier("voiceWords.add")
                    }
                    ForEach(voice.lists.words) { word in
                        Button { heard = word.heard.joined(separator: ", "); editing = word } label: {
                            VoiceListRow(title: word.text, detail: word.heard.isEmpty ? nil : String(localized: "Also heard as \(word.heard.joined(separator: ", "))"))
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Changes how it is misheard")
                        .swipeActions { Button("Remove", role: .destructive) { change { $0.words.removeAll { $0.text == word.text } } } }
                    }
                    if let error { Text(error).font(.footnote).foregroundStyle(palette.danger) }
                } header: { SectionHeader("Yours") } footer: {
                    Text(voice.locked ?? String(localized: "Names and terms to spell your way, like a project or a teammate."))
                        .foregroundStyle(palette.inkSoft)
                }
                if !voice.offered.isEmpty {
                    Section {
                        ForEach(voice.offered) { word in
                            HStack {
                                VoiceListRow(title: word.text, detail: word.chats.map { String(localized: "In \($0) chats") } ?? String(localized: "A project"))
                                Button("Keep") { change { $0.add(word: word.text) } }
                                    .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minWidth: 44, minHeight: 44)
                                    .accessibilityLabel("Keep \(word.text)")
                            }
                            .swipeActions { Button("Ignore", role: .destructive) { change { $0.ignore(word.text) } } }
                        }
                    } header: { SectionHeader("Picked up from your projects and chats") } footer: {
                        Text("These already help it listen. Keep one to always spell it this way, or swipe to ignore it.").foregroundStyle(palette.inkSoft)
                    }
                }
            }
            .listRowBackground(Color.clear).listRowSeparator(.hidden).listSectionSeparator(.hidden)
        }
        .voiceListPage("Words")
        .disabled(voice.locked != nil)
        .task { await voice.refreshLearned() }
        .alert(editing?.text ?? "", isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } }), presenting: editing) { word in
            TextField("Also heard as", text: $heard)
            Button("Save") { change { $0.setHeard(word.text, heard) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("What you get instead when it is misheard, separated by commas.") }
    }

    private var blank: Bool { VoiceLists.tidy(typed).isEmpty }

    private func add() {
        guard !blank else { return }
        let word = typed
        typed = ""
        change { $0.add(word: word) }
    }

    private func change(_ edit: @escaping (inout VoiceLists) -> Void) {
        Task { do { try await voice.change(edit); error = nil } catch { self.error = error.localizedDescription } }
    }
}

/// Settings → Dictation → Voice commands: "Nekko, <phrase>" sends the saved text to the chat in front.
struct VoiceCommandsView: View {
    @Environment(\.palette) private var palette
    @State private var adding = false
    @State private var say = ""
    @State private var text = ""
    @State private var error: String?
    @Environment(AppModel.self) private var app
    private var voice: VoiceListsModel { app.voice }

    var body: some View {
        List {
            Group {
                Section {
                    ForEach(voice.lists.commands) { command in
                        Button { say = command.say; text = command.text; adding = true } label: {
                            VoiceListRow(title: "Nekko, \(command.say)", detail: command.text)
                        }
                        .buttonStyle(.plain)
                        .swipeActions { Button("Remove", role: .destructive) { change { $0.commands.removeAll { $0.id == command.id } } } }
                    }
                    Button { say = ""; text = ""; adding = true } label: { Label("Add a command", systemImage: "plus").labelStyle(.quietRow) }
                        .accessibilityIdentifier("voiceCommands.add")
                    if let error { Text(error).font(.footnote).foregroundStyle(palette.danger) }
                } header: { SectionHeader("Yours") } footer: {
                    Text(voice.locked ?? String(localized: "Or say “Nekko, add a new command for this” in a chat.")).foregroundStyle(palette.inkSoft)
                }
            }
            .listRowBackground(Color.clear).listRowSeparator(.hidden).listSectionSeparator(.hidden)
        }
        .voiceListPage("Voice commands")
        .disabled(voice.locked != nil)
        .alert("Voice command", isPresented: $adding) {
            TextField("What you say", text: $say)
            TextField("What it sends", text: $text)
            Button("Save", action: save)
            Button("Cancel", role: .cancel) {}
        } message: { Text("Say “Nekko” and then the phrase.") }
    }

    private func save() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { return }
        guard let phrase = commandPhrase(say) else {
            error = String(localized: "“\(say)” already does something. Pick other words.")
            return
        }
        change { _ = $0.save(say: phrase, text: message) }
    }

    private func change(_ edit: @escaping (inout VoiceLists) -> Void) {
        Task { do { try await voice.change(edit); error = nil } catch { self.error = error.localizedDescription } }
    }
}

private struct VoiceListRow: View {
    @Environment(\.palette) private var palette
    let title: String
    let detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(palette.ink).lineLimit(1)
            if let detail { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(2) }
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }
}

private extension View {
    func voiceListPage(_ title: LocalizedStringKey) -> some View {
        listStyle(.plain).listSectionSpacing(20)
            .appBackground().navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    }
}

#if DEBUG
/// The real pages over a made-up computer's lists: `-uiTestVoiceLists words|commands`.
struct VoiceListsFixture: View {
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store

    var body: some View {
        NavigationStack {
            if UserDefaults.standard.string(forKey: "uiTestVoiceLists") == "commands" { VoiceCommandsView() } else { VoiceWordsView() }
        }
        .onAppear { app.voice.seedFixture(store) }
    }
}
#endif
