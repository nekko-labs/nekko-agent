import NekkoKit
import NekkoProtocol
import SwiftUI

// MARK: - Simple and Expert

/// Simple or Detailed, at the top of the chat list's view menu and a chat's More
/// menu (2026-11-05; before, a switch in the floating pill): a chat bubble for
/// Simple and code brackets for Detailed. Simple hides the controls
/// Settings > Simple mode keeps to Detailed.
struct ModeMenuPicker: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        @Bindable var prefs = prefs
        Picker(selection: $prefs.expertMode) {
            Label("Simple", systemImage: Self.icon(expert: false)).tag(false)
                .accessibilityIdentifier("mode.simple")
            Label("Detailed", systemImage: Self.icon(expert: true)).tag(true)
                .accessibilityIdentifier("mode.detailed")
        } label: {
            Text("Mode")
        }
        .pickerStyle(.inline)
        .accessibilityIdentifier("chat.mode")
    }

    static func icon(expert: Bool) -> String {
        expert ? "chevron.left.forwardslash.chevron.right" : "bubble.left"
    }
}

// MARK: - Gauges

/// A gauge's arc: `fraction` of a 240° sweep, open at the bottom.
struct GaugeArc: Shape {
    var fraction: Double

    var animatableData: Double {
        get { fraction }
        set { fraction = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2
        var p = Path()
        p.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: r, startAngle: .degrees(150),
                 endAngle: .degrees(150 + 240 * max(0, min(1, fraction))), clockwise: false)
        return p
    }
}

/// A gauge's needle, pointing at `fraction` of the sweep.
struct GaugeNeedle: Shape {
    var fraction: Double

    var animatableData: Double {
        get { fraction }
        set { fraction = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = min(rect.width, rect.height) / 2 * 0.72
        let a = CGFloat(Angle.degrees(150 + 240 * max(0, min(1, fraction))).radians)
        var p = Path()
        p.move(to: c)
        p.addLine(to: CGPoint(x: c.x + r * cos(a), y: c.y + r * sin(a)))
        return p
    }
}

extension Palette {
    func tone(_ t: MonitorTone) -> Color {
        switch t {
        case .ok: return accent
        case .warn: return warning
        case .hot: return danger
        }
    }
}

/// One reading as a dial: the arc fills with the load, the value in the middle.
struct RingGauge: View {
    /// 0...1; nil when the computer has no reading.
    let fraction: Double?
    let value: String
    let label: String
    /// A second line under the value, e.g. a temperature.
    var caption: String?
    var captionTone: MonitorTone = .ok
    var size: CGFloat = 64
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 4) {
            ZStack {
                GaugeArc(fraction: 1).stroke(palette.surface2, style: StrokeStyle(lineWidth: size * 0.1, lineCap: .round))
                if let fraction {
                    GaugeArc(fraction: fraction)
                        .stroke(palette.tone(MonitorTone.of(fraction)), style: StrokeStyle(lineWidth: size * 0.1, lineCap: .round))
                        .animation(.easeOut(duration: 0.4), value: fraction)
                }
                VStack(spacing: 0) {
                    Text(value).font(.system(size: size * 0.22, weight: .semibold, design: .rounded)).monospacedDigit()
                        .foregroundStyle(fraction == nil ? palette.inkFaint : palette.ink)
                        .lineLimit(1).minimumScaleFactor(0.6)
                    if let caption {
                        Text(caption).font(.system(size: size * 0.15, weight: .medium)).monospacedDigit()
                            .foregroundStyle(captionTone == .ok ? palette.inkSoft : palette.tone(captionTone))
                    }
                }
                .padding(.horizontal, size * 0.14)
            }
            .frame(width: size, height: size)
            Text(label).font(.caption2).foregroundStyle(palette.inkSoft).lineLimit(1).minimumScaleFactor(0.8)
                .frame(maxWidth: size + 24)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(caption.map { "\(value), \($0)" } ?? value)
    }
}

/// How hard the model works, as a dial: one notch per level the model takes.
/// No level (the computer's own setting) leaves the arc empty, the needle centred.
struct EffortGauge: View {
    let level: Int?
    let count: Int
    var size: CGFloat = 24
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion

    var body: some View {
        let f = level.map { Double($0 + 1) / Double(max(1, count)) }
        let width = max(2, size * 0.12)
        ZStack {
            GaugeArc(fraction: 1).stroke(palette.surface2, style: StrokeStyle(lineWidth: width, lineCap: .round))
            if let f {
                GaugeArc(fraction: f).stroke(palette.accent, style: StrokeStyle(lineWidth: width, lineCap: .round))
            }
            GaugeNeedle(fraction: f ?? 0.5)
                .stroke(f == nil ? palette.inkFaint : palette.ink, style: StrokeStyle(lineWidth: max(1.5, size * 0.07), lineCap: .round))
            Circle().fill(f == nil ? palette.inkFaint : palette.ink).frame(width: size * 0.16, height: size * 0.16)
        }
        .frame(width: size, height: size)
        .animation(reduceMotion ? nil : .snappy, value: level)
        .accessibilityHidden(true)
    }
}

func effortLabel(_ e: Effort) -> String {
    switch e {
    case .low: return String(localized: "Low")
    case .medium: return String(localized: "Medium")
    case .normal: return String(localized: "Normal")
    case .high: return String(localized: "High")
    case .xhigh: return String(localized: "Extra high")
    case .max: return String(localized: "Max")
    }
}

// MARK: - Asks first

/// Simple's view of the tool policy: one plain choice beside the model. Same
/// values and behaviour as More > Tool policy in Expert.
struct AsksFirstMenu: View {
    let chat: ChatModel
    /// Simple puts it in the composer's bottom row as just its icon, as the desktop does (#2448).
    var iconOnly = false
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var failed: String?

    private var mode: PcSettings.ChatMode {
        chat.session?.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? app.prefs.newChatTools(computer: store.activeId, settings: store.pcSettings)
    }

    var body: some View {
        ToolPolicyPicker(selection: Binding(get: { mode }, set: { m in
            Task { do { try await chat.setOptions(mode: m) } catch { failed = error.localizedDescription } }
        }), iconOnly: iconOnly)
        .disabled(chat.savedAt != nil)
        .accessibilityIdentifier("chat.asksFirst")
        .alert("Couldn’t change it", isPresented: Binding(get: { failed != nil }, set: { if !$0 { failed = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failed ?? "") }
    }
}

// MARK: - Model and effort

/// Provider identity matters: the same id can have a different ladder on another account.
@MainActor
func catalogEffort(_ store: ComputersStore, _ providerId: String?, _ modelId: String?) -> ModelEffort? {
    guard let providerId, let modelId else { return nil }
    return store.models[providerId]?.first { $0.id == modelId }?.effort
}

/// The model name and, when available, its effort dial. Opens the dropdown for both.
struct ModelEffortButton: View {
    let chat: ChatModel
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(Prefs.self) private var prefs
    @State private var open = false

    /// Simple mode may hide either half; a chat with no model yet still offers the picker.
    static func parts(_ prefs: Prefs, _ chat: ChatModel) -> (model: Bool, effort: Bool) {
        (chat.isImageChat || prefs.shows("model") || chat.modelId == nil, !chat.isImageChat && prefs.shows("effort"))
    }

    var body: some View {
        let levels = catalogEffort(store, chat.providerId, chat.modelId)?.levels ?? []
        let level = chat.effort.flatMap { levels.firstIndex(of: $0) }
        let name = chat.modelName ?? String(localized: "Choose a model")
        let parts = Self.parts(prefs, chat)
        let showEffort = parts.effort && !levels.isEmpty
        if parts.model || showEffort {
            button(name: name, showModel: parts.model, showEffort: showEffort, levels: levels, level: level)
        }
    }

    private func button(name: String, showModel: Bool, showEffort: Bool, levels: [Effort], level: Int?) -> some View {
        Button { open = true } label: {
            HStack(spacing: 6) {
                if showEffort { EffortGauge(level: level, count: levels.count, size: 16) }
                if showModel { Text(name).font(.footnote.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle) }
                ChipCaret()
            }
            .liftedChip(open: open)
        }
        .buttonStyle(.plain)
        .disabled(chat.savedAt != nil)
        .accessibilityLabel(chat.isImageChat ? "Image settings" : showEffort ? "Model and effort" : "Model")
        .accessibilityValue(showEffort ? "\(name), \(level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))" : name)
        .accessibilityIdentifier("chat.modelEffort")
        .popover(isPresented: $open, arrowEdge: .bottom) {
            if chat.isImageChat { ImageChatSettingsSheet(chat: chat) }
            else { ModelEffortPanel(chat: chat).presentationCompactAdaptation(.popover) }
        }
    }
}

/// One run setting: a switch, or a choice of its values.
struct RunOptionRow: View {
    let option: RunOption
    let value: JSONValue?
    var set: (JSONValue) -> Void

    private var title: LocalizedStringKey {
        switch option.key {
        case "autoModel": "Choose the model automatically"
        case "offline": "Offline"
        case "cloudOnly": "Cloud only"
        case "incognito": "Incognito"
        case "gitIsolation": "Separate Git branch"
        case "workMode": "Work mode"
        case "orchestrate": "Orchestrate"
        case "memory": "Memory"
        case "guidance": "Project rules"
        case "privacy": "Privacy Shield"
        default: "Tool style"
        }
    }

    private func label(_ v: String) -> LocalizedStringKey {
        switch v {
        case "better-review": "Better review"
        case "design": "Design"
        case "best-output": "Best output"
        case "list": "List"
        case "code": "Code"
        case "all": "Everything"
        case "project": "Project"
        case "off": "Off"
        case "rules": "Rules"
        case "root": "Root files"
        case "redact": "On"
        default: "Default"
        }
    }

    @Environment(\.palette) private var palette

    /// Incognito on reads as a warning, as on the desktop (#2600). It stays with this
    /// chat: a new chat never starts in it.
    static func warns(_ option: RunOption, _ value: JSONValue?) -> Bool {
        option.key == "incognito" && value?.bool == true
    }

    var body: some View {
        if option.values.isEmpty {
            let warns = Self.warns(option, value)
            Toggle(isOn: Binding(get: { value?.bool == true }, set: { set(.bool($0)) })) {
                Text(title).foregroundStyle(warns ? palette.warning : palette.ink)
            }
                .tint(warns ? palette.warning : nil)
                .frame(minHeight: 44)
                .padding(.horizontal, warns ? 8 : 0)
                .background(warns ? palette.warning.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier("run.\(option.key)")
        } else {
            Picker(title, selection: Binding(get: { option.shown(value) ?? option.values[0] }, set: { set(option.wire($0, current: value)) })) {
                ForEach(option.values, id: \.self) { Text(label($0)).tag($0) }
            }
            .frame(minHeight: 44)
            .accessibilityIdentifier("run.\(option.key)")
        }
    }
}

/// The tools a chat may call, each with a switch, from the computer's own list.
/// A change asks for Face ID: the computer says when.
struct ToolsList: View {
    let load: () async throws -> [ToolInfo]
    /// Read in `body`, so the switches follow the chat as it reloads.
    let disabled: () -> [String]
    let set: (String, Bool) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var tools: [ToolInfo]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger)
                }
                if let tools {
                    ForEach(tools) { tool in
                        Toggle(isOn: Binding(get: { !disabled().contains(tool.name) }, set: { on in
                            error = nil
                            Task { do { try await set(tool.name, on) } catch { self.error = error.localizedDescription } }
                        })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(tool.name).font(.subheadline.monospaced())
                                if !tool.description.isEmpty {
                                    Text(tool.description).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(2)
                                }
                            }
                        }
                        .accessibilityIdentifier("run.tool.\(tool.name)")
                    }
                } else if error == nil {
                    ProgressView("Loading tools…")
                }
            }
            .navigationTitle("Tools this chat can use")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task {
                do { tools = try await load() } catch { self.error = error.localizedDescription }
            }
        }
    }
}

/// What a chat no longer asks about: the MCP tools the user chose "Always
/// allow this tool" for (decision 0054) and the recipients it has written to
/// (decision 0063), each with a remove button. Removing one makes the next call
/// ask again, in this chat only. A change asks for Face ID: the computer signs it.
struct ChatGrantsList: View {
    /// Read in `body`, so the list follows the chat as it reloads.
    let tools: () -> [String]
    let recipients: () -> [String]
    let revokeTool: (String) async throws -> Void
    let forgetRecipient: (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var error: String?
    @State private var busy: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger)
                }
                if !tools().isEmpty {
                    Section("Always allowed tools") {
                        ForEach(tools(), id: \.self) { tool in
                            row(ChatModel.mcpToolLabel(tool), id: "grants.tool.\(tool)",
                                remove: String(localized: "Ask again before \(ChatModel.mcpToolLabel(tool))")) { try await revokeTool(tool) }
                        }
                    }
                }
                if !recipients().isEmpty {
                    Section("Known recipients") {
                        ForEach(recipients(), id: \.self) { r in
                            row(r, id: "grants.recipient.\(r)",
                                remove: String(localized: "Ask again before writing to \(r)")) { try await forgetRecipient(r) }
                        }
                    }
                }
                Section {
                    Text("Removing one makes the next call ask again, in this chat only.")
                        .font(.caption).foregroundStyle(palette.inkSoft)
                }
            }
            .navigationTitle("Allowed without asking")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .onChange(of: tools().isEmpty && recipients().isEmpty) { _, empty in if empty { dismiss() } }
        }
    }

    private func row(_ label: String, id: String, remove: String, action: @escaping () async throws -> Void) -> some View {
        HStack(spacing: 8) {
            Text(label).font(.subheadline).foregroundStyle(palette.ink).lineLimit(2)
            Spacer(minLength: 8)
            if busy == id {
                ProgressView()
            } else {
                Button(role: .destructive) {
                    error = nil
                    busy = id
                    Task {
                        do { try await action() } catch { self.error = error.localizedDescription }
                        busy = nil
                    }
                } label: {
                    Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(palette.inkFaint)
                }
                .buttonStyle(.plain)
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel(remove)
                .accessibilityIdentifier(id + ".remove")
                .disabled(busy != nil)
            }
        }
        .frame(minHeight: 44)
    }
}

/// The chat's model, and its effort on a slider with one stop per level: a
/// small dropdown under the composer's control.
struct ModelEffortPanel: View {
    let chat: ChatModel
    @Environment(ComputersStore.self) private var store
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @State private var picking = false
    @State private var choosingTools = false
    @State private var choosingGrants = false
    @State private var error: String?
    @State private var busy: Effort?

    private func runOption(_ option: RunOption) -> some View {
        RunOptionRow(option: option, value: chat.runOptions[option.key]) { value in
            error = nil
            Task {
                do { try await chat.setRunOption(option.key, value) } catch { self.error = error.localizedDescription }
            }
        }
    }

    var body: some View {
        let levels = catalogEffort(store, chat.providerId, chat.modelId)?.levels ?? []
        let level = chat.effort.flatMap { levels.firstIndex(of: $0) }
        let computer = store.active?.name ?? String(localized: "your computer")
        let parts = ModelEffortButton.parts(prefs, chat)
        let showEffort = parts.effort && !levels.isEmpty
        VStack(alignment: .leading, spacing: 14) {
            if parts.model {
                Button { picking = true } label: {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Model").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                            Text(chat.modelName ?? String(localized: "Choose a model")).font(.subheadline.weight(.medium))
                                .foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("modelEffort.model")
            }
            if parts.model && showEffort { Divider() }
            if showEffort {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("Effort").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                        Spacer()
                        Text(level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))
                            .font(.subheadline.weight(.semibold)).foregroundStyle(level == nil ? palette.inkSoft : palette.ink)
                    }
                    EffortSlider(levels: levels, level: level, busy: busy, set: set)
                        .id(levels)
                    Text(level == nil
                         ? "Following \(computer)’s effort setting. Higher effort thinks longer and spends more tokens."
                         : "Higher effort thinks longer and spends more tokens.")
                        .font(.caption2).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                }
            }
            if prefs.shows("run-settings") {
                Divider()
                Text("Run settings").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                ForEach(RunOption.all.filter { !$0.isApproach }, content: runOption)
                Text("Approach").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                ForEach(RunOption.all.filter(\.isApproach), content: runOption)
                Button { choosingTools = true } label: {
                    HStack {
                        Text("Tools").foregroundStyle(palette.ink)
                        Spacer(minLength: 8)
                        if !chat.disabledTools.isEmpty {
                            Text("\(chat.disabledTools.count) off").font(.subheadline).foregroundStyle(palette.inkSoft)
                        }
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("run.disabledTools")
            }
            // What this chat stopped asking about (decisions 0054, 0063), whatever the
            // controls shown: taking one back is a safety action, not a run setting.
            if chat.hasGrants {
                Divider()
                Button { choosingGrants = true } label: {
                    HStack {
                        Text("Allowed without asking").foregroundStyle(palette.ink)
                        Spacer(minLength: 8)
                        Text("\(chat.allowedMcpTools.count + chat.knownRecipients.count)").font(.subheadline).foregroundStyle(palette.inkSoft)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("run.grants")
            }
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(palette.danger)
            }
        }
        .padding(16)
        .frame(width: 300)
        .sheet(isPresented: $picking) {
            ChatModelPicker(chat: chat)
        }
        .sheet(isPresented: $choosingTools) {
            ToolsList(load: { try await chat.tools() }, disabled: { chat.disabledTools }, set: { try await chat.setTool($0, on: $1) })
        }
        .sheet(isPresented: $choosingGrants) {
            ChatGrantsList(tools: { chat.allowedMcpTools }, recipients: { chat.knownRecipients },
                           revokeTool: { try await chat.revokeAlwaysAllowed($0) },
                           forgetRecipient: { try await chat.forgetRecipient($0) })
        }
        .task { await store.loadAllModels() }
    }

    private func set(_ e: Effort) {
        guard e != chat.effort else { return }
        busy = e
        error = nil
        Task {
            do { try await chat.setOptions(effort: e) } catch { self.error = error.localizedDescription }
            busy = nil
        }
    }
}

/// Keep the model and its effort in sync with the acknowledged session options.
struct ChatModelPicker: View {
    let chat: ChatModel
    @Environment(Prefs.self) private var prefs
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        let setEffort: ((Effort) -> Void)? = prefs.shows("effort") ? { chooseEffort($0) } : nil
        let failed = Binding<Bool>(get: { error != nil }, set: { if !$0 { error = nil } })
        ModelPicker(selected: (chat.providerId, chat.modelId), effort: chat.effort,
                    setEffort: setEffort, pick: choose)
            .disabled(saving)
            .alert("Could not change chat options", isPresented: failed) {
                Button("OK") { error = nil }
            } message: { Text(error ?? "") }
    }

    private func choose(_ provider: String, _ model: String) {
        save { try await chat.setOptions(providerId: provider, modelId: model) }
    }

    private func chooseEffort(_ value: Effort) {
        guard value != chat.effort else { return }
        save { try await chat.setOptions(effort: value) }
    }

    private func save(_ action: @escaping @MainActor () async throws -> Void) {
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do { try await action() } catch { self.error = error.localizedDescription }
        }
    }
}

/// Sticky effort footer shared by the computer's model pickers.
struct PickerEffort: View {
    let modelEffort: ModelEffort?
    let effort: Effort?
    var set: (Effort) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        if let modelEffort, !modelEffort.levels.isEmpty {
            let levels = modelEffort.levels
            let level = effort.flatMap { levels.firstIndex(of: $0) }
            VStack(alignment: .leading, spacing: 8) {
                Divider()
                HStack {
                    Text("Effort").font(.subheadline.weight(.semibold))
                    Spacer()
                    Text(level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))
                }
                EffortSlider(levels: levels, level: level, set: set)
                    .id(levels)
                if let recommended = modelEffort.default {
                    Text("\(effortLabel(recommended)) (Recommended)")
                        .font(.caption).foregroundStyle(palette.inkSoft)
                }
            }
            .padding(.horizontal).padding(.bottom, 8).background(palette.surface)
        }
    }
}

/// Effort as a bar that snaps to the model's levels: the part left of the
/// thumb fills with a gradient that deepens toward it and with each level,
/// with faint speed lines drifting through it. No level (the computer's own
/// setting) leaves the bar empty and the thumb faint in the middle.
struct EffortSlider: View {
    let levels: [Effort]
    let level: Int?
    var busy: Effort?
    var set: (Effort) -> Void
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    /// The stop under a finger mid-drag.
    @State private var dragged: Int?

    var body: some View {
        let count = max(1, levels.count)
        let shown = dragged ?? busy.flatMap { levels.firstIndex(of: $0) } ?? level
        VStack(spacing: 6) {
            GeometryReader { geo in
                let w = geo.size.width
                let x = Self.x(shown, count: count, width: w)
                let t = shown.map { Double($0 + 1) / Double(count) } ?? 0
                ZStack(alignment: .leading) {
                    Capsule().fill(palette.surface2).frame(height: 12)
                    if shown != nil {
                        ZStack {
                            LinearGradient(colors: [palette.accent.opacity(0.40 + 0.28 * t), palette.accent.opacity(0.72 + 0.28 * t)],
                                           startPoint: .leading, endPoint: .trailing)
                            SpeedLines(intensity: t, still: reduceMotion)
                        }
                        .frame(width: x, height: 12)
                        .clipShape(Capsule())
                    }
                    ForEach(0..<count, id: \.self) { i in
                        Circle().fill(i <= (shown ?? -1) ? palette.onAccent.opacity(0.7) : palette.inkFaint.opacity(0.5))
                            .frame(width: 3, height: 3)
                            .position(x: Self.x(i, count: count, width: w), y: 22)
                    }
                    Circle().fill(.white)
                        .overlay(Circle().stroke(shown == nil ? palette.line : palette.accent, lineWidth: 2))
                        .overlay { if busy != nil { ProgressView().controlSize(.mini) } }
                        .frame(width: 20, height: 20)
                        .shadow(color: .black.opacity(0.15), radius: 2, y: 1)
                        .position(x: x, y: 22)
                }
                .frame(height: 44)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0)
                    .onChanged { v in dragged = Self.index(at: v.location.x, count: count, width: w) }
                    .onEnded { v in
                        let i = Self.index(at: v.location.x, count: count, width: w)
                        dragged = nil
                        if levels.indices.contains(i) { set(levels[i]) }
                    })
                .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: shown)
            }
            .frame(height: 44)
            .disabled(busy != nil)
            .accessibilityElement()
            .accessibilityLabel("Effort")
            .accessibilityValue(level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))
            .accessibilityAdjustableAction { dir in
                let now = level ?? (count - 1) / 2
                let next = dir == .increment ? min(count - 1, now + 1) : max(0, now - 1)
                if levels.indices.contains(next) { set(levels[next]) }
            }
            .accessibilityIdentifier("modelEffort.slider")
            HStack(spacing: 0) {
                ForEach(Array(levels.enumerated()), id: \.element) { i, e in
                    Button { set(e) } label: {
                        Text(effortLabel(e)).font(.caption2.weight(i == level ? .semibold : .regular))
                            .foregroundStyle(i == level ? palette.accent : palette.inkSoft)
                            .lineLimit(1).minimumScaleFactor(0.6)
                            .frame(maxWidth: .infinity, minHeight: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy != nil)
                    .accessibilityAddTraits(i == level ? .isSelected : [])
                    .accessibilityIdentifier("modelEffort.\(e.rawValue)")
                }
            }
        }
    }

    /// Stop `i` sits over the middle of its label's column; nil sits in the middle of the bar.
    static func x(_ i: Int?, count: Int, width: CGFloat) -> CGFloat {
        guard let i else { return width / 2 }
        return (CGFloat(i) + 0.5) * width / CGFloat(max(1, count))
    }

    /// The stop nearest `x`.
    static func index(at x: CGFloat, count: Int, width: CGFloat) -> Int {
        guard width > 0 else { return 0 }
        return min(count - 1, max(0, Int(x / (width / CGFloat(max(1, count))))))
    }
}

/// Thin light streaks drifting left to right, faster and brighter as `intensity` (0...1) rises.
struct SpeedLines: View {
    let intensity: Double
    var still = false

    var body: some View {
        TimelineView(.animation(paused: still)) { tl in
            Canvas { ctx, size in
                let now = still ? 0 : tl.date.timeIntervalSinceReferenceDate
                let speed = 18 + 70 * intensity
                for i in 0..<7 {
                    let seed = Double(i) * 0.6180339887
                    let length = 8 + 14 * (seed.truncatingRemainder(dividingBy: 1))
                    let span = size.width + length
                    let x = (now * speed * (0.7 + 0.6 * seed.truncatingRemainder(dividingBy: 1)) + seed * span)
                        .truncatingRemainder(dividingBy: span) - length
                    let y = size.height * (0.25 + 0.5 * (Double(i * 3 % 7) / 6))
                    var p = Path()
                    p.move(to: CGPoint(x: x, y: y))
                    p.addLine(to: CGPoint(x: x + length, y: y))
                    ctx.stroke(p, with: .color(.white.opacity(0.52 + 0.38 * intensity)), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

// MARK: - Context

/// The context window in the composer's details row, in a chat and in New chat, as the
/// desktop's `ContextGauge`: a ring that fills as the window does and, in Expert, the count.
/// Tap for the breakdown.
struct ContextGauge: View {
    let reading: ContextReading?
    /// Expert shows the count beside the ring; Simple keeps it in the breakdown.
    var countShown = true
    /// Off while a reply streams, so the ring doesn't animate per step.
    var animated = true
    @Environment(\.palette) private var palette
    @State private var open = false

    var body: some View {
        let tone = reading?.tone ?? .ok
        Button { open = true } label: {
            HStack(spacing: 6) {
                ZStack {
                    Circle().stroke(palette.surface2, lineWidth: 3)
                    if let fraction = reading?.fraction {
                        Circle().trim(from: 0, to: fraction)
                            .stroke(palette.contextTone(tone), style: StrokeStyle(lineWidth: 3, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .animation(animated ? .easeOut(duration: 0.3) : nil, value: fraction)
                    }
                }
                .frame(width: 14, height: 14)
                if countShown {
                    Text(reading?.count ?? "–").font(.caption.monospacedDigit())
                        .foregroundStyle(tone == .ok ? palette.inkSoft : palette.contextTone(tone))
                }
            }
            .padding(.horizontal, 8)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(reading == nil)
        .accessibilityLabel("Context window")
        .accessibilityValue(contextDescription(reading))
        .accessibilityIdentifier("chat.context")
        .sheet(isPresented: $open) {
            if let reading {
                ContextBreakdown(reading: reading).padding(.top, 8)
                    .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
                    .presentationBackground(palette.surface)
            }
        }
    }
}

extension Palette {
    /// The ring's colours (`fillTone`): success, then warning from 60%, danger from 85%.
    func contextTone(_ t: MonitorTone) -> Color { t == .ok ? success : tone(t) }

    /// A context source's colour, as the desktop's `SOURCE_META` gives it.
    func contextSource(_ s: String) -> Color {
        switch s {
        case "conversation", "draft", "claude-code": return accent
        case "guideline": return catGuideline
        case "memory": return warning
        case "attached-file", "reply": return info
        case "connector": return success
        case "index-snippet": return catIndex
        case "skill": return danger
        default: return inkFaint
        }
    }
}

func contextDescription(_ r: ContextReading?) -> String {
    guard let r else { return String(localized: "Not known yet") }
    guard let window = r.window else { return String(localized: "\(MonitorFormat.contextTokens(r.used)) tokens in use") }
    return String(localized: "\(MonitorFormat.contextTokens(r.used)) of \(MonitorFormat.contextTokens(window)) tokens in use")
}

/// The desktop's names (`SOURCE_META` in contextSources.ts).
func contextSourceName(_ s: String) -> String {
    switch s {
    case "system": return String(localized: "System prompt")
    case "conversation": return String(localized: "Conversation")
    case "attached-file": return String(localized: "Files")
    case "guideline": return String(localized: "Guidelines")
    case "memory": return String(localized: "Memory")
    case "connector": return String(localized: "Connectors")
    case "index-snippet": return String(localized: "Code index")
    case "skill": return String(localized: "Skill")
    case "draft": return String(localized: "Your message")
    case "reply": return String(localized: "This reply")
    case "claude-code": return String(localized: "Claude Code")
    default: return s
    }
}

/// The desktop's breakdown: where the numbers come from, a bar in the source colours, a row
/// per source with its share of the window, Free space and Total in use.
struct ContextBreakdown: View {
    let reading: ContextReading
    @Environment(\.palette) private var palette
    private static let number = IntegerFormatStyle<Int64>()

    private var provenance: String {
        switch reading.provenance {
        case .claudeCode(let known):
            return known ? String(localized: "Reported by Claude Code after its last model call.")
                : String(localized: "Reported by Claude Code after its last model call. Window estimated from model family.")
        case .catalog: return String(localized: "Window reported by the model catalog. Usage is estimated.")
        case .estimated: return String(localized: "Window estimated from model family; the provider has not reported its exact limit.")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text("Context window").font(.headline).foregroundStyle(palette.ink)
                Spacer(minLength: 8)
                Text(header).font(.footnote.monospacedDigit()).foregroundStyle(palette.inkFaint)
            }
            Text(provenance).font(.caption).foregroundStyle(palette.inkFaint)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 4).padding(.bottom, 12)
            if let window = reading.window {
                GeometryReader { g in
                    HStack(spacing: 0) {
                        ForEach(reading.rows) { r in
                            palette.contextSource(r.source).frame(width: g.size.width * min(1, Double(r.tokens) / Double(window)))
                        }
                        Spacer(minLength: 0)
                    }
                }
                .frame(height: 8).background(palette.surface2).clipShape(Capsule())
                .padding(.bottom, 12).accessibilityHidden(true)
            }
            if reading.rows.isEmpty { Text("Nothing in context yet.").font(.subheadline).foregroundStyle(palette.inkFaint) }
            ForEach(reading.rows) { r in row(Circle().fill(palette.contextSource(r.source)), contextSourceName(r.source), r.tokens) }
            if let free = reading.free {
                row(Circle().fill(palette.surface2).overlay(Circle().stroke(palette.line)), String(localized: "Free space"), free)
            }
            HStack {
                Text("Total in use")
                Spacer()
                Text("\(reading.used.formatted(Self.number)) tok").monospacedDigit()
            }
            .font(.subheadline.weight(.medium)).foregroundStyle(palette.ink)
            .padding(.top, 8).overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
            .padding(.top, 8)
        }
        .padding(.horizontal, 20).padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var header: String {
        let used = reading.used.formatted(Self.number)
        guard let window = reading.window, let pct = reading.percentUsed else { return used }
        return "\(used) / \(window.formatted(Self.number)) (\(pct)%)"
    }

    private func row(_ dot: some View, _ name: String, _ tokens: Int64) -> some View {
        HStack(spacing: 10) {
            dot.frame(width: 8, height: 8)
            Text(name).foregroundStyle(palette.inkSoft).lineLimit(1)
            Spacer(minLength: 8)
            Text("\(tokens.formatted(Self.number)) tok").monospacedDigit().foregroundStyle(palette.inkFaint)
            if let p = reading.percent(tokens) {
                Text("\(p)%").monospacedDigit().foregroundStyle(palette.inkFaint).frame(minWidth: 48, alignment: .trailing)
            }
        }
        .font(.subheadline).frame(minHeight: 32)
    }
}

// MARK: - Monitor

/// Hardware readings as dials, in the desktop Hardware monitor's order: CPU,
/// memory, each GPU, then GPU memory.
struct HardwareDials: View {
    let monitor: HardwareMonitorModel
    var size: CGFloat = 64

    var body: some View {
        ForEach(Self.rows(monitor), id: \.label) { row in
            RingGauge(fraction: row.fraction, value: row.value, label: row.label, caption: row.temp.map { "\(Int($0.rounded()))°C" },
                      captionTone: row.temp.map(MonitorTone.temperature) ?? .ok, size: size)
        }
    }

    struct Row {
        let label: String
        let fraction: Double?
        let value: String
        let temp: Double?
        /// What the gauge's tooltip adds: the chip, cores, or memory used of the total.
        var detail: String?
    }

    static func rows(_ m: HardwareMonitorModel) -> [Row] {
        let pct = { (f: Double?) in f.map { "\(Int(($0 * 100).rounded()))%" } ?? "–" }
        let cpu = m.system.map { s in
            [s.cpuModel, s.cpuCores > 0 ? String(localized: "\(s.cpuCores) cores") : nil].compactMap { $0 }.joined(separator: " · ")
        }
        var rows = [
            Row(label: String(localized: "CPU"), fraction: m.system.map { min(1, max(0, $0.cpuPct / 100)) },
                value: m.system.map { "\(Int($0.cpuPct.rounded()))%" } ?? "–", temp: m.system?.cpuC, detail: cpu?.isEmpty == false ? cpu : nil),
            Row(label: String(localized: "Memory"), fraction: m.system?.memFraction, value: pct(m.system?.memFraction), temp: m.system?.memoryC,
                detail: m.system.flatMap { $0.memTotalMB > 0 ? MonitorFormat.memory(usedMB: $0.memUsedMB, totalMB: $0.memTotalMB) : nil }),
        ]
        let devices = m.gpu?.devices ?? []
        for d in devices {
            let f = d.utilizationPct.map { min(1, max(0, $0 / 100)) }
            let name = devices.count == 1 ? String(localized: "GPU") : String(localized: "GPU \(d.index + 1)")
            // The board's sensor fills in for the only GPU, as on the desktop.
            rows.append(Row(label: name, fraction: f, value: pct(f), temp: d.temperatureC ?? (devices.count == 1 ? m.system?.gpuC : nil),
                            detail: d.name.isEmpty ? nil : d.name))
        }
        if let g = m.gpu, g.totalMB > 0 {
            rows.append(Row(label: g.unified ? String(localized: "GPU memory") : String(localized: "VRAM"), fraction: g.memFraction, value: pct(g.memFraction), temp: nil,
                            detail: MonitorFormat.memory(usedMB: g.usedMB, totalMB: g.totalMB)))
        }
        return rows
    }
}

/// The colour at the top of `AppBackdrop`, solid, behind the chats list's search row.
struct RowGround: View {
    @Environment(\.palette) private var palette
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        palette.accent.opacity(scheme == .dark ? AppBackdrop.darkWash : AppBackdrop.lightWash).background(palette.paper)
    }
}

/// The computer's hardware at a glance: thin rings with their percentages,
/// and how many models the Model Server holds. Tap for the agent's details;
/// hover over a gauge with a pointer for its reading in full.
struct MiniMonitor: View {
    let monitor: HardwareMonitorModel
    var open: () -> Void
    /// Each gauge a ring over its percentage, stacked, in the pill docked at a side.
    var vertical = false
    @Environment(\.palette) private var palette
    /// The gauge whose tooltip is open: a row's label, or `models`.
    @State private var tip: String?
    /// Each gauge's frame, for the tooltip's arrow.
    @State private var frames: [String: CGRect] = [:]

    private static let models = "models"
    private static let space = "miniMonitor"

    var body: some View {
        let rows = Array(HardwareDials.rows(monitor).prefix(3))
        let count = monitor.engine?.resident.count ?? 0
        let layout = vertical ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        layout {
            if monitor.system == nil && monitor.gpu == nil {
                Text(monitor.error == nil ? LocalizedStringKey("Reading…") : "No readings").font(.caption2).foregroundStyle(palette.inkFaint)
            } else {
                ForEach(rows, id: \.label) { row in tipped(row.label) { gauge(row) } }
            }
            tipped(Self.models) {
                (vertical ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 3))) {
                    Image(systemName: "cube").font(.caption2)
                    Text("\(count)").font(.caption2.monospacedDigit())
                }
                .foregroundStyle(count > 0 ? palette.accent : palette.inkFaint)
            }
        }
        .frame(minHeight: 32)
        .contentShape(Rectangle())
        .coordinateSpace(.named(Self.space))
        .onTapGesture(perform: open)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { open() }
        // Outside the one accessibility element above, or VoiceOver could not reach the tooltip.
        .popover(isPresented: Binding(get: { tip != nil }, set: { if !$0 { tip = nil } }),
                 attachmentAnchor: .rect(.rect(tip.flatMap { frames[$0] } ?? .zero)), arrowEdge: .top) {
            if let tip {
                GaugeTip(monitor: monitor, id: tip) {
                    self.tip = nil
                    open()
                }
                .presentationCompactAdaptation(.popover)
            }
        }
        .accessibilityLabel("Monitor")
        .accessibilityValue(Self.spoken(rows, count: count))
        .accessibilityHint("Shows the hardware, loaded models and this chat’s details")
        .accessibilityIdentifier("chat.monitor")
    }

    /// A gauge that opens its tooltip on hover (a pointer). Touch and hold moves the pill instead.
    private func tipped(_ id: String, @ViewBuilder _ content: () -> some View) -> some View {
        content()
            .contentShape(Rectangle())
            .onHover { inside in
                if inside { tip = id } else if tip == id { tip = nil }
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.space)) } action: { frames[id] = $0 }
    }

    private func gauge(_ row: HardwareDials.Row) -> some View {
        let tone: Color = palette.tone(MonitorTone.of(row.fraction))
        return (vertical ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 4))) {
            ZStack {
                Circle().stroke(palette.surface2, lineWidth: 2)
                Circle().trim(from: 0, to: row.fraction ?? 0)
                    .stroke(tone, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 14, height: 14)
            Text(row.value).font(.caption2.monospacedDigit()).foregroundStyle(palette.inkSoft)
        }
    }

    private static func spoken(_ rows: [HardwareDials.Row], count: Int) -> String {
        let parts: [String] = rows.map { "\($0.label) \($0.value)" } + [String(localized: "\(count) models loaded")]
        return parts.joined(separator: ", ")
    }
}

/// One gauge in full, in the tooltip over the minimal monitor: its reading,
/// temperature and what it measures, or the loaded models; Details opens the
/// agent's panel.
struct GaugeTip: View {
    let monitor: HardwareMonitorModel
    /// A hardware row's label, or `models`.
    let id: String
    var details: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let row = HardwareDials.rows(monitor).first(where: { $0.label == id }) {
                HStack(spacing: 12) {
                    RingGauge(fraction: row.fraction, value: row.value, label: "", size: 44)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.label).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                        if let d = row.detail { Text(d).font(.caption).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
                        if let t = row.temp {
                            let tone = MonitorTone.temperature(t)
                            Label("\(Int(t.rounded()))°C", systemImage: "thermometer.medium").font(.caption.monospacedDigit())
                                .foregroundStyle(tone == .ok ? palette.inkSoft : palette.tone(tone))
                        }
                    }
                }
            } else {
                Text("Loaded models").font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                let resident = monitor.engine?.resident ?? []
                if resident.isEmpty {
                    Text("No local model is loaded.").font(.caption).foregroundStyle(palette.inkSoft)
                }
                ForEach(resident) { r in
                    HStack {
                        Text(monitor.name(r.id)).font(.caption.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 8)
                        if let b = r.bytes { Text(MonitorFormat.bytes(b)).font(.caption.monospacedDigit()).foregroundStyle(palette.inkSoft) }
                    }
                }
            }
            Button(action: details) {
                Label("Details", systemImage: "chevron.down").font(.footnote.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("monitor.tip.details")
        }
        .padding(14)
        .frame(width: 240)
        // A container, so its id doesn't replace the Details button's.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("monitor.tip")
    }
}

/// Keeps `monitor` reading while the view is on screen: everything every few
/// seconds while the hardware shows (or the agent's panel is open), only the
/// Model Server every 10 s while Simple waits for a local model, and nothing
/// when every item in `ids` is hidden.
struct MonitorFollow: ViewModifier {
    @Binding var monitor: HardwareMonitorModel?
    /// The items that read the monitor; `hardware` decides the full reading.
    var ids: [String] = ["hardware"]
    var panelOpen = false
    /// Off screen (a page pushed over it): read nothing, so a hidden list never re-renders under the page in front.
    var paused = false
    @Environment(Prefs.self) private var prefs
    @Environment(ComputersStore.self) private var store

    func body(content: Content) -> some View {
        let wanted = !paused && (panelOpen || ids.contains { SimpleMode.visibility($0, prefs.simpleChoices) != .hide })
        let full = panelOpen || prefs.shows("hardware", localModelLoaded: monitor?.localModelLoaded ?? false)
        let mode = !wanted ? 0 : full ? 2 : 1
        content.task(id: "\(mode) \(store.activeId ?? "")") {
            guard mode > 0 else { return }
            let m = monitor ?? HardwareMonitorModel(store: store)
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-uiTestLocalModel") {
                let json = #"{"installed":true,"running":true,"resident":[{"id":"qwen3-8b","contextLength":32768,"vramBytes":5100000000,"loadedOn":"gpu"}],"memory":{"budgetBytes":24000000000,"kind":"unified"}}"#
                m.stubEngine = EngineStatus.from(try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)))
            }
            #endif
            monitor = m
            await m.follow(every: mode == 2 ? HardwareMonitorModel.interval : HardwareMonitorModel.engineInterval, engineOnly: mode == 1)
        }
    }
}

/// The agent's details, in the card the pill expands into: the
/// hardware with temperatures, the models the Model Server holds (with
/// Unload), and this chat's model, effort and context.
struct AgentPanel: View {
    let monitor: HardwareMonitorModel
    let chat: ChatModel?
    var close: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var notice: (text: String, ok: Bool)?

    var body: some View {
        let computer = store.active?.name ?? String(localized: "your computer")
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(chat?.title ?? computer).font(.headline).foregroundStyle(palette.ink).lineLimit(1)
                    Text("Agent on \(computer)").font(.caption).foregroundStyle(palette.inkSoft)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Done", action: close).font(.body.weight(.semibold)).frame(minHeight: 44)
            }
            .padding(.horizontal, 20).padding(.top, 8)
            List {
                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 12)], spacing: 14) {
                        HardwareDials(monitor: monitor, size: 60)
                    }
                    .padding(.vertical, 6)
                } header: {
                    Text("Hardware")
                } footer: {
                    if let s = monitor.system, s.memTotalMB > 0 {
                        Text(s.cpuCores > 0 ? "\(s.cpuCores) cores. Memory: \(MonitorFormat.memory(usedMB: s.memUsedMB, totalMB: s.memTotalMB))."
                                            : "Memory: \(MonitorFormat.memory(usedMB: s.memUsedMB, totalMB: s.memTotalMB)).")
                    }
                }
                Section {
                    models
                } header: {
                    Text("Loaded models").accessibilityIdentifier("monitor.models")
                } footer: {
                    Text("Unloading frees the model’s memory on \(computer). The next reply that uses it loads it again.")
                }
                if let e = monitor.engine, e.installed, e.running, let server = e.server {
                    Section {
                        ModelServerControls(server: server, loadable: monitor.loadable, holdsModels: !e.resident.isEmpty,
                                            load: { try await monitor.load($0) }, unloadAll: { try await monitor.unloadAll() },
                                            set: { try await monitor.setServer($0) }) { notice = $0 }
                            .task { await store.loadAllModels() }
                    } header: {
                        Text("Model Server")
                    } footer: {
                        Text(server.devicesChoose ? "Each change asks for Face ID." : "\(computer)’s Model Server keeps its own model settings. Change them there, or turn on Connected devices choose model settings.")
                    }
                }
                if let chat {
                    Section("This chat") {
                        LabeledContent("Model", value: chat.modelName ?? String(localized: "Not chosen yet"))
                        LabeledContent("Effort", value: chat.effort.map(effortLabel) ?? String(localized: "Computer default"))
                        if let reading = chat.contextReading() { ContextBreakdown(reading: reading).listRowInsets(EdgeInsets()) }
                    }
                }
                if let error = monitor.error {
                    Section { Label(error, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.warning) }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .containerRelativeFrame(.vertical) { h, _ in h * 0.62 }
            .pawRefreshable { await monitor.refresh() }
            if let notice {
                Label(notice.text, systemImage: notice.ok ? "checkmark.circle" : "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(notice.ok ? palette.ink : palette.danger)
                    .padding(.horizontal, 16).padding(.vertical, 6)
            }
        }
        .accessibilityIdentifier("monitor.sheet")
    }

    @ViewBuilder private var models: some View {
        if let e = monitor.engine {
            if !e.installed {
                Text("No Model Server is installed on \(store.active?.name ?? "your computer").").font(.footnote).foregroundStyle(palette.inkSoft)
            } else if !e.running {
                Text("The Model Server is stopped.").font(.footnote).foregroundStyle(palette.inkSoft)
            } else if e.resident.isEmpty && e.loading.isEmpty {
                Text("No local model is loaded.").font(.footnote).foregroundStyle(palette.inkSoft)
            }
            ForEach(e.resident) { r in ResidentRow(model: r, name: monitor.name(r.id), budget: e.budgetBytes, unloading: monitor.unloading == r.id) { unload(r) } }
            ForEach(e.loading) { l in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(monitor.name(l.id)).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink).lineLimit(1)
                        Spacer()
                        Text(l.phase == "loading" ? "Loading…" : "Queued").font(.caption).foregroundStyle(palette.inkSoft)
                    }
                    if let p = l.progress { ProgressView(value: p) } else { ProgressView().frame(maxWidth: .infinity, alignment: .leading) }
                }
                .padding(.vertical, 4)
            }
            if let budget = e.budgetBytes, budget > 0 {
                let used = e.resident.reduce(Int64(0)) { $0 + ($1.bytes ?? 0) }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(memoryKindName(e.memoryKind)).font(.footnote).foregroundStyle(palette.ink)
                        Spacer()
                        Text("\(MonitorFormat.bytes(used)) of \(MonitorFormat.bytes(budget))").font(.footnote.monospacedDigit()).foregroundStyle(palette.inkSoft)
                    }
                    ProgressView(value: e.memFraction ?? 0).tint(palette.tone(MonitorTone.of(e.memFraction)))
                }
                .accessibilityElement(children: .combine)
            }
        } else if monitor.loaded {
            Text("\(store.active?.name ?? "This computer") didn’t send its Model Server.").font(.footnote).foregroundStyle(palette.inkSoft)
        } else {
            ProgressView()
        }
    }

    private func memoryKindName(_ kind: String?) -> String {
        switch kind {
        case "unified": return String(localized: "Memory for models (shared)")
        case "ram": return String(localized: "Memory for models (RAM)")
        default: return String(localized: "Memory for models (VRAM)")
        }
    }

    private func unload(_ r: EngineStatus.Resident) {
        notice = nil
        Task {
            do {
                let message = try await monitor.unload(r.id)
                notice = (message, true)
                Haptics.tap()
            } catch {
                notice = (store.readable(error).localizedDescription, false)
            }
        }
    }
}

/// Load a model, unload them all, and how the Model Server keeps models, while it lets devices choose.
struct ModelServerControls: View {
    let server: ModelServerSettings
    let loadable: [ModelInfo]
    let holdsModels: Bool
    let load: (String) async throws -> Void
    let unloadAll: () async throws -> Void
    let set: ([String: JSONValue]) async throws -> Void
    var report: ((text: String, ok: Bool)?) -> Void
    @State private var busy = false

    var body: some View {
        Group {
            Menu {
                ForEach(loadable) { m in Button(m.name) { run { try await load(m.id) } } }
            } label: {
                Label("Load a model", systemImage: "arrow.down.circle")
            }
            .disabled(loadable.isEmpty)
            .accessibilityIdentifier("monitor.load")
            if holdsModels {
                Button("Unload all", role: .destructive) { run { try await unloadAll() } }
                    .accessibilityIdentifier("monitor.unloadAll")
            }
            Stepper(value: Binding(get: { server.maxLoaded ?? 1 }, set: { n in run { try await set(["maxLoaded": .int(Int64(n))]) } }), in: 1...8) {
                LabeledContent("Models kept loaded", value: "\(server.maxLoaded ?? 1)")
            }
            .accessibilityIdentifier("monitor.maxLoaded")
            Picker("Unload when idle", selection: Binding(get: { server.idleTtlSeconds ?? 900 }, set: { t in run { try await set(["idleTtlSeconds": .int(Int64(t))]) } })) {
                ForEach(ModelServerSettings.idleChoices, id: \.self) { t in Text(Self.idle(t)).tag(t) }
            }
            .accessibilityIdentifier("monitor.idleTtl")
            Toggle("Load when a chat asks", isOn: Binding(get: { server.jitLoad ?? true }, set: { on in run { try await set(["jitLoad": .bool(on)]) } }))
                .accessibilityIdentifier("monitor.jitLoad")
            Toggle(isOn: Binding(get: { server.overloadGuard ?? true }, set: { on in run { try await set(["overloadGuard": .bool(on)]) } })) {
                Text("Overload protection")
                Text("Stops a load before it leaves less than \(server.overloadReserveMB ?? ModelServerSettings.overloadReserveDefaultMB) MB of memory free.")
            }
            .accessibilityIdentifier("monitor.overloadGuard")
        }
        .disabled(busy || !server.devicesChoose)
    }

    static func idle(_ seconds: Int) -> String {
        switch seconds {
        case 0: String(localized: "Never")
        case 300: String(localized: "5 minutes")
        case 3600: String(localized: "1 hour")
        default: String(localized: "15 minutes")
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        report(nil)
        Task {
            do { try await work() } catch { report((error.localizedDescription, false)) }
            busy = false
        }
    }
}

/// One model the Model Server holds: where it runs, its context and memory, and Unload.
struct ResidentRow: View {
    let model: EngineStatus.Resident
    let name: String
    let budget: Int64?
    let unloading: Bool
    var unload: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                    Text(details).font(.caption).foregroundStyle(model.split ? palette.warning : palette.inkSoft)
                }
                Spacer()
                Button(action: unload) {
                    Group {
                        if unloading { ProgressView().controlSize(.small) } else { Text("Unload") }
                    }
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 12).frame(minWidth: 72, minHeight: 36)
                    .background(palette.surface2, in: Capsule())
                    .foregroundStyle(palette.danger)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(unloading)
                .accessibilityLabel("Unload \(name)")
                .accessibilityIdentifier("monitor.unload")
            }
            if let budget, budget > 0, let bytes = model.bytes {
                ProgressView(value: min(1, Double(bytes) / Double(budget))).tint(palette.accent)
                    .accessibilityLabel("Share of memory for models")
            }
        }
        .padding(.vertical, 4)
    }

    /// "GPU · 32k context · 4.7 GB", as the desktop's Local models monitor writes it.
    private var details: String {
        var parts: [String] = []
        switch model.loadedOn {
        case "gpu": parts.append(String(localized: "GPU"))
        case "gpu+cpu":
            if let g = model.gpuLayers, let t = model.totalLayers { parts.append(String(localized: "GPU + CPU (\(g)/\(t) layers)")) } else { parts.append(String(localized: "GPU + CPU")) }
        case "cpu": parts.append(String(localized: "CPU only"))
        default: break
        }
        if let c = model.contextLength { parts.append(String(localized: "\(MonitorFormat.tokens(c)) context")) }
        if let b = model.bytes { parts.append(MonitorFormat.bytes(b)) }
        return parts.joined(separator: " · ")
    }
}
