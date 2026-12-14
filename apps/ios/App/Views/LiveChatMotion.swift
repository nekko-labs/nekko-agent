import SwiftUI

/// Each append has its own clock: a faster second chunk never restarts the first.
struct AppendFade {
    static let duration = 0.16
    struct Batch {
        let range: Range<Int>
        let start: Date

        func opacity(at now: Date) -> Double {
            let t = min(1, max(0, now.timeIntervalSince(start) / AppendFade.duration))
            return 1 - 0.88 * pow(1 - t, 3)
        }
    }
    private(set) var batches: [Batch] = []

    mutating func update(from old: String, to new: String, at now: Date) {
        guard new.hasPrefix(old) else { batches.removeAll(); return }
        batches.removeAll { $0.opacity(at: now) >= 1 }
        if new != old { batches.append(Batch(range: old.count..<new.count, start: now)) }
    }
}

/// nil: settled; false: an existing stream; true: a new leaf in an append.
private struct LiveAppend: EnvironmentKey { static let defaultValue: Bool? = nil }
extension EnvironmentValues {
    var liveAppend: Bool? {
        get { self[LiveAppend.self] }
        set { self[LiveAppend.self] = newValue }
    }
}

struct ReplyInk: View {
    let value: AttributedString
    @Environment(\.liveAppend) private var append
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if let append, !reduceMotion {
            FadingInk(value: value, fadeOnArrival: append)
        } else { Text(value) }
    }
}

private struct FadingInk: View {
    let value: AttributedString
    let fadeOnArrival: Bool
    @State private var fade = AppendFade()
    @State private var last: String?

    var body: some View {
        let words = String(value.characters)
        TimelineView(.animation(paused: fade.batches.isEmpty)) { frame in
            ink(at: frame.date)
        }
        .onChange(of: words, initial: true) { _, new in
            fade.update(from: last ?? (fadeOnArrival ? "" : new), to: new, at: .now)
            last = new
        }
        .task(id: words) {
            // Stop the frame clock after the newest batch settles.
            do { try await Task.sleep(for: .seconds(AppendFade.duration)) } catch { return }
            fade = AppendFade()
        }
    }

    private func ink(at now: Date) -> Text {
        guard !fade.batches.isEmpty else { return Text(value) }
        let chars = value.characters
        var cursor = chars.startIndex
        var result = Text(verbatim: "")
        for batch in fade.batches where batch.opacity(at: now) < 1 {
            guard let lower = chars.index(chars.startIndex, offsetBy: batch.range.lowerBound, limitedBy: chars.endIndex),
                  let upper = chars.index(lower, offsetBy: batch.range.count, limitedBy: chars.endIndex) else { break }
            result = result + Text(AttributedString(value[cursor..<lower])) + Text(AttributedString(value[lower..<upper])).foregroundStyle(.opacity(batch.opacity(at: now)))
            cursor = upper
        }
        return result + Text(AttributedString(value[cursor...]))
    }
}

/// Applied to words only: neither the adjacent progress glyph nor actions sweep.
struct ActivityInk: ViewModifier {
    var active: Bool
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        if active && !reduceMotion {
            TimelineView(.animation) { frame in
                let phase = frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                let center = phase * 2 - 0.5
                content.foregroundStyle(LinearGradient(colors: [palette.inkSoft, palette.ink, palette.inkSoft],
                    startPoint: UnitPoint(x: center - 0.5, y: 0.5), endPoint: UnitPoint(x: center + 0.5, y: 0.5)))
            }
        } else { content.foregroundStyle(palette.inkSoft) }
    }
}
