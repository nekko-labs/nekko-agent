import NekkoKit
import NekkoProtocol
import SwiftUI

/// The values the Chats panel presents. They come from the same usage and monitor
/// models as the full Usage and Monitors screens, reduced here so the floating
/// surface has one stable, testable state for live, stale and unavailable data.
@MainActor
struct UsageHardwareSnapshot: Equatable {
    var computer: String
    var online: Bool
    var usageLoaded: Bool
    var usagePlaces: Int
    var tokens: Int64
    var subscriptionTokens: Int64
    var apiTokens: Int64
    var apiCost: Double
    var offlinePlaces: Int
    var hardwareLoaded: Bool
    var hardwareError: String?
    var cpu: Double?
    var memory: Double?
    var gpu: Double?
    var memoryDetail: String?
    var loadedModels: Int

    init(usage: FleetUsageModel?, hardware: HardwareMonitorModel?, computer: String, online: Bool) {
        let total = usage?.total
        self.computer = computer
        self.online = online
        usageLoaded = usage?.loaded == true
        usagePlaces = usage?.places.count ?? 0
        tokens = total?.tokens ?? 0
        subscriptionTokens = total?.subscriptionTokens ?? 0
        apiTokens = total?.apiTokens ?? 0
        apiCost = total?.apiCost ?? 0
        offlinePlaces = total?.offline ?? 0
        hardwareLoaded = hardware?.loaded == true
        hardwareError = hardware?.error
        cpu = hardware?.system.map { min(1, max(0, $0.cpuPct / 100)) }
        memory = hardware?.system?.memFraction
        gpu = hardware?.gpu?.devices.compactMap(\.utilizationPct).max().map { min(1, max(0, $0 / 100)) }
        memoryDetail = hardware?.system.flatMap { s in
            s.memTotalMB > 0 ? MonitorFormat.memory(usedMB: s.memUsedMB, totalMB: s.memTotalMB) : nil
        }
        loadedModels = hardware?.engine?.resident.count ?? 0
    }

    init(computer: String, online: Bool, usageLoaded: Bool, usagePlaces: Int, tokens: Int64,
         subscriptionTokens: Int64, apiTokens: Int64, apiCost: Double, offlinePlaces: Int,
         hardwareLoaded: Bool, hardwareError: String? = nil, cpu: Double? = nil,
         memory: Double? = nil, gpu: Double? = nil, memoryDetail: String? = nil,
         loadedModels: Int = 0) {
        self.computer = computer
        self.online = online
        self.usageLoaded = usageLoaded
        self.usagePlaces = usagePlaces
        self.tokens = tokens
        self.subscriptionTokens = subscriptionTokens
        self.apiTokens = apiTokens
        self.apiCost = apiCost
        self.offlinePlaces = offlinePlaces
        self.hardwareLoaded = hardwareLoaded
        self.hardwareError = hardwareError
        self.cpu = cpu
        self.memory = memory
        self.gpu = gpu
        self.memoryDetail = memoryDetail
        self.loadedModels = loadedModels
    }

    var hardwareAvailable: Bool { cpu != nil || memory != nil || gpu != nil }
    var usageValue: String { usageLoaded ? UsageView.tokens(tokens) : String(localized: "Reading…") }
    var accessibilitySummary: String {
        var parts = [usageLoaded ? String(localized: "\(UsageView.tokens(tokens)) tokens") : String(localized: "Usage loading")]
        if let cpu { parts.append(String(localized: "CPU \(percent(cpu))")) }
        if let memory { parts.append(String(localized: "Memory \(percent(memory))")) }
        if let gpu { parts.append(String(localized: "GPU \(percent(gpu))")) }
        if !online { parts.append(String(localized: "\(computer) offline")) }
        else if hardwareLoaded && !hardwareAvailable { parts.append(String(localized: "Hardware unavailable")) }
        return parts.joined(separator: ", ")
    }

    private func percent(_ value: Double) -> String { "\(Int((value * 100).rounded())) percent" }
}

/// A bottom floating panel on Chats. It is expanded by default and collapses
/// into a finger-sized tab on the left, without adding another general-menu item.
struct FloatingUsageHardwarePanel: View {
    let snapshot: UsageHardwareSnapshot
    @Binding var collapsed: Bool
    var openUsage: () -> Void
    var openHardware: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    private var largeText: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        if collapsed { collapsedTab } else { panel }
    }

    private var collapsedTab: some View {
        Button { setCollapsed(false) } label: {
            VStack(spacing: 6) {
                Image(systemName: "chevron.right")
                Text(snapshot.usageLoaded ? snapshot.usageValue : "…")
                    .font(.caption2.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
            }
            .foregroundStyle(palette.accent)
            .frame(width: 48, height: 92)
            .background(surface(UnevenRoundedRectangle(cornerRadii: .init(bottomTrailing: 20, topTrailing: 20), style: .continuous)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Show usage and hardware panel")
        .accessibilityValue(snapshot.accessibilitySummary)
        .accessibilityHint("Expands the panel from the left edge")
        .accessibilityIdentifier("usageHardware.collapsed")
    }

    @ViewBuilder private var panel: some View {
        if largeText {
            // At accessibility sizes nothing truncates: the content wraps and scrolls inside a capped panel.
            // The two actions stay pinned under the scrolling readings so they are always reachable.
            panelShell(VStack(alignment: .leading, spacing: 12) {
                ScrollView { infoContent }.scrollBounceBehavior(.basedOnSize).frame(maxHeight: 340)
                Divider().overlay(palette.line)
                VStack(spacing: 8) { detailButtons }
            }.padding(16))
        } else {
            panelShell(panelContent.padding(16))
        }
    }

    private func panelShell<Content: View>(_ content: Content) -> some View {
        content
            .background(surface(RoundedRectangle(cornerRadius: 24, style: .continuous)))
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("usageHardware.panel")
    }

    private var panelContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            infoContent
            Divider().overlay(palette.line)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { detailButtons }
                VStack(spacing: 8) { detailButtons }
            }
        }
    }

    private var infoContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Usage and hardware").font(.headline).foregroundStyle(palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(status).font(.caption).foregroundStyle(statusColor).lineLimit(largeText ? nil : 2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 8)
                Button { setCollapsed(true) } label: {
                    Image(systemName: "chevron.left")
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.inkSoft)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
                .accessibilityLabel("Collapse usage and hardware panel")
                .accessibilityHint("Leaves a tab on the left edge")
                .accessibilityIdentifier("usageHardware.collapse")
            }
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 16) { usageMetric; hardwareMetrics }
                VStack(alignment: .leading, spacing: 12) { usageMetric; hardwareMetrics }
            }
        }
    }

    @ViewBuilder private var detailButtons: some View {
        Button(action: openUsage) { Text("Usage details").lineLimit(1) }
            .buttonStyle(.bordered).frame(maxWidth: .infinity, minHeight: 44)
            .accessibilityIdentifier("usageHardware.usage")
        Button(action: openHardware) { Text("Hardware details").lineLimit(1) }
            .buttonStyle(.borderedProminent).tint(palette.accent)
            .frame(maxWidth: .infinity, minHeight: 44)
            .disabled(!snapshot.hardwareAvailable)
            .accessibilityHint(snapshot.hardwareAvailable ? "Opens Monitors" : "Live hardware readings are unavailable")
            .accessibilityIdentifier("usageHardware.hardware")
    }

    private var usageMetric: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(snapshot.usagePlaces > 1 ? "All places" : "Usage")
                .font(.caption.weight(.semibold)).foregroundStyle(palette.inkSoft)
            Text(snapshot.usageValue).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(palette.ink)
            if snapshot.usageLoaded {
                Text("\(UsageView.tokens(snapshot.subscriptionTokens)) subscription · \(UsageView.tokens(snapshot.apiTokens)) API")
                    .font(.caption).foregroundStyle(palette.inkSoft).lineLimit(largeText ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                if snapshot.apiCost > 0 {
                    Text("\(UsageView.money(snapshot.apiCost)) estimated API spend")
                        .font(.caption).foregroundStyle(palette.inkFaint)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .frame(minWidth: 116, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Usage")
        .accessibilityValue(usageAccessibilityValue)
    }

    private var hardwareMetrics: some View {
        let layout = largeText ? AnyLayout(WrappingMetrics()) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            CompactHardwareMetric(label: "CPU", fraction: snapshot.cpu)
            CompactHardwareMetric(label: "Memory", fraction: snapshot.memory, detail: snapshot.memoryDetail)
            CompactHardwareMetric(label: "GPU", fraction: snapshot.gpu)
            VStack(spacing: 3) {
                Image(systemName: "cube").font(.caption).foregroundStyle(snapshot.loadedModels > 0 ? palette.accent : palette.inkFaint)
                Text("\(snapshot.loadedModels)").font(.caption.monospacedDigit()).foregroundStyle(palette.ink)
                Text("Models").font(.caption2).foregroundStyle(palette.inkSoft)
            }
            .frame(minWidth: 42)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loaded models")
            .accessibilityValue("\(snapshot.loadedModels)")
        }
        .frame(maxWidth: .infinity, alignment: largeText ? .leading : .trailing)
    }

    private var status: String {
        if !snapshot.online {
            return snapshot.usageLoaded ? String(localized: "\(snapshot.computer) is offline · last usage received")
                : String(localized: "\(snapshot.computer) is offline")
        }
        if let error = snapshot.hardwareError, !snapshot.hardwareAvailable { return error }
        if snapshot.offlinePlaces > 0 { return String(localized: "\(snapshot.computer) live · some usage is last known") }
        return String(localized: "\(snapshot.computer) · live readings")
    }

    private var statusColor: Color {
        !snapshot.online || snapshot.offlinePlaces > 0 ? palette.warning : snapshot.hardwareError == nil ? palette.inkSoft : palette.danger
    }

    private var usageAccessibilityValue: String {
        guard snapshot.usageLoaded else { return String(localized: "Loading") }
        return String(localized: "\(UsageView.tokens(snapshot.tokens)) tokens, \(UsageView.tokens(snapshot.subscriptionTokens)) on subscriptions, \(UsageView.tokens(snapshot.apiTokens)) API, \(UsageView.money(snapshot.apiCost)) estimated API spend")
    }

    private func setCollapsed(_ value: Bool) {
        withAnimation(reduceMotion ? .easeOut(duration: 0.12) : .smooth(duration: 0.24)) { collapsed = value }
        Haptics.tap()
    }

    private func surface<S: InsettableShape>(_ shape: S) -> some View {
        shape.fill(.ultraThinMaterial)
            .overlay(shape.fill(palette.surface.opacity(0.82)))
            .overlay(shape.strokeBorder(palette.line, lineWidth: 0.5))
            .shadow(color: palette.ink.opacity(0.14), radius: 14, y: 6)
    }
}

/// Flows the gauges onto as many rows as the width needs, so large text never squeezes them.
private struct WrappingMetrics: Layout {
    var spacing: CGFloat = 12

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (i, f) in arrange(width: bounds.width, subviews).frames.enumerated() {
            subviews[i].place(at: CGPoint(x: bounds.minX + f.minX, y: bounds.minY + f.minY), proposal: .unspecified)
        }
    }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> (size: CGSize, frames: [CGRect]) {
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, maxX: CGFloat = 0
        var frames: [CGRect] = []
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0, x + s.width > width { x = 0; y += row + spacing; row = 0 }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: s))
            x += s.width + spacing; row = max(row, s.height); maxX = max(maxX, x - spacing)
        }
        return (CGSize(width: maxX, height: y + row), frames)
    }
}

private struct CompactHardwareMetric: View {
    let label: LocalizedStringKey
    let fraction: Double?
    var detail: String?
    @Environment(\.palette) private var palette
    @ScaledMetric(relativeTo: .caption2) private var gauge: CGFloat = 38

    var body: some View {
        VStack(spacing: 3) {
            ZStack {
                Circle().stroke(palette.surface2, lineWidth: 3)
                Circle().trim(from: 0, to: fraction ?? 0)
                    .stroke(tone, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Text(value).font(.caption2.monospacedDigit()).foregroundStyle(palette.ink)
            }
            .frame(width: gauge, height: gauge)
            Text(label).font(.caption2).foregroundStyle(palette.inkSoft).lineLimit(1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(detail.map { "\(value), \($0)" } ?? value)
    }

    private var value: String { fraction.map { "\(Int(($0 * 100).rounded()))%" } ?? "–" }
    private var tone: Color { palette.tone(MonitorTone.of(fraction)) }
}

extension View {
    func floatingUsageHardwarePanel(snapshot: UsageHardwareSnapshot?, collapsed: Binding<Bool>,
                                    openUsage: @escaping () -> Void, openHardware: @escaping () -> Void) -> some View {
        overlay(alignment: .bottomLeading) {
            if let snapshot {
                FloatingUsageHardwarePanel(snapshot: snapshot, collapsed: collapsed, openUsage: openUsage, openHardware: openHardware)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}

#if DEBUG
/// The unchanged production top pill that #3682 replaces on Chats, fed by an
/// isolated computer. This is only for a matched base/head before capture.
struct BaselineHardwarePillFixture: View {
    @State private var store = ComputersStore(
        store: UsageHardwareFixtureSecrets(), makeConnection: { _ in UsageHardwareFixtureConnection() },
        deviceName: { "Test iPhone" }, deriveKey: { _, _ in Data(repeating: 0, count: 32) })
    @State private var monitor: HardwareMonitorModel?
    @State private var expanded = false
    @State private var ready = false

    var body: some View {
        NavigationStack {
            List {
                Section("Needs you") { Label("Finish usage panel", systemImage: "questionmark.circle") }
                Section("Recent") {
                    Label("Prepare release notes", systemImage: "bubble.left")
                    Label("Review sync design", systemImage: "bubble.left")
                }
            }
            .listStyle(.plain)
            .appBackground()
            .navigationTitle("Chats")
            .contentMargins(.top, AgentPillLayer.room(.standard, gauges: monitor), for: .scrollContent)
            .agentPill(gauges: monitor, monitor: monitor, expanded: $expanded)
            .modifier(MonitorFollow(monitor: $monitor, panelOpen: true))
        }
        .environment(store)
        .task {
            store.load()
            _ = try? await store.pair(PairingLink(relayUrl: "ws://localhost:1440", room: "a1b2c3d4e5f60718",
                                                 key: "00112233445566778899aabbccddeeff",
                                                 hostKey: "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE=", pair: "ABCD2345"))
            if let id = store.activeId { store.rename(id, to: "Mac Studio") }
            ready = true
        }
        .accessibilityIdentifier(ready ? "usageHardware.baselineReady" : "usageHardware.baselineLoading")
    }
}

private final class UsageHardwareFixtureSecrets: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func get(_ key: String) -> String? { lock.withLock { values[key] } }
    func set(_ key: String, _ value: String?) { lock.withLock { values[key] = value } }
}

private final class UsageHardwareFixtureConnection: RemoteConnection, @unchecked Sendable {
    func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)?, onEvent: (@Sendable (String, JSONValue) -> Void)?,
                     onWelcome: (@Sendable (WelcomedDevice) -> Void)?) {}
    func connect() {}
    func close() {}
    func nudge() {}
    func reconnect() {}
    func registerPush(token: String) async throws {}
    func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {}
    func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
        switch channel {
        case MonitorChannels.systemStats:
            return ["cpuPct": 34, "cpuCores": 12, "memUsedMB": 43_500, "memTotalMB": 64_000]
        case MonitorChannels.gpuStats:
            return ["totalMB": 64_000, "usedMB": 27_000, "unified": true,
                    "devices": [["name": "Apple GPU", "utilizationPct": 42]]]
        case MonitorChannels.engineStatus:
            return ["installed": true, "running": true,
                    "resident": [["id": "qwen3-8b", "vramBytes": 5_100_000_000]]]
        default: return .null
        }
    }
}

/// Isolated evidence states for #3682. Production Chats constructs the same view
/// from FleetUsageModel and HardwareMonitorModel.
struct FloatingUsageHardwareFixture: View {
    @State private var collapsed = ProcessInfo.processInfo.arguments.contains("-usageHardwareCollapsed")
    private var offline: Bool { ProcessInfo.processInfo.arguments.contains("-usageHardwareOffline") }

    var body: some View {
        NavigationStack {
            List {
                Section("Needs you") { Label("Finish usage panel", systemImage: "questionmark.circle") }
                Section("Recent") {
                    Label("Prepare release notes", systemImage: "bubble.left")
                    Label("Review sync design", systemImage: "bubble.left")
                }
            }
            .listStyle(.plain)
            .appBackground()
            .navigationTitle("Chats")
            .floatingUsageHardwarePanel(snapshot: snapshot, collapsed: $collapsed, openUsage: {}, openHardware: {})
        }
    }

    private var snapshot: UsageHardwareSnapshot {
        UsageHardwareSnapshot(computer: "Mac Studio", online: !offline, usageLoaded: true, usagePlaces: 2,
                              tokens: 1_240_000, subscriptionTokens: 1_020_000, apiTokens: 220_000,
                              apiCost: 4.82, offlinePlaces: offline ? 1 : 0, hardwareLoaded: true,
                              hardwareError: offline ? "Live hardware readings are unavailable." : nil,
                              cpu: offline ? nil : 0.34, memory: offline ? nil : 0.68,
                              gpu: offline ? nil : 0.42, memoryDetail: offline ? nil : "43.5 of 64 GB", loadedModels: offline ? 0 : 2)
    }
}
#endif
