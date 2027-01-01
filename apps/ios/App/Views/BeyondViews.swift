import NekkoKit
import NekkoProtocol
import SwiftUI

/// Fleet and Automations as one flow map, or the office welcome while the computer has no automations yet.
struct AutomationsView: View {
    @Environment(ComputersStore.self) private var store
    @State private var model: AutomationsModel?
    @State private var waiting: WaitingAutomationsModel?
    @State private var map: AutomationMapModel?
    @State private var allocation: FleetAllocationModel?

    @AppStorage("automation_office_dismissed") private var officeDismissed = false
    @State private var showExamples = false

    private var canShowOffice: Bool {
        guard let model else { return false }
        // A computer from before these automations has to be updated first, which only the map says.
        return model.loaded && !model.loading && model.error == nil && model.isEmpty && map?.computerIsOlder != true
    }

    var body: some View {
        Group {
            if canShowOffice && (!officeDismissed || showExamples) {
                AutomationOfficeWelcome(pausedNote: model?.paused == true ? AutomationMapView.pausedNote(store) : nil) {
                    officeDismissed = true
                    showExamples = false
                }
            } else if let map {
                AutomationMapView(model: map, waiting: waiting, allocation: allocation, mic: !ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("-uiTestAutomation") },
                                  onExamples: canShowOffice ? { showExamples = true } : nil)
            } else {
                // Something must be here: a task on an empty view never runs, and it is what makes the map.
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .appBackground()
        .navigationTitle("Automations")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if model == nil { model = AutomationsModel(store: store) }
            if waiting == nil { waiting = WaitingAutomationsModel(store: store) }
            if map == nil { map = AutomationMapModel(store: store) }
            if allocation == nil { allocation = FleetAllocationModel(store: store) }
            waiting?.follow()
            async let questions: Void? = waiting?.load()
            async let list: Void? = model?.load()
            _ = await (questions, list)
        }
        .onDisappear { waiting?.unfollow() }
    }
}

/// What was used, by where it came from (#1773): each paired computer and this
/// iPhone's own chats, and within each, subscriptions (with their limits) before
/// pay-per-token API use. An All places total on top. Read only.
struct UsageView: View {
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @State private var model: FleetUsageModel?

    var body: some View {
        List {
            if let model { content(model) }
        }
        .listStyle(.insetGrouped)
        .appBackground()
        .navigationTitle("Usage and limits")
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if model?.loaded != true { ProgressView() } }
        .pawRefreshable { await model?.load() }
        .task {
            if model == nil { model = FleetUsageModel(store: store, phone: phone) }
            await model?.load()
        }
        .accessibilityIdentifier("usage.view")
    }

    @ViewBuilder private func content(_ model: FleetUsageModel) -> some View {
        if model.loaded && model.places.isEmpty {
            Text("No usage recorded yet.").font(.subheadline).foregroundStyle(palette.inkSoft)
        }
        if model.places.count > 1 && model.places.contains(where: { $0.summary != nil }) {
            let t = model.total
            Section {
                LabeledContent("Tokens", value: Self.tokens(t.tokens))
                LabeledContent("On a subscription", value: Self.tokens(t.subscriptionTokens))
                LabeledContent("API", value: Self.tokens(t.apiTokens))
                if model.places.contains(where: { $0.priced && $0.summary != nil }) {
                    LabeledContent("Estimated API spend", value: Self.money(t.apiCost))
                }
                if model.places.contains(where: { !$0.online && $0.summary == nil }) {
                    Text("Totals include only places with available usage.").font(.footnote).foregroundStyle(palette.inkSoft)
                } else if t.offline > 0 {
                    Text("Some places are offline: their last numbers are counted.").font(.footnote).foregroundStyle(palette.inkSoft)
                }
            } header: { SectionTitle(String(localized: "All places")) }
                .accessibilityIdentifier("usage.total")
        }
        ForEach(model.places) { place in
            UsagePlaceSection(usage: place, place: chatPlace(place))
        }
    }

    private func chatPlace(_ p: UsagePlace) -> ChatPlace {
        if p.kind == .phone { return ChatPlace.phonePlace }
        return ChatPlace.of(p.id, store: store) ?? ChatPlace(id: p.id, name: p.name, color: Int(ComputerColors.computer(at: 0)))
    }

    static func tokens(_ n: Int64) -> String { n.formatted(.number.notation(.compactName)) }
    static func money(_ x: Double) -> String { x.formatted(.currency(code: "USD")) }
}

/// One place's usage: its subscriptions and their limits, then its API use, then its recent days.
private struct UsagePlaceSection: View {
    let usage: UsagePlace
    let place: ChatPlace
    @Environment(\.palette) private var palette
    @State private var showDays = false

    var body: some View {
        Section {
            status
            if let m = usage.summary?.spending {
                Subheading(text: m.month + " · UTC")
                LabeledContent("API spending", value: UsageView.money(m.reportedUsd + m.estimatedUsd + (m.peerUsd ?? 0)))
                if let peers = m.peerUsd {
                    LabeledContent("Other computers", value: UsageView.money(peers))
                }
                LabeledContent("Reported", value: UsageView.money(m.reportedUsd))
                LabeledContent("Estimated", value: UsageView.money(m.estimatedUsd))
                if let cap = m.limitUsd {
                    LabeledContent("Monthly limit", value: UsageView.money(cap))
                    if let percent = m.alertPercent {
                        Text("Monthly spending reached the \(percent)% threshold.").foregroundStyle(palette.warning)
                    }
                }
                if (m.unpricedRecords ?? 0) > 0 { Text("Some prices are unavailable.").foregroundStyle(palette.inkSoft) }
                Subheading(text: String(localized: "Estimated savings"))
                LabeledContent("Prompt caching", value: UsageView.money(m.cacheNetUsd))
                LabeledContent("Code mode", value: UsageView.money(m.codeModeNetUsd))
                LabeledContent("GPU electricity", value: m.gpuElectricityUsd.map(UsageView.money) ?? String(localized: "Not counted"))
            }
            if !usage.plans.isEmpty || !usage.subscriptionModels.isEmpty {
                Subheading(text: String(localized: "Subscriptions"))
                ForEach(usage.plans) { plan in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(plan.title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                        ForEach(plan.limits.windows) { w in LimitBar(window: w) }
                        if plan.limits.windows.isEmpty {
                            Text("No limits reported.").font(.footnote).foregroundStyle(palette.inkSoft)
                        }
                    }
                    .padding(.vertical, 2)
                }
                ForEach(usage.subscriptionModels) { m in
                    LabeledContent(m.model, value: UsageView.tokens(m.tokens))
                }
            }
            if !usage.apiGroups.isEmpty || (usage.apiCost ?? 0) > 0 {
                Subheading(text: String(localized: "API"))
                ForEach(usage.apiGroups) { group in
                    if let label = group.label {
                        Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                    }
                    ForEach(group.models) { m in
                        LabeledContent(m.model, value: usage.priced ? "\(UsageView.tokens(m.tokens)) · \(UsageView.money(m.cost))" : UsageView.tokens(m.tokens))
                    }
                }
                if let cost = usage.apiCost {
                    LabeledContent("Estimated API spend", value: UsageView.money(cost))
                }
            }
            if let days = usage.summary?.days, !days.isEmpty {
                DisclosureGroup(isExpanded: $showDays) {
                    ForEach(days.reversed()) { d in
                        LabeledContent(d.date, value: usage.priced ? "\(UsageView.tokens(d.tokens)) · \(UsageView.money(d.cost))" : UsageView.tokens(d.tokens))
                    }
                } label: {
                    Text("Recent days").font(.subheadline).foregroundStyle(palette.ink)
                }
            }
            if usage.kind == .phone && usage.summary != nil {
                Text("Counted from each provider’s replies, in tokens only. It stays on \(place.name).")
                    .font(.footnote).foregroundStyle(palette.inkSoft)
            }
        } header: {
            HStack(spacing: 6) {
                PlaceMark(place: place, size: 14)
                Text(place.name).foregroundStyle(palette.inkSoft).lineLimit(1)
                Spacer(minLength: 8)
                if !usage.online {
                    Text("Offline").font(.caption.weight(.semibold)).foregroundStyle(palette.warning).textCase(nil)
                }
            }
            .accessibilityElement(children: .combine)
        }
        .accessibilityIdentifier("usage.place")
    }

    @ViewBuilder private var status: some View {
        if let e = usage.error {
            Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
        }
        if !usage.online, let date = usage.lastReadAt {
            Text("Last updated \(date.formatted(date: .abbreviated, time: .shortened))")
                .font(.footnote).foregroundStyle(palette.inkSoft)
        } else if !usage.online {
            Text("Usage will appear when this computer reconnects.").font(.footnote).foregroundStyle(palette.inkSoft)
        } else if usage.isEmpty {
            Text("No usage recorded yet.").font(.footnote).foregroundStyle(palette.inkSoft)
        }
    }
}

/// A group's name inside a place's section: Subscriptions or API.
private struct Subheading: View {
    let text: String
    @Environment(\.palette) private var palette
    var body: some View {
        Text(text).font(.footnote.weight(.bold)).foregroundStyle(palette.accent)
            .accessibilityAddTraits(.isHeader)
    }
}

struct LimitBar: View {
    let window: ProviderLimits.Window
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(window.label).font(.subheadline).foregroundStyle(palette.ink)
                Spacer()
                Text("\(Int(window.usedPercent.rounded()))% used").font(.subheadline.monospacedDigit()).foregroundStyle(color)
            }
            ProgressView(value: window.usedPercent, total: 100).tint(color)
            if let reset = window.resetAt, reset > 0 {
                Text("Resets \(Date(timeIntervalSince1970: Double(reset) / 1000), format: .relative(presentation: .named))")
                    .font(.caption).foregroundStyle(palette.inkFaint)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var color: Color {
        if window.limited { return palette.danger }
        return window.status == "warning" || window.usedPercent >= 80 ? palette.warning : palette.success
    }
}

/// A list section's title in the palette's secondary ink: the system grey only nearly passed contrast on the paper background.
/// A group heading as the desktop's Agents panel draws them since #940: larger,
/// in the accent, with the active and done counts on the right.
struct GroupHeading: View {
    let text: String
    let count: String
    @Environment(\.palette) private var palette
    init(_ text: String, count: String = "") { self.text = text; self.count = count }
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(text).font(.subheadline.weight(.bold)).foregroundStyle(palette.accent).textCase(nil)
            Spacer(minLength: 8)
            if !count.isEmpty { Text(count).font(.caption).foregroundStyle(palette.inkFaint).textCase(nil) }
        }
        .padding(.top, 6)
        .accessibilityElement(children: .combine)
    }
}

struct SectionTitle: View {
    let text: String
    @Environment(\.palette) private var palette
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).foregroundStyle(palette.inkSoft) }
}
