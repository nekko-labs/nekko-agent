import SwiftUI

/// Follow laid-out growth, not token notifications delivered before Text has measured.
/// Lazy row visibility is not reader intent: a growing row can evict the end sentinel.
struct TranscriptFollow: ViewModifier {
    @Binding var atBottom: Bool
    let readerScrolled: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.modifier(Measured(atBottom: $atBottom, readerScrolled: readerScrolled))
        } else { content }
    }

    @available(iOS 18.0, *)
    private struct Measured: ViewModifier {
        @Binding var atBottom: Bool
        let readerScrolled: () -> Void
        @State private var readerMoving = false
        @State private var position = ScrollPosition(edge: .bottom)

        private struct Size: Equatable {
            let height: CGFloat
            /// The bottom inset: the message box and what sits on it.
            let bar: CGFloat
            let distance: CGFloat
            /// What `scrollTo(y:)` needs to show the end: it counts from under the top bar, and
            /// `containerSize` is the room between the bars. Zero or less when it all fits.
            let end: CGFloat
            /// How far the offset is from the top of the content, under the top bar. Zero at rest on a short chat.
            let scrolled: CGFloat
        }

        /// Jump to the measured end without animation: the offset this geometry
        /// reading says shows the end, so the correction does not depend on rows
        /// the lazy stack has yet to realise.
        private func showEnd(_ size: Size) {
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { position.scrollTo(y: max(0, size.end)) }
        }

        func body(content: Content) -> some View {
            content
                .scrollPosition($position)
                .onScrollPhaseChange { oldPhase, phase in
                    #if DEBUG
                    if ProcessInfo.processInfo.arguments.contains("-refreshStream") {
                        StreamingFollowTrace.record("STREAM_PHASE old=\(oldPhase) new=\(phase) atBottom=\(atBottom)")
                    }
                    #endif
                    readerMoving = phase == .tracking || phase == .interacting || phase == .decelerating
                    if readerMoving { readerScrolled() }
                }
                .onScrollGeometryChange(for: Size.self) { geometry in
                    Size(height: geometry.contentSize.height,
                         bar: geometry.contentInsets.bottom,
                         distance: geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY,
                         end: geometry.contentSize.height - geometry.containerSize.height,
                         scrolled: geometry.contentOffset.y + geometry.contentInsets.top)
                } action: { old, new in
                    #if DEBUG
                    if ProcessInfo.processInfo.arguments.contains("-refreshStream") {
                        StreamingFollowTrace.record("STREAM_FOLLOW height=\(new.height) distance=\(new.distance) readerMoving=\(readerMoving) atBottom=\(atBottom)")
                    }
                    #endif
                    if readerMoving {
                        atBottom = new.distance <= 24
                    } else if new.height < old.height && new.distance < -1 && new.end > 0 {
                        // Past the end with nobody scrolling: the content shrank under the
                        // offset (a reopened chat's saved copy replaced by a shorter live
                        // read, or the loading spinner going away). The screen would stay
                        // blank, the transcript above it, until the reader dragged (#4181).
                        showEnd(new)
                        atBottom = true
                    } else if atBottom && new.height == old.height && new.bar > old.bar && new.distance > 1 && old.distance <= 1 {
                        // Only the bottom inset grew (the bar gained a limit line or a chip): keep the end in view.
                        // The inset says so, not the distance: a drag's first points can come before its phase does.
                        showEnd(new)
                    } else if atBottom && new.height != old.height {
                        var transaction = Transaction(animation: nil)
                        transaction.disablesAnimations = true
                        // Use the measured scroll-content edge, not a lazy sentinel whose
                        // estimated position can move backward as rows are realised.
                        withTransaction(transaction) {
                            // A chat that fits has no end to scroll to, and one already at its top has nothing to
                            // correct: scrolling it anyway, to the bottom edge or to y 0, moved the scroll position,
                            // and the frames the accessibility tree reports from it, off from what is drawn. Retry
                            // was reported 205 pt above its button, so XCUITest and VoiceOver pressed one place
                            // while a finger on the button pressed another (#5963, #2965). Only a chat that shrank
                            // to fit while scrolled is put back at its top.
                            if new.end > 0 { position.scrollTo(edge: .bottom) } else if new.scrolled > 1 { position.scrollTo(y: 0) }
                        }
                    } else if new.distance <= 24 {
                        atBottom = true
                    }
                }
        }
    }
}

/// Keep the transcript visible around the chip, but not through its label.
struct ScrollToLatestChip: View {
    @Environment(\.palette) private var palette
    let visible: Bool
    let action: () -> Void

    var body: some View {
        ZStack {
            if visible {
                Button(action: action) {
                    Label("Scroll to latest", systemImage: "arrow.down")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(palette.inkSoft)
                        .padding(.horizontal, 12).padding(.vertical, 4)
                        .frame(minHeight: 32)
                        .background { Capsule().fill(palette.surface).shadow(color: palette.chipContact, radius: 2, y: 1) }
                        .frame(minHeight: 44).contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 8)
        .animation(.smooth(duration: 0.2), value: visible)
    }
}
