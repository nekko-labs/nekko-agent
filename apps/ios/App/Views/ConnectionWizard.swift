import NekkoKit
import SwiftUI

/// Keep the first decision small; only show setup for the selected route.
struct WelcomeView: View {
    @Environment(AppModel.self) private var app
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @AccessibilityFocusState private var headingFocused: Bool
    @State private var step: Step = .choose

    private enum Step { case choose, cloud, tailscale, direct }
    private enum Destination: Hashable { case pair(localOnly: Bool) }

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Color.clear.frame(height: 0).id("welcome.top").accessibilityHidden(true)
                    if !app.prefs.onboarded { StepLabel(step: 2) }
                    if step == .choose || step == .cloud {
                        ConnectionIllustration()
                            .frame(maxWidth: 380)
                            .frame(maxWidth: .infinity)
                            .padding(.bottom, 26)
                    }
                    panel {
                        Group {
                            switch step {
                            case .choose: choices
                            case .cloud: cloudStep
                            case .tailscale: tailscaleStep
                            case .direct: directStep
                            }
                        }
                        .id(step)
                        .transition(.opacity)
                    }
                    if step == .choose {
                        NavigationLink(value: Route.phoneModels) {
                            Label(app.phone.available ? String(localized: "Or use a model provider on this iPhone")
                                  : String(localized: "Or try a model provider on this iPhone (beta)"), systemImage: "iphone")
                                .frame(minHeight: 44)
                        }
                        .simultaneousGesture(TapGesture().onEnded { if !app.phone.available { app.setPhoneCloudBeta(true) } })
                        .accessibilityIdentifier("welcome.phoneModels")
                    } else {
                        Button { select(.choose) } label: {
                            Label("Connection options", systemImage: "chevron.backward").frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("welcome.back")
                    }
                }
                .frame(maxWidth: 500)
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: step) { _, _ in
                scroll.scrollTo("welcome.top", anchor: .top)
                headingFocused = true
            }
        }
        .navigationDestination(for: Destination.self) { destination in
            switch destination {
            case .pair(let localOnly): PairView(localOnly: localOnly, showGuides: false) {}
            }
        }
        .navigationDestination(for: Route.self) { route in
            switch route {
            case .cloud: CloudView()
            case .syncedChat(let id): SyncedChatView(chatId: id)
            case .phoneModels: PhoneModelsView()
            case .phoneProvider(let id): PhoneProviderDetailView(providerId: id)
            default: EmptyView()
            }
        }
        .toolbar {
            if !app.prefs.onboarded {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip") { app.prefs.onboarded = true }.accessibilityIdentifier("firstRun.skip")
                }
            }
        }
        .background { AppBackdrop() }
    }

    private func select(_ next: Step) {
        withAnimation(.easeOut(duration: 0.2)) { step = next }
    }

    private func panel<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 16, content: content)
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 20))
            .overlay(alignment: .top) {
                if step == .choose || step == .cloud {
                    WizardMascot(happy: step == .cloud)
                        .frame(width: 64, height: 60)
                        .offset(y: -50)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 8) {
            heading("Connect your iPhone")
            detail("Choose how to reach your computers.")
            Button { select(.cloud) } label: {
                choice("Nekko Cloud", "Recommended for secure, reliable access from anywhere.", icon: "lock.icloud")
                    .foregroundStyle(palette.onAccent)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("welcome.cloud")
            Button { select(.tailscale) } label: {
                choice("Tailscale", "Pair over your private tailnet.", icon: "point.3.connected.trianglepath.dotted")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("welcome.tailscale")
            Button { select(.direct) } label: {
                choice("Direct Connect", "Same network. No internet required.", icon: "wifi")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("welcome.direct")
        }
    }

    private var cloudStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Nekko Cloud")
            detail("Sign in with the account you use on your computers. No pairing code needed.")
            NavigationLink(value: Route.cloud) {
                Label(cloud.phase == .signedOut ? String(localized: "Sign in to Nekko Cloud") : String(localized: "Open Nekko Cloud"), systemImage: "lock.icloud")
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .foregroundStyle(palette.onAccent)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("welcome.cloud.continue")
        }
    }

    private var tailscaleStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Pair over Tailscale")
            TailscaleGuide()
            pairButton("Pair with your computer", localOnly: false)
        }
    }

    private var directStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            heading("Direct Connect")
            detail("Connect your iPhone and computer to the same trusted local network.")
            detail("On the computer, open Settings → Remote access. Under Use your own relay, enter the private address of a relay running on that network, then connect.")
            detail("Choose Pair a device, then scan the code or paste the link here.")
            pairButton("Pair on this network", localOnly: true)
        }
    }

    private func pairButton(_ title: LocalizedStringKey, localOnly: Bool) -> some View {
        NavigationLink(value: Destination.pair(localOnly: localOnly)) {
            Label(title, systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(palette.onAccent)
        }
        .buttonStyle(.borderedProminent)
        .accessibilityIdentifier("welcome.pair")
    }

    private func heading(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.title2.bold()).foregroundStyle(palette.ink)
            .accessibilityAddTraits(.isHeader)
            .accessibilityFocused($headingFocused)
    }

    private func detail(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.subheadline).foregroundStyle(palette.inkSoft)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func choice(_ title: LocalizedStringKey, _ description: LocalizedStringKey, icon: String) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: icon).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline)
                Text(description).font(.subheadline)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Image(systemName: "chevron.forward").font(.caption).accessibilityHidden(true)
        }
        .padding(8)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A phone sends data through a golden Nekko Cloud to three computers.
private struct ConnectionIllustration: View {
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    private var flows: Bool { !reduceMotion && scenePhase == .active }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !flows)) { timeline in
            let phase = flows ? timeline.date.timeIntervalSinceReferenceDate
                .truncatingRemainder(dividingBy: 1.5) * 6 : 0
            Canvas { context, size in
                let scale = min(size.width / 300, size.height / 110)
                var ctx = context
                ctx.translateBy(x: (size.width - 300 * scale) / 2, y: (size.height - 110 * scale) / 2)
                ctx.scaleBy(x: scale, y: scale)
                let links = Path { p in
                    p.move(to: CGPoint(x: 59, y: 55))
                    p.addLine(to: CGPoint(x: 106, y: 55))
                    for y in [22.0, 55, 88] {
                        p.move(to: CGPoint(x: 194, y: 55))
                        p.addLine(to: CGPoint(x: 204, y: 55))
                        if y != 55 { p.addLine(to: CGPoint(x: 204, y: y)) }
                        p.addLine(to: CGPoint(x: 237, y: y))
                    }
                }
                ctx.stroke(links, with: .color(palette.inkSoft.opacity(0.48)),
                           style: StrokeStyle(lineWidth: 1, lineCap: .round, dash: [1, 2]))
                if flows {
                    ctx.stroke(links, with: .color(palette.ink.opacity(0.45)),
                               style: StrokeStyle(lineWidth: 1.4, lineCap: .round, dash: [2, 7], dashPhase: -phase))
                }
                let cloud = Path { p in
                    p.move(to: CGPoint(x: 124, y: 78))
                    p.addCurve(to: CGPoint(x: 121, y: 40), control1: CGPoint(x: 97, y: 78), control2: CGPoint(x: 96, y: 43))
                    p.addCurve(to: CGPoint(x: 146, y: 20), control1: CGPoint(x: 124, y: 27), control2: CGPoint(x: 134, y: 20))
                    p.addCurve(to: CGPoint(x: 173, y: 39), control1: CGPoint(x: 159, y: 20), control2: CGPoint(x: 169, y: 28))
                    p.addCurve(to: CGPoint(x: 176, y: 78), control1: CGPoint(x: 205, y: 39), control2: CGPoint(x: 205, y: 78))
                    p.closeSubpath()
                }
                let gold = Color(red: 0.97, green: 0.77, blue: 0.34)
                let goldInk = Color(red: 0.33, green: 0.19, blue: 0.08)
                ctx.fill(cloud, with: .linearGradient(
                    Gradient(colors: [Color(red: 1, green: 0.89, blue: 0.56), gold]),
                    startPoint: CGPoint(x: 150, y: 20), endPoint: CGPoint(x: 150, y: 78)))
                ctx.stroke(cloud, with: .color(Color(red: 0.66, green: 0.39, blue: 0.10)),
                           style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))

                func draw(_ text: Text, x: CGFloat, y: CGFloat, color: Color) {
                    var symbol = ctx.resolve(text)
                    symbol.shading = .color(color)
                    ctx.draw(symbol, at: CGPoint(x: x, y: y))
                }
                func icon(_ name: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, color: Color) {
                    draw(Text(Image(systemName: name)).font(.system(size: size, weight: .light)), x: x, y: y, color: color)
                }
                icon("iphone", 43, 55, 45, color: palette.ink)
                icon("lock.fill", 150, 43, 17, color: goldInk)
                draw(Text(verbatim: "Nekko").font(.system(size: 14, weight: .bold)), x: 150, y: 62, color: goldInk)
                icon("desktopcomputer", 256, 22, 28, color: palette.ink)
                icon("laptopcomputer", 256, 55, 28, color: palette.ink)
                icon("server.rack", 256, 88, 25, color: palette.ink)
            }
        }
        .frame(height: 110)
        .accessibilityHidden(true)
    }
}

/// Discrete idle poses; no animation clock when hidden or reduced.
private struct WizardMascot: View {
    var happy: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var eyeOffset: CGFloat = 0
    @State private var blink = false

    private var idleMotion: Bool { !happy && !reduceMotion && scenePhase == .active }

    var body: some View {
        GreetingCatFace(happy: happy, blink: idleMotion && blink, eyeOffset: idleMotion ? eyeOffset : 0)
            .task(id: idleMotion) {
                eyeOffset = 0
                blink = false
                guard idleMotion else { return }
                do {
                    while !Task.isCancelled {
                        try await Task.sleep(for: .seconds(2))
                        eyeOffset = -2
                        try await Task.sleep(for: .milliseconds(900))
                        eyeOffset = 0
                        try await Task.sleep(for: .milliseconds(1300))
                        blink = true
                        try await Task.sleep(for: .milliseconds(140))
                        blink = false
                        try await Task.sleep(for: .milliseconds(1200))
                        eyeOffset = 2
                        try await Task.sleep(for: .seconds(1))
                        eyeOffset = 0
                        try await Task.sleep(for: .seconds(3))
                    }
                } catch { /* A selection, leaving the screen or Reduce Motion cancels the sequence. */ }
            }
    }
}
