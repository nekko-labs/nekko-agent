import NekkoProtocol
import SwiftUI

/// A turn’s admitted strategy, not an activity indicator. As on the desktop: one
/// collapsed line (brain-gear, approach and model, then the planned sub-agent model
/// behind its glyph), with what the turn recorded behind a tap (#3817, #4181).
struct TurnStrategyView: View {
    let strategy: TurnStrategy
    @State private var open = false
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var tools: String {
        switch strategy.tools {
        case .code: String(localized: "Code mode")
        case .list: String(localized: "Tool list")
        case .none: String(localized: "No tools")
        case .claudeCode: String(localized: "Claude Code")
        }
    }

    private var role: String {
        switch strategy.orchestration {
        case .direct: String(localized: "Direct")
        case .coordinator: String(localized: "Orchestration")
        case .worker: String(localized: "Worker")
        case .external: String(localized: "Managed by Claude Code")
        }
    }

    private var reason: String? {
        switch strategy.reason {
        case .notNeeded: String(localized: "not needed")
        case .requested: String(localized: "requested")
        case .separable: String(localized: "independent work")
        case .unavailable: String(localized: "unavailable here")
        case .off: String(localized: "off")
        case nil: nil
        }
    }

    /// The collapsed line: the approach (with the role only when it orchestrates), then the model.
    var summary: String {
        let approach = strategy.orchestration == .direct || strategy.orchestration == .external ? tools : "\(tools) · \(role)"
        guard let model = strategy.modelId, !model.isEmpty else { return approach }
        return "\(approach) · \(model)"
    }

    /// The planned sub-agent model, or nil when the turn cannot delegate.
    var subagent: String? {
        if let id = strategy.subagentModelId, !id.isEmpty { return id }
        return strategy.subagentsDeferred ? String(localized: "at delegation") : nil
    }

    struct Metric: Identifiable {
        let label: String
        let value: String
        var id: String { label }
    }

    /// The details behind the tap: only what the turn recorded.
    var metrics: [Metric] {
        var rows = [Metric(label: String(localized: "Tools"), value: tools)]
        rows.append(Metric(label: String(localized: "Role"), value: reason.map { "\(role) · \($0)" } ?? role))
        if let model = strategy.modelId, !model.isEmpty { rows.append(Metric(label: String(localized: "Model"), value: model)) }
        if let id = strategy.subagentModelId, !id.isEmpty { rows.append(Metric(label: String(localized: "Sub-agents"), value: id)) }
        else if strategy.subagentsDeferred { rows.append(Metric(label: String(localized: "Sub-agents"), value: String(localized: "At delegation"))) }
        return rows
    }

    private var line: Text {
        var text = Text(verbatim: summary)
        if let subagent {
            text = text + Text(verbatim: " · ") + Text(Image("strategy-bots")).baselineOffset(-2) + Text(verbatim: " \(subagent)")
        }
        return text
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image("strategy-brain-gear")
                        .resizable()
                        .frame(width: 14, height: 14)
                        .foregroundStyle(palette.inkSoft)
                    line
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.caption)
                .foregroundStyle(palette.inkFaint)
                .frame(minHeight: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("Strategy") + Text(verbatim: ": \(summary)")
                + (subagent.map { Text(verbatim: ", ") + Text("sub-agents: \($0)") } ?? Text(verbatim: "")))
            .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
            .accessibilityHint(Text("Shows what this turn used"))
            .accessibilityIdentifier("turn-strategy")

            if open {
                Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 2) {
                    ForEach(metrics) { row in
                        GridRow {
                            Text(verbatim: row.label).foregroundStyle(palette.inkFaint)
                            Text(verbatim: row.value).foregroundStyle(palette.inkSoft)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .font(.caption)
                .padding(.leading, 20)
                .accessibilityIdentifier("turn-strategy-details")
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
