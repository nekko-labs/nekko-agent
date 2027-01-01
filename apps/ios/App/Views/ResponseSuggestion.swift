import NekkoKit
import NekkoProtocol
import SwiftUI

/// The single next-message draft from chat:suggest, not a reply's Markdown choices or the desktop's send-now options.
struct ResponseSuggestion: Equatable {
    let replyID: String
    let blockID: String
    let text: String

    @MainActor
    static func current(in chat: ChatModel) -> Self? {
        guard chat.isOnActiveComputer, !chat.sendsLater, chat.savedAt == nil, !chat.isMediaChat,
              chat.blocked == nil, chat.error == nil, chat.turn.compactionError == nil,
              !chat.running, !chat.sending, !chat.turn.compacting,
              chat.turn.approval == nil, chat.turn.question == nil,
              chat.queued.isEmpty, chat.queuedPrompts.isEmpty, chat.waiting.isEmpty,
              let text = chat.suggestedNext, let reply = chat.session?.messages.last, reply.role == "assistant",
              let block = chat.blocks.last(where: { if case .assistant = $0 { true } else { false } }),
              case .assistant(let id, let body, _, false, false) = block,
              !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              // The model can carry the live row ID onto the last saved assistant block.
              id == reply.id || (id.hasPrefix("live-") && body == reply.content) else { return nil }
        return Self(replyID: reply.id, blockID: id, text: text)
    }
}

/// Shared by the transcript and its composer, not by another pane or chat.
@MainActor @Observable
final class ResponseSuggestionState {
    var canUse = false
    var selection: ResponseSuggestion?
    private var hiddenReplies: Set<String> = []

    func visible(in chat: ChatModel) -> ResponseSuggestion? {
        guard canUse, let suggestion = ResponseSuggestion.current(in: chat),
              !hiddenReplies.contains(suggestion.replyID) else { return nil }
        return suggestion
    }

    func hide(_ suggestion: ResponseSuggestion) { hiddenReplies.insert(suggestion.replyID) }
}

struct ResponseSuggestionRow: View {
    let suggestion: ResponseSuggestion
    let use: () -> Void
    let dismiss: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text("Suggested follow-up").font(.footnote.weight(.medium)).foregroundStyle(palette.inkSoft)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button(action: use) {
                    Text("Use").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent)
                        .padding(.horizontal, 8)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Use suggestion")
                .accessibilityIdentifier("chat.useSuggestion")
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.footnote).foregroundStyle(palette.inkSoft)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss suggestion")
                .accessibilityIdentifier("chat.dismissSuggestion")
            }
            Text(suggestion.text).font(.footnote).foregroundStyle(palette.inkSoft)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("chat.suggestionText")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.responseSuggestion")
    }
}
