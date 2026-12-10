import NekkoKit
import NekkoProtocol
import SwiftUI

/// One quiet line under the model (#2923; nekko-designs/iphone-new-chat-design.html §3): a 3pt meter
/// and the tightest window's words, faint below 75%, the warning colour from 75%, danger when reached.
struct LimitLineView: View {
    let line: LimitLine
    /// At the limit, a link to pick another model.
    var switchModel: (() -> Void)?
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            Text("\(shortLabel) limit").font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
            Capsule().fill(palette.line).frame(width: 28, height: 3)
                .overlay(alignment: .leading) {
                    Capsule().fill(tint).frame(width: 28 * CGFloat(min(100, line.percent)) / 100, height: 3)
                }
                .accessibilityHidden(true)
            Text(words).font(.caption.monospacedDigit()).foregroundStyle(line.level == .quiet ? palette.inkSoft : tint).lineLimit(1)
            if line.level == .reached, let switchModel {
                Button("Switch model", action: switchModel).font(.caption.weight(.semibold)).foregroundStyle(palette.accent)
                    .accessibilityIdentifier("limitLine.switchModel")
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 24)
        .animation(.easeOut(duration: 0.26), value: line)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("limitLine")
    }

    private var tint: Color {
        switch line.level {
        case .quiet: palette.inkFaint
        case .near: palette.warning
        case .reached: palette.danger
        }
    }

    /// "Current session" reads as "Session": the line is short (#2923 follow-up).
    private var shortLabel: String {
        let label = line.window.label
        let trimmed = label.lowercased().hasPrefix("current ") ? String(label.dropFirst(8)) : label
        return trimmed.prefix(1).uppercased() + trimmed.dropFirst()
    }

    /// "54% · resets 13:30", or "reached · resets 13:30".
    private var words: String {
        let main = line.level == .reached ? String(localized: "reached") : "\(line.percent)%"
        guard let reset = line.window.resetAt, reset > 0 else { return main }
        let time = Date(timeIntervalSince1970: Double(reset) / 1000).formatted(date: .omitted, time: .shortened)
        return String(localized: "\(main) · resets \(time)")
    }
}

/// The limit line for one of this iPhone's providers, from the rate-limit headers of its last answer
/// (kept in memory only). Rechecked every few seconds, so a budget past its reset reads as unused.
struct PhoneLimitLine: View {
    let providerId: String?
    var switchModel: (() -> Void)?
    @Environment(PhoneChats.self) private var phone

    var body: some View {
        if let providerId, let limits = phone.rateLimits[providerId] {
            TimelineView(.periodic(from: .now, by: 5)) { context in
                if let line = LimitLine.tightest(limits.providerLimits(now: Int64(context.date.timeIntervalSince1970 * 1000))) {
                    LimitLineView(line: line, switchModel: switchModel)
                }
            }
            .transition(.opacity)
        }
    }
}

/// The limit line for a provider on the active computer: `limits:get`, asked again every 30 seconds
/// while it shows. Nothing until the computer reports a window. A Claude plan chat on Fable adds
/// how the plan pays for it (#2465, the desktop's composer note): close to its weekly cap, or on
/// usage credits. Informs; never blocks.
struct ComputerLimitLine: View {
    let providerId: String?
    /// The chat's model, for scoped windows and the plan note.
    var modelId: String?
    var switchModel: (() -> Void)?
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    private struct Selection: Equatable {
        let computerId: String?
        let providerId: String?
        let modelId: String?
        let online: Bool
    }

    @State private var reading: (Selection, ProviderLimits?)?

    private var selection: Selection {
        Selection(computerId: store.activeId, providerId: providerId, modelId: modelId, online: store.conn == .online)
    }

    private var limits: ProviderLimits? { reading?.0 == selection ? reading?.1 : nil }

    private var planNotice: ClaudePlanNotice? {
        guard let providerId, let modelId, modelId != autoModelId,
              let provider = store.providers.first(where: { $0.id == providerId }), provider.isClaudeLogin else { return nil }
        return ClaudePlan.notice(modelId: modelId, plan: provider.account?.plan, limits: limits, now: Int64(Date().timeIntervalSince1970 * 1000))
    }

    var body: some View {
        let selection = selection
        VStack(alignment: .leading, spacing: 2) {
            if let line = LimitLine.tightest(limits, modelId: modelId) { LimitLineView(line: line, switchModel: switchModel).transition(.opacity) }
            if let notice = planNotice {
                Text(notice.text).font(.caption).foregroundStyle(notice.kind == "near-limit" ? palette.warning : palette.inkSoft)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("composer.planNotice")
            }
        }
        .animation(.easeOut(duration: 0.16), value: limits == nil)
        .task(id: selection) { await watch(selection) }
    }

    private func watch(_ selection: Selection) async {
        guard !Task.isCancelled, selection == self.selection,
              let providerId = selection.providerId, selection.online, let remote = try? store.remote() else { return }
        reading = nil
        while !Task.isCancelled && selection == self.selection {
            let value = try? await remote.call(Channels.limitsGet, [.string(providerId)])
            guard !Task.isCancelled, selection == self.selection else { return }
            reading = (selection, ProviderLimits.from(value))
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
        }
    }
}
