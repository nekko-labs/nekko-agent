import SwiftUI
import UIKit

/// The phone's New chat as one object (nekko-designs/phone-anchored-composer-design-v2.html): the slim
/// bar on Agents IS the composer. `p` runs 0 (slim bar) to 1 (open), and Nekko's paws, head and greeting
/// follow on their own springs. Everything is critically damped: no bounce, and closing is faster than opening.
@MainActor @Observable
final class ComposerMorph {
    /// Slim bar to composer. Follows the finger one to one during a swipe.
    var p: CGFloat = 0
    var paws: CGFloat = 0
    var head: CGFloat = 0
    var greeting: CGFloat = 0
    /// The composer is on screen (open, opening, or closing). Agents' own bar shows again once false.
    private(set) var mounted = false
    private(set) var isOpen = false
    private(set) var held = false
    var entry: AppModel.ComposerEntry = .text
    var reduceMotion = false

    /// How far the composer's top edge travels, in points, between open and the slim bar.
    static let travel: CGFloat = 378

    private var stage: Task<Void, Never>?
    private var landing: Task<Void, Never>?

    // The design's response times, damping 1 everywhere.
    static func spring(_ response: Double) -> Animation { .spring(response: response, dampingFraction: 1) }

    func open(_ entry: AppModel.ComposerEntry = .text) {
        guard !isOpen else { return }
        self.entry = entry
        landing?.cancel()
        isOpen = true
        Haptics.tap()
        // Still closing: it is on screen already. Otherwise its `onAppear` starts the motion.
        if mounted { rise() } else { mounted = true }
    }

    /// Grow open. Only once the composer is on screen: views built in the same update that changes `p` miss the
    /// change, and stayed faded out from the second opening on.
    func rise() {
        guard isOpen, !held else { return }
        stage?.cancel()
        if reduceMotion {
            // A 160 ms crossfade, with Nekko already in place.
            withAnimation(.easeOut(duration: 0.16)) { p = 1; paws = 1; head = 1; greeting = 1 }
            return
        }
        withAnimation(Self.spring(0.26)) { p = 1 }
        stage = Task { [weak self] in
            // Paws at about 40% of the grow, then the head, then the greeting beside him.
            try? await Task.sleep(for: .milliseconds(70))
            guard !Task.isCancelled else { return }
            withAnimation(Self.spring(0.08)) { self?.paws = 1 }
            try? await Task.sleep(for: .milliseconds(30))
            guard !Task.isCancelled else { return }
            withAnimation(Self.spring(0.13)) { self?.head = 1 }
            try? await Task.sleep(for: .milliseconds(50))
            guard !Task.isCancelled else { return }
            withAnimation(Self.spring(0.15)) { self?.greeting = 1 }
        }
    }

    /// Minimize. Nekko ducks first, then the box settles back into the bar.
    func close(then done: @escaping () -> Void = {}) {
        guard mounted else { return }
        stage?.cancel()
        isOpen = false
        held = false
        if reduceMotion {
            withAnimation(.easeOut(duration: 0.16)) { p = 0; paws = 0; head = 0; greeting = 0 }
        } else {
            withAnimation(Self.spring(0.1)) { paws = 0; head = 0; greeting = 0 }
            withAnimation(Self.spring(0.2)) { p = 0 }
        }
        landing = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(self?.reduceMotion == true ? 170 : 300))
            guard !Task.isCancelled, let self else { return }
            self.mounted = false
            Haptics.tap()
            done()
        }
    }

    /// Unmount at once, with no motion (a chat was sent and the chat takes over).
    func finish() {
        stage?.cancel(); landing?.cancel()
        isOpen = false; held = false; mounted = false
        p = 0; paws = 0; head = 0; greeting = 0
    }

    // MARK: Swipe down

    private var grabP: CGFloat = 1

    /// The finger moved `dy` points down since the swipe began.
    func drag(dy: CGFloat) {
        if !held {
            held = true
            grabP = p
            stage?.cancel()
            // He ducks as soon as the swipe starts.
            withAnimation(Self.spring(0.1)) { paws = 0; head = 0; greeting = 0 }
        }
        let next = grabP - dy / Self.travel
        var t = Transaction(); t.disablesAnimations = true
        withTransaction(t) { p = next > 1 ? 1 + 0.03 * (1 - exp(1 - next)) : max(next, 0) }
    }

    /// Past a third of the way, or a flick, it minimizes; otherwise it springs back open.
    static func shouldMinimize(progress: CGFloat, velocity: CGFloat) -> Bool {
        velocity > 0.4 || (progress < 0.67 && velocity > -0.3)
    }

    /// `velocity` in points per millisecond, positive downward.
    func release(velocity: CGFloat, close: @escaping () -> Void) {
        guard held else { return }
        if Self.shouldMinimize(progress: p, velocity: velocity) {
            close()
        } else {
            reopen()
        }
    }

    /// Spring back open after a swipe that did not minimize.
    func reopen() {
        held = false
        isOpen = true
        rise()
    }
}

func clamp01(_ x: CGFloat) -> CGFloat { min(max(x, 0), 1) }

/// The one panel whose edges, + and text all move with `p`. Children, in order:
/// 0 the shelf's ground, 1 the box's panel, 2 the + (44 x 44), 3 the message (with any photos above it),
/// 4 the mode chip (leading) with the mic and send, 5 the row on the shelf under the box. At p = 0 the
/// shelf has no height and the last two are faded out.
struct ComposerMorphLayout: Layout {
    var p: CGFloat
    var animatableData: CGFloat {
        get { p }
        set { p = newValue }
    }

    static let slim: CGFloat = 52

    private struct Frames {
        var shelf: CGRect, panel: CGRect, plus: CGRect, prompt: CGRect, row2: CGRect, row3: CGRect, height: CGFloat
    }

    private func frames(_ width: CGFloat, _ subviews: Subviews) -> Frames {
        let t = min(max(p, 0), 1.03)
        func lerp(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * t }
        let fullW = width - 32
        let natural = max(24, subviews[3].sizeThatFits(.init(width: fullW, height: nil)).height)
        let slimH = min(natural, 44)
        let row2H: CGFloat = 44
        let inset = ComposerDrawer.inset
        let row3W = width - inset * 2 - 12
        let row3H = max(44, subviews[5].sizeThatFits(.init(width: row3W, height: nil)).height)
        // Open layout.
        let promptTop: CGFloat = 8
        let row2Y = promptTop + natural + 4
        let boxH = lerp(Self.slim, row2Y + row2H + 2)
        let shelfH = row3H * min(t, 1)
        let promptW = lerp(width - 50 - 16, fullW)
        let promptX = lerp(50, 16)
        let promptH = lerp(slimH, natural)
        return Frames(
            shelf: CGRect(x: inset, y: boxH, width: width - inset * 2, height: shelfH),
            panel: CGRect(x: 0, y: 0, width: width, height: boxH),
            plus: CGRect(x: 4, y: lerp(4, row2Y), width: 44, height: 44),
            prompt: CGRect(x: promptX, y: lerp((Self.slim - slimH) / 2, promptTop), width: promptW, height: promptH),
            row2: CGRect(x: 50, y: lerp(Self.slim, row2Y), width: width - 56, height: row2H),
            row3: CGRect(x: inset + 6, y: boxH, width: row3W, height: row3H),
            height: boxH + shelfH)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 358
        return CGSize(width: width, height: frames(width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let f = frames(bounds.width, subviews)
        func put(_ i: Int, _ r: CGRect) {
            subviews[i].place(at: CGPoint(x: bounds.minX + r.minX, y: bounds.minY + r.minY), anchor: .topLeading,
                              proposal: .init(width: r.width, height: r.height))
        }
        put(0, f.shelf); put(1, f.panel); put(2, f.plus); put(3, f.prompt); put(4, f.row2); put(5, f.row3)
    }
}

/// New chat's notes, and the composer at the bottom. The notes get only the room above Nekko's perch, so a tall
/// draft never pushes him up into them; the composer's place never depends on the notes.
struct NotesOverComposer: Layout {
    /// How far Nekko's head stands above the panel's top edge (`NekkoPerch`); the greeting beside him is lower.
    static let perch: CGFloat = 64

    static func notesHeight(room: CGFloat, composer: CGFloat) -> CGFloat { max(0, room - composer - perch) }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let room = ProposedViewSize(bounds.size)
        let composer = subviews[1].sizeThatFits(room).height
        subviews[0].place(at: bounds.origin, anchor: .topLeading,
                          proposal: .init(width: bounds.width, height: Self.notesHeight(room: bounds.height, composer: composer)))
        subviews[1].place(at: CGPoint(x: bounds.midX, y: bounds.maxY), anchor: .bottom, proposal: room)
    }
}

// These read `p` on their own, so a swipe redraws them and not all of New chat.

/// The panel's children, laid out for where the swipe is.
struct MorphPanel<Content: View>: View {
    let morph: ComposerMorph
    @ViewBuilder var content: Content

    var body: some View { ComposerMorphLayout(p: morph.p) { content } }
}

/// The box's panel: its corners tighten as it opens.
struct MorphGround: View {
    let morph: ComposerMorph

    var body: some View { Color.clear.composerPanel(.glass, radius: 26 - clamp01(morph.p) * 6) }
}

/// The room under the composer: 4 pt as the slim bar on Agents, 12 pt open.
struct MorphFoot: ViewModifier {
    let morph: ComposerMorph

    func body(content: Content) -> some View { content.padding(.bottom, 4 + 8 * clamp01(morph.p)) }
}

private struct MorphFade: ViewModifier {
    let morph: ComposerMorph
    let tappable: Bool
    let opacity: (CGFloat) -> CGFloat

    func body(content: Content) -> some View {
        content.opacity(clamp01(opacity(morph.p))).allowsHitTesting(!tappable || morph.p > 0.9)
    }
}

extension View {
    /// Fades with the swipe. `tappable`: takes taps only once open.
    func follows(_ morph: ComposerMorph, tappable: Bool = false, opacity: @escaping (CGFloat) -> CGFloat) -> some View {
        modifier(MorphFade(morph: morph, tappable: tappable, opacity: opacity))
    }
}

/// Nekko's head, over the panel's top edge (the design's 32 x 25 viewBox, and 2 more for the chin
/// that shows when a laugh lifts him). The edge clips it.
struct NekkoHead: View {
    @Environment(\.palette) private var palette
    var eyeShift: CGFloat = 0
    var happy = false
    /// Eyes shut, resting.
    var asleep = false
    var speaking = false

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 32, y: size.height / 27)
            var face = Path()
            face.addLines([(4,5),(6,5),(6,7),(8,7),(8,9),(11,9),(11,10),(21,10),(21,9),(24,9),(24,7),(26,7),(26,5),(28,5),(28,19),(27,19),(27,22),(25,22),(25,24),(22,24),(22,26),(10,26),(10,24),(7,24),(7,22),(5,22),(5,19),(4,19)]
                .map { CGPoint(x: $0.0, y: $0.1) })
            face.closeSubpath()
            context.fill(face, with: .color(palette.surface))
            context.stroke(face, with: .color(palette.ink), style: StrokeStyle(lineWidth: 2, lineJoin: .miter))
            for x in [11, 20] as [CGFloat] {
                if happy {
                    // The laugh of `GreetingCatFace`.
                    context.fill(NekkoSparkles.happyEye(x - 1), with: .color(palette.ink))
                } else if asleep {
                    context.fill(Path(CGRect(x: x - 1, y: 18, width: 4, height: 1)), with: .color(palette.ink))
                } else {
                    context.fill(Path(CGRect(x: x + eyeShift, y: 16, width: 2, height: 3)), with: .color(palette.ink))
                }
            }
            if speaking { context.fill(Path(CGRect(x: 14, y: 20, width: 4, height: 3)), with: .color(palette.ink)) }
        }
        .accessibilityHidden(true)
    }
}

/// His paws, hanging in front of the panel's edge: they grow down from it.
struct NekkoPaws: View {
    @Environment(\.palette) private var palette

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 32, y: size.height / 30)
            func polygon(_ points: [(CGFloat, CGFloat)]) -> Path {
                var path = Path()
                path.addLines(points.map { CGPoint(x: $0.0, y: $0.1) })
                path.closeSubpath()
                return path
            }
            context.translateBy(x: 0, y: 50)
            context.scaleBy(x: 1, y: -1)
            for x in [6, 21] as [CGFloat] { context.fill(Path(CGRect(x: x, y: 24, width: 5, height: 4)), with: .color(palette.surface)) }
            context.fill(polygon([(5,23),(12,23),(12,27),(11,27),(11,24),(6,24),(6,27),(5,27)]), with: .color(palette.ink))
            context.fill(polygon([(20,23),(27,23),(27,27),(26,27),(26,24),(21,24),(21,27),(20,27)]), with: .color(palette.ink))
        }
        .accessibilityHidden(true)
    }
}

/// Nekko and the greeting, rising from behind the panel's top edge, which clips them.
struct NekkoPerch<Greeting: View>: View {
    var morph: ComposerMorph
    var eyeShift: CGFloat
    @ViewBuilder var greeting: Greeting

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            GreetingCat { NekkoHead(eyeShift: eyeShift, happy: $0).frame(width: 80, height: 67.5) }
                .padding(.leading, 9)
                // The chin (5 pt) stays behind the edge at rest.
                .offset(y: 5 + (1 - min(morph.head, 1)) * 64)
                // Clipping hides him behind the panel but still leaves him tappable there, over the message.
                .allowsHitTesting(morph.head >= 1)
                .accessibilityHidden(morph.head < 1)
            greeting
                .padding(.leading, 96).padding(.trailing, 4).padding(.bottom, 12)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .offset(y: (1 - morph.greeting) * 52)
                .opacity(clamp01(morph.greeting))
                .allowsHitTesting(false)
        }
        .frame(height: 96, alignment: .bottomLeading)
        .clipped()
    }
}
