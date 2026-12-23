import SwiftUI

/// What you can say while dictating, as the list shows it. The phrases are the grammar's own English, so they are
/// not translated; `AppTests` runs every one through it, so the list can't promise a phrase that does nothing.
@MainActor
enum VoicePhrases {
    struct Phrase: Identifiable {
        let say: String
        let does: LocalizedStringKey
        var id: String { say }
    }

    struct Group: Identifiable {
        let id: String
        let title: LocalizedStringKey
        var note: LocalizedStringKey?
        let phrases: [Phrase]
    }

    static let fix = Group(id: "fix", title: "Fix the words", phrases: [
        Phrase(say: "Nekko, delete the last word", does: "Goes back one word. “Backspace” works too."),
        Phrase(say: "Nekko, delete the last three words", does: "Goes back as many as you say"),
        Phrase(say: "Nekko, delete the last sentence", does: "Goes back one sentence"),
        Phrase(say: "Nekko, change Tuesday to Friday", does: "Swaps a word or phrase"),
        Phrase(say: "Nekko, delete the word really", does: "Takes one word out"),
        Phrase(say: "Nekko, erase that", does: "Takes back the last thing you said"),
        Phrase(say: "Nekko, clear it", does: "Empties the message"),
        Phrase(say: "Nekko, put it back", does: "Undoes the last of these"),
    ])

    static let punctuation = Group(id: "punctuation", title: "Punctuation", note: "Say these as you talk, without “Nekko”.", phrases: [
        Phrase(say: "comma", does: "Adds ,"),
        Phrase(say: "period", does: "Adds . (“full stop” works too)"),
        Phrase(say: "question mark", does: "Adds ?"),
        Phrase(say: "exclamation point", does: "Adds !"),
        Phrase(say: "new line", does: "Starts a new line"),
        Phrase(say: "new paragraph", does: "Leaves an empty line"),
    ])

    static let chat = Group(id: "chat", title: "Send and get around", phrases: [
        Phrase(say: "Nekko, send it", does: "Sends the message"),
        Phrase(say: "Nekko, how’s it going", does: "Says what this chat is doing"),
        Phrase(say: "Nekko, new chat", does: "Starts a new chat"),
        Phrase(say: "Nekko, open the one about billing", does: "Opens the chat that matches"),
        Phrase(say: "Nekko, open settings", does: "Opens Settings"),
        Phrase(say: "Nekko, ship it", does: "Merges the pull request, or says go ahead"),
        Phrase(say: "Nekko, archive this chat", does: "Archives it, after you confirm"),
        Phrase(say: "Nekko, yes", does: "Confirms. “Nekko, no” cancels."),
    ])

    /// A chat on a computer, where commands run.
    static let all = [fix, punctuation, chat]
    /// New chat and chats on the phone itself, where speech is only ever words for the message.
    static let draftOnly = [punctuation]
}

struct VoicePhrasesSheet: View {
    var groups: [VoicePhrases.Group] = VoicePhrases.all
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(groups) { group in
                    Section {
                        ForEach(group.phrases) { phrase in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: "“\(phrase.say)”").foregroundStyle(palette.ink)
                                Text(phrase.does).font(.footnote).foregroundStyle(palette.inkSoft)
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 2)
                            .accessibilityElement(children: .combine)
                        }
                    } header: { Text(group.title) } footer: {
                        if let note = group.note { Text(note).foregroundStyle(palette.inkSoft) }
                    }
                    .listRowBackground(palette.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.paper)
            .navigationTitle("What you can say")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .accessibilityIdentifier("voice.phrasesSheet")
    }
}
