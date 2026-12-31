import NekkoKit
import NekkoProtocol
import SwiftUI

/// Customize > Tone: one Nekko at a time, swiped or tapped, and one reply that changes with it.
/// A pick goes to the connected computer and to chats that run on this iPhone (`ToneScope`).
struct TonePager: View {
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    /// The drawing in the middle, which leads the saved tone until the swipe settles.
    @State private var centered: PhoneTone?
    @State private var plays: [PhoneTone: Int] = [:]
    @State private var saving: Task<Void, Never>?
    @State private var error: String?

    private static let width: CGFloat = 220
    @ScaledMetric(relativeTo: .headline) private var nameHeight: CGFloat = 24

    private var scope: ToneScope {
        .of(computer: store.active?.name, online: store.conn == .online, settings: store.pcSettings, phoneChats: phone.available)
    }
    /// The computer's own tone when it says one, else this iPhone's.
    private var saved: PhoneTone { scope.reachesComputer ? PhoneTone(rawValue: store.pcSettings.agentTone ?? "") ?? .standard : phone.tone }
    private var shown: PhoneTone { centered ?? saved }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            pager
            pips
            // Right under the drawing that went back; below the sample it would be off the screen.
            if let error {
                Text(error).font(.footnote).foregroundStyle(palette.danger).padding(.bottom, 16)
                    .accessibilityIdentifier("customize.tone.error")
            }
            sample
            Text(Self.words(scope)).font(.footnote).foregroundStyle(palette.inkFaint)
                .padding(.top, 12)
                .accessibilityIdentifier("customize.tone.scope")
        }
        .onAppear { if centered == nil { centered = saved } }
        // The computer's answer arrived, or its tone changed there: show it, unless a pick is on its way.
        .onChange(of: saved) { _, now in if saving == nil, centered != now { centered = now } }
        .onChange(of: centered) { was, now in
            guard let now, was != nil else { return }
            if !reduceMotion { plays[now, default: 0] += 1 }
            settle(now)
        }
        .onDisappear { if saving != nil { commit(shown) } }
    }

    private var pager: some View {
        GeometryReader { g in
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(PhoneTone.allCases, id: \.self) { tone in
                        let on = tone == shown
                        Button { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.26)) { centered = tone } } label: {
                            VStack(spacing: 10) {
                                ToneArt(tone: tone, plays: plays[tone] ?? 0)
                                    .opacity(on ? 1 : 0.4).scaleEffect(on ? 1 : 0.8)
                                Text(Self.name(tone)).font(.headline).foregroundStyle(on ? palette.accent : palette.inkFaint)
                                    .lineLimit(1).minimumScaleFactor(0.6)
                            }
                            .padding(.horizontal, 14).padding(.top, 12)
                            .frame(width: Self.width)
                            .contentShape(Rectangle())
                            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: on)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .accessibilityIdentifier("customize.tone.\(tone.rawValue)")
                    }
                }
                .scrollTargetLayout()
            }
            .contentMargins(.horizontal, max(0, (g.size.width - Self.width) / 2), for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $centered, anchor: .center)
            .scrollIndicators(.hidden)
        }
        .frame(height: 152 + nameHeight)
        // To the page's edges, so the neighbours show on both sides.
        .padding(.horizontal, -20)
        .disabled(!scope.canPick)
        .opacity(scope.canPick ? 1 : 0.5)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Tone")
        .accessibilityIdentifier("customize.tone")
    }

    private var pips: some View {
        HStack(spacing: 8) {
            ForEach(PhoneTone.allCases, id: \.self) { tone in
                Circle().fill(tone == shown ? palette.accent : palette.inkFaint.opacity(0.4)).frame(width: 6, height: 6)
            }
        }
        .animation(.easeOut(duration: 0.2), value: shown)
        .frame(maxWidth: .infinity)
        .padding(.top, 8).padding(.bottom, 16)
        .accessibilityHidden(true)
    }

    private var sample: some View {
        VStack(alignment: .leading, spacing: 12) {
            SampleAsk(text: String(localized: "Can I freeze cooked rice?"))
            // All five share one place, so the page keeps its height as they change.
            ZStack(alignment: .topLeading) {
                ForEach(PhoneTone.allCases, id: \.self) { tone in
                    Text(Self.reply(tone)).foregroundStyle(palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .opacity(tone == shown ? 1 : 0)
                        .offset(y: tone == shown || reduceMotion ? 0 : 4)
                        .accessibilityHidden(tone != shown)
                }
            }
            .animation(.easeOut(duration: 0.2), value: shown)
        }
    }

    /// Save once the swipe has settled, not on every drawing it passes.
    private func settle(_ tone: PhoneTone) {
        saving?.cancel()
        guard tone != saved || (phone.available && tone != phone.tone) else { saving = nil; return }
        saving = Task {
            try? await Task.sleep(for: .milliseconds(450))
            if !Task.isCancelled { commit(tone) }
        }
    }

    private func commit(_ tone: PhoneTone) {
        let scope = scope, before = phone.tone
        saving?.cancel()
        guard scope.canPick else { saving = nil; centered = saved; return }
        error = nil
        if phone.available { phone.setTone(tone) }
        guard scope.reachesComputer, case .computer(let name, _) = scope else { saving = nil; return }
        saving = Task {
            do {
                try await store.updatePcSettings(PcSettings.patch(tone: tone.rawValue))
                if !Task.isCancelled { saving = nil }
            } catch {
                // A newer pick replaced this one and decides what shows.
                guard !Task.isCancelled else { return }
                saving = nil
                if phone.available { phone.setTone(before) }
                self.error = String(localized: "\(name) didn’t take the tone. \(error.localizedDescription)")
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.26)) { centered = saved }
            }
        }
    }

    static func name(_ tone: PhoneTone) -> String {
        switch tone {
        case .standard: String(localized: "Default")
        case .friendly: String(localized: "Friendly")
        case .professional: String(localized: "Professional")
        case .concise: String(localized: "Concise")
        case .explanatory: String(localized: "Explanatory")
        }
    }

    /// One question, answered in each tone: the desktop's fixed texts, not a model's.
    static func reply(_ tone: PhoneTone) -> String {
        switch tone {
        case .standard: String(localized: "Yes. Cool the rice quickly, freeze it the same day, and use it within a month. Reheat it until it is steaming hot.")
        case .friendly: String(localized: "You can, and future you will be so glad! Cool it quickly, pop it in the freezer the same day, and you have an easy side ready for the next month. Just reheat it until it’s steaming.")
        case .professional: String(localized: "Yes. Cool the rice promptly and freeze it the same day in sealed portions. Use within one month, and reheat until steaming throughout.")
        case .concise: String(localized: "Yes. Cool fast, freeze same day, use within a month. Reheat until steaming.")
        case .explanatory: String(localized: "Yes, and speed is what matters. Rice can carry spores that grow while it sits warm, and freezing stops them. So cool it fast (a thin layer on a tray works well), freeze it the same day, and reheat until steaming. For example, rice from dinner should be in the freezer before bed.")
        }
    }

    static func words(_ scope: ToneScope) -> String {
        switch scope {
        case .computer(let pc, phone: true): String(localized: "Used by \(pc) and chats that run on this iPhone.")
        case .computer(let pc, phone: false): String(localized: "Used by \(pc).")
        case .outdated(let pc, phone: true): String(localized: "\(pc) needs an update to take its tone from here. Used by chats that run on this iPhone.")
        case .outdated(let pc, phone: false): String(localized: "\(pc) needs an update to take its tone from here.")
        case .offline(let pc, phone: true): String(localized: "\(pc) isn’t connected, so this changes only chats that run on this iPhone.")
        case .offline(let pc, phone: false): String(localized: "Connect to \(pc) to change its tone.")
        case .none(phone: true): String(localized: "Used by chats that run on this iPhone.")
        case .none(phone: false): String(localized: "Pair a computer to choose its tone.")
        }
    }
}

/// The person's side of a sample chat.
struct SampleAsk: View {
    let text: String
    var small = false
    @Environment(\.palette) private var palette

    var body: some View {
        Text(text).font(small ? .subheadline : .body).foregroundStyle(palette.ink)
            .padding(.horizontal, small ? 12 : 14).padding(.vertical, small ? 7 : 9)
            .background(palette.accent.opacity(0.16), in: RoundedRectangle(cornerRadius: 20))
            .padding(.leading, 48)
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
