import SwiftUI
import UIKit

/// The empty box's mic (phone-unified-chat-design-v3.html, Voice): one tap dictates, a second tap this soon talks.
enum MicTaps {
    static let window: TimeInterval = 0.3

    static func isSecond(_ last: Date?, now: Date = .now) -> Bool {
        guard let last else { return false }
        return now.timeIntervalSince(last) < window
    }
}

/// "Dictating. Double-tap the mic to talk instead.": in over 200 ms, gone at once on any tap, faded after 4 s.
/// It shows after each single tap until the first double tap on this iPhone.
struct VoiceTip: View {
    var gone: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Text("Dictating. Double-tap the mic to talk instead.")
            .font(.footnote).foregroundStyle(palette.ink)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 10))
            .frame(maxWidth: 240, alignment: .trailing)
            .accessibilityIdentifier("composer.voiceTip")
            .background(TapAnywhere(onTap: gone))
            .task {
                guard (try? await Task.sleep(for: .seconds(4))) != nil else { return }
                withAnimation(.easeOut(duration: 0.2)) { gone() }
            }
    }
}

/// Any tap in the window, passed on to whatever it lands on: the tip goes without eating the tap.
private struct TapAnywhere: UIViewRepresentable {
    var onTap: () -> Void

    func makeUIView(context: Context) -> Host { Host(onTap: onTap) }
    func updateUIView(_ view: Host, context: Context) { view.onTap = onTap }
    static func dismantleUIView(_ view: Host, coordinator: ()) { view.detach() }

    final class Host: UIView, UIGestureRecognizerDelegate {
        var onTap: () -> Void
        private var tap: UITapGestureRecognizer?

        init(onTap: @escaping () -> Void) {
            self.onTap = onTap
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard let window else { return }
            let t = UITapGestureRecognizer(target: self, action: #selector(tapped))
            t.cancelsTouchesInView = false
            t.delegate = self
            window.addGestureRecognizer(t)
            tap = t
        }

        func detach() {
            if let tap { tap.view?.removeGestureRecognizer(tap) }
            tap = nil
        }

        @objc private func tapped() { onTap() }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

/// A press shrinks a control to 0.9 over 120 ms (design v3, box motion).
struct PressScale: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
