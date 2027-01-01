import SwiftUI

#if DEBUG
import UIKit

/// Where Retry is drawn, for the evidence fixture to set beside the place accessibility reports (#5963).
/// SwiftUI's own global frame follows the scroll position the accessibility tree does, so it cannot be the
/// reference. The reference is the window frame UIKit gives the transcript column, plus Retry's frame inside it.
@MainActor enum DrawnFrames {
    static let space = "transcriptColumn"
    /// Retry's frame in the column's own coordinates, which scrolling does not change.
    static var retry = CGRect.zero
    static weak var column: UIView?

    static var drawnRetry: CGRect {
        guard let column else { return .zero }
        let origin = column.convert(CGPoint.zero, to: nil)
        return retry.offsetBy(dx: origin.x, dy: origin.y)
    }

    struct Anchor: UIViewRepresentable {
        func makeUIView(context: Context) -> UIView {
            let view = UIView()
            view.isUserInteractionEnabled = false
            column = view
            return view
        }
        func updateUIView(_ view: UIView, context: Context) { column = view }
    }
}
#endif

extension View {
    /// Marks the transcript column for the evidence fixture to read where it is drawn. Nothing in a release build.
    @ViewBuilder func drawnFrameAnchor() -> some View {
        #if DEBUG
        coordinateSpace(name: DrawnFrames.space).background { DrawnFrames.Anchor() }
        #else
        self
        #endif
    }
}
