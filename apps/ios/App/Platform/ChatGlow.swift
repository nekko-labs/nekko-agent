import SwiftUI
import UIKit

/// The chat's ground (phone-unified-chat-design-v4.html, Glow, Tide): paper that glows at both ends, the
/// top while the agent works and the bottom when it is your turn. The end whose turn it is is brighter and
/// slowly breathes in and out; the other rests, still. The foot, your turn, is the theme's accent; the top,
/// Nekko's turn, is Petrol (`VoiceTurn`). While the microphone is on, the end whose turn it is also lights the
/// screen's edges beside it, clear of any text.
///
/// Cost: plain gradient fills, no blur. The tide moves two layers' height and opacity at most 30
/// times a second, only on the end whose turn it is: the top while the agent works, the bottom throughout recording and for 12 s
/// after a reply lands. It stops in Low Power Mode and with Reduce Motion, and nothing hidden moves.
///
/// The glow is as tall as what sits on it: the foot reaches up both sides of the message box and fades out just
/// over it, following the box as it grows and as the keyboard lifts it, and lights the ground behind the box in a
/// rounded rise so a glass box sits in the light, not on a darker block. The top reaches as far past the title.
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
    /// What the tide adds at its highest.
    static let lightTide = 0.051, darkTide = 0.055
    static let rest = 0.5
    /// How far an end's stronger colour runs past the box (or the title) before it is gone, and how wide it is in the gutters.
    static let past: CGFloat = 40, gutter: CGFloat = 14
    /// The title bar's reach, and the box's until it is measured.
    static let reach: CGFloat = 130

    /// An end's soft glow: at least its share of the screen, and always a third taller than what sits on it.
    static func height(screen: CGFloat, reach: CGFloat, top: Bool) -> CGFloat {
        min(screen, max(screen * (top ? 0.34 : 0.38), (reach + past) * 1.35))
    }

    /// The bottom breathes this long after a reply lands, then rests.
    static let bottomAwake: Duration = .seconds(12)

    /// The most tone behind text: the glow with the tide at its highest.
    /// It stays within the old wash's top share (`AppBackdrop`), which the palette's contrast tests hold.
    static func strongestShare(dark: Bool) -> Double {
        let g = dark ? darkGlow : lightGlow, t = dark ? darkTide : lightTide
        return 1 - (1 - g) * (1 - t)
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
            // A reply landed: the bottom breathes for a while, then rests until the next one.
            guard !agentTurn else { bottomMoving = false; return }
            bottomMoving = true
            guard (try? await Task.sleep(for: Self.bottomAwake)) != nil else { return }
            bottomMoving = false
        }
    }

    /// One end: its resting glow, brighter on its turn, and the tide that fades in over it then.
    private func end(top: Bool, size: CGSize, reach: CGFloat, dark: Bool, on: Bool, moving: Bool) -> some View {
        let share = dark ? Self.darkGlow : Self.lightGlow
        let tone = (top ? VoiceTurn.nekko : .you).tone(palette)
        let lit = on && listening
        let height = Self.height(screen: size.height, reach: reach, top: top)
        let edge = dark ? 0.26 : 0.18
        let from: UnitPoint = top ? .top : .bottom, to: UnitPoint = top ? .bottom : .top
        let hold = max(0.5, min(0.8, reach / height))
        func wash(_ share: Double) -> LinearGradient {
            LinearGradient(stops: [.init(color: tone.opacity(share), location: 0), .init(color: tone.opacity(share * 0.8), location: hold),
                                   .init(color: tone.opacity(0), location: 1)], startPoint: from, endPoint: to)
        }
        return ZStack {
            // Carry colour across the width behind the bars, not just a spot at their centre.
            // Concentrate the extra saturation in the outermost strip, clear of the text.
            ZStack(alignment: top ? .top : .bottom) {
                wash(share)
                Tide(moving: moving) { high in
                    ZStack(alignment: top ? .top : .bottom) {
                        // Behind the box, as strong as the gutters and rounded: without it the box sits on the faint wash
                        // and the gutters and foot band frame it as a dark rectangle. It is gone by the box's top edge,
                        // so text above the box keeps the wash's contrast (`strongestShare`).
                        if !top {
                            EllipticalGradient(stops: [.init(color: tone.opacity(edge), location: 0), .init(color: tone.opacity(edge * 0.7), location: 0.45),
                                                       .init(color: tone.opacity(edge * 0.25), location: 0.8), .init(color: tone.opacity(0), location: 1)],
                                               center: .bottom, endRadiusFraction: 1)
                                .frame(height: reach)
                        }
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
                    }
                    .opacity(TideMotion.strength(high))
                }
                TurnEdge(top: top, tone: tone).opacity(lit ? 1 : 0)
                    .animation(.easeOut(duration: lit ? 0.3 : 0.22), value: lit)
            }
                .frame(width: size.width, height: height)
                // Brightening waits 80 ms for the other end to start dimming (design v3, handoff).
                .opacity(on ? 1 : Self.rest)
                .animation(on ? .easeOut(duration: 0.3).delay(0.08) : .easeOut(duration: 0.22), value: on)
            Tide(moving: moving) { high in
                wash(dark ? Self.darkTide : Self.lightTide)
                    .scaleEffect(y: TideMotion.height(high), anchor: from)
                    .opacity(TideMotion.strength(high))
            }
                .frame(width: size.width, height: height)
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

/// The glow breathing: 4.8 s out, 4.8 s in, between 0.86 and 1.1 of its height and 0.55 and 1 of its strength.
/// It starts from its highest and settles back there when it stops, so a glow at rest is always the same and the
/// timeline asks for no frames.
struct Tide<Layer: View>: View {
    let moving: Bool
    /// Drawn for how high the tide is, 0 to 1.
    @ViewBuilder let layer: (Double) -> Layer
    @State private var began = Date.now

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { context in
            layer(moving ? TideMotion.high(after: context.date.timeIntervalSince(began)) : 1)
                .animation(moving ? nil : .easeInOut(duration: 1.2), value: moving)
        }
        .onChange(of: moving, initial: true) { _, on in if on { began = .now } }
    }
}

enum TideMotion {
    static let breath = 4.8
    static func strength(_ high: Double) -> Double { 0.55 + 0.45 * high }
    static func height(_ high: Double) -> Double { 0.86 + 0.24 * high }
    /// 1 at the start, 0 after one breath out, 1 again after the breath in.
    static func high(after seconds: Double) -> Double { 0.5 + 0.5 * cos(max(0, seconds) / breath * .pi) }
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
