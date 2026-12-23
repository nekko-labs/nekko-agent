import NekkoKit
import NekkoProtocol
import SwiftUI

/// Shown once, over the chat: what the mic does, and what turns speech into text. Start talking fetches the
/// phone's language when it is missing, and voice asks for the microphone and starts as the sheet closes.
struct VoiceFirstUseSheet: View {
    /// False in a chat that runs on this phone: its audio never goes to a computer.
    let allowComputer: Bool
    let onStart: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var phone: PhoneSpeech.State?
    /// The computer's speech engine, when one is set up there.
    @State private var computer: VoiceInstall?
    @State private var onComputer = false
    @State private var fetching: Task<Void, Never>?
    @State private var problem: String?
    @State private var height: CGFloat = 560

    private var speech: PhoneSpeech { .shared }
    private var blocked: Bool { phone == .unavailable && !onComputer }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VoiceArt()
                VStack(alignment: .leading, spacing: 0) {
                    Text("Talk instead of typing").font(.title2.bold()).foregroundStyle(palette.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("Tap the mic to dictate, tap twice to talk. We’ll ask for the microphone and speech recognition when you start.")
                        .font(.body).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true).padding(.top, 8)
                    VStack(spacing: 0) {
                        engine("iphone", String(localized: "This iPhone"), phoneDetail, selected: !onComputer) { onComputer = false }
                        if let computer {
                            engine("desktopcomputer", computerName, computer.apple ? String(localized: "Apple speech, ready") : String(localized: "Whisper, ready"),
                                   selected: onComputer) { onComputer = true }
                        }
                    }
                    .disabled(fetching != nil).padding(.top, 12)
                    if let problem { Text(problem).font(.footnote).foregroundStyle(palette.danger).padding(.top, 8) }
                    Button(action: start) {
                        Text(fetching == nil ? "Start talking" : "Downloading…").font(.body.weight(.semibold))
                            .foregroundStyle(palette.onAccent).frame(maxWidth: .infinity, minHeight: 50)
                            .background(palette.accent.opacity(fetching != nil || blocked ? 0.45 : 1), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain).disabled(fetching != nil || blocked).padding(.top, 20)
                    .accessibilityIdentifier("voiceIntro.turnOn")
                    Button("Not now") { dismiss() }
                        .buttonStyle(.plain).foregroundStyle(palette.accent)
                        .frame(maxWidth: .infinity, minHeight: 44).padding(.top, 4)
                        .accessibilityIdentifier("voiceIntro.notNow")
                }
                .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 8)
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(palette.surface.ignoresSafeArea())
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(28)
        .task { await look() }
        .onDisappear { fetching?.cancel() }
    }

    private var computerName: String { store.computers.first { $0.id == store.activeId }?.name ?? String(localized: "Your computer") }

    private var phoneDetail: String {
        if let fetching = speech.downloading { return String(localized: "Downloading \(fetching.name) for Apple speech") }
        switch phone {
        case .download: return String(localized: "Apple speech, downloads your language first")
        case .unavailable: return String(localized: "Doesn’t have your language")
        case .ready, nil: return String(localized: "Apple speech, built in")
        }
    }

    private func engine(_ icon: String, _ name: String, _ detail: String, selected: Bool, pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.body).foregroundStyle(palette.inkSoft).frame(width: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.body.weight(.medium)).foregroundStyle(selected ? palette.accent : palette.ink)
                    Text(detail).font(.footnote).foregroundStyle(palette.inkFaint).fixedSize(horizontal: false, vertical: true)
                    if selected, !onComputer, let fetching = speech.downloading {
                        ProgressView(value: fetching.fraction).tint(palette.accent).padding(.top, 4)
                    }
                }
                Spacer(minLength: 0)
                if selected { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(palette.accent).accessibilityHidden(true) }
            }
            .frame(minHeight: 60).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Apple's speech on the phone when it has the language: nothing to set up, and it works away from the computer.
    private func look() async {
        #if DEBUG
        if let stage = UserDefaults.standard.string(forKey: "uiTestVoiceSheet") {
            phone = stage == "download" ? .download : .ready
            computer = VoiceInstall(installed: true, installing: false)
            return
        }
        #endif
        phone = await PhoneSpeech.state([nil])
        if allowComputer, store.conn == .online, store.pcSettings.voiceEnabled, let remote = try? store.remote(),
           let status = try? await remote.call(Channels.voiceStatus) {
            let install = VoiceInstall.from(status)
            if install.installed { computer = install }
        }
        if phone != .ready, computer != nil { onComputer = true }
    }

    private func start() {
        problem = nil
        // With no computer to choose, the setting stays as it was for when there is one.
        if computer != nil { prefs.dictationOnComputer = onComputer }
        guard !onComputer, phone == .download else { return go() }
        fetching = Task {
            defer { fetching = nil }
            do {
                guard try await speech.fetch([nil]) else { phone = .unavailable; return }
                if !Task.isCancelled { go() }
            } catch {
                if !Task.isCancelled { problem = String(localized: "The download didn’t finish. Check the connection and try again.") }
            }
        }
    }

    private func go() {
        onStart()
        dismiss()
    }
}

/// A voice reaches Nekko, who turns it into words: `art()` in voice-first-use-words-translate-design.html.
private struct VoiceArt: View {
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || ProcessInfo.processInfo.isLowPowerModeEnabled)) { tick in
            Canvas { context, size in
                let scale = size.width / 390
                context.scaleBy(x: scale, y: scale)
                draw(&context, reduceMotion ? 0 : tick.date.timeIntervalSinceReferenceDate)
            }
        }
        .aspectRatio(390 / 236, contentMode: .fit)
        .background {
            LinearGradient(colors: [palette.accent.opacity(0.12), palette.accent.opacity(scheme == .dark ? 0.3 : 0.36)], startPoint: .top, endPoint: .bottom)
        }
        .accessibilityElement().accessibilityLabel("A voice reaches Nekko, who turns it into words").accessibilityAddTraits(.isImage)
    }

    private func draw(_ context: inout GraphicsContext, _ time: Double) {
        let accent = GraphicsContext.Shading.color(palette.accent)
        var hill = Path()
        hill.move(to: CGPoint(x: 0, y: 196))
        hill.addCurve(to: CGPoint(x: 196, y: 180), control1: CGPoint(x: 70, y: 168), control2: CGPoint(x: 130, y: 186))
        hill.addCurve(to: CGPoint(x: 390, y: 184), control1: CGPoint(x: 262, y: 174), control2: CGPoint(x: 330, y: 160))
        hill.addLine(to: CGPoint(x: 390, y: 236))
        hill.addLine(to: CGPoint(x: 0, y: 236))
        context.fill(hill, with: .color(palette.accent.opacity(0.14)))

        // The rings spread from Nekko, one after another.
        for (i, ring) in [(70.0, 0.35), (92, 0.2), (116, 0.1)].enumerated() {
            let glow = time == 0 ? 1 : 1 + 0.5 * sin(time * 2 - Double(i) * 1.1)
            context.stroke(Path(ellipseIn: CGRect(x: 197 - ring.0, y: 118 - ring.0, width: ring.0 * 2, height: ring.0 * 2)),
                           with: .color(palette.accent.opacity(ring.1 * glow)), lineWidth: 1.5)
        }
        // The voice, coming in from the left.
        for i in 0..<19 {
            let n = Double(i)
            let shape = abs(sin(n * 0.75 - time * 1.6))
            let h = 10 + shape * 56 * (1 - n / 30)
            context.fill(Path(roundedRect: CGRect(x: 18 + n * 7, y: 118 - h / 2, width: 3.5, height: h), cornerRadius: 1.75),
                         with: .color(palette.accent.opacity(0.35 + n / 30)))
        }
        nekko(context)
        var band = Path()
        band.move(to: CGPoint(x: 160, y: 94))
        band.addQuadCurve(to: CGPoint(x: 234, y: 94), control: CGPoint(x: 197, y: 44))
        context.stroke(band, with: accent, style: StrokeStyle(lineWidth: 6, lineCap: .round))
        for x in [151.0, 229] { context.fill(Path(roundedRect: CGRect(x: x, y: 92, width: 14, height: 30), cornerRadius: 7), with: accent) }
        var boom = Path()
        boom.move(to: CGPoint(x: 158, y: 122))
        boom.addQuadCurve(to: CGPoint(x: 180, y: 146), control: CGPoint(x: 160, y: 146))
        context.stroke(boom, with: accent, lineWidth: 3)
        context.fill(Path(ellipseIn: CGRect(x: 178, y: 142, width: 8, height: 8)), with: accent)

        // What he makes of it: a project's name, a command, a translation.
        chip(context, "trailmix", CGRect(x: 262, y: 58, width: 88, height: 32), palette.surface, palette.ink)
        chip(context, "send it", CGRect(x: 278, y: 102, width: 84, height: 32), palette.accent, palette.onAccent)
        chip(context, "A ⇄ あ", CGRect(x: 260, y: 146, width: 84, height: 32), palette.surface, palette.ink)
    }

    private func chip(_ context: GraphicsContext, _ text: String, _ rect: CGRect, _ fill: Color, _ ink: Color) {
        context.fill(Path(roundedRect: rect, cornerRadius: 16), with: .color(fill))
        context.draw(Text(verbatim: text).font(.system(size: 14, weight: .semibold)).foregroundStyle(ink), at: CGPoint(x: rect.midX, y: rect.midY))
    }

    /// The pixel head, listening with his eyes shut.
    private func nekko(_ outer: GraphicsContext) {
        var context = outer
        context.translateBy(x: 149, y: 62)
        context.scaleBy(x: 3, y: 3)
        let dark = scheme == .dark
        func path(_ points: [(Int, Int)]) -> Path {
            var p = Path()
            p.addLines(points.map { CGPoint(x: $0.0, y: $0.1) })
            p.closeSubpath()
            return p
        }
        let face = path([(4,5),(6,5),(6,7),(8,7),(8,9),(11,9),(11,10),(21,10),(21,9),(24,9),(24,7),(26,7),(26,5),(28,5),(28,19),(27,19),(27,22),(25,22),(25,24),(22,24),(22,26),(10,26),(10,24),(7,24),(7,22),(5,22),(5,19),(4,19)])
        context.fill(face, with: .color(dark ? palette.surface : palette.ink))
        context.stroke(face, with: .color(dark ? palette.ink : palette.surface), lineWidth: 1.6)
        for x in [9, 19] {
            context.fill(path([(x,17),(x+1,17),(x+1,15),(x+2,15),(x+2,14),(x+3,14),(x+3,15),(x+4,15),(x+4,17),(x+3,17),(x+3,16),(x+1,16),(x+1,17)]),
                         with: .color(dark ? palette.ink : palette.surface))
        }
        context.fill(Path(CGRect(x: 15, y: 20, width: 2, height: 1)), with: .color(palette.accent))
    }
}
