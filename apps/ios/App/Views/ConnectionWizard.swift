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
                            .padding(.bottom, 20)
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

/// A static, theme-aware topology: one phone, a locked cloud, and three computers.
private struct ConnectionIllustration: View {
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 0) {
            Canvas { context, size in
                let scale = min(size.width / 300, size.height / 110)
                var ctx = context
                ctx.translateBy(x: (size.width - 300 * scale) / 2, y: (size.height - 110 * scale) / 2)
                ctx.scaleBy(x: scale, y: scale)
                let link = Path { p in
                    p.move(to: CGPoint(x: 59, y: 55)); p.addLine(to: CGPoint(x: 120, y: 55))
                    p.move(to: CGPoint(x: 179, y: 55)); p.addLine(to: CGPoint(x: 204, y: 55))
                    p.move(to: CGPoint(x: 204, y: 22)); p.addLine(to: CGPoint(x: 204, y: 88))
                    for y in [22.0, 55, 88] {
                        p.move(to: CGPoint(x: 204, y: y)); p.addLine(to: CGPoint(x: 237, y: y))
                    }
                }
                ctx.stroke(link, with: .color(palette.running), style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [2, 4]))
                func icon(_ name: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, color: Color) {
                    let text = Text(Image(systemName: name)).font(.system(size: size, weight: .light))
                    var symbol = ctx.resolve(text)
                    symbol.shading = .color(color)
                    ctx.draw(symbol, at: CGPoint(x: x, y: y))
                }
                icon("iphone", 43, 55, 45, color: palette.ink)
                icon("lock.icloud", 149, 52, 48, color: palette.running)
                icon("desktopcomputer", 256, 22, 28, color: palette.ink)
                icon("laptopcomputer", 256, 55, 28, color: palette.ink)
                icon("server.rack", 256, 88, 25, color: palette.ink)
            }
            .frame(height: 110)
            Text("Nekko Cloud").font(.caption.weight(.medium)).foregroundStyle(palette.inkSoft)
        }
        .accessibilityHidden(true)
    }
}

/// Discrete poses with smooth gaze changes; no animation clock when hidden or reduced.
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
                        withAnimation(.easeOut(duration: 0.2)) { eyeOffset = -2 }
                        try await Task.sleep(for: .milliseconds(900))
                        withAnimation(.easeOut(duration: 0.2)) { eyeOffset = 0 }
                        try await Task.sleep(for: .milliseconds(1300))
                        blink = true
                        try await Task.sleep(for: .milliseconds(140))
                        blink = false
                        try await Task.sleep(for: .milliseconds(1200))
                        withAnimation(.easeOut(duration: 0.2)) { eyeOffset = 2 }
                        try await Task.sleep(for: .seconds(1))
                        withAnimation(.easeOut(duration: 0.2)) { eyeOffset = 0 }
                        try await Task.sleep(for: .seconds(3))
                    }
                } catch { /* A selection, leaving the screen or Reduce Motion cancels the sequence. */ }
            }
    }
}
