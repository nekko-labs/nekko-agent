import SwiftUI
import UIKit

/// The chat's ground (phone-chat-northern-lights-glow-design-v2.html, B2): paper that glows at both ends, the
/// top while the agent works and the bottom when it is your turn. The end whose turn it is moves like quiet
/// northern lights (`Curtain`); the other rests, still. The foot, your turn, is the theme's accent with a hint of Petrol; the top,
/// Nekko's turn, is Petrol (`VoiceTurn`) with a hint of green. While the microphone is on, the end whose turn it is also lights the
/// screen's edges beside it, clear of any text.
///
/// Cost: plain gradient fills, no blur. The curtain is a 53 by 17 picture made at most 30
/// times a second and stretched, only on the end whose turn it is: the top while the agent works, the bottom throughout recording and for 45 s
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

    /// The tone's share at the edge of an end's glow, of which half (`rest`) shows when it is not its turn.
    /// Dark is a little lower: Petrol is a light tone there, and the faint text over it has to stay readable.
    static let lightGlow = 0.09, darkGlow = 0.085
    /// The curtain's share where it is brightest. It takes the resting glow's place on that end's turn.
    static let lightCurtain = 0.136, darkCurtain = 0.135
    static let rest = 0.5
    /// How far an end's stronger colour runs past the box (or the title) before it is gone, and how wide it is in the gutters.
    static let past: CGFloat = 40, gutter: CGFloat = 14
    /// The title bar's reach, and the box's until it is measured.
    static let reach: CGFloat = 130

    /// An end's soft glow: at least its share of the screen, and always a third taller than what sits on it.
    static func height(screen: CGFloat, reach: CGFloat, top: Bool) -> CGFloat {
        min(screen, max(screen * (top ? 0.34 : 0.38), (reach + past) * 1.35))
    }

    /// The bottom moves this long after a reply lands, then slows to a stop.
    static let bottomAwake: Duration = .seconds(45)

    /// The most tone behind text: the curtain where it is brightest.
    /// It stays within the old wash's top share (`AppBackdrop`), which the palette's contrast tests hold.
    static func strongestShare(dark: Bool) -> Double { dark ? darkCurtain : lightCurtain }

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
        .onAppear { GlowBox.latest = box }
        .task(id: agentTurn) {
            // A reply landed: the bottom moves for a while, then rests until the next one.
            guard !agentTurn else { bottomMoving = false; return }
            bottomMoving = true
            guard (try? await Task.sleep(for: Self.bottomAwake)) != nil else { return }
            bottomMoving = false
        }
    }

    /// One end: its resting glow, and the curtain that takes its place on its turn.
    private func end(top: Bool, size: CGSize, reach: CGFloat, dark: Bool, on: Bool, moving: Bool) -> some View {
        let share = dark ? Self.darkGlow : Self.lightGlow
        let tone = (top ? VoiceTurn.nekko : .you).tone(palette)
        let second = top ? palette.success : palette.info
        let lit = on && listening
        let height = Self.height(screen: size.height, reach: reach, top: top)
        let edge = dark ? 0.26 : 0.18
        let from: UnitPoint = top ? .top : .bottom, to: UnitPoint = top ? .bottom : .top
        let hold = max(0.5, min(0.8, reach / height))
        func wash(_ share: Double) -> LinearGradient {
            LinearGradient(stops: [.init(color: tone.opacity(share), location: 0), .init(color: tone.opacity(share * 0.8), location: hold),
                                   .init(color: tone.opacity(0), location: 1)], startPoint: from, endPoint: to)
        }
        /// A level of the curtain as the strength of the colour beside or behind the box, which never goes out.
        func strength(_ level: Double) -> Double { on ? min(1, level + 0.25) : 1 }
        // Brightening waits 80 ms for the other end to start dimming (design v3, handoff).
        let handoff: Animation = on ? .easeOut(duration: 0.3).delay(0.08) : .easeOut(duration: 0.22)
        return MovingCurtain(on: on, moving: moving, still: reduceMotion, top: top, lead: tone, second: second, clock: top ? box.topCurtain : box.footCurtain) { curtain in
            ZStack(alignment: top ? .top : .bottom) {
                wash(share).opacity(on ? 0 : Self.rest).animation(handoff, value: on)
                CurtainPicture(image: curtain.image)
                    .opacity(on ? Self.strongestShare(dark: dark) : 0).animation(handoff, value: on)
                // Carry colour across the width behind the bars, not just a spot at their centre.
                // Concentrate the extra saturation in the outermost strip, clear of the text.
                ZStack(alignment: top ? .top : .bottom) {
                    // Behind the box, as strong as the gutters and rounded: without it the box sits on the faint wash
                    // and the gutters and foot band frame it as a dark rectangle. It is gone by the box's top edge,
                    // so text above the box keeps the wash's contrast (`strongestShare`).
                    if !top {
                        EllipticalGradient(stops: [.init(color: tone.opacity(edge), location: 0), .init(color: tone.opacity(edge * 0.7), location: 0.45),
                                                   .init(color: tone.opacity(edge * 0.25), location: 0.8), .init(color: tone.opacity(0), location: 1)],
                                           center: .bottom, endRadiusFraction: 1)
                            .frame(height: reach)
                            .opacity(strength(curtain.middle))
                    }
                    LinearGradient(colors: [tone.opacity(edge), tone.opacity(0)], startPoint: from, endPoint: to)
                        .frame(height: 24)
                        .opacity(strength(curtain.middle))
                    // The same colour in the gutters, beside the box: it runs its whole height and fades out past it.
                    HStack(spacing: 0) {
                        LinearGradient(colors: [tone.opacity(edge), tone.opacity(0)], startPoint: .leading, endPoint: .trailing).frame(width: Self.gutter)
                            .opacity(strength(curtain.left))
                        Spacer(minLength: 0)
                        LinearGradient(colors: [tone.opacity(0), tone.opacity(edge)], startPoint: .leading, endPoint: .trailing).frame(width: Self.gutter)
                            .opacity(strength(curtain.right))
                    }
                    .frame(height: min(height, reach + Self.past))
                    .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: reach / (reach + Self.past)),
                                                 .init(color: .clear, location: 1)], startPoint: from, endPoint: to))
                    TurnEdge(top: top, tone: tone).opacity(lit ? 1 : 0)
                        .animation(.easeOut(duration: lit ? 0.3 : 0.22), value: lit)
                }
                .opacity(on ? 1 : Self.rest).animation(handoff, value: on)
            }
        }
        .frame(width: size.width, height: height)
        .frame(maxHeight: .infinity, alignment: top ? .top : .bottom)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: reach)
    }
}

/// The top edge of a chat's message box, in window points. The box writes it and only `ChatGlow` reads it.
/// It also keeps where the glow's curtains are: a chat's ground is made anew once it has loaded.
@Observable final class GlowBox {
    var top: CGFloat?
    let topCurtain: CurtainClock, footCurtain: CurtainClock
    /// The one on screen last, whose curtains a new chat goes on from.
    @MainActor fileprivate static weak var latest: GlowBox?

    @MainActor init() {
        topCurtain = CurtainClock(after: Self.latest?.topCurtain)
        footCurtain = CurtainClock(after: Self.latest?.footCurtain)
    }
}

extension View {
    /// This is the message box the glow runs beside.
    func glowBox(_ box: GlowBox) -> some View {
        onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY.rounded() } action: { box.top = $0 }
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
