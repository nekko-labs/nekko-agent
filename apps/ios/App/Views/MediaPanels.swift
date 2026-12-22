import NekkoKit
import NekkoProtocol
import SwiftUI

/// The mode line's summary of a Photo or Video chat, as the desktop's folded Configurations chip says it: "FLUX.2 klein · 16:9".
func mediaSummary(_ params: ImageChatParams?, _ models: [ImageChatModel]) -> String {
    guard let params else { return String(localized: "Choose a model") }
    let name = params.modelId.map { id in models.first { $0.id == id }?.name ?? id } ?? String(localized: "Choose a model")
    let ratio = ImageShape.of(width: params.width, height: params.height)?.ratio ?? "\(params.width)×\(params.height)"
    return "\(name) · \(ratio)"
}

/// The quiet chip under a Photo or Video chat's message box. It opens the Configurations panel.
struct MediaSettingsChip: View {
    let chat: ChatModel
    let open: () -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        let summary = mediaSummary(chat.session?.imageParams, store.imageModels)
        Button(action: open) {
            HStack(spacing: 4) {
                Image(systemName: chat.isVideoChat ? "film" : "photo").font(.footnote).foregroundStyle(palette.accent).accessibilityHidden(true)
                Text(summary).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                ChipCaret()
            }
            .font(.footnote.weight(.medium))
            .liftedChip()
        }
        .buttonStyle(.plain)
        .disabled(chat.savedAt != nil)
        .accessibilityLabel(chat.isVideoChat ? "Video settings" : "Photo settings")
        .accessibilityValue(summary)
        .accessibilityIdentifier("media.settings")
        .task { _ = try? await store.loadImageModels() }
    }
}

/// A shape drawn at its own proportion, inside a 16pt box.
private struct ShapeGlyph: View {
    let width: Int
    let height: Int
    @Environment(\.palette) private var palette

    var body: some View {
        let long = CGFloat(max(width, height))
        RoundedRectangle(cornerRadius: 2)
            .stroke(palette.inkSoft, lineWidth: 1.5)
            .frame(width: 16 * CGFloat(width) / long, height: 16 * CGFloat(height) / long)
            .frame(width: 18, height: 18)
            .accessibilityHidden(true)
    }
}

/// The Configurations panel of Photo and Video on a phone, as on the desktop: the task row, the persona row (the
/// model), Shape as a row of real-proportion buttons, and for Photo an Advanced row that folds open. Saved
/// configurations from the computer sit in the footer. It opens by itself when a chat switches to Photo or Video.
struct MediaConfigurationsSheet: View {
    enum Kind { case photo, video }

    let kind: Kind
    @Binding var params: ImageChatParams
    /// A photo is waiting in the message box: Photo edits it, Video animates it.
    var hasPhoto = false
    /// Done saves to the chat (nil for a chat that is not made yet: the choices stay in `params`).
    var save: ((ImageChatParams) async throws -> Void)? = nil
    /// Applies a saved configuration to the chat and answers with the chat's settings now (nil: apply here).
    var applySaved: ((MediaConfiguration) async throws -> ImageChatParams?)? = nil
    /// The chat whose settings Save names (nil for a chat that is not made yet).
    var chat: ChatModel? = nil

    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var error: String?
    @State private var loading = false
    @State private var saving = false
    @State private var advanced = false
    @State private var applied: String?

    private var mode: MediaConfiguration.Mode { kind == .photo ? .photo : .video }
    private var models: [ImageChatModel] { kind == .video ? store.imageModels.filter(\.video) : store.imageModels }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    taskRow.listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                    Text(kind == .photo ? "Makes and edits pictures on your computer." : "Makes short clips from words or a photo, on your computer.")
                        .font(.footnote).foregroundStyle(palette.inkSoft)
                }
                Section { personaRow }
                Section {
                    shapeRow
                    if kind == .photo && hasPhoto { Text("The edit follows the photo’s shape unless you change it.").font(.footnote).foregroundStyle(palette.inkSoft) }
                }
                if kind == .photo { Section { advancedRows } }
                SavedConfigurationsSection(mode: mode, applied: $applied, error: $error, models: store.imageModels, chat: chat,
                                           persist: { if let save, canFinish { try await save(params) } }) { config in
                    if let applySaved {
                        if let next = try await applySaved(config) { params = next }
                    } else {
                        params = MediaConfigurationList.overlay(config, on: params)
                    }
                }
                Section {
                    if let error { Text(error).font(.footnote).foregroundStyle(palette.danger).accessibilityIdentifier("imageChat.error") }
                    Text("Applies to this chat").font(.footnote).foregroundStyle(palette.inkFaint)
                }
            }
            .navigationTitle(kind == .photo ? "Photo settings" : "Video settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Done") { done() }
                        .disabled(saving || !canFinish)
                        .accessibilityIdentifier("media.done")
                }
            }
            .task(id: store.activeId) { await load() }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("media.sheet")
    }

    private var canFinish: Bool {
        guard save != nil else { return true }
        let known = models.contains { $0.id == params.modelId }
        return known && (kind == .photo ? params.valid : params.shapeValid)
    }

    private func done() {
        guard let save else { dismiss(); return }
        saving = true
        error = nil
        Task {
            do { try await save(params); dismiss() }
            catch { self.error = error.localizedDescription }
            saving = false
        }
    }

    private func load() async {
        loading = true
        error = nil
        do { try await store.loadImageModels() } catch { self.error = error.localizedDescription }
        loading = false
        // A new chat starts on the first model rather than on nothing, as the desktop's panel does.
        if save == nil, let first = models.first, !models.contains(where: { $0.id == params.modelId }) { params.modelId = first.id }
    }

    // MARK: Task row

    /// The task follows whether a photo is in the box; it is shown, not picked.
    private var taskRow: some View {
        let items: [(String, Bool)] = kind == .photo
            ? [(String(localized: "Create"), !hasPhoto), (String(localized: "Edit"), hasPhoto)]
            : [(String(localized: "From words"), !hasPhoto), (String(localized: "From a photo"), hasPhoto)]
        return HStack(spacing: 8) {
            ForEach(items, id: \.0) { item in
                Text(item.0).font(.subheadline.weight(.medium))
                    .padding(.horizontal, 14).frame(minHeight: 44)
                    .background(item.1 ? palette.accent : palette.surface2, in: Capsule())
                    .foregroundStyle(item.1 ? palette.onAccent : palette.inkSoft)
                    .accessibilityAddTraits(item.1 ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("media.tasks")
    }

    // MARK: Persona row

    private var personaRow: some View {
        let current = models.first { $0.id == params.modelId }
        let name = current?.name ?? (loading ? String(localized: "Reading models…") : String(localized: "Choose a model"))
        return VStack(alignment: .leading, spacing: 6) {
            Menu {
                ForEach(models) { m in
                    Button { params.modelId = m.id } label: {
                        if params.modelId == m.id { Label(m.name, systemImage: "checkmark") } else { Text(m.name) }
                    }
                }
                if models.isEmpty { Text(kind == .video ? "No video model yet" : "No picture model yet") }
            } label: {
                HStack(spacing: 12) {
                    Text(String(name.prefix(1)).uppercased()).font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                        .frame(width: 36, height: 36).background(palette.accent.opacity(0.14), in: Circle())
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name).foregroundStyle(palette.ink).lineLimit(1)
                        Text(kind == .video ? "Video model · this computer" : "Image model · this computer").font(.footnote).foregroundStyle(palette.inkSoft)
                    }
                    Spacer(minLength: 4)
                    if loading { ProgressView() } else { Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(palette.inkFaint) }
                }
                .frame(minHeight: 56).contentShape(Rectangle())
            }
            .disabled(loading && models.isEmpty)
            .accessibilityIdentifier("imageChat.model")
            if !loading && models.isEmpty && error == nil {
                Text(kind == .video
                     ? "A video model makes clips from words or a photo. Get one in Model Server on your computer, then refresh here."
                     : "A picture model makes and edits pictures. Finish model and runtime setup on your computer, then refresh here.")
                    .font(.footnote).foregroundStyle(palette.inkSoft)
                Button("Refresh models") { Task { await load() } }.font(.footnote)
            }
        }
    }

    // MARK: Shape

    private var shapeRow: some View {
        let custom = ImageShape.of(width: params.width, height: params.height) == nil
        return VStack(alignment: .leading, spacing: 6) {
            Text("Shape").font(.footnote).foregroundStyle(palette.inkSoft)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if custom { shapeButton(width: params.width, height: params.height, label: "\(params.width)×\(params.height)", on: true) }
                    ForEach(ImageShape.all) { s in
                        shapeButton(width: s.width, height: s.height, label: s.ratio, on: s.width == params.width && s.height == params.height)
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .accessibilityIdentifier("media.shapes")
    }

    private func shapeButton(width: Int, height: Int, label: String, on: Bool) -> some View {
        Button { params.width = width; params.height = height } label: {
            HStack(spacing: 6) {
                ShapeGlyph(width: width, height: height)
                Text(label).font(.subheadline.weight(.medium))
            }
            .padding(.horizontal, 12).frame(minHeight: 44)
            .background(on ? palette.accent.opacity(0.16) : palette.surface2, in: Capsule())
            .overlay(Capsule().stroke(on ? palette.accent : .clear, lineWidth: 1.5))
            .foregroundStyle(palette.ink)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("media.shape.\(width)x\(height)")
    }

    // MARK: Photo's Advanced

    @ViewBuilder private var advancedRows: some View {
        DisclosureGroup(isExpanded: $advanced) {
            Text("More steps take longer; guidance sets how closely it follows your words. Seed −1 gives a fresh variation.")
                .font(.footnote).foregroundStyle(palette.inkSoft)
            Stepper("Steps: \(params.steps)", value: $params.steps, in: 1...100)
            Stepper("Guidance: \(params.cfgScale, specifier: "%g")", value: $params.cfgScale, in: 0...30, step: 1)
            if params.cfgScale != params.cfgScale.rounded() {
                Text("Your computer saved a guidance this phone cannot send. Use a whole number.").font(.footnote).foregroundStyle(palette.inkSoft)
                Button("Use guidance 4") { params.cfgScale = 4 }
            }
            TextField("Seed (−1 is random)", value: $params.seed, format: .number)
                .keyboardType(.numbersAndPunctuation)
                .accessibilityIdentifier("imageChat.seed")
            Button("New variation each time") { params.seed = -1 }.disabled(params.seed < 0)
        } label: {
            HStack {
                Text("Advanced")
                Spacer()
                Text("Steps \(params.steps) · seed \(params.seed < 0 ? String(localized: "random") : String(params.seed))")
                    .font(.footnote).foregroundStyle(palette.inkSoft)
            }
            .frame(minHeight: 44)
        }
        .accessibilityIdentifier("media.advanced")
    }
}

/// The computer's saved configurations of one mode, in the panel's footer: a row each (a tap applies it), a star to
/// start new chats of the mode with it and a delete, and a Save action that names this chat's current settings.
/// Save, star and delete are signed Change calls on the computer's list only (`chat` is nil on a chat that is not
/// made yet, so there is nothing to name and nothing is written).
struct SavedConfigurationsSection: View {
    let mode: MediaConfiguration.Mode
    @Binding var applied: String?
    @Binding var error: String?
    var models: [ImageChatModel] = []
    var chat: ChatModel? = nil
    /// Saves the panel's own changes to the chat first, so the computer names what the panel shows.
    var persist: (() async throws -> Void)? = nil
    let apply: (MediaConfiguration) async throws -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var working: String?
    @State private var naming = false
    @State private var name = ""
    @State private var saving = false
    @FocusState private var nameFocused: Bool

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var nameValid: Bool { MediaConfiguration.nameOk(name) }

    var body: some View {
        let list = store.pcSettings.mediaConfigurations.filter { $0.mode == mode }
        let starred = store.pcSettings.defaultMediaConfigurations[mode]
        if !list.isEmpty || chat != nil {
            Section {
                ForEach(list) { c in
                    HStack(spacing: 2) {
                        Button { run(c) } label: {
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(c.name).foregroundStyle(palette.ink).lineLimit(1)
                                    let detail = c.detail(voiceName: { id in store.voiceChoices?.voices.first { $0.id == id }?.name },
                                                          modelName: { id in models.first { $0.id == id }?.name })
                                    if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(1) }
                                }
                                Spacer(minLength: 4)
                                if working == c.id { ProgressView() }
                                else if applied == c.id { Image(systemName: "checkmark").foregroundStyle(palette.accent).accessibilityHidden(true) }
                            }
                            .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("media.saved.\(c.id)")
                        if let chat {
                            Button { star(c, starred: starred == c.id, chat: chat) } label: {
                                Image(systemName: starred == c.id ? "star.fill" : "star").foregroundStyle(starred == c.id ? palette.accent : palette.inkFaint)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(starred == c.id ? "Stop starting new chats with \(c.name)" : "Start new chats with \(c.name)")
                            .accessibilityAddTraits(starred == c.id ? .isSelected : [])
                            .accessibilityIdentifier("media.saved.star.\(c.id)")
                            Button { remove(c, chat: chat) } label: {
                                Image(systemName: "trash").foregroundStyle(palette.inkFaint).frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Delete \(c.name)")
                            .accessibilityIdentifier("media.saved.delete.\(c.id)")
                        } else if starred == c.id {
                            Image(systemName: "star.fill").font(.footnote).foregroundStyle(palette.accent).accessibilityLabel("Default")
                        }
                    }
                    .disabled(working != nil || saving)
                }
                if let chat { saveRow(chat: chat, count: list.count) }
            } header: {
                if !list.isEmpty { Text("Saved · \(list.count)") }
            } footer: {
                Text(chat == nil ? "Saved on your computer. Change them there." : "Saved on your computer. Star one to start new chats with it.")
            }
        }
    }

    @ViewBuilder private func saveRow(chat: ChatModel, count: Int) -> some View {
        if naming {
            VStack(alignment: .leading, spacing: 6) {
                TextField("Name this configuration", text: $name)
                    .focused($nameFocused)
                    .submitLabel(.done)
                    .onSubmit { if nameValid { save(chat) } }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("media.save.name")
                if !name.isEmpty && !nameValid {
                    Text("Use 1 to 40 characters, with no line breaks.").font(.footnote).foregroundStyle(palette.danger)
                }
                HStack {
                    Button("Cancel") { naming = false; name = "" }.accessibilityIdentifier("media.save.cancel")
                    Spacer()
                    Button(saving ? "Saving…" : "Save") { save(chat) }
                        .disabled(!nameValid || saving)
                        .accessibilityIdentifier("media.save.confirm")
                }
                .frame(minHeight: 44)
            }
            .onAppear { nameFocused = true }
        } else if count >= MediaConfiguration.maxPerMode {
            Text("Keep up to \(MediaConfiguration.maxPerMode) configurations. Delete one to save another.").font(.footnote).foregroundStyle(palette.inkSoft)
        } else {
            Button { naming = true } label: {
                Label("Save as configuration", systemImage: "plus").foregroundStyle(palette.accent).frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(chat.running || chat.sending || chat.savedAt != nil)
            .accessibilityIdentifier("media.save")
        }
    }

    private func run(_ c: MediaConfiguration) {
        working = c.id
        error = nil
        Task {
            do { try await apply(c); applied = c.id }
            catch { self.error = error.localizedDescription }
            working = nil
        }
    }

    private func save(_ chat: ChatModel) {
        guard nameValid else { return }
        saving = true
        error = nil
        let typed = name
        Task {
            do {
                try await persist?()
                try await chat.saveConfiguration(name: typed)
                naming = false
                name = ""
            } catch { self.error = error.localizedDescription }
            saving = false
        }
    }

    private func star(_ c: MediaConfiguration, starred: Bool, chat: ChatModel) {
        working = c.id
        error = nil
        Task {
            do { try await chat.setDefaultConfiguration(mode, to: starred ? nil : c) }
            catch { self.error = error.localizedDescription }
            working = nil
        }
    }

    private func remove(_ c: MediaConfiguration, chat: ChatModel) {
        working = c.id
        error = nil
        Task {
            do { try await chat.deleteConfiguration(c) }
            catch { self.error = error.localizedDescription }
            working = nil
        }
    }
}

/// A chat's Photo or Video panel: a draft of the chat's settings, so closing without Done changes nothing live.
struct MediaChatSettingsSheet: View {
    let chat: ChatModel
    var hasPhoto = false
    @State private var params: ImageChatParams
    @Environment(\.dismiss) private var dismiss

    init(chat: ChatModel, hasPhoto: Bool = false) {
        self.chat = chat
        self.hasPhoto = hasPhoto
        _params = State(initialValue: chat.session?.imageParams ?? ImageChatParams())
    }

    var body: some View {
        MediaConfigurationsSheet(
            kind: chat.isVideoChat ? .video : .photo, params: $params, hasPhoto: hasPhoto,
            save: { next in
                if chat.isVideoChat { try await chat.setVideoParams(next) } else { try await chat.setImageParams(next) }
            },
            applySaved: { config in
                try await chat.applyConfiguration(config)
                return chat.session?.imageParams
            },
            chat: chat)
            .onDisappear { Task { await chat.setConfigurationsOpen(false) } }
    }
}
