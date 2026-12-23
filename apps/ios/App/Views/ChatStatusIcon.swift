import NekkoProtocol
import SwiftUI

/// Match desktop's shapes, so colour is never the only status cue.
struct ChatStatusIcon: View {
    let activity: Activity?
    /// An archived chat with nothing live to show leads with the archive box, not a check.
    var archived = false
    var waiting = false
    var activeWatchCount: Int64 = 0
    /// False while this is only the last known state: drawn dimmed until the computer answers.
    var confirmed = true
    @Environment(\.palette) private var palette

    var body: some View {
        // Our status glyphs (docs/design-system.md, Agent status), never SF Symbols.
        Group {
            if activity == .running {
                glyph(RocketGlyph(), palette.success)
            } else if activity == .needsYou {
                glyph(QuestionGlyph(), palette.attention)
            } else if activity == .failed {
                glyph(WarningGlyph(), palette.danger)
            } else if waiting {
                glyph(ClockGlyph(), palette.inkFaint)
            } else if activeWatchCount <= 0 {
                if archived {
                    // The one SF Symbol here: archive has no glyph of ours. Faint ink, no accent.
                    Image(systemName: "archivebox").font(.system(size: 15)).foregroundStyle(palette.inkFaint)
                        .frame(width: 18, height: 18)
                } else {
                    glyph(CheckGlyph(), palette.inkFaint)
                }
            } else {
                glyph(SleepGlyph(), palette.neutral)
            }
        }
        .opacity(confirmed || activity == nil ? 1 : 0.45)
        .accessibilityElement()
        .accessibilityLabel(label)
    }

    private func glyph(_ shape: some Shape, _ color: Color) -> some View {
        shape.stroke(color, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            .frame(width: 18, height: 18)
    }

    var label: String {
        if !confirmed && activity == .running { return String(localized: "Was working") }
        if activity == .running { return String(localized: "Working") }
        if activity == .needsYou { return String(localized: "Needs you") }
        if activity == .failed { return String(localized: "Error") }
        if waiting { return String(localized: "Waiting to send") }
        if activeWatchCount > 0 { return String(localized: "Watching") }
        return archived ? String(localized: "Archived") : String(localized: "Done")
    }
}
