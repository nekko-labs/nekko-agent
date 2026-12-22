import SwiftUI

/// The cap includes the bubble's padding, but not the transcript's gutters.
enum PromptBubbleWidth {
    static let transcriptGutter: CGFloat = 16
    static let readableWidth: CGFloat = 176

    static func cap(column: CGFloat, readable: CGFloat) -> CGFloat {
        let viewport = column + 2 * transcriptGutter
        return min(column, max(viewport * 0.64, readable))
    }
}

private struct PromptBubbleLayout: Layout {
    let readableWidth: CGFloat

    private func bubbleProposal(_ proposal: ProposedViewSize) -> ProposedViewSize {
        let width = proposal.width.flatMap { $0.isFinite ? PromptBubbleWidth.cap(column: $0, readable: readableWidth) : nil }
        // Let wrapped prompts grow vertically rather than compressing their text.
        return ProposedViewSize(width: width, height: nil)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let bubble = subviews.first else { return .zero }
        let target = bubbleProposal(proposal)
        let size = bubble.sizeThatFits(target)
        return CGSize(width: min(size.width, target.width ?? size.width), height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.maxX, y: bounds.minY), anchor: .topTrailing,
                              proposal: bubbleProposal(proposal))
    }
}

private struct PromptBubbleWidthModifier: ViewModifier {
    // A narrow pane or larger Dynamic Type can spend more of the transcript on the prompt.
    @ScaledMetric(relativeTo: .body) private var readableWidth = PromptBubbleWidth.readableWidth

    func body(content: Content) -> some View {
        PromptBubbleLayout(readableWidth: readableWidth) { content }
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

extension View {
    /// Cap an already-padded bubble without making a short prompt fill the cap.
    func promptBubbleWidth() -> some View {
        modifier(PromptBubbleWidthModifier())
    }

    /// Keep thumbnail tap targets at their original size even when the row doesn't fit.
    func fittingPromptPhotos() -> some View {
        ViewThatFits(in: .horizontal) {
            self
            ScrollView(.horizontal) { self }
        }
    }
}
