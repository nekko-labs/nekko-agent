import SwiftUI
import UIKit

/// The chat glow's movement (phone-chat-northern-lights-glow-design-v2.html, B2): a curtain of light that melts
/// from one of five scenes into the next, in a new order every turn, and never loops.
/// The same maths as Android's `Curtain.kt`; both are tested against the design's own values.
enum Curtain {
    /// The light is worked out on this coarse grid and stretched over the glow, so a frame costs about 900 points.
    static let columns = 53, rows = 17
    /// How long a scene lasts, and how much of that it spends melting into the next, in seconds.
    static let long = 16.0, melt = 6.0
    /// How long the curtain takes to slow to a stop.
    static let slowing = 3.0

    enum Scene: Int, CaseIterable { case drift, rays, sweep, ripple, arc }

    /// How much of each part a moment has. Scenes differ only in these, so one melts into the next.
    struct Mix: Equatable {
        var fold, ray, sweep, warp, arc, tall: Double
        /// Where the sweep's bright fold is, across the width.
        var at = 0.0

        static func of(_ scene: Scene) -> Mix {
            switch scene {
            case .drift: Mix(fold: 0.85, ray: 0.12, sweep: 0, warp: 0.05, arc: 0, tall: 0)
            case .rays: Mix(fold: 0.45, ray: 0.62, sweep: 0, warp: 0.03, arc: 0, tall: 0.18)
            case .sweep: Mix(fold: 0.3, ray: 0.15, sweep: 1, warp: 0.06, arc: 0, tall: 0.08)
            case .ripple: Mix(fold: 0.75, ray: 0.25, sweep: 0, warp: 0.17, arc: 0, tall: 0.05)
            case .arc: Mix(fold: 0.2, ray: 0.1, sweep: 0, warp: 0.03, arc: 1, tall: -0.08)
            }
        }
    }

    // MARK: Scenes

    /// The scene in place `i`. Every five places hold all five scenes once, and no scene follows itself.
    static func scene(_ i: Int, seed: Int) -> Scene {
        let n = i / 5
        var five = shuffled(n, seed: seed)
        if n > 0, shuffled(n - 1, seed: seed)[4] == five[0] { five.swapAt(0, 1) }
        return five[i % 5]
    }

    private static func shuffled(_ n: Int, seed: Int) -> [Scene] {
        var five = Scene.allCases
        for i in stride(from: 4, to: 0, by: -1) { five.swapAt(i, Int(hash(n * 31 + i, seed * 17 + 5) * Double(i + 1))) }
        return five
    }

    static func mix(after t: Double, seed: Int) -> Mix {
        let i = Int(t / long), x = t - Double(i) * long, m = ease((x - (long - melt)) / melt)
        let now = scene(i, seed: seed), next = scene(i + 1, seed: seed)
        let a = Mix.of(now), b = Mix.of(next)
        var q = Mix(fold: lerp(a.fold, b.fold, m), ray: lerp(a.ray, b.ray, m), sweep: lerp(a.sweep, b.sweep, m),
                    warp: lerp(a.warp, b.warp, m), arc: lerp(a.arc, b.arc, m), tall: lerp(a.tall, b.tall, m))
        // The bright fold waits off screen until its scene has come, then crosses once, from a side of its own.
        let waiting = next == .sweep
        let y = -0.25 + 1.5 * (waiting ? 0 : x / long)
        q.at = hash(waiting ? i + 1 : i, seed + 9) < 0.5 ? y : 1 - y
        return q
    }

    // MARK: Light

    /// At `u` across the width and `d` in from the screen's edge (both 0 to 1): the share of the most colour the glow
    /// may have, and how much of it is the second tone.
    static func light(u: Double, d: Double, after t: Double, seed: Int, mix q: Mix) -> (share: Double, second: Double) {
        let z = Double(seed) * 13.7
        let w = u + q.warp * (noise(d * 2.2 + z, t * 0.13) - 0.5) * 2 + q.warp * 0.6 * (noise(d * 4.5 + u * 1.5, t * 0.17 + z) - 0.5)
        let folds = wide(w * 2.3 + t * 0.035 + z, t * 0.075) * 0.65 + wide(w * 4.2 - t * 0.05 + z + 40, t * 0.1) * 0.35
        var f = lerp(0.55, folds, min(1, q.fold + 0.15))
        if q.arc > 0 {
            let off = u - 0.5 - 0.3 * (noise(t * 0.05, z) - 0.5)
            f = lerp(f, 1 - 3.4 * off * off, q.arc * 0.8)
        }
        let from = (w - q.at) / 0.2
        let bump = q.sweep > 0 ? exp(-from * from) : 0
        f = clamp(f * (1 - 0.65 * q.sweep) + bump * q.sweep * 0.9)
        let reach = 0.52 + 0.55 * f + q.tall
        var share = (1 - ease((d / reach - 0.3) / 0.7)) * (0.36 + 0.64 * f)
        let beam = wide(w * 11 + t * 0.06 + z + 80, t * 0.2) * 0.6 + wide(w * 5.5 - t * 0.04 + z + 120, t * 0.14) * 0.4
        share *= 1 - q.ray + q.ray * (0.15 + 0.95 * beam)
        let hue = wide(w * 1.7 - t * 0.03 + z + 200, t * 0.06 + d * 0.5)
        return (min(1, share * (1.22 + 0.35 * q.ray)), 0.5 * ease(hue * 0.8 + d * 0.4))
    }

    /// How far the curtain has moved `x` seconds after it began to slow: it eases to a stop, half of `slowing` on.
    static func coasted(_ x: Double) -> Double {
        let x = min(max(0, x), slowing)
        return x - x * x / (2 * slowing)
    }

    // MARK: Parts

    private static func lerp(_ a: Double, _ b: Double, _ m: Double) -> Double { a + (b - a) * m }
    private static func clamp(_ x: Double) -> Double { min(1, max(0, x)) }
    private static func ease(_ x: Double) -> Double { let x = clamp(x); return x * x * (3 - 2 * x) }

    static func hash(_ x: Int, _ y: Int) -> Double {
        var h = Int32(truncatingIfNeeded: x) &* 374_761_393 &+ Int32(truncatingIfNeeded: y) &* 668_265_263
        h = (h ^ Int32(bitPattern: UInt32(bitPattern: h) >> 13)) &* 1_274_126_177
        let u = UInt32(bitPattern: h)
        return Double(u ^ (u >> 16)) / 4_294_967_296
    }

    /// Smooth noise: it wanders between 0 and 1 and never loops.
    private static func noise(_ x: Double, _ y: Double) -> Double {
        let fx = x.rounded(.down), fy = y.rounded(.down), i = Int(fx), j = Int(fy)
        let u = ease(x - fx), v = ease(y - fy)
        return lerp(lerp(hash(i, j), hash(i + 1, j), u), lerp(hash(i, j + 1), hash(i + 1, j + 1), u), v)
    }

    private static func wide(_ x: Double, _ y: Double) -> Double { ease((noise(x, y) - 0.18) / 0.64) }
}

/// One moment of the curtain, ready to draw.
struct CurtainFrame {
    let image: CGImage?
    /// How bright it is at each side and in the middle, for the colour beside and behind the message box.
    let left, middle, right: Double

    /// `lead` is the turn's tone and `second` the one that shows in places.
    init(after t: Double, seed: Int, top: Bool, lead: Color.Resolved, second: Color.Resolved) {
        let w = Curtain.columns, h = Curtain.rows, mix = Curtain.mix(after: t, seed: seed)
        var bytes = [UInt8](repeating: 0, count: w * h * 4), sides = [0.0, 0.0, 0.0]
        for y in 0..<h {
            let d = Double(y) / Double(h - 1), row = (top ? y : h - 1 - y) * w
            for x in 0..<w {
                let l = Curtain.light(u: Double(x) / Double(w - 1), d: d, after: t, seed: seed, mix: mix)
                // The foot keeps more of its own tone: plum and blue together turn grey.
                let m = Float(top ? l.second : l.second * 0.55), a = Float(l.share), i = (row + x) * 4
                bytes[i] = Self.byte((lead.red + (second.red - lead.red) * m) * a)
                bytes[i + 1] = Self.byte((lead.green + (second.green - lead.green) * m) * a)
                bytes[i + 2] = Self.byte((lead.blue + (second.blue - lead.blue) * m) * a)
                bytes[i + 3] = Self.byte(a)
                if y < 5 {
                    if x == 0 { sides[0] += l.share / 5 } else if x == w / 2 { sides[1] += l.share / 5 } else if x == w - 1 { sides[2] += l.share / 5 }
                }
            }
        }
        (left, middle, right) = (sides[0], sides[1], sides[2])
        image = CGDataProvider(data: Data(bytes) as CFData).flatMap {
            CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
                    space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                    provider: $0, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        }
    }

    private static func byte(_ v: Float) -> UInt8 { UInt8(min(255, max(0, (v * 255).rounded()))) }
}

/// Draws the curtain for one end of the chat: a new one each time `on` turns true. It moves while `moving`, then slows
/// to a stop and stays where it is, asking for no more frames.
struct MovingCurtain<Layer: View>: View {
    let on: Bool
    let moving: Bool
    /// Reduce Motion: the same still curtain every time.
    let still: Bool
    let top: Bool
    let lead: Color
    let second: Color
    let clock: CurtainClock
    @ViewBuilder let layer: (CurtainFrame) -> Layer
    @State private var paused = true
    @Environment(\.self) private var environment

    var body: some View {
        let lead = lead.resolve(in: environment), second = second.resolve(in: environment)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: paused || still)) { context in
            layer(clock.frame(at: context.date, still: still, top: top, lead: lead, second: second))
        }
        // The first one is already new: another as the chat opens would show as a jump.
        .onChange(of: on) { _, on in if on { clock.restart() } }
        .onChange(of: moving, initial: true) { _, moving in clock.set(moving: moving) }
        .task(id: moving) {
            if moving { paused = false; return }
            // Let it coast to its stop, unless nobody can see it.
            if on { guard (try? await Task.sleep(for: .seconds(Curtain.slowing + 0.1))) != nil else { return } }
            paused = true
        }
    }
}

/// Where one end's curtain is. Kept out of SwiftUI's state so a frame never asks for another.
@MainActor final class CurtainClock {
    private var seed = Int.random(in: 1...9999)
    private var before = 0.0
    private var began: Date?
    private var stopped: Date?
    private var last: (t: Double, seed: Int, lead: Color.Resolved, second: Color.Resolved, frame: CurtainFrame)?

    /// Goes on from where `other` is, so a chat that has just loaded, or was started from New chat, shows no jump.
    init(after other: CurtainClock? = nil) {
        guard let other else { return }
        (seed, before, began, stopped) = (other.seed, other.before, other.began, other.stopped)
    }

    func restart() {
        seed = Int.random(in: 1...9999)
        before = 0
        if began != nil { began = .now }
        stopped = nil
    }

    func set(moving: Bool, at now: Date = .now) {
        if moving, began == nil {
            if let stopped { before += Curtain.coasted(now.timeIntervalSince(stopped)) }
            (began, stopped) = (now, nil)
        } else if !moving, let start = began {
            before += max(0, now.timeIntervalSince(start))
            (began, stopped) = (nil, now)
        }
    }

    func elapsed(at now: Date) -> Double {
        if let began { return before + max(0, now.timeIntervalSince(began)) }
        if let stopped { return before + Curtain.coasted(now.timeIntervalSince(stopped)) }
        return before
    }

    func frame(at now: Date, still: Bool, top: Bool, lead: Color.Resolved, second: Color.Resolved) -> CurtainFrame {
        let t = still ? 8 : elapsed(at: now), seed = still ? 1 : seed
        if let last, last.t == t, last.seed == seed, last.lead == lead, last.second == second { return last.frame }
        let frame = CurtainFrame(after: t, seed: seed, top: top, lead: lead, second: second)
        last = (t, seed, lead, second, frame)
        return frame
    }
}

/// The curtain's small picture stretched over its place by the graphics chip, without a redraw at full size.
struct CurtainPicture: UIViewRepresentable {
    let image: CGImage?

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.layer.contentsGravity = .resize
        view.layer.magnificationFilter = .linear
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        view.layer.contents = image
        CATransaction.commit()
    }
}
