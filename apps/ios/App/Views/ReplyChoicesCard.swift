import NekkoProtocol
import SwiftUI

/// Where a reply's choices answer into. Set by the chat's transcript; without it a `choices` block stays code.
struct ReplyChoicesContext {
    /// The first message the person sent after this reply: it locks the block.
    var next: String?
    /// Sends the picks as the person's message; nil where the chat cannot be written in, or for a reply still arriving.
    var send: (@MainActor (String) async throws -> Void)?
}

extension EnvironmentValues {
    @Entry var replyChoices: ReplyChoicesContext?
}

/// A reply's ```` ```choices ```` block (spec/chat/reply-choices.md): tick some, add a note, Send. Once the
/// person's next message exists it locks and shows what that message picked. The desktop's `ReplyChoicesCard`.
struct ReplyChoicesCard: View {
    let choices: ReplyChoices
    let context: ReplyChoicesContext
    @Environment(\.palette) private var palette
    /// What is ticked; nil until the first tap, while the reply's own recommendations stand.
    @State private var ticked: Set<Int>?
    @State private var note = ""
    /// Sent from here: locked at once, before the message reaches the transcript.
    @State private var sent: ReplyChoices.Answer?
    @State private var failure: String?

    private var picked: Set<Int> { ticked ?? Set(choices.items.indices.filter { choices.items[$0].suggested }) }
    private var answer: ReplyChoices.Answer? {
        context.next.map { choices.answer(in: $0) ?? ReplyChoices.Answer(picked: []) } ?? sent
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title = choices.title {
                InlineText(title).fontWeight(.semibold).accessibilityAddTraits(.isHeader).padding(.bottom, 2)
            }
            if let answer { answered(answer) } else if context.send != nil { open } else { list }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Selectable words would take the taps that tick a row.
        .textSelection(.disabled)
        .animation(.easeOut(duration: 0.2), value: answer)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("replyChoices")
    }

    @ViewBuilder private var open: some View {
        let picked = picked
        let text = choices.message(picked: picked, note: note)
        ForEach(choices.items.indices, id: \.self) { i in
            let on = picked.contains(i)
            Button { toggle(i) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: on ? "checkmark.square.fill" : "square")
                        .font(.body).foregroundStyle(on ? palette.accent : palette.inkSoft)
                    InlineText(choices.items[i].text)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 8)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("replyChoices.item.\(i)")
        }
        TextField("Add a note (optional)", text: $note, axis: .vertical)
            .lineLimit(1...4)
            .font(.subheadline)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(minHeight: 44)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityIdentifier("replyChoices.note")
        if let failure { Text(failure).font(.footnote).foregroundStyle(palette.danger) }
        HStack(spacing: 8) {
            if !picked.isEmpty {
                Text("\(picked.count) of \(choices.items.count)").font(.footnote.monospacedDigit()).foregroundStyle(palette.inkSoft)
                    .accessibilityIdentifier("replyChoices.count")
            }
            Spacer(minLength: 0)
            Button { submit(text) } label: {
                Text("Send").font(.subheadline.weight(.semibold)).foregroundStyle(text.isEmpty ? palette.inkFaint : palette.onAccent)
                    .padding(.horizontal, 18).frame(minHeight: 44)
                    .background(text.isEmpty ? palette.surface2 : palette.accent, in: RoundedRectangle(cornerRadius: 8))
                    .contentShape(RoundedRectangle(cornerRadius: 8))
            }
            .buttonStyle(.plain)
            .disabled(text.isEmpty)
            .accessibilityHint("Sends your picks as your next message")
            .accessibilityIdentifier("replyChoices.send")
        }
        .padding(.top, 4)
    }

    @ViewBuilder private func answered(_ answer: ReplyChoices.Answer) -> some View {
        ForEach(choices.items.indices, id: \.self) { i in
            let on = answer.picked.contains(i)
            row(choices.items[i].text, ink: on ? palette.ink : palette.inkFaint) {
                Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.success).opacity(on ? 1 : 0)
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue(on ? "Picked" : "Not picked")
            .accessibilityIdentifier("replyChoices.answer.\(i)")
        }
        if let note = answer.note, !note.isEmpty {
            Text("Note: \(note)").font(.subheadline).foregroundStyle(palette.inkSoft).padding(.top, 2)
        }
    }

    private var list: some View {
        ForEach(choices.items.indices, id: \.self) { i in
            row(choices.items[i].text, ink: nil) { Text(verbatim: "•").foregroundStyle(palette.inkFaint).accessibilityHidden(true) }
        }
    }

    private func row(_ text: String, ink: Color?, @ViewBuilder mark: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            mark().frame(width: 16)
            InlineText(text).foregroundStyle(ink.map(AnyShapeStyle.init) ?? AnyShapeStyle(.foreground))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }

    private func toggle(_ i: Int) {
        var next = picked
        if next.remove(i) == nil { next.insert(i) }
        ticked = next
        Haptics.tap()
    }

    private func submit(_ text: String) {
        guard let send = context.send, !text.isEmpty else { return }
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        sent = ReplyChoices.Answer(picked: picked.sorted(), note: words.isEmpty ? nil : words)
        failure = nil
        Haptics.tap()
        Task {
            // Refused: open it again with everything still ticked.
            do { try await send(text) } catch { sent = nil; failure = error.localizedDescription }
        }
    }
}
