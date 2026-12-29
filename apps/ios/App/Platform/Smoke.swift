import MetalKit
import SwiftUI
import UIKit

/// The chat glow's smoke (phone-chat-northern-lights-glow-design-v3.html, A): curls and wisps that rise from the
/// screen's edge and fold into each other. It never loops, and every turn starts somewhere new.
///
/// The graphics chip draws it as a small picture, one pixel for every `coarse` points, and stretches it: smoke is soft,
/// so nothing is lost, and a full-size drawing would take 81 times the pixels on a 3x screen.
enum Smoke {
    static let coarse: CGFloat = 3
    /// The picture's height goes in steps of this many pixels, so a glow that follows a moving message box
    /// stretches the picture it has instead of needing new ones on every frame.
    static let step: CGFloat = 64
    /// Pictures a second while it moves.
    static let rate: Float = 30
    /// The picture's size in pixels for a glow of `size` points.
    static func picture(for size: CGSize) -> CGSize {
        CGSize(width: max(1, (size.width / coarse).rounded(.up)), height: max(1, (size.height / coarse / step).rounded(.up)) * step)
    }

    /// How long the smoke takes to slow to a stop, in seconds.
    static let slowing = 3.0

    /// How far the smoke has moved `x` seconds after it began to slow: it eases to a stop, half of `slowing` on.
    static func coasted(_ x: Double) -> Double {
        let x = min(max(0, x), slowing)
        return x - x * x / (2 * slowing)
    }

    /// One moment of the smoke. Laid out as the shader's `Look`.
    struct Look: Equatable {
        /// The turn's tone, and the one that shows in places.
        var lead = SIMD4<Float>(), second = SIMD4<Float>()
        /// The glow's size in points.
        var size = SIMD2<Float>()
        /// Where this turn's smoke starts.
        var start = SIMD2<Float>()
        var time: Float = 0
        /// 1 at the top of the screen, 0 at the foot.
        var top: Float = 0
        /// The strength where there may be text, as a share of the full strength.
        var quiet: Float = 1
        /// How far from the edge the full strength ends, in points. The quiet one begins 80 further on.
        var open: Float = 0

        mutating func seed(_ seed: Int) { start = SIMD2(Float(seed % 31) * 17, Float(seed / 31 % 31) * 17) }
    }

    /// Compiled when the app first shows a chat, off the main thread, so building the app needs no Metal toolchain.
    static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct Look { float4 lead, second; float2 size, start; float time, top, quiet, open; };
    struct Spot { float4 at [[position]]; float2 uv; };
    vertex Spot cover(uint i [[vertex_id]]) {
        float2 p = float2(float((i << 1) & 2), float(i & 2));
        return { float4(p * 2 - 1, 0, 1), p };
    }
    static float hash(int2 p) {
        uint h = uint(p.x) * 374761393u + uint(p.y) * 668265263u;
        h = (h ^ (h >> 13)) * 1274126177u;
        return float(h ^ (h >> 16)) / 4294967296.0;
    }
    static float noise(float2 p) {
        int2 i = int2(floor(p)); float2 f = fract(p); f = f * f * (3 - 2 * f);
        return mix(mix(hash(i), hash(i + int2(1, 0)), f.x), mix(hash(i + int2(0, 1)), hash(i + int2(1, 1)), f.x), f.y);
    }
    static float cloud(float2 p, int octaves) {
        const float2x2 turn = float2x2(float2(0.8, -0.6), float2(0.6, 0.8));
        float sum = 0, share = 0.5618;
        for (int i = 0; i < octaves; i++) { sum += share * noise(p); p = turn * p * 2.03 + 17; share *= 0.43; }
        return sum;
    }
    fragment float4 smoke(Spot in [[stage_in]], constant Look &look [[buffer(0)]]) {
        // In from the edge, in screen widths of a phone, so curls keep their shape whatever the glow's height is.
        float deep = (look.top > 0.5 ? 1 - in.uv.y : in.uv.y) * look.size.y;
        float t = look.time;
        float2 p = float2(in.uv.x * look.size.x, deep) / 400;
        // It leans as it rises: upright smoke reads as a stripe.
        p = float2(p.x * 2.3 + p.y * 1.1, p.y * 2.7 - p.x * 0.7) - float2(t * 0.025, t * 0.085) + look.start;
        // Noise that bends noise, twice: that is what makes it curl.
        float2 q = float2(cloud(p + float2(0, t * 0.03), 3), cloud(p + float2(5.2, 1.3) - t * 0.025, 3));
        float2 r = float2(cloud(p + 1.7 * q + float2(1.7, 9.2) + t * 0.035, 3), cloud(p + 1.7 * q + float2(8.3, 2.8) - t * 0.03, 3));
        float v = cloud(p + 1.9 * r, 4);
        float a = smoothstep(0.27, 0.72, v) * (0.5 + 1.1 * smoothstep(0.32, 0.66, r.x)) + 0.1;
        a *= 1 - smoothstep(0.5, 1.0, deep / look.size.y + 0.35 * (q.x - 0.5));
        a = (1 - exp(-1.5 * a)) * mix(1.0, look.quiet, smoothstep(look.open, look.open + 80, deep));
        // The foot keeps more of its own tone: plum and blue together turn grey.
        float m = smoothstep(0.35, 0.7, q.y) * (look.top > 0.5 ? 0.75 : 0.32);
        return float4(mix(look.lead.rgb, look.second.rgb, m) * a, a);
    }
    """
}

/// The shader and the queue every glow shares.
@MainActor @Observable final class SmokeInk {
    static let shared = SmokeInk()
    @ObservationIgnored let device = MTLCreateSystemDefaultDevice()
    @ObservationIgnored private(set) lazy var queue = device?.makeCommandQueue()
    /// Nil until the shader has compiled, and for good where it cannot: the glow then stays plain.
    private(set) var pipeline: MTLRenderPipelineState?
    @ObservationIgnored private var making: Task<Void, Never>?

    func prepare() async {
        guard pipeline == nil, let device else { return }
        if making == nil { making = Task { pipeline = await Self.make(device) } }
        await making?.value
    }

    private nonisolated static func make(_ device: MTLDevice) async -> MTLRenderPipelineState? {
        guard let library = try? await device.makeLibrary(source: Smoke.shader, options: nil) else { return nil }
        let plan = MTLRenderPipelineDescriptor()
        plan.vertexFunction = library.makeFunction(name: "cover")
        plan.fragmentFunction = library.makeFunction(name: "smoke")
        plan.colorAttachments[0].pixelFormat = .bgra8Unorm
        return try? await device.makeRenderPipelineState(descriptor: plan)
    }

    /// Draws one moment into `texture`. The caller presents and commits.
    func draw(_ look: Smoke.Look, into texture: MTLTexture) -> MTLCommandBuffer? {
        guard let pipeline, let buffer = queue?.makeCommandBuffer() else { return nil }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        var look = look
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentBytes(&look, length: MemoryLayout<Smoke.Look>.stride, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        return buffer
    }
}

/// Where one end's smoke is. Kept out of SwiftUI's state so a frame never asks for another.
@MainActor final class SmokeClock {
    private(set) var seed = Int.random(in: 1...960)
    private var before = 0.0
    private var began: Date?
    private var stopped: Date?

    /// Goes on from where `other` is, so a chat that has just loaded, or was started from New chat, shows no jump.
    init(after other: SmokeClock? = nil) {
        guard let other else { return }
        (seed, before, began, stopped) = (other.seed, other.before, other.began, other.stopped)
    }

    func restart() {
        seed = Int.random(in: 1...960)
        before = 0
        if began != nil { began = .now }
        stopped = nil
    }

    func set(moving: Bool, at now: Date = .now) {
        if moving, began == nil {
            if let stopped { before += Smoke.coasted(now.timeIntervalSince(stopped)) }
            (began, stopped) = (now, nil)
        } else if !moving, let start = began {
            before += max(0, now.timeIntervalSince(start))
            (began, stopped) = (nil, now)
        }
    }

    func elapsed(at now: Date) -> Double {
        if let began { return before + max(0, now.timeIntervalSince(began)) }
        if let stopped { return before + Smoke.coasted(now.timeIntervalSince(stopped)) }
        return before
    }

    /// Still at `now`: no more frames are needed.
    func rests(at now: Date) -> Bool {
        began == nil && stopped.map { now.timeIntervalSince($0) >= Smoke.slowing } ?? true
    }
}

/// Draws the smoke for one end of the chat: new smoke each time `on` turns true. It moves while `moving`, then slows to a
/// stop and stays where it is, asking for no more frames. SwiftUI is not involved in a frame.
struct MovingSmoke: UIViewRepresentable {
    let on: Bool
    let moving: Bool
    /// Reduce Motion: the same still smoke every time.
    let still: Bool
    let top: Bool
    let lead: Color
    let second: Color
    let quiet: Double
    let open: CGFloat
    let clock: SmokeClock

    func makeUIView(context: Context) -> SmokeView { SmokeView(clock: clock) }

    func updateUIView(_ view: SmokeView, context: Context) {
        var look = Smoke.Look()
        look.lead = Self.ink(lead, context.environment)
        look.second = Self.ink(second, context.environment)
        look.top = top ? 1 : 0
        look.quiet = Float(quiet)
        look.open = Float(open)
        view.show(look, on: on, moving: moving, still: still, clock: clock)
    }

    static func dismantleUIView(_ view: SmokeView, coordinator: ()) { view.stop() }

    private static func ink(_ color: Color, _ environment: EnvironmentValues) -> SIMD4<Float> {
        let c = color.resolve(in: environment)
        return SIMD4(c.red, c.green, c.blue, 1)
    }
}

final class SmokeView: UIView {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    private var metal: CAMetalLayer { layer as! CAMetalLayer }
    private var clock: SmokeClock
    private var look = Smoke.Look()
    private var on: Bool?
    private var still = false
    private var link: CADisplayLink?
    private var drawn: Smoke.Look?
    /// The glow changed since the last picture.
    private var stale = false

    init(clock: SmokeClock) {
        self.clock = clock
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isOpaque = false
        metal.device = SmokeInk.shared.device
        metal.pixelFormat = .bgra8Unorm
        metal.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        metal.isOpaque = false
        metal.contentsGravity = .resize
        metal.magnificationFilter = .linear
        NotificationCenter.default.addObserver(self, selector: #selector(woke), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func show(_ look: Smoke.Look, on: Bool, moving: Bool, still: Bool, clock: SmokeClock) {
        self.clock = clock
        // The first one is already new: another as the chat opens would show as a jump.
        if on, self.on == false { clock.restart() }
        (self.look, self.on, self.still) = (look, on, still)
        clock.set(moving: moving && !still)
        refresh()
    }

    /// The first picture at once, so nothing opens blank. Later ones wait for the display link: a drag changes the
    /// glow several times a frame, and each picture past the third makes the main thread wait for the screen.
    private func refresh() {
        stale = true
        if drawn == nil { draw() }
        run()
    }

    func stop() { link?.invalidate(); link = nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        refresh()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let picture = Smoke.picture(for: bounds.size)
        if metal.drawableSize != picture { metal.drawableSize = picture }
        refresh()
    }

    @objc private func woke() { drawn = nil; refresh() }

    private var rests: Bool { still || clock.rests(at: .now) }

    /// Frames only while the smoke moves, or changed, where someone can see it.
    private func run() {
        guard window != nil, on == true, stale || !rests else { stop(); return }
        guard link == nil else { return }
        let link = CADisplayLink(target: SmokeTarget(self), selector: #selector(SmokeTarget.fire))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: Smoke.rate, preferred: Smoke.rate)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    fileprivate func tick() {
        draw()
        if rests { stop() }
    }

    private func draw() {
        stale = false
        guard window != nil, on == true, bounds.width > 1, bounds.height > 1, UIApplication.shared.applicationState != .background else { return }
        var now = look
        now.seed(still ? 1 : clock.seed)
        now.time = Float(still ? 8 : clock.elapsed(at: .now))
        now.size = SIMD2(Float(bounds.width), Float(bounds.height))
        guard now != drawn, SmokeInk.shared.pipeline != nil, let drawable = metal.nextDrawable(),
              let buffer = SmokeInk.shared.draw(now, into: drawable.texture) else { return }
        buffer.present(drawable)
        buffer.commit()
        drawn = now
    }
}

/// A display link keeps its target: this one lets the view go.
@MainActor private final class SmokeTarget: NSObject {
    private weak var view: SmokeView?
    init(_ view: SmokeView) { self.view = view }
    @objc func fire(_ link: CADisplayLink) {
        if let view { view.tick() } else { link.invalidate() }
    }
}
