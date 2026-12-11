import SwiftUI
import UIKit

/// Swiping a chat right, in two stages (#4684): the first opens the side panel, and swiping on
/// pins the chat instead. The row follows the finger and shows what letting go does; each stage
/// has its own haptic, the second one firmer. Swiping back undoes a stage.
struct ChatRowSwipe: ViewModifier {
    let pinned: Bool
    let pin: () -> Void
    @Environment(SidePanel.self) private var panel: SidePanel?
    @Environment(\.palette) private var palette
    /// How far the finger has gone.
    @State private var drag: CGFloat = 0

    static let menuAt: CGFloat = 48
    static let pinAt: CGFloat = 136

    /// 0 lets go of nothing, 1 opens the panel, 2 pins. A quick flick counts as the first stage, never the second.
    static func stage(_ drag: CGFloat, velocity: CGFloat = 0) -> Int {
        if drag >= pinAt { return 2 }
        return drag >= menuAt || (drag > 12 && velocity > 500) ? 1 : 0
    }

    /// The row moves with the finger, then resists once there is no further stage.
    private var shift: CGFloat { drag <= Self.pinAt ? drag : Self.pinAt + (drag - Self.pinAt) * 0.2 }

    func body(content: Content) -> some View {
        let stage = Self.stage(drag)
        content
            .offset(x: shift)
            .background(alignment: .leading) { if drag > 0 { hint(stage) } }
            .modifier(RightPan { drag = $0 } ended: { distance, velocity in
                withAnimation(.spring(response: 0.3, dampingFraction: 1)) { drag = 0 }
                switch Self.stage(distance, velocity: velocity) {
                case 2: pin()
                // A slow swipe already felt its haptic; a flick feels the panel's.
                case 1: panel?.settle(open: true, haptic: distance < Self.menuAt)
                default: break
                }
            })
            .sensoryFeedback(trigger: stage) { _, now in
                switch now {
                case 1: .impact(weight: .light)
                case 2: .impact(weight: .heavy)
                default: nil
                }
            }
            .accessibilityAction(named: pinned ? Text("Unpin") : Text("Pin"), pin)
    }

    private func hint(_ stage: Int) -> some View {
        VStack(spacing: 4) {
            Image(systemName: stage < 2 ? "line.3.horizontal" : pinned ? "pin.slash" : "pin.fill").font(.body.weight(.semibold)).frame(height: 20)
            Text(stage < 2 ? "Menu" : pinned ? "Unpin" : "Pin").font(.caption2.weight(.medium)).lineLimit(1).fixedSize()
        }
        .foregroundStyle(stage == 2 ? palette.warning : stage == 1 ? palette.ink : palette.inkFaint)
        .opacity(Double(min(1, drag / Self.menuAt)))
        // Centred in the gap the row leaves, from the screen's edge (the row is inset 16).
        .frame(width: shift + 16)
        .offset(x: -16)
        .accessibilityHidden(true)
    }
}

/// Swiping right on the rest of the chat list (headings, sub-agents, the space below) opens the side panel with the finger.
struct PanelPull: ViewModifier {
    @Environment(SidePanel.self) private var panel: SidePanel?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.modifier(RightPan(yields: true) { distance in
            guard let panel else { return }
            panel.progress = min(1, max(0, distance / panel.width))
        } ended: { distance, velocity in
            guard let panel else { return }
            panel.settle(open: distance + velocity * 0.25 > panel.width / 2, reduceMotion: reduceMotion)
        })
    }
}

/// A finger moving right. It begins only for a rightward pan, so the list still scrolls, a tap still
/// opens the row and a swipe left still archives. The left edge is the side panel's own drag.
/// A SwiftUI drag on a List's row blocks its scrolling from iOS 18, hence UIKit's.
private struct RightPan: ViewModifier {
    /// Wait for a chat row's own pan under the same finger.
    var yields = false
    let changed: (CGFloat) -> Void
    /// The distance and velocity at the end; zeros when cancelled.
    let ended: (_ distance: CGFloat, _ velocity: CGFloat) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.gesture(Recognizer(yields: yields, changed: changed, ended: ended))
        } else {
            // iOS 17: the menu button and the left edge open the panel; touch and hold pins.
            content
        }
    }

    @available(iOS 18.0, *)
    struct Recognizer: UIGestureRecognizerRepresentable {
        let yields: Bool
        let changed: (CGFloat) -> Void
        let ended: (CGFloat, CGFloat) -> Void

        func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

        func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
            let pan = UIPanGestureRecognizer()
            pan.maximumNumberOfTouches = 1
            pan.name = yields ? nil : Coordinator.row
            pan.delegate = context.coordinator
            return pan
        }

        func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
            let x = max(0, pan.translation(in: nil).x)
            switch pan.state {
            case .began, .changed: changed(x)
            case .ended: ended(x, pan.velocity(in: nil).x)
            case .cancelled, .failed: ended(0, 0)
            default: break
            }
        }

        final class Coordinator: NSObject, UIGestureRecognizerDelegate {
            static let row = "chat-row-right-pan"

            func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
                guard let pan = g as? UIPanGestureRecognizer else { return false }
                let v = pan.velocity(in: nil)
                return v.x > abs(v.y) && pan.location(in: nil).x - pan.translation(in: nil).x > SidePanel.edge
            }

            func gestureRecognizer(_ g: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
                g.name != Self.row && other.name == Self.row
            }
        }
    }
}
