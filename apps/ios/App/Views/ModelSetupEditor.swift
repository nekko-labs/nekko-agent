import NekkoKit
import NekkoProtocol
import SwiftUI

private let setupLabels: [String: String] = [
    "engine": String(localized: "Engine"),
    "draftModelId": String(localized: "Draft model"),
    "contextTokens": String(localized: "Total context (tokens)"),
    "parallelSlots": String(localized: "Parallel slots"),
    "gpuLayers": String(localized: "GPU layers"),
    "kvCacheDtype": String(localized: "KV cache"),
    "threads": String(localized: "CPU threads"),
    "threadsBatch": String(localized: "Batch threads"),
    "batchSize": String(localized: "Batch size"),
    "ubatchSize": String(localized: "Microbatch size"),
    "cpuMoeLayers": String(localized: "CPU expert layers"),
    "cpuFfnLayers": String(localized: "CPU FFN layers"),
    "moeCacheMiB": String(localized: "Expert cache (MiB)"),
    "seed": String(localized: "Seed"),
    "flashAttention": String(localized: "Flash attention"),
    "mmap": String(localized: "Memory mapping"),
    "mlock": String(localized: "Lock in memory"),
    "kvOnGpu": String(localized: "KV cache on GPU"),
    "lazyTables": String(localized: "Load tables on demand"),
    "ttlSeconds": String(localized: "Keep loaded (seconds)"),
    "thinking": String(localized: "Thinking"),
]

private struct SetupControl: Identifiable {
    let id: String
    let value: String
    let choices: [String: String]?
    let min: Int64
    let max: Int64
    let requiresResolution: Bool

    init?(_ raw: JSONValue) {
        guard let key = raw["key"]?.string, setupLabels[key] != nil, let current = raw["value"]?.string else { return nil }
        id = key
        value = current
        choices = raw["choices"]?.object?.compactMapValues { $0.string }
        min = raw["min"]?.int64 ?? 0
        max = raw["max"]?.int64 ?? 0
        requiresResolution = raw["requiresResolution"]?.bool == true
    }

    var primary: Bool { ["engine", "draftModelId", "contextTokens", "parallelSlots"].contains(id) }

    // Match loadSettings.contextStops and retain a custom preset as its own stop.
    var stops: [Int64] {
        guard min >= 0, max >= min else { return [] }
        if id == "parallelSlots" || id == "gpuLayers" { return max <= 4096 ? Array(min...max) : [] }
        guard id == "contextTokens", min >= 1, max <= 16_777_216 else { return [] }
        var values: Set<Int64> = [Swift.max(min, Swift.min(max, 4096)), max]
        for n in stride(from: Int64(10240), through: max - 5120, by: 10240) where n >= min { values.insert(n) }
        if let n = Int64(value), (min...max).contains(n) { values.insert(n) }
        return values.sorted()
    }

    func valid(_ text: String) -> Bool {
        if text.isEmpty { return true }
        if let choices { return choices[text] != nil }
        guard let n = Int64(text) else { return false }
        return n >= min && n <= max
    }
}

private struct SetupSlider: View {
    let id: String
    let label: String
    let stops: [Int64]
    @Binding var text: String
    @Environment(\.palette) private var palette

    private func display(_ n: Int64) -> String {
        id == "contextTokens" && n % 1024 == 0 ? "\(n / 1024)k" : n.formatted()
    }

    var body: some View {
        let index = Int64(text).flatMap { stops.firstIndex(of: $0) }
        let current = Int64(text).map(display) ?? String(localized: "Auto")
        let last = stops.count - 1
        VStack(spacing: 0) {
            HStack {
                Text(verbatim: label).font(.subheadline.weight(.semibold))
                Spacer()
                Text(verbatim: current).monospacedDigit()
                if !text.isEmpty {
                    Button("Auto") { text = "" }.frame(minWidth: 44, minHeight: 44)
                        .accessibilityLabel(Text(verbatim: label + ": " + String(localized: "Auto")))
                }
            }.font(.subheadline).frame(minHeight: 44)
            GeometryReader { geo in
                let width = max(1, geo.size.width - 20)
                let x = 10 + width * CGFloat(index ?? 0) / CGFloat(max(1, last))
                let start: CGFloat = index == nil ? 0 : x + 6
                ZStack(alignment: .leading) {
                    Capsule().fill(palette.inkFaint.opacity(0.3))
                        .frame(width: max(0, geo.size.width - start), height: 6).offset(x: start)
                    if index != nil {
                        Capsule().fill(palette.accent).frame(width: x - 6, height: 6)
                        Capsule().fill(palette.accent).frame(width: 4, height: 20).offset(x: x - 2)
                    }
                }
                .frame(width: geo.size.width, height: 44, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { point in choose(point.x, width) }
                .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { drag in
                    if abs(drag.translation.width) > abs(drag.translation.height) { choose(drag.location.x, width) }
                })
            }
            .frame(height: 44)
            .accessibilityElement()
            .accessibilityLabel(Text(verbatim: label)).accessibilityValue(Text(verbatim: current))
            .accessibilityIdentifier("setup." + id)
            .accessibilityAdjustableAction { direction in
                let next = (index ?? -1) + (direction == .increment ? 1 : -1)
                text = String(stops[max(0, min(last, next))])
            }
            HStack {
                Text(verbatim: display(stops[0]))
                Spacer()
                if last > 0 { Text(verbatim: display(stops[last])) }
            }.font(.caption).foregroundStyle(palette.inkSoft)
        }
    }

    private func choose(_ x: CGFloat, _ width: CGFloat) {
        let fraction = max(0, min(1, (x - 10) / width))
        text = String(stops[Int((fraction * CGFloat(stops.count - 1)).rounded())])
    }
}

#if DEBUG
@MainActor private enum SetupSample { static var edits: [String: String] = [:] }
#endif

struct ModelSetupEditor<Details: View>: View {
    let model: String
    let computer: String?
    @ViewBuilder let details: () -> Details
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var controls: [SetupControl] = []
    @State private var edits: [String: String] = [:]
    @State private var failed = false
    @State private var busy = true
    @State private var savedEngine = ""
    @State private var supportsPreview = false

    private var incompatibleEdits: [String] {
        edits.keys.filter { key in
            key != "engine" && !controls.contains { $0.id == key && ($0.choices == nil || $0.valid(edits[key] ?? "")) }
        }
    }

    private var needsDraft: Bool {
        controls.contains { $0.requiresResolution } && (edits["draftModelId"] ?? "").isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if busy { ProgressView() }
            if failed { Text("Settings unavailable. Check access on the computer.").font(.footnote) }
            ForEach(controls.filter(\.primary)) { control($0) }
            let advanced = controls.filter { !$0.primary }
            if !advanced.isEmpty {
                DisclosureGroup { ForEach(advanced) { control($0) } } label: {
                    Text("More controls").frame(minHeight: 44)
                }
            }
            if !incompatibleEdits.isEmpty {
                Text("Some edits don’t apply to this engine.").font(.footnote)
                Button("Discard incompatible edits") {
                    for key in incompatibleEdits { edits.removeValue(forKey: key) }
                }.frame(minHeight: 44)
            }
            if needsDraft { Text("Choose None or a compatible draft model.").font(.footnote) }
            if controls.isEmpty && failed { details() }
            if !controls.isEmpty {
                DisclosureGroup { details() } label: { Text("Model details").frame(minHeight: 44) }
                Button { Task { await request(save: true) } } label: {
                    Text("Save for next load").font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 32)
                }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).tint(palette.accent)
                    .disabled(edits.isEmpty || !incompatibleEdits.isEmpty || needsDraft || controls.contains { field in
                        edits[field.id].map { !field.valid($0) } ?? false
                    })
                    .accessibilityIdentifier("setup.save")
            }
        }
        .disabled(busy)
        .task { await request(save: false) }
    }

    @ViewBuilder private func control(_ field: SetupControl) -> some View {
        let label = setupLabels[field.id] ?? field.id
        let text = Binding(get: {
            if let pending = edits[field.id], field.valid(pending) || field.choices == nil { return pending }
            return field.value
        }, set: { next in
            if field.id == "engine" && supportsPreview {
                if next != field.value { Task { await request(save: false, engine: next) } }
            } else {
                edits[field.id] = next == field.value ? nil : next
            }
        })
        let stops = field.stops
        if !stops.isEmpty {
            SetupSlider(id: field.id, label: label, stops: stops, text: text)
        } else {
            HStack {
                Text(verbatim: label)
                Spacer()
                if let choices = field.choices {
                    Picker(selection: text) {
                        Text("Auto").tag("")
                        ForEach(choices.keys.sorted(), id: \.self) { key in
                            let value = ["true": String(localized: "On"), "false": String(localized: "Off"), "none": String(localized: "None")][key] ?? choices[key] ?? ""
                            Text(verbatim: value).tag(key)
                        }
                    } label: { Text(verbatim: label) }
                    .labelsHidden().accessibilityIdentifier("setup." + field.id)
                } else {
                    TextField("Auto", text: text).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                        .textFieldStyle(.roundedBorder).frame(maxWidth: 128)
                        .accessibilityLabel(Text(verbatim: label)).accessibilityIdentifier("setup." + field.id)
                }
            }
            .frame(minHeight: 44)
        }
    }

    private func accept(_ fields: [JSONValue], engine: String?) {
        controls = fields.compactMap(SetupControl.init)
        if let engine {
            edits["engine"] = engine == savedEngine ? nil : engine
        } else {
            savedEngine = controls.first { $0.id == "engine" }?.value ?? ""
            edits.removeAll()
        }
    }

    private func request(save: Bool, engine: String? = nil) async {
        busy = true
        failed = false
        defer { busy = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestModelSetup") && computer == nil {
            if save { SetupSample.edits.merge(edits) { _, next in next } }
            let selected = engine ?? SetupSample.edits["engine"] ?? "llama"
            var sample: [JSONValue] = [
                ["key": "engine", "value": .string(selected), "choices": ["llama": "llama.cpp", "flyx": "flyx", "bloomery": "Bloomery"]],
                ["key": "contextTokens", "value": .string(SetupSample.edits["contextTokens"] ?? "32768"), "min": 1, "max": 131072],
            ]
            if selected != "bloomery" {
                sample.insert(["key": "draftModelId", "value": .string(SetupSample.edits["draftModelId"] ?? "none"),
                               "choices": ["none": "None", "draft": "Qwen3 0.6B"]], at: 1)
            }
            if selected == "llama" || selected.isEmpty {
                sample += [
                    ["key": "parallelSlots", "value": "2", "min": 1, "max": 8],
                    ["key": "gpuLayers", "value": "0", "min": 0, "max": 48],
                ]
            }
            supportsPreview = true
            accept(sample, engine: engine)
            return
        }
        #endif
        guard let computer, store.activeId == computer else { failed = true; return }
        do {
            var args: [JSONValue] = [.string(model)]
            if save { args.append(.object(edits.mapValues { .string($0) })) }
            if let engine, engine != savedEngine { args.append(["previewEngine": .string(engine)]) }
            let reply = try await store.call(change: Channels.engineModelSetup, args)
            guard store.activeId == computer, let fields = reply["fields"]?.array else { failed = true; return }
            supportsPreview = reply["supportsEnginePreview"]?.bool == true
            accept(fields, engine: engine)
            if save { await store.loadAllModels(force: true) }
        } catch { failed = true }
    }
}
