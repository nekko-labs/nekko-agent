import SwiftUI

/// A chat that New chat has just made: its first message, and where it was typed, so the chat can open with the
/// message leaving the box for its place at the top (phone-unified-chat-design-v3.html, section 4).
struct ChatStart: Equatable {
    let sessionId: String
    let text: String
    let images: [String]
    /// The typed text, and the top of New chat's message box, in window points.
    let field: CGRect
    let boxTop: CGFloat?

    /// What follows the first message waits for it to land, however early the reply comes, and for the chat to have it.
    static func showsChat(starting: Bool, landed: Bool, arrived: Bool) -> Bool { !starting || (landed && arrived) }
}

extension AppModel {
    /// Show the chat just started in place, so its message can move without a screen sliding in over it.
    func inPlace(_ route: Route, _ open: () -> Void) {
        guard case .chat(let id) = route, chatStart?.sessionId == id else { return open() }
        var still = Transaction(animation: nil)
        still.disablesAnimations = true
        withTransaction(still, open)
    }
}

/// Where New chat's text field is on screen, kept without redrawing anything.
final class FieldFrame { var rect: CGRect = .zero }

/// The start of a chat: the first message moves from the message box to the top in one motion, and what comes after
/// it fades in once it has landed, even when the first words are already here. With Reduce Motion, or a message too
/// tall to fit above the reading line, it fades in at its place instead.
struct ChatStartStage<Bubble: View, Status: View>: ViewModifier {
    let start: ChatStart?
    /// The chat has the message itself (or it is waiting to be sent), so the stand-in can go.
    let arrived: Bool
    /// The message's place: the transcript's own top and side insets.
    let insets: EdgeInsets
    let done: () -> Void
    @ViewBuilder let bubble: (ChatStart) -> Bubble
    /// Under the message until the chat has something to show.
    @ViewBuilder let status: Status

    @Environment(\.reduceMotion) private var reduceMotion
    @State private var offset = CGSize.zero
    @State private var placed = false
    @State private var landed = false

    /// The design's flight, and the text inset of a bubble, which the typed text has to line up with.
    static var flight: Double { 0.34 }
    /// Leaves quickly and settles gently, with a definite end (a spring's tail has none).
    static var glide: Animation { .timingCurve(0.3, 0.1, 0.1, 1, duration: flight) }
    static var inset: CGSize { CGSize(width: 14, height: 10) }

    private var showsChat: Bool { ChatStart.showsChat(starting: start != nil, landed: landed, arrived: arrived) }

    func body(content: Content) -> some View {
        content
            .opacity(showsChat ? 1 : 0)
            .animation(start == nil ? nil : .easeOut(duration: 0.25), value: showsChat)
            .overlay(alignment: .top) {
                if let start {
                    VStack(alignment: .leading, spacing: 12) {
                        bubble(start)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                            .offset(offset)
                            .opacity(placed ? 1 : 0)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { place(start, slot: $0) }
                        status.opacity(landed && !arrived ? 1 : 0).animation(.easeOut(duration: 0.2), value: landed)
                    }
                    .padding(insets)
                    .allowsHitTesting(false)
                    .task(id: showsChat) {
                        // The chat has faded in under it: the stand-in has done its job.
                        guard showsChat, (try? await Task.sleep(for: .milliseconds(280))) != nil else { return }
                        done()
                    }
                }
            }
    }

    private func place(_ start: ChatStart, slot: CGRect) {
        guard !placed, slot.height > 0 else { return }
        guard !reduceMotion, start.field.height > 0, slot.minY + slot.height < start.field.minY else {
            withAnimation(.easeOut(duration: 0.2)) { placed = true } completion: { landed = true }
            return
        }
        // A short message's bubble hugs the right edge: line its text up with the typed text, not the row with the field.
        offset = CGSize(width: start.field.minX - Self.inset.width - slot.minX - max(0, slot.width - bubbleWidth(start, in: slot)),
                        height: start.field.minY - Self.inset.height - slot.minY)
        placed = true
        Task {
            try? await Task.sleep(for: .milliseconds(40))
            // `.removed`: only once the bubble has stopped on screen. The default calls back early, and the reply showed under it.
            withAnimation(Self.glide, completionCriteria: .removed) { offset = .zero } completion: { landed = true }
        }
    }

    /// About how wide the bubble is drawn, from its longest line.
    private func bubbleWidth(_ start: ChatStart, in slot: CGRect) -> CGFloat {
        let font = UIFont.preferredFont(forTextStyle: .body)
        let line = start.text.split(separator: "\n").map { (String($0) as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
        return min(PromptBubbleWidth.cap(column: slot.width, readable: PromptBubbleWidth.readableWidth), line + Self.inset.width * 2)
    }
}

/// The new chat's message box starts where New chat's was and settles into its own place.
struct BoxSettles: ViewModifier {
    let from: CGFloat?
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var offset: CGFloat = 0
    @State private var settled = false

    func body(content: Content) -> some View {
        content
            .offset(y: offset)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { top in
                guard !settled else { return }
                settled = true
                guard let from, !reduceMotion else { return }
                offset = min(0, from - top)
                Task { withAnimation(.smooth(duration: 0.28)) { offset = 0 } }
            }
    }
}
