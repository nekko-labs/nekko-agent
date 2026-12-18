import SwiftUI
import UIKit

/// The chat's ground (phone-unified-chat-design-v3.html, Glow, Smoke): paper that glows at both ends, the
/// top while the agent works and the bottom when it is your turn. The end whose turn it is is brighter and
/// has slow smoke drifting in it; the other rests, still.
///
/// Cost: plain gradient fills, no blur. The smoke moves three layers' offset, scale and opacity at most 30
/// times a second, only on the end whose turn it is: the top while the agent works, the bottom for 12 s
/// after a reply lands. It stops in Low Power Mode and with Reduce Motion, and nothing hidden moves.
struct ChatGlow: View {
    /// The agent is working: the top's turn.
    var agentTurn: Bool

    /// The accent's share at the edge of an end's glow, resting at half (`rest`) when it is not its turn.
    static let lightGlow = 0.07, darkGlow = 0.08
    /// One smoke puff's share at its centre.
    static let lightPuff = 0.035, darkPuff = 0.04
    static let rest = 0.5
    /// The bottom's smoke runs this long after a reply lands, then rests.
    static let bottomAwake: Duration = .seconds(12)

    /// The most accent anywhere: the glow and two puffs over it (the three sit apart, so no more than two overlap).
    /// It stays within the old wash's top share (`AppBackdrop`), which the palette's contrast tests hold.
    static func strongestShare(dark: Bool) -> Double {
        let g = dark ? darkGlow : lightGlow, p = dark ? darkPuff : lightPuff
        return 1 - (1 - g) * (1 - p) * (1 - p)
    }

    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @State private var bottomMoving = false
    /// The first frame shows your turn; a chat that opens working then hands the glow to the top, as a chat starts.
    @State private var settled = false

    var body: some View {
        let dark = scheme == .dark
        let moving = !reduceMotion && !lowPower
        let agentTurn = settled && agentTurn
        GeometryReader { g in
            ZStack {
                end(top: true, size: g.size, dark: dark, on: agentTurn, moving: moving && agentTurn)
                end(top: false, size: g.size, dark: dark, on: !agentTurn, moving: moving && !agentTurn && bottomMoving)
            }
        }
        .background(palette.paper)
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .task { settled = true }
        .task(id: agentTurn) {
            // A reply landed: the bottom drifts for a while, then rests until the next one.
            guard !agentTurn else { bottomMoving = false; return }
            bottomMoving = true
            try? await Task.sleep(for: Self.bottomAwake)
            bottomMoving = false
        }
    }

    /// One end: its resting glow, brighter on its turn, and the smoke that fades in over it then.
    private func end(top: Bool, size: CGSize, dark: Bool, on: Bool, moving: Bool) -> some View {
        let share = dark ? Self.darkGlow : Self.lightGlow
        let height = size.height * (top ? 0.34 : 0.38)
        return ZStack {
            EllipticalGradient(colors: [palette.accent.opacity(share), palette.accent.opacity(0)],
                               center: top ? .top : .bottom, startRadiusFraction: 0, endRadiusFraction: 1)
                .frame(width: size.width, height: height)
                // Brightening waits 80 ms for the other end to start dimming (design v3, handoff).
                .opacity(on ? 1 : Self.rest)
                .animation(on ? .easeOut(duration: 0.3).delay(0.08) : .easeOut(duration: 0.22), value: on)
            Smoke(top: top, width: size.width, height: height, share: dark ? Self.darkPuff : Self.lightPuff, moving: moving)
                .opacity(on ? 1 : 0)
                .animation(on ? .easeOut(duration: 0.3).delay(0.2) : .easeOut(duration: 0.22), value: on)
        }
        .frame(maxHeight: .infinity, alignment: top ? .top : .bottom)
    }
}

/// Three soft puffs of the accent that drift on 11, 14 and 17 s cycles: up to 26 pt, scale 0.94 to 1.12,
/// opacity 0.55 to 1. Paused, they hold where they are and the timeline asks for no frames.
private struct Smoke: View {
    let top: Bool
    let width, height, share: Double
    let moving: Bool
    @Environment(\.palette) private var palette

    private static let puffs: [(x: Double, period: Double, phase: Double)] = [(0.2, 11, 0), (0.55, 14, 2.1), (0.85, 17, 4.4)]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            ZStack {
                ForEach(Self.puffs.indices, id: \.self) { i in
                    let p = Self.puffs[i]
                    // 0...1 and back, eased like `alternate` keyframes.
                    let k = 0.5 - 0.5 * cos((t / p.period + p.phase) * .pi)
                    EllipticalGradient(colors: [palette.accent.opacity(share), palette.accent.opacity(0)],
                                       center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
                        .frame(width: width * 0.6, height: height * 0.9)
                        .scaleEffect(0.94 + 0.18 * k)
                        .opacity(0.55 + 0.45 * k)
                        .offset(x: (k - 0.5) * 26, y: (top ? 1 : -1) * k * 26)
                        .position(x: width * p.x, y: top ? height * 0.3 : height * 0.7)
                }
            }
            .frame(width: width, height: height)
        }
    }
}
