import SwiftUI
import UIKit

/// The chat's ground (phone-unified-chat-design-v3.html, Glow, Smoke): paper that glows at both ends, the
/// top while the agent works and the bottom when it is your turn. The end whose turn it is is brighter and
/// has slow smoke drifting in it; the other rests, still. The foot, your turn, is the theme's accent; the top,
/// Nekko's turn, is Petrol (`VoiceTurn`). While the microphone is on, the end whose turn it is also lights the
/// screen's edges beside it, clear of any text.
///
/// Cost: plain gradient fills, no blur. The smoke moves three layers' offset, scale and opacity at most 30
/// times a second, only on the end whose turn it is: the top while the agent works, the bottom throughout recording and for 12 s
/// after a reply lands. It stops in Low Power Mode and with Reduce Motion, and nothing hidden moves.
///
/// The glow is as tall as what sits on it: the foot reaches up both sides of the message box and fades out just
/// over it, following the box as it grows and as the keyboard lifts it. The top reaches as far past the title.
struct ChatGlow: View {
    /// The agent is working: the top's turn.
    var agentTurn: Bool
    /// The microphone is on: the turn shows more strongly.
    var listening: Bool
    /// Where the message box starts, read here alone so the box moving never redraws the chat.
    var box: GlowBox

    /// The tone's share at the edge of an end's glow, resting at half (`rest`) when it is not its turn.
    /// Dark is a little lower: Petrol is a light tone there, and the faint text over it has to stay readable.
    static let lightGlow = 0.09, darkGlow = 0.085
    /// One smoke puff's share at its centre.
    static let lightPuff = 0.026, darkPuff = 0.028
    static let rest = 0.5
    /// How far an end's stronger colour runs past the box (or the title) before it is gone, and how wide it is in the gutters.
    static let past: CGFloat = 40, gutter: CGFloat = 14
    /// The title bar's reach, and the box's until it is measured.
    static let reach: CGFloat = 130

    /// An end's soft glow: at least its share of the screen, and always a third taller than what sits on it.
    static func height(screen: CGFloat, reach: CGFloat, top: Bool) -> CGFloat {
        min(screen, max(screen * (top ? 0.34 : 0.38), (reach + past) * 1.35))
    }

    /// The bottom's smoke runs this long after a reply lands, then rests.
    static let bottomAwake: Duration = .seconds(12)

    /// The most tone behind text: the glow and two puffs over it (the three sit apart, so no more than two overlap).
    /// It stays within the old wash's top share (`AppBackdrop`), which the palette's contrast tests hold.
    static func strongestShare(dark: Bool) -> Double {
        let g = dark ? darkGlow : lightGlow, p = dark ? darkPuff : lightPuff
        return 1 - (1 - g) * (1 - p) * (1 - p)
    }

    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @State private var bottomMoving = false
    /// The first frame shows your turn; a chat that opens working then hands the glow to the top, as a chat starts.
    @State private var settled = false

    var body: some View {
        let dark = scheme == .dark
        let moving = !reduceMotion && !lowPower && phase == .active
        let agentTurn = settled && agentTurn
        GeometryReader { g in
            let foot = box.top.map { max(Self.reach, g.frame(in: .global).maxY - $0) } ?? Self.reach
            ZStack {
                end(top: true, size: g.size, reach: Self.reach, dark: dark, on: agentTurn, moving: moving && agentTurn)
                end(top: false, size: g.size, reach: min(foot, g.size.height), dark: dark, on: !agentTurn, moving: moving && !agentTurn && (listening || bottomMoving))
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
            guard (try? await Task.sleep(for: Self.bottomAwake)) != nil else { return }
            bottomMoving = false
        }
    }

    /// One end: its resting glow, brighter on its turn, and the smoke that fades in over it then.
    private func end(top: Bool, size: CGSize, reach: CGFloat, dark: Bool, on: Bool, moving: Bool) -> some View {
        let share = dark ? Self.darkGlow : Self.lightGlow
        let tone = (top ? VoiceTurn.nekko : .you).tone(palette)
        let lit = on && listening
        let height = Self.height(screen: size.height, reach: reach, top: top)
        let edge = dark ? 0.26 : 0.18
        let from: UnitPoint = top ? .top : .bottom, to: UnitPoint = top ? .bottom : .top
        return ZStack {
            // Carry colour across the width behind the bars, not just a spot at their centre.
            // Concentrate the extra saturation in the outermost strip, clear of the text.
            ZStack(alignment: top ? .top : .bottom) {
                LinearGradient(stops: [.init(color: tone.opacity(share), location: 0),
                                       .init(color: tone.opacity(share * 0.8), location: max(0.5, min(0.8, reach / height))),
                                       .init(color: tone.opacity(0), location: 1)], startPoint: from, endPoint: to)
                LinearGradient(colors: [tone.opacity(edge), tone.opacity(0)], startPoint: from, endPoint: to)
                    .frame(height: 24)
                // The same colour in the gutters, beside the box: it runs its whole height and fades out past it.
                HStack(spacing: 0) {
                    LinearGradient(colors: [tone.opacity(edge), tone.opacity(0)], startPoint: .leading, endPoint: .trailing).frame(width: Self.gutter)
                    Spacer(minLength: 0)
                    LinearGradient(colors: [tone.opacity(0), tone.opacity(edge)], startPoint: .leading, endPoint: .trailing).frame(width: Self.gutter)
                }
                .frame(height: min(height, reach + Self.past))
                .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: reach / (reach + Self.past)),
                                             .init(color: .clear, location: 1)], startPoint: from, endPoint: to))
                TurnEdge(top: top, tone: tone).opacity(lit ? 1 : 0)
                    .animation(.easeOut(duration: lit ? 0.3 : 0.22), value: lit)
            }
                .frame(width: size.width, height: height)
                // Brightening waits 80 ms for the other end to start dimming (design v3, handoff).
                .opacity(on ? 1 : Self.rest)
                .animation(on ? .easeOut(duration: 0.3).delay(0.08) : .easeOut(duration: 0.22), value: on)
            Smoke(top: top, tone: tone, width: size.width, height: height, share: dark ? Self.darkPuff : Self.lightPuff, moving: moving)
                .opacity(on ? 1 : 0)
                .animation(on ? .easeOut(duration: 0.3).delay(0.2) : .easeOut(duration: 0.22), value: on)
        }
        .frame(maxHeight: .infinity, alignment: top ? .top : .bottom)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: reach)
    }
}

/// The top edge of a chat's message box, in window points. The box writes it and only `ChatGlow` reads it.
@Observable final class GlowBox {
    var top: CGFloat?
}

extension View {
    /// This is the message box the glow runs beside.
    func glowBox(_ box: GlowBox) -> some View {
        onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY.rounded() } action: { box.top = $0 }
    }
}

/// Three soft puffs of the end's tone that drift on 11, 14 and 17 s cycles: up to 26 pt, scale 0.94 to 1.12,
/// opacity 0.55 to 1. Paused, they hold where they are and the timeline asks for no frames.
private struct Smoke: View {
    let top: Bool
    let tone: Color
    let width, height, share: Double
    let moving: Bool

    private static let puffs: [(x: Double, period: Double, phase: Double)] = [(0.2, 11, 0), (0.55, 14, 2.1), (0.85, 17, 4.4)]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            ZStack {
                ForEach(Self.puffs.indices, id: \.self) { i in
                    let p = Self.puffs[i]
                    // 0...1 and back, eased like `alternate` keyframes.
                    let k = 0.5 - 0.5 * cos((t / p.period + p.phase) * .pi)
                    EllipticalGradient(colors: [tone.opacity(share), tone.opacity(0)],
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

/// The screen's edges at one end, lit in that end's tone while the microphone is on: a band at the very top or
/// foot and a thin strip up each side that fades out. All of it sits in the gutters, where there is no text.
private struct TurnEdge: View {
    let top: Bool
    let tone: Color
    static let band: CGFloat = 22, side: CGFloat = 11

    var body: some View {
        ZStack(alignment: top ? .top : .bottom) {
            LinearGradient(colors: [tone.opacity(0.75), tone.opacity(0)], startPoint: top ? .top : .bottom, endPoint: top ? .bottom : .top)
                .frame(height: Self.band)
            HStack(spacing: 0) {
                LinearGradient(colors: [tone.opacity(0.7), tone.opacity(0)], startPoint: .leading, endPoint: .trailing).frame(width: Self.side)
                Spacer(minLength: 0)
                LinearGradient(colors: [tone.opacity(0), tone.opacity(0.7)], startPoint: .leading, endPoint: .trailing).frame(width: Self.side)
            }
            .mask(LinearGradient(colors: [.black, .black, .clear], startPoint: top ? .top : .bottom, endPoint: top ? .bottom : .top))
        }
    }
}

/// Only the chat owning the active composer should light up (including side-by-side panes).
struct ListeningKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Talk: it is Nekko's turn with the microphone still on.
struct NekkoTurnKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

extension View {
    func listeningGlow(_ listening: Bool) -> some View { turnGlow(listening ? .you : nil) }

    /// The message box glows in the tone of the turn for as long as the microphone is on; one tone fades into the other.
    /// `halo` adds light around the box (Talk).
    func turnGlow(_ turn: VoiceTurn?, halo: Bool = false) -> some View {
        // Behind the box, so only the light outside it shows.
        background { if halo, let turn { TurnHalo(turn: turn).allowsHitTesting(false).accessibilityHidden(true) } }
        .overlay {
            ZStack {
                if let turn { ListeningGlow(turn: turn).id(turn).transition(.opacity) }
            }
            .animation(.easeOut(duration: 0.3), value: turn)
            .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

/// Light around the box: wider and fainter strokes, without a blur.
private struct TurnHalo: View {
    let turn: VoiceTurn
    @Environment(\.palette) private var palette

    var body: some View {
        ForEach([6, 12, 20], id: \.self) {
            RoundedRectangle(cornerRadius: ComposerPanel.radius, style: .continuous).stroke(turn.tone(palette).opacity(0.1), lineWidth: $0)
        }
    }
}

/// Keep a distinct recording cue even over opaque panels or a raised keyboard. No blur or layout work.
private struct ListeningGlow: View {
    let turn: VoiceTurn
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || lowPower)) { tick in
            let phase = tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3.6) / 3.6
            let tone = turn.tone(palette)
            let sweep = AngularGradient(colors: [tone, tone.opacity(0.45), tone, tone.opacity(0.45), tone],
                                        center: .center, angle: .degrees(phase * 360))
            let panel = RoundedRectangle(cornerRadius: ComposerPanel.radius, style: .continuous)
            panel.fill(sweep.opacity(0.08))
                .overlay { panel.strokeBorder(sweep, lineWidth: 3) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
    }
}
