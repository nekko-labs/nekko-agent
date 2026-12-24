import SwiftUI
import UIKit

// Pull a chat up past its newest message: the page lifts off the message box, Nekko pops up under it,
// waits with the spinner, gets a fright when the reload lands, then pulls the page down over himself
// (nekko-brain: pull-up-refresh-nekko-design-v2.html).

/// One frame of it. Pure, so the timing is unit-tested; Android's `PagePose` is the same.
struct PagePose: Equatable {
    enum Face { case look, blink, alert }
    /// The page's edge above the ledge he stands on, in points; 0 is shut.
    var hem: CGFloat = 0
    /// How far he is up: 0 hidden, 1 standing with his paws on the ledge.
    var rise: CGFloat = 0
    var face = Face.look
    /// His pupils, in art pixels.
    var look = CGPoint.zero
    /// Startled: art pixels off the ledge.
    var hop: CGFloat = 0
    /// The spinner's presence, its turn (in revolutions) and how far its spokes have swung into the "!".
    var spin: CGFloat = 0
    var turn: Double = 0
    var fold: CGFloat = 0
    var bang: CGFloat = 0
    /// The paws: 1 is on the page's edge, then `tuck` takes them down behind the ledge.
    var reach: CGFloat = 0
    var tuck: CGFloat = 0
    /// How far the page's edge dips where he holds it.
    var dip: CGFloat = 0
    /// Reduced motion fades him instead of moving him.
    var fade: CGFloat = 1

    // Points of lift.
    static let ears: CGFloat = 44, arm: CGFloat = 100, hold: CGFloat = 76
    /// Pulled back this far under `arm` he ducks again, so a wobbling finger never flickers him.
    static let slack: CGFloat = 14
    /// The edge's height for his last look: just his eyes under it.
    static let peek: CGFloat = 24
    /// Over this much lift the edge comes away from the ledge and the page reads as a sheet.
    static let part: CGFloat = 18
    // Seconds.
    static let pop = 0.18, settle = 0.2, minLoad = 0.5, foldTime = 0.14, startle = 0.06
    static let reachAt = 0.36, tugAt = 0.54, lookAt = 0.70, shutAt = 0.88, landAt = 1.02, end = 1.12
    static let failEnd = 0.26

    /// The edge's height for a page lifted `lift`, over a ledge `gap` below the page's own end.
    static func hem(lift: CGFloat, gap: CGFloat) -> CGFloat { lift + gap * unit(lift / part) }
    /// The page follows its edge down until it is back in place; the edge alone goes on to the ledge.
    func lift(gap: CGFloat) -> CGFloat { max(0, hem - gap) }

    /// Under the finger. `up` is how far he has popped, 0...1.
    static func pulling(lift: CGFloat, up: CGFloat, gap: CGFloat, still: Bool) -> PagePose {
        let k = out(up)
        let tips = still ? 0 : 0.34 * unit((lift - ears) / (arm - ears))
        return PagePose(hem: hem(lift: lift, gap: gap), rise: still ? (up > 0 ? 1 : 0) : tips + (1 - tips) * k,
                        look: CGPoint(x: 0, y: -1), spin: k, turn: Double(unit(lift / arm)) * 0.75, fade: still ? k : 1)
    }

    /// `t` seconds after the finger let go at `from`, `up` as he was then.
    static func loading(_ t: Double, from: CGFloat, up: CGFloat = 1, gap: CGFloat, still: Bool) -> PagePose {
        let k = max(out(up), out(t / pop))
        let whole = 0.75 + t
        let turn = still ? (whole * 8).rounded(.down) / 8 : whole // the spokes step round, nothing glides
        let lead = (turn + 0.875) * 2 * .pi
        let blink = t.truncatingRemainder(dividingBy: 1.1)
        return PagePose(hem: hem(lift: from + (hold - from) * out(t / settle), gap: gap), rise: still ? 1 : k,
                        face: blink > 0.9 && blink < 1.01 ? .blink : .look,
                        look: still ? CGPoint(x: 1, y: 0) : CGPoint(x: 1 + cos(lead).rounded(), y: sin(lead).rounded()),
                        spin: k, turn: turn, fade: still ? k : 1)
    }

    /// `t` seconds after the chat was read again.
    static func finished(_ t: Double, turn: Double, gap: CGFloat, still: Bool) -> PagePose {
        var p = PagePose(hem: hold + gap, rise: 1, face: t < startle ? .look : .alert, look: CGPoint(x: 2, y: -1),
                         spin: 1, turn: turn, fold: unit(t / foldTime), bang: unit((t - 0.08) / 0.08))
        guard !still else {
            let k = out((t - reachAt) / settle)
            p.fold = 1
            p.hem *= 1 - k
            p.fade = 1 - k
            return p
        }
        p.hop = t >= startle && t < startle + 0.13 ? 2 : 0
        p.reach = out((t - reachAt) / (tugAt - reachAt))
        // The last tug gathers speed and stops dead on the ledge: that is the frame the landing is felt.
        let shut = unit((t - shutAt) / (landAt - shutAt))
        let tug = both((t - tugAt) / (lookAt - tugAt))
        p.hem = t < lookAt ? p.hem + (peek - p.hem) * tug : peek * (1 - shut * shut)
        p.dip = t < tugAt ? 2 * p.reach : t < lookAt ? 6 : 4 * (1 - shut)
        if t > lookAt + 0.05 && t < lookAt + 0.12 { p.face = .blink }
        // His paws are behind the ledge on that same frame, not poking over it.
        p.tuck = unit((t - landAt) / 0.04 + 1)
        return p
    }

    /// The chat could not be read: no fright and no paws. He ducks, and the page shuts by itself.
    static func gaveUp(_ t: Double, from: PagePose, still: Bool) -> PagePose {
        let k = out(t / failEnd)
        var p = from
        p.hem *= 1 - k
        p.spin *= unit(1 - t / 0.12)
        p.face = .blink
        if still { p.fade *= 1 - k } else { p.rise *= 1 - k }
        // Mid-act his paws let go and drop behind the ledge.
        p.tuck = max(p.tuck, k)
        p.bang = 0
        p.dip = 0
        return p
    }

    static func unit(_ x: CGFloat) -> CGFloat { min(1, max(0, x)) }
    private static func out(_ x: CGFloat) -> CGFloat { 1 - pow(1 - unit(x), 3) }
    private static func both(_ x: CGFloat) -> CGFloat {
        let x = unit(x)
        return x < 0.5 ? 4 * x * x * x : 1 - pow(2 - 2 * x, 3) / 2
    }
}

/// Runs it: one frame clock moves the page, draws Nekko and fires the taps, so what is felt is the frame that shows it.
@MainActor
@Observable
final class PagePull {
    enum Feel { case ready, popped, landed }
    private enum Phase { case idle, pulling, loading(from: CGFloat, up: CGFloat), finishing(turn: Double), leaving(PagePose) }

    /// The frame to draw; nil while nothing shows.
    private(set) var pose: PagePose?
    /// He is under the page, so not beside the title: there is only ever one.
    private(set) var away = false
    /// The chat is being read again, shown or not.
    private(set) var refreshing = false
    /// The act or the read is under way: what VoiceOver hears as Refreshing.
    private(set) var busy = false
    private(set) var smiling = false

    /// Reads the chat again and says whether that worked.
    @ObservationIgnored var action: (@MainActor () async -> Bool)?
    /// The transcript shows its end, so there is a page edge to lift.
    @ObservationIgnored var atEnd: () -> Bool = { false }
    /// How far the finger (or the scroll view's own spring) has the page past its end now.
    @ObservationIgnored var overscroll: () -> CGFloat = { 0 }
    /// Moves the page: points up from where the scroll view has it.
    @ObservationIgnored var move: (CGFloat) -> Void = { _ in }
    @ObservationIgnored var feel: (Feel) -> Void = PagePull.taps()
    /// From the page's end down to the ledge.
    @ObservationIgnored var gap: CGFloat = 0
    @ObservationIgnored var still = false
    /// Off in unit tests, which make the frames themselves.
    @ObservationIgnored var clocked = true

    @ObservationIgnored private var phase = Phase.idle
    @ObservationIgnored private var started = 0.0
    @ObservationIgnored private var last = 0.0
    @ObservationIgnored private var up: CGFloat = 0
    @ObservationIgnored private var lifted: CGFloat = 0
    @ObservationIgnored private var showing = false
    @ObservationIgnored private var held = false
    @ObservationIgnored private var landed = false
    @ObservationIgnored private var result: Bool?
    @ObservationIgnored private var read: Task<Void, Never>?
    @ObservationIgnored private var smile: Task<Void, Never>?
    @ObservationIgnored private var link: CADisplayLink?

    /// A new drag. A finger always wins: whatever he was doing ends and the page is the reader's.
    func touched() {
        held = true
        if let pose, busy { phase = .leaving(pose); started = last }
    }

    /// The finger moved with the page past its end.
    func dragged(now: Double = CACurrentMediaTime()) {
        guard case .idle = phase, !refreshing, action != nil, overscroll() > 0 else { return }
        phase = .pulling
        last = now
        up = 0
        showing = false
        feel(.ready)
        run()
    }

    /// The finger let go. Reads the chat again if he was up.
    func released(cancelled: Bool = false, now: Double = CACurrentMediaTime()) {
        // On a stutter the finger can pull all the way and let go before a frame has shown him: it still counts.
        if held, !cancelled, overscroll() >= PagePose.arm {
            dragged(now: now)
            if case .pulling = phase { showing = true }
        }
        held = false
        guard case .pulling = phase, showing, !cancelled else { return }
        begin(from: overscroll(), up: up, now: now)
    }

    /// Refresh from the menu or VoiceOver: the same act when the chat's end is showing, else only the read.
    func refresh(now: Double = CACurrentMediaTime()) {
        guard !refreshing, action != nil else { return }
        guard case .idle = phase, atEnd() else { startRead(); return }
        feel(.ready)
        begin(from: 0, up: 0, now: now)
        run()
    }

    private func begin(from: CGFloat, up: CGFloat, now: Double) {
        phase = .loading(from: from, up: up)
        (started, last, landed) = (now, now, false)
        startRead()
    }

    private func startRead() {
        guard let action else { return }
        (refreshing, busy, result) = (true, true, nil)
        read = Task {
            let ok = await action()
            guard !Task.isCancelled else { return }
            refreshing = false
            result = ok
            if case .idle = phase {
                busy = false
                if ok { grin() }
            }
        }
    }

    /// The screen went away.
    func stop() {
        read?.cancel()
        smile?.cancel()
        (refreshing, smiling, result) = (false, false, nil)
        rest()
    }

    private func rest() {
        phase = .idle
        link?.invalidate()
        link = nil
        lifted = 0
        move(0)
        if pose != nil { pose = nil }
        if away { away = false }
        if busy != refreshing { busy = refreshing }
    }

    private func run() {
        guard clocked, link == nil else { return }
        let link = CADisplayLink(target: FrameTarget { [weak self] in self?.tick(now: $0) }, selector: #selector(FrameTarget.fire))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common) // keeps going while a finger scrolls
        self.link = link
    }

    /// One frame. Everything it changes, seen and felt, belongs to `now`.
    func tick(now: Double) {
        let step = min(0.05, max(0, now - last))
        last = now
        let over = overscroll(), t = max(0, now - started)
        var next: PagePose
        switch phase {
        case .idle: return
        case .pulling:
            if over <= 0 && !held { return rest() }
            if !showing && over >= PagePose.arm && held {
                showing = true
                feel(.popped)
            } else if showing && (over < PagePose.arm - PagePose.slack || !held) {
                showing = false
            }
            up = PagePose.unit(up + (showing ? 1 : -1) * step / PagePose.pop)
            next = .pulling(lift: over, up: up, gap: gap, still: still)
        case .loading(let from, let up):
            next = .loading(t, from: from, up: up, gap: gap, still: still)
            if let ok = result, t >= PagePose.minLoad {
                phase = ok ? .finishing(turn: next.turn) : .leaving(next)
                started = now
            }
        case .finishing(let turn):
            next = .finished(t, turn: turn, gap: gap, still: still)
            if next.hem <= 0 && !landed {
                landed = true
                feel(.landed)
            }
            if t >= (still ? PagePose.reachAt + PagePose.settle : PagePose.end) {
                rest()
                return grin()
            }
        case .leaving(let from):
            next = .gaveUp(t, from: from, still: still)
            if t >= PagePose.failEnd { return rest() }
        }
        var lift = next.lift(gap: gap)
        if case .leaving = phase, over > lift {
            // The reader has the page again: its edge stays with it.
            lift = over
            next.hem = max(next.hem, PagePose.hem(lift: over, gap: gap))
        }
        if case .pulling = phase { lift = over }
        lifted = lift
        move(lift - over)
        if pose != next { pose = next }
        let gone = next.rise > 0.5
        if away != gone { away = gone }
    }

    /// The scroll view moved between two frames, as it does springing back after the finger lets go:
    /// the page stays where the last frame drew its edge.
    func scrolled() {
        switch phase {
        case .idle, .pulling: return
        case .leaving: move(max(0, lifted - overscroll()))
        case .loading, .finishing: move(lifted - overscroll())
        }
    }

    /// Back beside the title, pleased with himself.
    private func grin() {
        smiling = true
        smile?.cancel()
        smile = Task {
            try? await Task.sleep(for: .milliseconds(1200))
            if !Task.isCancelled { smiling = false }
        }
    }

    /// Warmed up as the pull starts, so neither tap trails its frame.
    private static func taps() -> (Feel) -> Void {
        let pop = UIImpactFeedbackGenerator(style: .medium), land = UIImpactFeedbackGenerator(style: .rigid)
        return { feel in
            switch feel {
            case .ready: pop.prepare()
            case .popped: pop.impactOccurred(); land.prepare()
            case .landed: land.impactOccurred(intensity: 0.7)
            }
        }
    }
}

/// A display link keeps its target alive; this one holds only the closure.
@MainActor
private final class FrameTarget: NSObject {
    private let tick: (Double) -> Void
    init(_ tick: @escaping (Double) -> Void) { self.tick = tick }
    @objc func fire(_ link: CADisplayLink) { tick(link.targetTimestamp) }
}

// MARK: - Where he stands

/// The transcript's frame, and the top of what he stands on: the message box, or the first card over it.
struct PageLedge {
    var page: Anchor<CGRect>?
    var ledge: Anchor<CGPoint>?
}

private struct PageLedgeKey: PreferenceKey {
    static let defaultValue = PageLedge()
    static func reduce(value: inout PageLedge, nextValue: () -> PageLedge) {
        let next = nextValue()
        value = PageLedge(page: value.page ?? next.page, ledge: value.ledge ?? next.ledge)
    }
}

extension View {
    /// This is the page he lifts.
    func nekkoPage() -> some View { anchorPreference(key: PageLedgeKey.self, value: .bounds) { PageLedge(page: $0) } }
    /// He can stand on this. The topmost one wins.
    func nekkoLedge() -> some View { anchorPreference(key: PageLedgeKey.self, value: .top) { PageLedge(ledge: $0) } }
    /// Quiet lines between the page and the message box make way while he is up.
    func givesWayToNekko(_ pull: PagePull, _ gives: Bool) -> some View { modifier(GivesWay(pull: pull, gives: gives)) }
    /// Draws him between the page and the ledge.
    func nekkoUnderPage(_ pull: PagePull) -> some View {
        overlayPreferenceValue(PageLedgeKey.self) { NekkoUnderPage(pull: pull, places: $0) }
    }
}

private struct GivesWay: ViewModifier {
    let pull: PagePull
    let gives: Bool
    func body(content: Content) -> some View {
        content.opacity(gives ? 1 - PagePose.unit((pull.pose?.hem ?? 0) / PagePose.peek) : 1)
    }
}

private struct NekkoUnderPage: View {
    let pull: PagePull
    let places: PageLedge
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GeometryReader { geo in
            if let page = places.page.map({ geo[$0] }) {
                // On a folded phone the message box is past the hinge: he stands at the page's own end.
                let ledge = places.ledge.map { geo[$0].y }.map { max(page.maxY, $0) } ?? page.maxY
                ZStack {
                    if let pose = pull.pose {
                        Canvas { context, _ in draw(pose, page: page, ledge: ledge.rounded(), in: context) }
                    }
                }
                .onChange(of: ledge - page.maxY, initial: true) { _, gap in pull.gap = gap }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func draw(_ p: PagePose, page: CGRect, ledge: CGFloat, in context: GraphicsContext) {
        guard p.hem > 0.2 || p.reach > 0 else { return }
        let dark = scheme == .dark
        let y = ledge - p.hem, center = page.midX.rounded()
        // Art pixels are 2 pt; his head is 32 wide and pixel row 25 is the ledge.
        func art(_ c: GraphicsContext, sink: CGFloat = 0) -> GraphicsContext {
            var c = c
            c.translateBy(x: center - 32, y: ledge - 50 + sink * 2)
            c.scaleBy(x: 2, y: 2)
            return c
        }

        // The page's lower edge: rounded corners, and a dip at each paw.
        let edge = hem(page, y: y, dip: min(p.dip, p.hem), paws: [center - 42, center + 42], radius: min(24, p.hem * 0.6))
        var sheet = edge
        sheet.addLine(to: CGPoint(x: page.minX, y: page.minY))
        sheet.addLine(to: CGPoint(x: page.maxX, y: page.minY))
        sheet.closeSubpath()

        // Under it, down to the ledge: shade from the page, then him.
        var under = context
        under.clip(to: Path(CGRect(x: page.minX, y: y - 24, width: page.width, height: p.hem + 24)))
        under.clip(to: sheet, options: .inverse)
        under.fill(Path(CGRect(x: page.minX, y: y - 24, width: page.width, height: p.hem + 24)),
                   with: .linearGradient(Gradient(colors: [.black.opacity(dark ? 0.62 : 0.2), .black.opacity(0)]),
                                         startPoint: CGPoint(x: 0, y: y - 24), endPoint: CGPoint(x: 0, y: ledge)))
        var cast = under
        cast.addFilter(.shadow(color: .black.opacity((dark ? 0.6 : 0.2) * PagePose.unit(p.hem / 40)), radius: 9, y: 5))
        cast.fill(sheet, with: .color(.black))

        if p.rise > 0.01 && p.hem > 0.2 {
            var him = under
            him.opacity = p.fade
            let sink = ((1 - p.rise) * 22).rounded() - p.hop // whole pixels: he steps, the page glides
            PixelCat(shocked: p.face == .alert, blink: p.face == .blink, look: p.look).draw(in: art(him, sink: sink))
            if p.bang > 0 {
                let k = max(0.4, p.bang), c = art(him, sink: sink)
                for r in [CGRect(x: 29, y: 2 - 9 * k, width: 3, height: 5 * k), CGRect(x: 29, y: 2 - 3 * k, width: 3, height: 3 * k)] {
                    c.fill(Path(r), with: .color(palette.warning))
                }
            }
            if p.spin > 0 && p.fold < 1 { spinner(p, center: center, ledge: ledge, in: him) }
        }

        context.stroke(edge, with: .color(.white.opacity((dark ? 0.18 : 0.9) * PagePose.unit(p.hem / 24))), lineWidth: 1)

        if p.reach > 0 {
            // Out to the sides, up, and over the page's edge; then down with it.
            var over = context
            over.clip(to: Path(CGRect(x: page.minX, y: page.minY, width: page.width, height: ledge - page.minY)))
            let grip = 25 - (p.hem - min(p.dip, p.hem)) / 2 - 3
            let x = 5 - 13.5 * min(1, p.reach * 1.6), top = 20 + (grip - 20) * p.reach + p.tuck * 12
            if p.tuck < 1 { for x in [x, 25 - x] { arm(x: x, y: top, in: art(over)) } }
        } else if p.rise > 0.7 {
            var him = context
            him.opacity = p.fade
            let sink = max(0, ((1 - p.rise) * 6).rounded() - 1)
            for x: CGFloat in [5, 20] { paw(x: x, in: art(him, sink: sink)) }
        }
    }

    private func hem(_ page: CGRect, y: CGFloat, dip: CGFloat, paws: [CGFloat], radius r: CGFloat) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: page.maxX, y: y - r))
        path.addQuadCurve(to: CGPoint(x: page.maxX - r, y: y), control: CGPoint(x: page.maxX, y: y))
        for x in paws.sorted(by: >) {
            path.addLine(to: CGPoint(x: x + 26, y: y))
            path.addCurve(to: CGPoint(x: x, y: y + dip), control1: CGPoint(x: x + 13, y: y), control2: CGPoint(x: x + 12, y: y + dip))
            path.addCurve(to: CGPoint(x: x - 26, y: y), control1: CGPoint(x: x - 12, y: y + dip), control2: CGPoint(x: x - 13, y: y))
        }
        path.addLine(to: CGPoint(x: page.minX + r, y: y))
        path.addQuadCurve(to: CGPoint(x: page.minX, y: y - r), control: CGPoint(x: page.minX, y: y))
        return path
    }

    /// The app's eight spokes beside his ear. As `fold` runs they swing upright into the "!".
    private func spinner(_ p: PagePose, center: CGFloat, ledge: CGFloat, in context: GraphicsContext) {
        let k = p.fold
        var c = context
        c.opacity *= p.spin * (1 - k * k)
        c.translateBy(x: center + 48 - 19 * k, y: ledge - 32 - 22 * k)
        let size = (0.6 + 0.4 * p.spin) * (1 - k) + 0.6 * k
        c.scaleBy(x: size, y: size)
        for i in 0..<8 {
            let spoke = Double(i), turning = p.turn * 360 + spoke * 45
            let angle = (turning + (-90 + (spoke - 3.5) * 4 - turning) * k) * .pi / 180
            var line = Path()
            line.move(to: CGPoint(x: cos(angle) * 7, y: sin(angle) * 7))
            line.addLine(to: CGPoint(x: cos(angle) * 14, y: sin(angle) * 14))
            c.stroke(line, with: .color(palette.inkSoft.opacity(0.25 + 0.75 * spoke / 7)), style: StrokeStyle(lineWidth: 3.5, lineCap: .round))
        }
    }

    /// A resting paw, its toes over the ledge.
    private func paw(x: CGFloat, in c: GraphicsContext) {
        blocks([(x, 22, 7, 4), (x + 1, 26, 5, 1)], BrandColor.nekkoLine, c)
        blocks([(x + 1, 22, 5, 4)], BrandColor.nekkoFace, c)
        blocks([(x + 2.5, 24.5, 0.5, 1.5), (x + 4, 24.5, 0.5, 1.5)], BrandColor.nekkoLine.opacity(0.6), c)
    }

    /// An arm up from behind the ledge, its paw hooked over the page's edge at `y`.
    private func arm(x: CGFloat, y: CGFloat, in c: GraphicsContext) {
        let foot = max(0, 34 - (y + 4))
        blocks([(x + 1, y + 4, 5, foot), (x + 1, y, 5, 6), (x, y + 1, 7, 4)], BrandColor.nekkoLine, c)
        blocks([(x + 2, y + 6, 3, max(0, foot - 2)), (x + 1, y + 1, 5, 4)], BrandColor.nekkoFace, c)
        blocks([(x + 2.5, y + 1, 0.5, 1.5), (x + 4, y + 1, 0.5, 1.5)], BrandColor.nekkoLine.opacity(0.6), c)
    }

    private func blocks(_ rects: [(CGFloat, CGFloat, CGFloat, CGFloat)], _ color: Color, _ c: GraphicsContext) {
        for (x, y, w, h) in rects { c.fill(Path(CGRect(x: x, y: y, width: w, height: h)), with: .color(color)) }
    }
}
