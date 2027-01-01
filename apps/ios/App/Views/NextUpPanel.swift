import SwiftUI
import UIKit

/// A separate layer, not a navigation destination: the chat stays mounted and in place.
struct NextUpPanelHost<Content: View>: View {
    let available: Bool
    @Binding var open: Bool
    @ViewBuilder var content: Content
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(SidePanel.self) private var sidePanel: SidePanel?
    @State private var mounted = false
    @State private var parked = false
    @State private var transitionID = UUID()

    private var openAction: (@MainActor @Sendable () -> Void)? {
        guard available else { return nil }
        return { present(true) }
    }

    private var right: HorizontalAlignment { layoutDirection == .leftToRight ? .trailing : .leading }

    var body: some View {
        GeometryReader { geo in
            layers(width: geo.size.width)
        }
        .onChange(of: available) { _, available in if !available { present(false) } }
    }

    private func layers(width: CGFloat) -> some View {
        ZStack(alignment: Alignment(horizontal: right, vertical: .center)) {
            content
                .environment(\.openNextUp, openAction)
                .allowsHitTesting(!open)
                .accessibilityHidden(open)
            if open {
                scrim
            }
            if mounted {
                panel(width: width)
            }
        }
        .background {
            NextUpSwipe(open: open, enabled: available && (sidePanel?.progress ?? 0) == 0, present: present)
        }
    }

    private var scrim: some View {
        palette.ink.opacity(0.12)
            .ignoresSafeArea(.container)
            .onTapGesture { present(false) }
            .accessibilityHidden(true)
            .transition(.opacity)
    }

    private func panel(width: CGFloat) -> some View {
        NextUpView(panelIsOpen: open, close: { present(false) })
            .frame(width: max(0, min(width - 48, 360)))
            .background(palette.surface)
            .clipShape(RoundedRectangle(cornerRadius: 24))
            .shadow(color: palette.chipContact, radius: 20, y: 8)
            .padding(.vertical, 8)
            .padding(layoutDirection == .leftToRight ? .trailing : .leading, 8)
            // Keep the notebook's state, but don't leave an invisible accessibility
            // frame on-screen after the fade has completed.
            .offset(x: parked ? width : (!open && !reduceMotion ? 8 : 0))
            .opacity(open ? 1 : 0)
            .allowsHitTesting(open)
            .accessibilityHidden(!open)
            .accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { present(false) }
            .transition(.opacity)
    }

    private func present(_ show: Bool) {
        guard open != show else { return }
        if show {
            // Keep the underlying draft, but don't leave its keyboard active behind the modal.
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        let id = UUID()
        transitionID = id
        if show { parked = false }
        withAnimation(.easeOut(duration: show ? 0.2 : 0.15)) {
            if show { mounted = true }
            open = show
        } completion: {
            guard !show, !open, transitionID == id else { return }
            parked = true
        }
    }
}

/// Reject non-panel gestures before recognition, so the native Back gesture and row
/// actions don't compete with an ancestor SwiftUI drag. Observe dismissal alongside
/// the notebook's native list recognizers.
private struct NextUpSwipe: UIViewRepresentable {
    let open: Bool
    let enabled: Bool
    let present: (Bool) -> Void

    func makeUIView(context: Context) -> Observer { Observer() }
    func updateUIView(_ view: Observer, context: Context) {
        view.open = open
        view.enabled = enabled
        view.present = present
    }
    static func dismantleUIView(_ view: Observer, coordinator: ()) { view.detach() }

    final class Observer: UIView, UIGestureRecognizerDelegate {
        var open = false
        var enabled = false
        var present: ((Bool) -> Void)?
        private weak var attachedWindow: UIWindow?
        private lazy var pan: UIPanGestureRecognizer = {
            let p = UIPanGestureRecognizer(target: self, action: #selector(moved(_:)))
            p.delegate = self
            p.cancelsTouchesInView = false
            return p
        }()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            window?.addGestureRecognizer(pan)
            attachedWindow = window
        }

        func detach() {
            attachedWindow?.removeGestureRecognizer(pan)
            attachedWindow = nil
        }

        override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard enabled, let window = attachedWindow else { return false }
            let speed = pan.velocity(in: window)
            if open { return speed.x > 1.5 * abs(speed.y) }
            let startX = pan.location(in: window).x - pan.translation(in: window).x
            return startX >= window.bounds.maxX - 24 && speed.x < -1.5 * abs(speed.y)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        @objc private func moved(_ sender: UIPanGestureRecognizer) {
            guard sender.state == .ended, enabled else { return }
            let delta = sender.translation(in: attachedWindow)
            let travel = open ? delta.x : -delta.x
            if travel > max(48, 1.5 * abs(delta.y)) { present?(!open) }
        }
    }
}

private struct OpenNextUpKey: EnvironmentKey {
    static let defaultValue: (@MainActor @Sendable () -> Void)? = nil
}

extension EnvironmentValues {
    var openNextUp: (@MainActor @Sendable () -> Void)? {
        get { self[OpenNextUpKey.self] }
        set { self[OpenNextUpKey.self] = newValue }
    }
}

struct NextUpButton: View {
    @Environment(\.openNextUp) private var open

    var body: some View {
        if let open {
            Button(action: open) { Image(systemName: "safari") }
                .accessibilityLabel("Open Next up")
                .accessibilityIdentifier("nextUp.open")
        }
    }
}
