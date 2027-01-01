import SwiftUI
import UIKit

/// The chat's ground (phone-chat-northern-lights-glow-design-v3.html, A): paper that glows at both ends, the
/// top while the agent works and the bottom when it is your turn. Slow smoke (`Smoke`) rises from the end whose
/// turn it is; the other rests, still. The foot, your turn, is the theme's accent with a hint of Petrol; the top,
/// Nekko's turn, is Petrol (`VoiceTurn`) with a hint of green. While the microphone is on, the end whose turn it is also lights the
/// screen's edges beside it, clear of any text.
///
/// Cost: plain gradient fills, no blur. The smoke is a small picture the graphics chip makes at most 30
/// times a second and stretches, only on the end whose turn it is: the top while the agent works, the bottom throughout recording and for 45 s
/// after a reply lands. It stops in Low Power Mode and with Reduce Motion, and nothing hidden moves.
///
/// The glow is as tall as what sits on it: the foot fades out past the message box, following it as it grows and as
/// the keyboard lifts it, and the top past the title. Each end is one even light across the whole width, as on
/// Android. Never add stronger strips at the screen's edges: they frame the middle, which then reads as a dark box.
struct ChatGlow: View {
    /// The agent is working: the top's turn.
    var agentTurn: Bool
    /// The microphone is on: the turn shows more strongly.
    var listening: Bool
    /// Where the message box starts, read here alone so the box moving never redraws the chat.
    var box: GlowBox
    /// Nothing is written below the message box, so the smoke may be stronger there (New chat).
    var openFoot = false

    /// The tone's share at the edge of an end's glow, of which half (`rest`) shows when it is not its turn.
    /// Dark is a little lower: Petrol is a light tone there, and the faint text over it has to stay readable.
    static let lightGlow = 0.09, darkGlow = 0.085
    /// The smoke's share where it is brightest behind text. It takes the resting glow's place on that end's turn.
    static let lightSmoke = 0.136, darkSmoke = 0.135
    /// Its share on New chat's empty ground, well below the message box, where nothing is written.
    /// Light needs more to show at all; Dark does not.
    static let lightOpen = 0.2, darkOpen = darkSmoke
    /// How far below the box's top that ground begins: past the box, its choices and the line under them.
    static let clear: CGFloat = 300
    static let rest = 0.5
    /// How far an end's glow runs past the box (or the title).
    static let past: CGFloat = 40
    /// The title bar's reach, and the box's until it is measured.
    static let reach: CGFloat = 130

    /// An end's soft glow: at least its share of the screen, and always a third taller than what sits on it.
    static func height(screen: CGFloat, reach: CGFloat, top: Bool) -> CGFloat {
        min(screen, max(screen * (top ? 0.34 : 0.38), (reach + past) * 1.35))
    }

    /// The bottom moves this long after a reply lands, then slows to a stop.
    static let bottomAwake: Duration = .seconds(45)

    /// The most tone behind text: the smoke where it is brightest.
    /// It stays within the old wash's top share (`AppBackdrop`), which the palette's contrast tests hold.
    static func strongestShare(dark: Bool) -> Double { dark ? darkSmoke : lightSmoke }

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
        .task { settled = true; await SmokeInk.shared.prepare() }
        .onAppear { GlowBox.latest = box }
        .task(id: agentTurn) {
            // A reply landed: the bottom moves for a while, then rests until the next one.
            guard !agentTurn else { bottomMoving = false; return }
            bottomMoving = true
            guard (try? await Task.sleep(for: Self.bottomAwake)) != nil else { return }
            bottomMoving = false
        }
    }

    /// One end: its resting glow, and the smoke that takes its place on its turn.
    private func end(top: Bool, size: CGSize, reach: CGFloat, dark: Bool, on: Bool, moving: Bool) -> some View {
        let share = dark ? Self.darkGlow : Self.lightGlow
        let tone = (top ? VoiceTurn.nekko : .you).tone(palette)
        let second = top ? palette.success : palette.info
        let lit = on && listening
        let height = Self.height(screen: size.height, reach: reach, top: top)
        let from: UnitPoint = top ? .top : .bottom, to: UnitPoint = top ? .bottom : .top
        let hold = max(0.5, min(0.8, reach / height))
        func wash(_ share: Double) -> LinearGradient {
            LinearGradient(stops: [.init(color: tone.opacity(share), location: 0), .init(color: tone.opacity(share * 0.8), location: hold),
                                   .init(color: tone.opacity(0), location: 1)], startPoint: from, endPoint: to)
        }
        // Brightening waits 80 ms for the other end to start dimming (design v3, handoff).
        let handoff: Animation = on ? .easeOut(duration: 0.3).delay(0.08) : .easeOut(duration: 0.22)
        let quiet = Self.strongestShare(dark: dark)
        let open = !top && openFoot ? max(0, reach - Self.clear) : 0
        let most = open > 0 ? (dark ? Self.darkOpen : Self.lightOpen) : quiet
        // Until the shader is ready the end glows plainly.
        let smoky = SmokeInk.shared.pipeline != nil
        return ZStack(alignment: top ? .top : .bottom) {
            wash(share).opacity(on ? (smoky ? 0 : 1) : Self.rest).animation(handoff, value: on)
            MovingSmoke(on: on && smoky, moving: moving, still: reduceMotion, top: top, lead: tone, second: second,
                        quiet: quiet / most, open: open, clock: top ? box.topSmoke : box.footSmoke)
                .opacity(on && smoky ? most : 0).animation(handoff, value: on)
            TurnEdge(top: top, tone: tone).opacity(lit ? 1 : 0)
                .animation(.easeOut(duration: lit ? 0.3 : 0.22), value: lit)
        }
        .frame(width: size.width, height: height)
        .frame(maxHeight: .infinity, alignment: top ? .top : .bottom)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: reach)
    }
}

/// The top edge of a chat's message box, in window points. The box writes it and only `ChatGlow` reads it.
/// It also keeps where the glow's smoke is: a chat's ground is made anew once it has loaded.
@Observable final class GlowBox {
    var top: CGFloat?
    let topSmoke: SmokeClock, footSmoke: SmokeClock
    /// The one on screen last, whose smoke a new chat goes on from.
    @MainActor fileprivate static weak var latest: GlowBox?

    @MainActor init() {
        topSmoke = SmokeClock(after: Self.latest?.topSmoke)
        footSmoke = SmokeClock(after: Self.latest?.footSmoke)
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
