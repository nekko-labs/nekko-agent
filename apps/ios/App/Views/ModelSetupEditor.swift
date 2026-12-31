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

    init?(_ raw: JSONValue) {
        guard let key = raw["key"]?.string, setupLabels[key] != nil, let current = raw["value"]?.string else { return nil }
        id = key
        value = current
        choices = raw["choices"]?.object?.compactMapValues { $0.string }
        min = raw["min"]?.int64 ?? 0
        max = raw["max"]?.int64 ?? 0
    }

    func valid(_ text: String) -> Bool {
        if text.isEmpty { return true }
        if let choices { return choices[text] != nil }
        guard let n = Int64(text) else { return false }
        return n >= min && n <= max
    }
}

struct ModelSetupEditor: View {
    let model: String
    let computer: String?
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var controls: [SetupControl] = []
    @State private var edits: [String: String] = [:]
    @State private var failed = false
    @State private var busy = true

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if busy { ProgressView() }
            if failed { Text("Settings unavailable. Check access on the computer.").font(.footnote) }
            ForEach(controls.prefix(4)) { control($0) }
            if controls.count > 4 {
                DisclosureGroup("More controls") {
                    ForEach(controls.dropFirst(4)) { control($0) }
                }
            }
            if !controls.isEmpty {
                Button("Save for next load") { Task { await request(save: true) } }
                    .buttonStyle(.borderedProminent)
                    .disabled(edits.isEmpty || controls.contains { field in edits[field.id].map { !field.valid($0) } ?? false })
                    .accessibilityIdentifier("setup.save")
            }
        }
        .disabled(busy)
        .task { await request(save: false) }
    }

    private func control(_ field: SetupControl) -> some View {
        let label = setupLabels[field.id] ?? field.id
        let text = Binding(get: { edits[field.id] ?? field.value }, set: { edits[field.id] = $0 == field.value ? nil : $0 })
        return HStack {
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

    private func request(save: Bool) async {
        busy = true
        failed = false
        defer { busy = false }
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestModelSetup") && computer == nil {
            let sample: JSONValue = [
                ["key": "engine", "value": "llama", "choices": ["llama": "llama.cpp", "flyx": "flyx"]],
                ["key": "draftModelId", "value": .string(edits["draftModelId"] ?? "none"), "choices": ["none": "None", "draft": "Qwen3 0.6B"]],
                ["key": "contextTokens", "value": "32768", "min": 1, "max": 131072],
                ["key": "parallelSlots", "value": "2", "min": 1, "max": 8],
                ["key": "gpuLayers", "value": "0", "min": 0, "max": 48],
            ]
            controls = sample.array?.compactMap(SetupControl.init) ?? []
            edits.removeAll()
            return
        }
        #endif
        guard let computer, store.activeId == computer else { failed = true; return }
        do {
            var args: [JSONValue] = [.string(model)]
            if save { args.append(.object(edits.mapValues { .string($0) })) }
            let reply = try await store.call(change: Channels.engineModelSetup, args)
            guard store.activeId == computer, let fields = reply["fields"]?.array else { failed = true; return }
            controls = fields.compactMap(SetupControl.init)
            edits.removeAll()
            if save { await store.loadAllModels(force: true) }
        } catch { failed = true }
    }
}
