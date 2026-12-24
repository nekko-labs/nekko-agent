import SwiftUI

// Library v2's welcome (design: nekko-designs/phone-library-tour-and-cards-design-v2.html, "The welcome"): Nekko
// puts your files away on a bookcase, Kitt turns up and picks one, it opens on a table, and they finish it
// together. The picture is a pure function of time, drawn from the design's own shapes, so Reduce Motion simply
// draws its last frame.

/// The first-visit welcome: the picture, "Welcome to your Library", Show me around and Skip.
struct LibraryWelcome: View {
    var start: () -> Void
    var skip: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            WelcomeArtView()
                .frame(maxWidth: 390)
                .aspectRatio(390 / 430, contentMode: .fit)
                .accessibilityHidden(true)
            Spacer(minLength: 0)
            VStack(spacing: 8) {
                Text("Welcome to your Library")
                    .font(.title.weight(.bold)).foregroundStyle(palette.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("Everything your agents make. Open it, share it, and work on it together.")
                    .font(.body).foregroundStyle(palette.inkSoft)
            }
            .multilineTextAlignment(.center)
            .padding(.bottom, 24)
            Button(action: start) {
                Text("Show me around").font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 50)
            }
            .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).tint(palette.accent).foregroundStyle(palette.onAccent)
            .accessibilityIdentifier("library.welcome.start")
            Button(action: skip) {
                Text("Skip").font(.body).foregroundStyle(palette.accent).frame(maxWidth: .infinity, minHeight: 48)
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
            .accessibilityIdentifier("library.welcome.skip")
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(palette.paper.ignoresSafeArea())
        // A name on a plain stack goes to everything in it, over their own.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("library.welcome")
    }
}

/// Plays the welcome once, then rests on its last frame. Reduce Motion starts it finished.
private struct WelcomeArtView: View {
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var began = Date()
    @State private var finished = false

    var body: some View {
        let colors = WelcomeArt.Colors(palette: palette, dark: scheme == .dark)
        TimelineView(.animation(paused: reduceMotion || finished)) { tick in
            let t = reduceMotion || finished ? WelcomeArt.total : min(tick.date.timeIntervalSince(began) * 1000, WelcomeArt.total)
            Canvas { ctx, size in
                ctx.scaleBy(x: size.width / 390, y: size.height / 430)
                WelcomeArt(colors: colors).draw(ctx, t: t)
            }
        }
        .task {
            began = Date()
            // It never loops: once played, the timeline stops.
            try? await Task.sleep(for: .milliseconds(Int(WelcomeArt.total) + 100))
            finished = true
        }
    }
}

/// The welcome's picture at a time `t` in milliseconds, on a 390 x 430 canvas. The numbers are the design's.
struct WelcomeArt {
    /// The room's colours, from the design's light and dark sets. Illustration only: the furniture, Kitt and the
    /// example's picture keep their own colours in either theme, as the mascot does.
    struct Colors {
        var glow, caseFill, caseHi, bay, ladder, ladderLo, table, tableHi, kittLine, leaf: Color

        init(palette: Palette, dark: Bool) {
            glow = palette.accent.opacity(dark ? 0.4 : 0.15)
            caseFill = Color(hex: dark ? 0x5A3254 : 0xB98FAE)
            caseHi = Color(hex: dark ? 0x77466F : 0xCBA6C1)
            bay = Color(hex: dark ? 0x241526 : 0xF1E2EC)
            ladder = Color(hex: dark ? 0xC39A5E : 0xC08F4A)
            ladderLo = Color(hex: dark ? 0x8D6A3C : 0x966A2D)
            table = Color(hex: dark ? 0x3A223A : 0xECD9E6)
            tableHi = Color(hex: dark ? 0x4B2C4B : 0xF4E6EF)
            kittLine = Color(hex: dark ? 0xF3E8EE : 0x2A201B)
            leaf = Color(hex: dark ? 0x4F9C77 : 0x3F8A66)
        }
    }

    let colors: Colors

    // MARK: Timing (ms)

    static let roll = 390.0, put = 230.0, rest = 70.0, from = 800.0
    static let beat = roll + put + rest
    static let shelved = from + beat * 3
    static let kittAt = shelved + 60, pick = shelved + 620, open = shelved + 980
    static let write = open + 620 + 180, drag = write + 760, tick = drag + 950, done = tick + 820
    static let total = done + 400

    // MARK: Layout

    struct Mini {
        let kind: String
        let seed: Int
        let x, y, w, h, rot: Double
    }

    static let bays: [Double] = [78, 162, 246]
    static let bayHeight = 70.0
    static let shelf: [[Mini]] = {
        let rows: [[(String, Int)]] = [[("design", 12), ("design", 7), ("page", 0), ("design", 33)],
                                       [("doc", 4), ("doc", 17), ("doc", 9), ("doc", 26), ("doc", 14)],
                                       [("image", 3), ("image", 21), ("image", 8), ("image", 11)]]
        let widths: [Double] = [52, 40, 50], tall: [Double] = [44, 54, 46], tilt: [Double] = [0, 3, 0, -3, 0]
        return rows.enumerated().map { r, row in
            row.enumerated().map { i, item in
                let w = widths[r], n = Double(row.count)
                return Mini(kind: item.0, seed: item.1, x: 66 + Double(i) * ((258 - w) / (n - 1)), y: bays[r] + bayHeight - tall[r] - 1.5,
                            w: w, h: tall[r], rot: tilt[(i + r) % 5])
            }
        }
    }()
    /// Where he puts files away, in order: the last one is the page Kitt picks.
    static let puts = [(1, 1), (2, 2), (0, 2)]
    static let loose: [Mini] = [Mini(kind: "design", seed: 12, x: 14, y: 132, w: 72, h: 54, rot: -11),
                                Mini(kind: "image", seed: 3, x: 300, y: 120, w: 70, h: 62, rot: 10),
                                Mini(kind: "data", seed: 4, x: 12, y: 262, w: 76, h: 56, rot: 8),
                                Mini(kind: "web", seed: 15, x: 304, y: 248, w: 76, h: 56, rot: -9),
                                Mini(kind: "image", seed: 21, x: 52, y: 360, w: 68, h: 56, rot: -7),
                                Mini(kind: "diagram", seed: 9, x: 262, y: 356, w: 76, h: 56, rot: 8)]
    static let page = CGRect(x: 98, y: 104, width: 194, height: 250)
    static let lines: [Double] = [126, 146, 92]

    // MARK: Drawing

    func draw(_ ctx: GraphicsContext, t: Double) {
        let s = Self.self
        let at = s.puts.map { r, i -> (mini: Mini, lx: Double, hy: Double) in
            let q = s.shelf[r][i]
            return (q, min(334, q.x + q.w + 34), s.bays[r] + 6)
        }
        let picked = s.shelf[0][2]
        let n = Int(((t - s.from) / s.beat).rounded(.down)), u = (t - s.from) - Double(n) * s.beat
        var lx: Double, hy: Double, look = CGPoint(x: -2, y: 0)
        var held: Mini?, heldAt = CGPoint.zero, heldRot = 0.0, heldOpacity = 0.0
        if t < s.from {
            let k = artOut((t - 300) / 550)
            lx = artMix(430, at[0].lx, k)
            hy = at[0].hy
        } else if n < s.puts.count {
            let a = n > 0 ? at[n - 1] : at[0], b = at[n], k = artBoth(u / s.roll)
            lx = artMix(a.lx, b.lx, k)
            hy = artMix(a.hy, b.hy, k)
            look = CGPoint(x: -2, y: u > s.roll ? 1 : 0)
            let g = artOut((u - s.roll) / s.put), q = b.mini, cx = lx - 34 - q.w + 8, cy = hy + 20
            held = q
            heldAt = CGPoint(x: artMix(cx, q.x, g), y: artMix(cy - 12, q.y, g))
            heldRot = artMix(-6, q.rot, g)
            heldOpacity = artOut(u / 200)
        } else {
            let k = artBoth((t - s.shelved) / 500)
            lx = artMix(at[2].lx, 318, k)
            hy = artMix(at[2].hy, 22, k)
        }
        let go = artBoth((t - s.open) / 620), room = 1 - go, fade = artOut(t / 320)

        // The glow, then the table it all ends on.
        var c = ctx
        c.opacity = fade
        c.fill(Path(ellipseIn: CGRect(x: 1, y: -1, width: 388, height: 412)),
               with: .radialGradient(Gradient(colors: [colors.glow, colors.glow.opacity(0)]), center: CGPoint(x: 195, y: 205),
                                     startRadius: 0, endRadius: 200))
        if go > 0 {
            var c = ctx
            c.opacity = go
            c.translateBy(x: 195, y: 228)
            c.scaleBy(x: artMix(0.86, 1, go), y: artMix(0.86, 1, go))
            c.translateBy(x: -195, y: -228)
            c.fill(Path(ellipseIn: CGRect(x: 11, y: 48, width: 368, height: 368)), with: .color(colors.table))
            c.fill(Path(ellipseIn: CGRect(x: 19, y: 52, width: 352, height: 352)), with: .color(colors.tableHi))
        }
        if go > 0.3 {
            for (i, q) in s.loose.enumerated() {
                let k = artOut((t - s.open - 240 - Double(i) * 45) / 380)
                var c = ctx
                c.opacity = k
                c.translateBy(x: (q.x + q.w / 2 - 195) * -0.3 * (1 - k), y: (q.y + q.h / 2 - 228) * -0.3 * (1 - k))
                mini(c, q, at: CGPoint(x: q.x, y: q.y), rot: q.rot)
            }
        }

        if room > 0 {
            var r = ctx
            r.opacity = min(max(room * 1.4, 0), 1)
            r.translateBy(x: 195, y: 205)
            r.scaleBy(x: artMix(0.9, 1, room), y: artMix(0.9, 1, room))
            r.translateBy(x: -195, y: -205)
            // Kitt comes up from behind the case, looks down, and takes the one he has just put away.
            let kp = artOut((t - s.kittAt) / 300)
            if kp > 0 && go < 0.02 {
                let blink = t > s.kittAt + 330 && t < s.kittAt + 430
                kitt(r, at: CGPoint(x: 206, y: artMix(66, 11, kp)), scale: 1.9, eyes: blink ? .blink : .look,
                     look: CGPoint(x: 0, y: t > s.kittAt + 420 ? 3 : 0))
            }
            var f = r
            f.opacity = r.opacity * fade
            bookcase(f)
            if kp > 0.6 && go < 0.02 { kittToes(r, at: CGPoint(x: 206, y: 11), scale: 1.9) }
            let shelvedAll = t >= s.shelved
            for (ri, row) in s.shelf.enumerated() {
                for (i, q) in row.enumerated() {
                    let p = s.puts.firstIndex { $0.0 == ri && $0.1 == i }
                    if let p, !(p < n || shelvedAll) { continue }
                    if ri == 0 && i == 2 && t >= s.pick { continue }
                    let k = p == nil ? artOut((t - 160 - Double(ri * 4 + i) * 45) / 280) : 1
                    var c = r
                    c.opacity = r.opacity * k
                    c.translateBy(x: 0, y: (1 - k) * -8)
                    mini(c, q, at: CGPoint(x: q.x, y: q.y), rot: q.rot)
                }
            }
            var l = r
            l.opacity = r.opacity * fade
            l.fill(rect(44, 66, 302, 3, 1.5), with: .color(colors.ladderLo))
            var lad = r
            lad.opacity = r.opacity * artOut((t - 250) / 250)
            ladder(lad, lx: lx)
            let hx = lx - 25, sway = (sin(t / 420) * 1.5).rounded()
            nekkoBody(lad, at: CGPoint(x: hx, y: hy), sway: sway)
            if let held {
                var h = r
                h.opacity = r.opacity * heldOpacity
                mini(h, held, at: heldAt, rot: heldRot)
            }
            if go < 0.02 {
                var a = lad
                a.translateBy(x: hx, y: hy)
                a.scaleBy(x: 1.55, y: 1.55)
                let reach = n >= 0 && n < s.puts.count ? 1 - artOut((u - s.roll - s.put) / s.rest) : 0
                if reach > 0 {
                    a.fill(rect(-6 * reach + 4, 28, 8, 5), with: .color(BrandColor.nekkoLine))
                    a.fill(rect(-6 * reach + 4, 29, 9, 3), with: .color(BrandColor.nekkoFace))
                    a.fill(rect(-9 * reach + 3, 26, 7, 8), with: .color(BrandColor.nekkoLine))
                    a.fill(rect(-9 * reach + 4, 27, 5, 6), with: .color(BrandColor.nekkoFace))
                }
                let blink = t.truncatingRemainder(dividingBy: 1700) < 110
                Self.nekko(a, eyes: blink ? .blink : .look, look: look)
            }
        }

        guard t >= s.pick else { return }
        func seg(_ a: Double, _ b: Double) -> Double { min(max((t - a) / (b - a), 0), 1) }
        let lift = artOut((t - s.pick) / 300), wk = seg(s.write, s.write + 1300), dk = seg(s.drag, s.drag + 800)
        let ticked = seg(s.tick, s.tick + 260), fin = t > s.done
        let px = artMix(170, 0, artBoth(dk * 1.2))
        if go > 0 {
            let look1 = t < s.write + 1300 ? CGPoint(x: 2, y: 2) : CGPoint(x: 0, y: 3)
            let look2 = t < s.write + 900 ? CGPoint(x: -2, y: 2) : t < s.tick ? CGPoint(x: -1, y: 3) : CGPoint(x: -2, y: 3)
            let kEyes: Eyes = fin ? .smile : t.truncatingRemainder(dividingBy: 2100) < 110 ? .blink : .look
            let nEyes: Eyes = fin ? .smile : t.truncatingRemainder(dividingBy: 1700) < 110 ? .blink : .look
            kitt(ctx, at: CGPoint(x: artMix(206, 106, go), y: artMix(11, 46, go)), scale: artMix(1.9, 2.4, go), eyes: kEyes, look: look1)
            var h = ctx
            h.translateBy(x: artMix(293, 206, go), y: artMix(22, 46, go))
            h.scaleBy(x: artMix(1.55, 2.4, go), y: artMix(1.55, 2.4, go))
            Self.nekko(h, eyes: nEyes, look: look2)
        }
        let p = s.page
        let box = CGRect(x: artMix(picked.x, p.minX, go), y: artMix(picked.y - lift * 14, p.minY, go),
                         width: artMix(picked.w, p.width, go), height: artMix(picked.h, p.height, go))
        let radius = artMix(3, 12, go)
        var sh = ctx
        sh.opacity = 0.12 + 0.14 * go
        sh.fill(Path(roundedRect: box.offsetBy(dx: 2, dy: 5), cornerRadius: radius), with: .color(.black))
        let edge = 1.5 * (1 - go)
        ctx.fill(Path(roundedRect: box.insetBy(dx: -edge, dy: -edge), cornerRadius: radius), with: .color(Color(hex: 0xFDFBF8)))
        var pg = ctx
        pg.clip(to: Path(roundedRect: box, cornerRadius: radius))
        pg.translateBy(x: box.minX, y: box.minY)
        let k = max(box.width / 194, box.height / 250)
        pg.translateBy(x: (box.width - 194 * k) / 2, y: 0)
        pg.scaleBy(x: k, y: k)
        let tickCount = (ticked >= 1 ? 1 : 0) + (t > s.tick + 620 ? 1 : 0)
        Self.pageArt(pg, title: min(max(wk * 2, 0), 1), lines: min(max(wk * 2 - 1, 0), 1), picture: dk >= 0.84 ? 1 : 0,
                     ticks: tickCount, background: false)
        if dk > 0 && dk < 0.84 {
            var d = ctx
            d.opacity = min(dk * 8, 1)
            d.translateBy(x: p.minX + 20 + px, y: p.minY + 20 + px * 0.5)
            d.rotate(by: .degrees(px * 0.04))
            KyotoPicture.draw(d, in: CGRect(x: 0, y: 0, width: 154, height: 78))
        }
        if go > 0.9 {
            var toes = ctx
            toes.opacity = min((go - 0.9) * 10, 1)
            kittToes(toes, at: CGPoint(x: 106, y: 46), scale: 2.4)
            var nt = toes
            nt.translateBy(x: 206, y: 46)
            nt.scaleBy(x: 2.4, y: 2.4)
            Self.toes(nt, x: 3)
            Self.toes(nt, x: 22)
        }
        let bye = 1 - min(max((t - s.total + 320) / 260, 0), 1)
        // Kitt writes, Nekko brings the picture, and each ticks a box.
        let row = min(2, Int(((wk * 2 - 1) * 3).rounded(.down)))
        let frac = ((wk * 2 - 1) * 3).truncatingRemainder(dividingBy: 1)
        let kx = p.minX + 22 + (wk < 0.5 ? wk * 2 * 122 : s.lines[max(row, 0)] * min(max(frac == 0 ? 1 : frac, 0), 1))
        let ky = p.minY + (wk < 0.5 ? 108 : 134 + Double(max(row, 0)) * 13)
        let ginger = Color(hex: 0xD9843A)
        if wk > 0 && t < s.tick - 350 {
            var cur = ctx
            cur.opacity = min(wk * 10, 1)
            cur.fill(rect(kx, ky, 2, wk < 0.5 ? 19 : 13), with: .color(ginger))
            cur.fill(rect(kx, ky - 17, 32, 17, 6), with: .color(ginger))
            cur.draw(Text(verbatim: "Kitt").font(.system(size: 12, weight: .semibold)).foregroundColor(Color(hex: 0x17171D)),
                     at: CGPoint(x: kx + 6, y: ky - 8.5), anchor: .leading)
        }
        if t >= s.tick - 350 {
            let e = artBoth((t - s.tick + 350) / 330)
            arrow(ctx, at: CGPoint(x: artMix(kx, p.minX + 27, e), y: artMix(ky, p.minY + 197, e)), color: ginger, name: "Kitt", opacity: bye)
        }
        if t > s.drag - 250 {
            let e = artBoth((t - s.tick - 120) / 420)
            arrow(ctx, at: CGPoint(x: artMix(p.minX + 132 + px, p.minX + 27, e), y: artMix(p.minY + 72 + px * 0.5, p.minY + 221, e)),
                  color: Color(hex: 0xD49CC8), name: "Nekko", opacity: min(bye, min(max((t - s.drag + 250) / 200, 0), 1)))
        }
    }

    // MARK: The room

    private func bookcase(_ c: GraphicsContext) {
        var shadow = c
        shadow.opacity = c.opacity * 0.22
        shadow.fill(Path(ellipseIn: CGRect(x: 19, y: 341, width: 352, height: 22)), with: .color(.black))
        c.fill(rect(44, 60, 302, 288, 12), with: .color(colors.caseFill))
        c.fill(rect(44, 60, 302, 10, 5), with: .color(colors.caseHi))
        c.fill(rect(56, 344, 22, 10, 2), with: .color(colors.caseFill))
        c.fill(rect(312, 344, 22, 10, 2), with: .color(colors.caseFill))
        for y in Self.bays { c.fill(rect(56, y, 278, Self.bayHeight, 5), with: .color(colors.bay)) }
        for y in Self.bays { c.fill(rect(56, y + Self.bayHeight - 1, 278, 6), with: .color(colors.caseHi)) }
        var pot = Path()
        pot.addLines([CGPoint(x: 72, y: 38), CGPoint(x: 100, y: 38), CGPoint(x: 96, y: 60), CGPoint(x: 76, y: 60)])
        pot.closeSubpath()
        c.fill(pot, with: .color(Color(hex: 0xD98F6C)))
        var leaves = Path()
        leaves.move(to: CGPoint(x: 86, y: 38))
        leaves.addCurve(to: CGPoint(x: 72, y: 4), control1: CGPoint(x: 70, y: 30), control2: CGPoint(x: 66, y: 14))
        leaves.addCurve(to: CGPoint(x: 86, y: 38), control1: CGPoint(x: 82, y: 10), control2: CGPoint(x: 87, y: 24))
        leaves.move(to: CGPoint(x: 86, y: 38))
        leaves.addCurve(to: CGPoint(x: 104, y: 6), control1: CGPoint(x: 84, y: 22), control2: CGPoint(x: 92, y: 8))
        leaves.addCurve(to: CGPoint(x: 86, y: 38), control1: CGPoint(x: 108, y: 20), control2: CGPoint(x: 98, y: 34))
        leaves.move(to: CGPoint(x: 86, y: 38))
        leaves.addCurve(to: CGPoint(x: 116, y: 29), control1: CGPoint(x: 94, y: 28), control2: CGPoint(x: 106, y: 24))
        leaves.addCurve(to: CGPoint(x: 86, y: 38), control1: CGPoint(x: 112, y: 38), control2: CGPoint(x: 98, y: 42))
        c.fill(leaves, with: .color(colors.leaf))
        c.fill(rect(130, 50, 58, 10, 2), with: .color(Color(hex: 0x6BB8D4)))
        c.fill(rect(134, 40, 50, 10, 2), with: .color(Color(hex: 0xE0A44A)))
        c.fill(rect(131, 31, 47, 9, 2), with: .color(Color(hex: 0xC65A86)))
    }

    private func ladder(_ c: GraphicsContext, lx: Double) {
        for i in 0..<9 { c.fill(rect(lx - 19, 84 + Double(i) * 29, 38, 5, 1), with: .color(colors.ladderLo)) }
        c.fill(rect(lx - 23, 58, 7, 292, 3), with: .color(colors.ladder))
        c.fill(rect(lx + 16, 58, 7, 292, 3), with: .color(colors.ladder))
        for o in [-19.5, 19.5] {
            var w = c
            w.translateBy(x: lx + o, y: 350)
            w.rotate(by: .degrees(lx * 6))
            w.fill(Path(ellipseIn: CGRect(x: -6, y: -6, width: 12, height: 12)), with: .color(Color(hex: 0x2B2433)))
            var cross = Path()
            cross.move(to: CGPoint(x: -4, y: 0)); cross.addLine(to: CGPoint(x: 4, y: 0))
            cross.move(to: CGPoint(x: 0, y: -4)); cross.addLine(to: CGPoint(x: 0, y: 4))
            w.stroke(cross, with: .color(colors.ladder), lineWidth: 1.6)
        }
    }

    /// Nekko's body and tail on the ladder, on his own pixel grid scaled 1.55.
    private func nekkoBody(_ c: GraphicsContext, at p: CGPoint, sway: Double) {
        var b = c
        b.translateBy(x: p.x, y: p.y)
        b.scaleBy(x: 1.55, y: 1.55)
        let ink = GraphicsContext.Shading.color(BrandColor.nekkoLine), fur = GraphicsContext.Shading.color(BrandColor.nekkoFace)
        for q in [(23.0, 38.0, 9.0, 5.0), (29, 31 + sway, 5, 12), (32, 26 + sway, 5, 8)] { b.fill(rect(q.0, q.1, q.2, q.3), with: ink) }
        for q in [(23.0, 39.0, 8.0, 3.0), (30, 32 + sway, 3, 10), (33, 27 + sway, 3, 6)] { b.fill(rect(q.0, q.1, q.2, q.3), with: fur) }
        b.fill(Self.pixelPath("M9 24H23V26H25V46H7V26H9Z"), with: ink)
        b.fill(Self.pixelPath("M10 24H22V27H24V45H8V27H10Z"), with: fur)
        b.fill(rect(7, 44, 8, 4), with: ink)
        b.fill(rect(17, 44, 8, 4), with: ink)
        b.fill(rect(8, 44, 6, 3), with: fur)
        b.fill(rect(18, 44, 6, 3), with: fur)
        b.fill(rect(12, 30, 8, 10), with: .color(Color(hex: 0x26242E)))
    }

    // MARK: Nekko and Kitt

    enum Eyes { case look, blink, smile }

    static let head = "M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z"

    static func eyes(_ e: Eyes, look: CGPoint) -> Path {
        var p = Path()
        switch e {
        case .look:
            p.addRect(CGRect(x: 11 + look.x, y: 15 + look.y, width: 2, height: 3))
            p.addRect(CGRect(x: 20 + look.x, y: 15 + look.y, width: 2, height: 3))
        case .blink:
            p.addRect(CGRect(x: 10, y: 17, width: 4, height: 1))
            p.addRect(CGRect(x: 19, y: 17, width: 4, height: 1))
        case .smile:
            for x in [9.0, 19.0] {
                p.addRect(CGRect(x: x, y: 15, width: 1, height: 2))
                p.addRect(CGRect(x: x + 1, y: 14, width: 2, height: 1))
                p.addRect(CGRect(x: x + 3, y: 15, width: 1, height: 2))
            }
        }
        return p
    }

    /// Nekko's face on his 32-unit grid, in his fixed colours (`PixelCat`).
    static func nekko(_ c: GraphicsContext, eyes e: Eyes, look: CGPoint = .zero) {
        let head = pixelPath(Self.head)
        c.fill(head, with: .color(BrandColor.nekkoFace))
        c.stroke(head, with: .color(BrandColor.nekkoLine), lineWidth: 2)
        c.fill(eyes(e, look: look), with: .color(BrandColor.nekkoEyes))
        c.fill(Path(CGRect(x: 15, y: 20, width: 2, height: 1)), with: .color(BrandColor.nekkoNose))
    }

    static func toes(_ c: GraphicsContext, x: Double, inner: Color = BrandColor.nekkoFace, line: Color = BrandColor.nekkoLine) {
        c.fill(pixelPath("M\(x) 22H\(x + 7)V26H\(x + 6)V27H\(x + 1)V26H\(x)Z"), with: .color(line))
        c.fill(Path(CGRect(x: x + 1, y: 22, width: 5, height: 4)), with: .color(inner))
    }

    /// Kitt, the ginger-and-black patched cat who plays the other person, on Nekko's head shape.
    func kitt(_ ctx: GraphicsContext, at p: CGPoint, scale: Double, eyes e: Eyes, look: CGPoint) {
        var c = ctx
        c.translateBy(x: p.x, y: p.y)
        c.scaleBy(x: scale, y: scale)
        Self.kittFace(c, eyes: e, look: look, line: colors.kittLine)
    }

    static func kittFace(_ c: GraphicsContext, eyes e: Eyes, look: CGPoint = .zero, line: Color) {
        let head = pixelPath(Self.head)
        c.fill(head, with: .color(Color(hex: 0xF6EEE3)))
        var patches = c
        patches.clip(to: head)
        patches.fill(pixelPath("M3 4H7V7H9V9H12V11H14V13H12V14H9V15H7V14H3Z M22 19H26V22H24V23H21V21H22Z"), with: .color(Color(hex: 0xD9843A)))
        patches.fill(pixelPath("M20 8H25V6H29V13H27V14H24V12H22V11H20Z M7 18H9V20H7Z"), with: .color(Color(hex: 0x1A1A20)))
        c.stroke(head, with: .color(line), lineWidth: 2)
        c.fill(eyes(e, look: look), with: .color(Color(hex: 0x1A1A20)))
        c.fill(Path(CGRect(x: 15, y: 20, width: 2, height: 1)), with: .color(Color(hex: 0xD27A8C)))
    }

    private func kittToes(_ ctx: GraphicsContext, at p: CGPoint, scale: Double) {
        var c = ctx
        c.translateBy(x: p.x, y: p.y)
        c.scaleBy(x: scale, y: scale)
        Self.toes(c, x: 3, inner: Color(hex: 0xD9843A), line: colors.kittLine)
        Self.toes(c, x: 22, inner: Color(hex: 0xF6EEE3), line: colors.kittLine)
    }

    // MARK: Files

    static let swatches: [(Int, Int, Int)] = [(0x5A2352, 0xF3DFE9, 0xE0A44A), (0x1F6680, 0xDCEBF0, 0xF58A3A), (0x226F49, 0xDFF0E6, 0xE7C14F),
                                              (0x87580C, 0xF7EAD2, 0x5A2352), (0x31307A, 0xE3E3F6, 0xEF6A5D), (0x24212B, 0xECECF1, 0xC084B5)]

    /// A small file: a white edge and a picture of its kind, tilted about its bottom middle.
    private func mini(_ ctx: GraphicsContext, _ q: Mini, at p: CGPoint, rot: Double) {
        var c = ctx
        c.translateBy(x: p.x + q.w / 2, y: p.y + q.h)
        c.rotate(by: .degrees(rot))
        c.translateBy(x: -q.w / 2, y: -q.h)
        c.fill(rect(-1.5, -1.5, q.w + 3, q.h + 3, 4), with: .color(.white))
        var pic = c
        pic.clip(to: Path(CGRect(x: 0, y: 0, width: q.w, height: q.h)))
        if q.kind == "page" {
            pic.scaleBy(x: q.w / 194, y: q.w / 194)
            Self.pageArt(pic, title: 0, lines: 0, picture: 0, ticks: 0, background: true)
            return
        }
        pic.scaleBy(x: q.w / 160, y: q.h / 120)
        Self.picture(pic, kind: q.kind, seed: q.seed)
    }

    /// A kind's picture on a 160 x 120 grid, standing in for a computer's thumbnail.
    static func picture(_ c: GraphicsContext, kind: String, seed: Int) {
        let sw = swatches[seed % swatches.count]
        let a = Color(hex: sw.0), soft = Color(hex: sw.1), b = Color(hex: sw.2)
        func box(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ fill: Color, _ r: Double = 0) {
            c.fill(Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r), with: .color(fill))
        }
        let grey = Color(hex: 0xCFC9D6)
        switch kind {
        case "doc":
            box(0, 0, 160, 120, Color(hex: 0xFAF8F4))
            box(22, 18, 70 + Double(seed % 4) * 10, 9, Color(hex: 0x2B2433), 2)
            var y = 38.0
            for i in 0..<9 {
                box(22, y, i % 4 == 3 ? 60 : 110, 4, i % 5 == 4 ? a : grey, 1)
                y += 9
            }
        case "web":
            box(0, 0, 160, 120, soft)
            box(12, 9, 18, 4, a, 2)
            box(12, 30, 76, 9, a, 2)
            box(12, 43, 56, 9, a, 2)
            box(12, 80, 34, 12, b, 6)
            box(98, 28, 50, 66, .white, 5)
            c.fill(Path(ellipseIn: CGRect(x: 109, y: 42, width: 28, height: 28)), with: .color(b))
        case "diagram":
            box(0, 0, 160, 120, Color(hex: 0xFBFAFC))
            var lines = Path()
            lines.move(to: CGPoint(x: 46, y: 60)); lines.addLine(to: CGPoint(x: 114, y: 60))
            lines.move(to: CGPoint(x: 80, y: 34)); lines.addLine(to: CGPoint(x: 80, y: 86))
            c.stroke(lines, with: .color(Color(hex: 0x8C8497)), lineWidth: 1.6)
            for (x, y, f) in [(12.0, 51.0, a), (62, 51, a), (114, 51, b), (62, 16, a), (62, 86, b)] { box(x, y, 36, 18, f, 4) }
        case "data":
            box(0, 0, 160, 120, .white)
            for i in 0..<8 {
                let h = 18 + Double((seed * 7 + i * 13) % 62)
                box(16 + Double(i) * 17, 102 - h, 11, h, i == 5 ? b : a, 2)
            }
        case "image":
            box(0, 0, 160, 120, seed % 2 == 0 ? Color(hex: 0xF4B98A) : Color(hex: 0x9FD0DC))
            c.fill(Path(ellipseIn: CGRect(x: 30 + Double(seed % 5) * 18, y: 24, width: 30, height: 30)), with: .color(Color(hex: 0xFFF1D6)))
            var hills = Path()
            hills.addLines([CGPoint(x: 0, y: 78), CGPoint(x: 40, y: 46), CGPoint(x: 70, y: 72), CGPoint(x: 106, y: 38), CGPoint(x: 160, y: 82),
                            CGPoint(x: 160, y: 120), CGPoint(x: 0, y: 120)])
            hills.closeSubpath()
            c.fill(hills, with: .color(Color(hex: 0xB0566A)))
            box(0, 96, 160, 24, Color(hex: 0x5A2352))
        default: // design
            box(0, 0, 160, 120, soft)
            box(30, 24, 100, 72, .white, 10)
            c.fill(Path(ellipseIn: CGRect(x: 68, y: 36, width: 24, height: 24)), with: .color(b))
            box(56, 67, 48, 5, Color(hex: 0x2B2433), 2)
            box(48, 79, 64, 9, a, 4)
        }
    }

    /// The example's page on a 194 x 250 grid: its title and lines as Kitt writes them, the picture Nekko brings,
    /// and the two boxes they tick.
    static func pageArt(_ c: GraphicsContext, title: Double, lines: Double, picture: Double, ticks: Int, background: Bool) {
        func box(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ fill: Color, _ r: Double = 0) {
            c.fill(Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r), with: .color(fill))
        }
        if background { box(0, 0, 194, 250, Color(hex: 0xFDFBF8)) }
        if picture < 1 {
            let slot = Path(roundedRect: CGRect(x: 20.7, y: 20.7, width: 152.6, height: 76.6), cornerRadius: 7)
            c.fill(slot, with: .color(Color(hex: 0xF4F0F6)))
            c.stroke(slot, with: .color(Color(hex: 0xCFC9D6)), style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
        }
        let n = Int((title * 13).rounded())
        if n > 0 {
            let words = String("Kyoto weekend".prefix(n))
            c.draw(Text(verbatim: words).font(.system(size: 18, weight: .bold)).foregroundColor(Color(hex: 0x2B2433)),
                   at: CGPoint(x: 20, y: 124), anchor: .bottomLeading)
        }
        for (i, w) in Self.lines.enumerated() {
            let k = min(max(lines * 3 - Double(i), 0), 1)
            if k > 0 { box(20, 138 + Double(i) * 13, w * k, 5, Color(hex: 0xBDB6C6), 2) }
        }
        for i in 0..<2 {
            let y = 188 + Double(i) * 24
            if ticks > i {
                box(20, y, 14, 14, Color(hex: 0x3A9A68), 4)
                var check = Path()
                check.move(to: CGPoint(x: 23.5, y: y + 7.5))
                check.addLine(to: CGPoint(x: 26.1, y: y + 10.2))
                check.addLine(to: CGPoint(x: 31.1, y: y + 4.7))
                c.stroke(check, with: .color(.white), lineWidth: 2)
            } else {
                c.stroke(Path(roundedRect: CGRect(x: 20.7, y: y + 0.7, width: 12.6, height: 12.6), cornerRadius: 3.5),
                         with: .color(Color(hex: 0x8C8497)), lineWidth: 1.4)
            }
            box(44, y + 4.5, i == 1 ? 78 : 104, 5, Color(hex: 0xBDB6C6), 2)
        }
        if picture > 0 {
            var p = c
            p.opacity = min(picture * 6, 1)
            KyotoPicture.draw(p, in: CGRect(x: 20, y: 20, width: 154, height: 78))
        }
    }

    /// A named pointer, as a cursor shows someone on the page.
    private func arrow(_ ctx: GraphicsContext, at p: CGPoint, color: Color, name: String, opacity: Double) {
        guard opacity > 0 else { return }
        var c = ctx
        c.opacity = opacity
        c.translateBy(x: p.x, y: p.y)
        var tip = Path()
        tip.addLines([CGPoint(x: 0, y: 0), CGPoint(x: 5.5, y: 17), CGPoint(x: 9.2, y: 10), CGPoint(x: 16.7, y: 7.4)])
        tip.closeSubpath()
        c.fill(tip, with: .color(color))
        c.stroke(tip, with: .color(.white), style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
        c.fill(rect(13, 14, Double(name.count) * 7.4 + 13, 20, 7), with: .color(color))
        c.draw(Text(verbatim: name).font(.system(size: 12.5, weight: .semibold)).foregroundColor(Color(hex: 0x17171D)),
               at: CGPoint(x: 19.5, y: 24), anchor: .leading)
    }

    // MARK: Helpers

    private func rect(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double = 0) -> Path {
        r > 0 ? Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r) : Path(CGRect(x: x, y: y, width: w, height: h))
    }

    /// A path from absolute `M`, `H`, `V` and `Z` commands, the pixel art's only ones.
    static func pixelPath(_ d: String) -> Path {
        var p = Path()
        var x = 0.0, y = 0.0, command: Character = "M", number = "", pending: [Double] = []
        func flush() {
            guard let v = Double(number) else { number = ""; return }
            number = ""
            switch command {
            case "M":
                pending.append(v)
                if pending.count == 2 { x = pending[0]; y = pending[1]; p.move(to: CGPoint(x: x, y: y)); pending = [] }
            case "H": x = v; p.addLine(to: CGPoint(x: x, y: y))
            case "V": y = v; p.addLine(to: CGPoint(x: x, y: y))
            default: break
            }
        }
        for ch in d {
            if "MHVZ".contains(ch) {
                flush()
                if ch == "Z" { p.closeSubpath() }
                command = ch
                pending = []
            } else if ch == " " || ch == "," {
                flush()
            } else {
                number.append(ch)
            }
        }
        flush()
        return p
    }
}

private func artMix(_ a: Double, _ b: Double, _ k: Double) -> Double { a + (b - a) * k }
private func artOut(_ x: Double) -> Double { 1 - pow(1 - min(max(x, 0), 1), 3) }
private func artBoth(_ x: Double) -> Double {
    let x = min(max(x, 0), 1)
    return x < 0.5 ? 4 * x * x * x : 1 - pow(-2 * x + 2, 3) / 2
}

/// The example's picture: a torii at sunset, for "Kyoto weekend". Drawn, not a file, so nothing real is opened.
struct KyotoPicture: View {
    var body: some View {
        Canvas { ctx, size in KyotoPicture.draw(ctx, in: CGRect(origin: .zero, size: size)) }
            .accessibilityHidden(true)
    }

    /// The design's 160 x 120 scene, its middle band (y 18 to 99) filling `rect` the way a picture fills a box.
    /// Only draws into what it is given, so `WelcomeArt`, which is not a view, calls it too.
    nonisolated static func draw(_ ctx: GraphicsContext, in rect: CGRect) {
        var c = ctx
        c.clip(to: Path(rect))
        let band = CGRect(x: 0, y: 18, width: 160, height: 81)
        let k = max(rect.width / band.width, rect.height / band.height)
        c.translateBy(x: rect.midX - band.midX * k, y: rect.midY - band.midY * k)
        c.scaleBy(x: k, y: k)
        c.fill(Path(CGRect(x: 0, y: 0, width: 160, height: 120)), with: .color(Color(hex: 0xF7C99B)))
        c.fill(Path(ellipseIn: CGRect(x: 92, y: 30, width: 40, height: 40)), with: .color(Color(hex: 0xFFF1D6)))
        var hills = Path()
        hills.addLines([CGPoint(x: 0, y: 84), CGPoint(x: 34, y: 60), CGPoint(x: 64, y: 80), CGPoint(x: 104, y: 52), CGPoint(x: 160, y: 88),
                        CGPoint(x: 160, y: 120), CGPoint(x: 0, y: 120)])
        hills.closeSubpath()
        c.fill(hills, with: .color(Color(hex: 0xC77A6D)))
        var ground = Path()
        ground.move(to: CGPoint(x: 0, y: 104))
        ground.addQuadCurve(to: CGPoint(x: 160, y: 100), control: CGPoint(x: 60, y: 82))
        ground.addLine(to: CGPoint(x: 160, y: 120))
        ground.addLine(to: CGPoint(x: 0, y: 120))
        ground.closeSubpath()
        c.fill(ground, with: .color(Color(hex: 0x5A2352)))
        var gate = Path()
        gate.move(to: CGPoint(x: 34, y: 34))
        gate.addQuadCurve(to: CGPoint(x: 110, y: 34), control: CGPoint(x: 72, y: 42))
        gate.addLine(to: CGPoint(x: 113, y: 43))
        gate.addQuadCurve(to: CGPoint(x: 31, y: 43), control: CGPoint(x: 72, y: 50))
        gate.closeSubpath()
        gate.addRect(CGRect(x: 42, y: 54, width: 60, height: 6))
        gate.addLines([CGPoint(x: 50, y: 43), CGPoint(x: 57, y: 43), CGPoint(x: 59, y: 109), CGPoint(x: 50, y: 109)])
        gate.closeSubpath()
        gate.addLines([CGPoint(x: 88, y: 43), CGPoint(x: 95, y: 43), CGPoint(x: 95, y: 109), CGPoint(x: 86, y: 109)])
        gate.closeSubpath()
        c.fill(gate, with: .color(Color(hex: 0xB3322A)))
        c.fill(Path(CGRect(x: 69, y: 43, width: 6, height: 11)), with: .color(Color(hex: 0x7C1F1A)))
    }
}
