import SwiftUI

/// Whose turn it is while the microphone is on. Your turn is the theme's accent, glowing at the foot of the
/// screen beside the message box; Nekko's is Petrol, at the top. The words say it too, so colour never says it alone.
enum VoiceTurn: Equatable {
    case you, nekko

    func tone(_ palette: Palette) -> Color { self == .you ? palette.accent : palette.info }
    var words: LocalizedStringKey { self == .you ? "Your turn" : "Nekko is thinking" }
    var symbol: String { self == .you ? "waveform" : "ellipsis.bubble" }
}

/// The listening line above a message box: whose turn it is, what to do, and the phrases that work here.
struct VoiceTurnLine: View {
    let turn: VoiceTurn
    let detail: String
    var phrases: [VoicePhrases.Group] = VoicePhrases.all
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var showing = false

    var body: some View {
        let tone = turn.tone(palette)
        HStack(spacing: 10) {
            Image(systemName: turn.symbol).font(.body.weight(.semibold)).foregroundStyle(tone)
                .symbolEffect(.variableColor.iterative, options: .repeating, isActive: turn == .you && !reduceMotion)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(turn.words).font(.subheadline.weight(.semibold)).foregroundStyle(tone)
                    .contentTransition(.opacity)
                Text(detail).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("voice.turn")
            Button { showing = true } label: {
                Text("What to say").font(.caption.weight(.semibold)).foregroundStyle(palette.ink)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the phrases you can use")
            .accessibilityIdentifier("voice.phrases")
        }
        .padding(.leading, 12).padding(.trailing, 14).padding(.vertical, 4)
        .background(tone.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(tone.opacity(0.45), lineWidth: 1.5))
        .animation(.easeOut(duration: 0.2), value: turn)
        .sheet(isPresented: $showing) { VoicePhrasesSheet(groups: phrases) }
    }
}
