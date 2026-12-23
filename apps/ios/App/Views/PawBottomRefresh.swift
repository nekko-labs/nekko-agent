import SwiftUI
import UIKit

extension View {
    /// A transcript refreshes from its newest message, never from its history's top. `action` reads
    /// the chat again and says whether that worked.
    func refreshesFromEnd(_ pull: PagePull, action: @escaping @MainActor () async -> Bool) -> some View {
        background(PagePullProbe(pull: pull, action: action))
    }
}

/// UIKit's refresh control only supports the top. Measure the actual scroll view's
/// bottom bounce instead; do not reverse the transcript or intercept its gestures.
struct PawBottomEdge {
    /// How far past its end the scroll view is; negative before it.
    static func overscroll(offset: CGFloat, content: CGFloat, viewport: CGFloat, top: CGFloat, bottom: CGFloat) -> CGFloat {
        offset - max(-top, content - viewport + bottom)
    }
}

private struct PagePullProbe: UIViewRepresentable {
    let pull: PagePull
    let action: @MainActor () async -> Bool
    @Environment(\.reduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> PagePullProbeView { PagePullProbeView(pull: pull) }
    func updateUIView(_ view: PagePullProbeView, context: Context) {
        pull.still = PawPull.motionReduced(reduceMotion)
        pull.action = action
    }
    static func dismantleUIView(_ view: PagePullProbeView, coordinator: ()) { view.detach() }
}

final class PagePullProbeView: UIView {
    let pull: PagePull
    private weak var scroll: UIScrollView?
    private weak var page: UIView?
    private var moves: NSKeyValueObservation?

    init(pull: PagePull) {
        self.pull = pull
        super.init(frame: .zero)
        isUserInteractionEnabled = false
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { detach() } else { attach(tries: 10) }
    }

    private func attach(tries: Int) {
        guard scroll == nil, window != nil else { return }
        guard let found = nearestScrollView() else {
            if tries > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.attach(tries: tries - 1) } }
            return
        }
        scroll = found
        found.alwaysBounceVertical = true // Also works in an empty or short chat.
        found.panGestureRecognizer.addTarget(self, action: #selector(panChanged))
        pull.overscroll = { [weak self] in max(0, self?.past ?? 0) }
        pull.atEnd = { [weak self] in (self?.past ?? -.infinity) > -24 }
        // Shifts what the scroll view draws, not its offset or insets, which SwiftUI owns and the transcript follows.
        pull.move = { [weak self] lift in self?.lift(lift) }
        moves = found.observe(\.contentOffset) { [weak pull] _, _ in MainActor.assumeIsolated { pull?.scrolled() } }
    }

    /// Only the page goes up. The system's blur under the title is in the scroll view too: moved
    /// with the page it corrects itself, and then stays off its place once the page is back. And it
    /// is what the page draws that moves, not its view: SwiftUI sets that view's frame meanwhile.
    private func lift(_ up: CGFloat) {
        guard let scroll else { return }
        if page?.superview !== scroll { page = Self.page(in: scroll) }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        page?.layer.sublayerTransform = up == 0 ? CATransform3DIdentity : CATransform3DMakeTranslation(0, -up, 0)
        CATransaction.commit()
    }

    /// The view that holds the content: as large as it, where the title's blur and the scroll bar are not.
    static func page(in scroll: UIScrollView) -> UIView? {
        scroll.subviews.first {
            abs($0.bounds.height - scroll.contentSize.height) < 1 && abs($0.bounds.width - scroll.contentSize.width) < 1
        }
    }

    func detach() {
        scroll?.panGestureRecognizer.removeTarget(self, action: #selector(panChanged))
        pull.stop()
        moves = nil
        scroll = nil
    }

    private var past: CGFloat? {
        scroll.map {
            PawBottomEdge.overscroll(offset: $0.contentOffset.y, content: $0.contentSize.height, viewport: $0.bounds.height,
                                     top: $0.adjustedContentInset.top, bottom: $0.adjustedContentInset.bottom)
        }
    }

    @objc private func panChanged(_ pan: UIPanGestureRecognizer) {
        switch pan.state {
        case .began: pull.touched()
        case .changed: pull.dragged()
        case .ended: pull.released()
        case .cancelled, .failed: pull.released(cancelled: true)
        default: break
        }
    }

    private func nearestScrollView() -> UIScrollView? {
        // A background may be inside the scroll view or beside its hosting view.
        func search(_ view: UIView, depth: Int) -> UIScrollView? {
            if let scroll = view as? UIScrollView { return scroll }
            guard depth > 0 else { return nil }
            for child in view.subviews { if let found = search(child, depth: depth - 1) { return found } }
            return nil
        }
        var ancestor = superview
        while let view = ancestor {
            if let scroll = view as? UIScrollView { return scroll }
            if let found = search(view, depth: 4) { return found }
            ancestor = view.superview
        }
        return nil
    }
}
