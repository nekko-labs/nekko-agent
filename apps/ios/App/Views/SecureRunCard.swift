import NekkoProtocol
import SwiftUI

extension EnvironmentValues {
    /// What the person said after this reply. Set by the chat's transcript for a saved reply; without it a
    /// `secure-run` block stays code.
    @Entry var secureRunReplies: [String]?
}

/// A reply's ```` ```secure-run ```` block on the phone (spec/chat/secure-run-card.md): what one command needs and how
/// it ended. There is nothing to type or run here, because the values never leave the computer the chat runs on.
struct SecureRunCard: View {
    let run: SecureRun
    /// What the person said after the reply.
    let said: [String]
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let outcome = run.outcome(in: said)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                mark(outcome).font(.subheadline.weight(.semibold)).frame(width: 20).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: run.title).fontWeight(.semibold).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                    if let outcome {
                        words(outcome).font(.subheadline).foregroundStyle(palette.inkSoft).accessibilityIdentifier("secureRun.outcome")
                    }
                }
            }
            if outcome == nil { request }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(outcome == nil ? palette.attention.opacity(scheme == .dark ? 0.18 : 0.14) : palette.surface2, in: RoundedRectangle(cornerRadius: 16))
        .animation(.easeOut(duration: 0.2), value: outcome)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("secureRun")
    }

    @ViewBuilder private var request: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(run.asks.enumerated()), id: \.offset) { _, ask in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: symbol(ask.kind)).font(.footnote).foregroundStyle(palette.inkSoft).frame(width: 20).accessibilityHidden(true)
                    (ask.kind == .hypergate ? Text("\(ask.label) from Hypergate") : Text(verbatim: ask.label)).font(.subheadline).foregroundStyle(palette.ink)
                }
            }
        }
        command.font(.system(.footnote, design: .monospaced)).foregroundStyle(palette.ink)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.paper, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityIdentifier("secureRun.command")
        Text("Fill this in on the computer this chat runs on.").font(.subheadline).foregroundStyle(palette.inkSoft)
            .accessibilityIdentifier("secureRun.notice")
    }

    private var command: Text {
        var text = AttributedString()
        for part in run.parts {
            var piece = AttributedString(part.text)
            if part.blank { piece.foregroundColor = palette.accent }
            text += piece
        }
        return Text(text)
    }

    @ViewBuilder private func mark(_ outcome: SecureRun.Outcome?) -> some View {
        switch outcome {
        case nil: Image(systemName: "lock").foregroundStyle(palette.inkSoft)
        case .worked: Image(systemName: "checkmark").foregroundStyle(palette.success)
        case .failed: Image(systemName: "xmark").foregroundStyle(palette.danger)
        case .skipped, .stopped: Image(systemName: "xmark").foregroundStyle(palette.inkFaint)
        }
    }

    private func words(_ outcome: SecureRun.Outcome) -> Text {
        switch outcome {
        case .worked: Text("It worked.")
        case .failed(let code?): Text("It failed with exit code \(code).")
        case .failed(nil): Text("It failed.")
        case .skipped: Text("It was skipped.")
        case .stopped: Text("It was stopped.")
        }
    }

    private func symbol(_ kind: SecureRun.Kind) -> String {
        switch kind {
        case .file: "doc"
        case .secret, .hypergate: "key"
        case .text: "textformat"
        }
    }
}
