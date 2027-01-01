import SwiftUI

/// Centered root mascot, outside iOS 26's shared toolbar glass.
struct RootMascot: ToolbarContent {
    var working = false
    /// The list's pull to refresh, which this mascot plays (`pawRefreshable(pull)`).
    var pull: PawPull?

    var body: some ToolbarContent {
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: .principal) { ChatMascot(working: working, pull: pull) }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .principal) { ChatMascot(working: working, pull: pull) }
        }
    }
}

/// Desktop's pixel cat, with a local greeting. Never sends a chat or changes settings.
/// Given a list's pull, it looks shocked at the refresh spinner, pulls it home and smiles. Given a
/// chat's `page`, it leaves to do that under the page, and smiles once it is back.
struct ChatMascot: View {
    var working = false
    private var pull: PawPull
    private let grabs: Bool
    private let page: PagePull?
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.seasonalDecoration) private var decoration
    @State private var greeting = false
    @State private var greetingID = 0

    init(working: Bool = false, pull: PawPull? = nil, page: PagePull? = nil) {
        self.working = working
        self.pull = pull ?? PawPull()
        self.page = page
        grabs = pull != nil
    }

    private var refreshing: Bool { pull.animating || page?.busy == true }
    private var away: Bool { page?.away == true }

    var body: some View {
        Button {
            greeting = true
            greetingID += 1
        } label: {
            TimelineView(.animation(minimumInterval: 0.2, paused: reduceMotion || scenePhase != .active)) { timeline in
                let frame = Int(timeline.date.timeIntervalSinceReferenceDate * 5) % 40
                PixelCat(happy: greeting || pull.smiling || page?.smiling == true, shocked: pull.shocked, blink: !working && frame == 14)
                    .overlay { MascotHat(decoration: decoration) }
                    .frame(width: 40, height: 40)
                    .offset(y: reduceMotion || scenePhase != .active || pull.animating ? 0 : working && frame % 4 < 2 ? -2 : 0)
            }
            // Down out of the title and back up into it; the hat may stand over the top.
            .offset(y: away && !reduceMotion ? 42 : 0)
            .opacity(away && reduceMotion ? 0 : 1)
            .mask { Rectangle().padding(.top, -20).padding(.horizontal, -10) }
            .animation(.easeOut(duration: 0.16), value: away)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Say hello to Nekko")
        .accessibilityValue(refreshing ? String(localized: "Refreshing") : greeting ? String(localized: "Hello!") : working ? String(localized: "Working") : String(localized: "Idle"))
        .accessibilityIdentifier("chats.mascot")
        // Keep Refresh on the button, before the decorative paw layer widens the view.
        // On the transcript it would be inherited by static captions as hit targets.
        .accessibilityActions {
            if let page { Button("Refresh") { page.refresh() } }
        }
        .task(id: greetingID) {
            guard greeting else { return }
            do {
                try await Task.sleep(for: .milliseconds(1200))
                greeting = false
            } catch { /* A newer tap or leaving the screen cancels the greeting. */ }
        }
        // After the accessibility modifiers, so the paw never widens the button's frame;
        // behind the cat, so the arm comes out from under its cheek.
        .background(alignment: .top) {
            if grabs { MascotPawLayer(pull: pull) }
        }
        .onAppear { if grabs { pull.mascot = true } }
        .onDisappear { if grabs { pull.mascot = false } }
    }
}

/// The desktop's greeting cat (GreetingNekko.tsx): a face peeking over the new chat's
/// composer, its paws on the box's top edge. Tapping laughs locally: ^ ^ eyes and pixel sparkles around his head. `face` draws it, laughing or not.
struct GreetingCat<Face: View>: View {
    @ViewBuilder var face: (Bool) -> Face
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var laughing = false
    @State private var laughID = 0

    private var motionDisabled: Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReduceMotion") { return true }
        #endif
        return reduceMotion
    }

    var body: some View {
        Button {
            laughing = true
            laughID += 1
        } label: {
            TimelineView(.animation(minimumInterval: 0.1, paused: !laughing || motionDisabled || scenePhase != .active)) { timeline in
                let moving = laughing && !motionDisabled && scenePhase == .active
                let beat = Int(timeline.date.timeIntervalSinceReferenceDate * 10)
                face(laughing)
                    .overlay {
                        // The desktop's twinkle: the two colours swap every 200 ms.
                        if laughing { NekkoSparkles().fill(moving && beat / 2 % 2 == 1 ? palette.inkSoft : palette.accent).allowsHitTesting(false) }
                    }
                    .offset(y: moving && beat % 2 == 0 ? -3 : 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Make Nekko laugh")
        .accessibilityValue(laughing ? String(localized: "Laughing") : String(localized: "Idle"))
        .accessibilityIdentifier("newChat.mascot")
        .task(id: laughID) {
            guard laughing else { return }
            do {
                try await Task.sleep(for: .milliseconds(1200))
                laughing = false
            } catch { /* A new tap restarts the laugh; leaving cancels it. */ }
        }
    }
}

/// The desktop's five sparkles (`PEEK_SPARKLES`, GreetingNekko.tsx) on his 32-wide grid. A shape, so they may
/// reach past his frame. The outer two sit closer than the desktop's, clear of the perch's edge and the greeting.
struct NekkoSparkles: Shape {
    nonisolated func path(in rect: CGRect) -> Path {
        let u = rect.width / 32
        var path = Path()
        for (x, y) in [(-2, 2), (31, 9), (1, 14), (29, -1), (17, -5)] as [(CGFloat, CGFloat)] {
            for (dx, dy) in [(0, -1), (-1, 0), (1, 0), (0, 1)] as [(CGFloat, CGFloat)] {
                path.addRect(CGRect(x: rect.minX + (x + dx) * u, y: rect.minY + (y + dy) * u, width: u, height: u))
            }
        }
        return path
    }

    /// The happy ^ of one eye, in grid units; `x` is its left edge.
    static func happyEye(_ x: CGFloat) -> Path {
        var eye = Path()
        for (dx, y) in [(0, 15), (0, 16), (1, 14), (2, 14), (3, 15), (3, 16)] as [(CGFloat, CGFloat)] {
            eye.addRect(CGRect(x: x + dx, y: y, width: 1, height: y == 14 ? 2 : 1))
        }
        return eye
    }
}

extension GreetingCat where Face == GreetingCatFace {
    init() { self.init { GreetingCatFace(happy: $0) } }
}

/// Shared over-the-edge head and paws. `eyeOffset` moves the gaze without moving the paws.
struct GreetingCatFace: View {
    @Environment(\.palette) private var palette
    var happy = false
    var blink = false
    var eyeOffset: CGFloat = 0

    var body: some View {
        Canvas { context, size in
            // The desktop's 32 x 30 viewBox.
            context.scaleBy(x: size.width / 32, y: size.height / 30)
            func polygon(_ points: [(CGFloat, CGFloat)]) -> Path {
                var path = Path()
                path.addLines(points.map { CGPoint(x: $0.0, y: $0.1) })
                path.closeSubpath()
                return path
            }
            func rects(_ r: [(CGFloat, CGFloat, CGFloat, CGFloat)], _ color: Color, opacity: Double = 1) {
                for (x, y, w, h) in r { context.fill(Path(CGRect(x: x, y: y, width: w, height: h)), with: .color(color.opacity(opacity))) }
            }
            let face = polygon([(4,5),(6,5),(6,7),(8,7),(8,9),(11,9),(11,10),(21,10),(21,9),(24,9),(24,7),(26,7),(26,5),(28,5),(28,19),(27,19),(27,22),(25,22),(25,24),(22,24),(22,26),(10,26),(10,24),(7,24),(7,22),(5,22),(5,19),(4,19)])
            // The composer hides the chin, but the paws hang in front of its edge.
            var head = context
            head.clip(to: Path(CGRect(x: 0, y: 0, width: 32, height: 25)))
            head.fill(face, with: .color(palette.surface))
            head.stroke(face, with: .color(palette.ink), style: StrokeStyle(lineWidth: 2, lineJoin: .miter))
            // No colored mouth or nose.
            for x in [11, 20] {
                if happy {
                    head.fill(NekkoSparkles.happyEye(CGFloat(x) - 1), with: .color(palette.ink))
                } else {
                    head.fill(Path(CGRect(x: CGFloat(x), y: 16 + eyeOffset + (blink ? 1 : 0), width: 2, height: blink ? 1 : 3)), with: .color(palette.ink))
                }
            }
            // Flip around the edge (y = 25), putting the small toes at the bottom.
            context.translateBy(x: 0, y: 50)
            context.scaleBy(x: 1, y: -1)
            rects([(6, 24, 5, 4), (21, 24, 5, 4)], palette.surface)
            context.fill(polygon([(5,23),(12,23),(12,27),(11,27),(11,24),(6,24),(6,27),(5,27)]), with: .color(palette.ink))
            context.fill(polygon([(20,23),(27,23),(27,27),(26,27),(26,24),(21,24),(21,27),(20,27)]), with: .color(palette.ink))
            rects([(7.5, 24, 0.5, 1.5), (9, 24, 0.5, 1.5), (22.5, 24, 0.5, 1.5), (24, 24, 0.5, 1.5)], palette.ink, opacity: 0.55)
        }
        .accessibilityHidden(true)
    }
}
