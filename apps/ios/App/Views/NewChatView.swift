import NekkoKit
import NekkoProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Start a chat on the computer: model (every enabled provider's, starred
/// first), effort, the computer a local model runs on, project folder, tool
/// policy, and the first message with its photos.
struct NewChatView: View {
    @Binding var path: [Route]
    /// Show the created chat (pushed on iPhone, the split view's detail on iPad).
    var opened: (String) -> Void = { _ in }
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var imageChat = false
    /// A video chat: a normal text chat made with chatType `video` (the desktop's). Never with `imageChat`.
    @State private var videoChat = false
    /// A Voice chat: made with chatType `voice`; the work runs on the computer. Never with `imageChat` or `videoChat`.
    @State private var voiceChat = false
    @State private var imageParams = ImageChatParams()
    @State private var showImageSettings = false
    /// A Video chat's model and shape (its panel opens by itself when Video is chosen, as Photo's does).
    @State private var videoParams = ImageChatParams()
    @State private var showVideoSettings = false
    @State private var model: (String, String)?
    @State private var folder: String?
    @State private var choseFolder = false
    @State private var cachedSupportingFolders: [String] = []
    @State private var mode: PcSettings.ChatMode?
    /// A concrete draft choice; otherwise resolve the last-used choice for this computer.
    @State private var effort: Effort?
    /// The saved configuration picked for this chat; nil for the computer's starred one.
    @State private var configurationId: String?
    @State private var showConfigurations = false
    /// The computer was picked here: keep offering the choice while its models load.
    @State private var pickedComputer = false
    @State private var renamingComputer: Computer?
    @State private var computerName = ""
    @State private var text = ""
    @State private var dictation = Dictation()
    @State private var skill: SkillSummary?
    @State private var skillComputer: String?
    @State private var catalog: (computer: String, skills: [SkillSummary])?
    @State private var greetingProfile: (account: String, name: String)?
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingPhotos = false
    @State private var pickingFiles = false
    /// Files for the first message: they go to the computer once the chat exists.
    @State private var fileTray = FileTray()
    /// Set on the phone: this is the Agents bar's open composer (ComposerMorph), not a pushed page.
    var morph: ComposerMorph?
    private var anchored: Bool { morph != nil }
    private static let addMenuSpace = "newChat.addMenu"
    @State private var typing = false
    @State private var images: [String] = []
    @State private var loadingPhotos = false
    @State private var busy = false
    @State private var error: String?
    @State private var showModels = false
    @State private var foldersOpen = false
    @State private var glowBox = GlowBox()
    @State private var fieldFrame = FieldFrame()
    @State private var restored = false
    /// Why the computer turned down a chat started offline (it came back here).
    @State private var refusal: String?
    @Environment(CloudSync.self) private var cloud
    @Environment(PhoneChats.self) private var phone
    /// The chat runs on this iPhone, on one of its own providers (decision 0050).
    @State private var onPhone = false
    @State private var phoneModel: (String, String)?
    @State private var pickingPhoneModel = false
    /// "Send your first prompt", over someone's first ever new chat (FirstPromptIntroView.shouldShow).
    @State private var firstPromptIntro = false
    @Environment(ConnectorsModel.self) private var connectors
    /// The connect note's checklist sheet, and the row it closed for.
    @State private var connectSheet = false
    @State private var pendingConnect: ConnectChecklist.Item?
    /// The checklist or note was just closed: Undo shows where it was for a few seconds.
    @State private var connectUndo = false
    @Environment(\.dismiss) private var dismiss
    /// Auto (2026-11-05): a chat on a local model starts on a free computer.
    /// Off once a computer is picked by hand, or when New chat opened from one computer's list.
    @State private var autoOn = true
    /// What Auto chose last, and why (the line under Run on).
    @State private var autoPick: MachinePick?
    @State private var autoFinding = false
    /// Bumped to run Auto again: a local model picked, or Automatic chosen.
    @State private var autoRun = 0
    /// Auto set the model (a local one), on the computer it moved to.
    @State private var autoChoseModel = false
    /// What a chat on this computer starts with (`context:preview` for a chat that doesn't exist yet).
    @State private var startContext: ContextUsage?

    private var effortLevels: [Effort] {
        catalogEffort(store, model?.0, model?.1)?.levels ?? []
    }

    private var selectedEffort: Effort? {
        guard let model else { return nil }
        let saved = store.activeId.flatMap { app.prefs.modelEfforts[$0] }
        let perModel = (saved?[effortKey(model)] ?? saved?[model.1]).flatMap(Effort.init(rawValue:))
        let legacy = store.activeId.flatMap { app.prefs.lastEffort[$0] }.flatMap(Effort.init(rawValue:))
        let candidate = effort ?? configuration?.options.effort ?? perModel ?? legacy ?? store.pcSettings.effort
        return supportedEffort(candidate, providerId: model.0, modelId: model.1)
    }

    private func effortKey(_ model: (String, String)) -> String { "\(model.0)::\(model.1)" }

    private func supportedEffort(_ value: Effort?, providerId: String, modelId: String) -> Effort? {
        guard let value, catalogEffort(store, providerId, modelId)?.levels.contains(value) == true else { return nil }
        return value
    }

    /// The configuration the chat starts in: the one picked, else the computer's starred one.
    private var configuration: SavedMode? {
        let modes = store.pcSettings.savedModes ?? []
        return modes.first { $0.id == configurationId } ?? modes.first { $0.id == store.pcSettings.defaultSavedModeId }
    }

    private func choose(_ c: SavedMode) {
        configurationId = c.id
        // Its own Approvals and effort, not what was picked before it.
        mode = nil
        effort = nil
    }

    private var selectedTools: PcSettings.ChatMode {
        mode ?? configuration?.options.mode ?? app.prefs.newChatTools(computer: store.activeId, settings: store.pcSettings)
    }

    private var effortSetter: ((Effort) -> Void)? {
        app.prefs.shows("effort") ? { chooseEffort($0) } : nil
    }

    private func chooseEffort(_ value: Effort) {
        guard let model, effortLevels.contains(value) else { return }
        effort = value
        if let id = store.activeId { app.prefs.modelEfforts[id, default: [:]][effortKey(model)] = value.rawValue }
    }

    private var toolsChoice: Binding<PcSettings.ChatMode> {
        Binding(get: { selectedTools }, set: { value in
            mode = value
            // An override of a configuration is this chat's alone: the next one starts in its configuration again.
            if configuration == nil, let id = store.activeId { app.prefs.lastTools[id] = value.rawValue }
        })
    }

    private func rememberChoices() {
        guard configuration == nil, let id = store.activeId else { return }
        app.prefs.lastTools[id] = selectedTools.rawValue
    }

    private var offline: Bool { !onPhone && store.conn != .online }

    /// The notes that sit in the empty space above the open composer, or at the top of the pushed page.
    @ViewBuilder private var notes: some View {
                if offline, let computer = store.active {
                    if !imageChat && !videoChat && !voiceChat && supportingFolders.isEmpty {
                        if store.conn == .connecting {
                            ReconnectingNotice(name: computer.name)
                                .accessibilityIdentifier("newChat.offlineNote")
                        } else {
                            note(Label("\(computer.name) · \(stateName(store.conn))", systemImage: "desktopcomputer"), color: palette.inkSoft)
                                .accessibilityIdentifier("newChat.offlineNote")
                        }
                    } else {
                        note(Label(imageChat ? "Reconnect to generate images. Your image-chat draft stays here and will not be queued as text." : voiceChat ? "Reconnect to start a Voice chat. Voice work runs on your computer, and your draft stays here." : videoChat ? "Reconnect to start a video chat. Your draft stays here and will not be queued as text." : "Reconnect to start with your starred supporting folders. They require confirmation on this iPhone; your draft stays here.",
                                   systemImage: "tray.and.arrow.up"), color: palette.inkSoft)
                            .accessibilityIdentifier("newChat.offlineNote")
                    }
                }
                if let refusal { note(Label(refusal, systemImage: "exclamationmark.bubble"), color: palette.danger) }
                connectHints.padding(.horizontal, 12)
                // Above the box, as nothing goes below it (#1599).
                if let error { Text(error).font(.footnote).foregroundStyle(palette.danger) }
    }

    private var pushedBody: some View {
        // The page's height without the keyboard, so the box rises with it.
        GeometryReader { page in
            ScrollView {
                VStack(spacing: 14) {
                    notes
                    // Two parts of the free space above and one below: the lower middle, in a thumb's reach (#5577).
                    Spacer(minLength: 0)
                    Spacer(minLength: 0)
                    // The desktop's clean start (2026-10-26): a peeking Nekko and a question over a glass message box.
                    NewChatGreeting(paused: !text.isEmpty || !images.isEmpty || selectedSkill != nil, name: greetingName)
                        .padding(.top, 8)
                        .zIndex(1)
                    composer.padding(.top, -14)
                    limitLine.padding(.horizontal, 12).padding(.top, -6)
                    Spacer(minLength: 0)
                }
                .frame(maxWidth: 600)
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
                .frame(maxWidth: .infinity, minHeight: page.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .coordinateSpace(name: Self.addMenuSpace)
        .background { ChatGlow(agentTurn: false, listening: dictation.recording, box: glowBox) }
        .navigationTitle("New chat")
        .navigationBarTitleDisplayMode(.inline)
        .floatingKeyboardDismiss()
    }

    /// The Agents bar opened: the backdrop and notes fade in, Nekko rises from behind the panel's edge,
    /// and the one panel at the bottom grows from the slim bar (ComposerMorph).
    private func anchoredBody(_ morph: ComposerMorph) -> some View {
        ZStack(alignment: .bottom) {
            ChatGlow(agentTurn: false, listening: dictation.recording, box: glowBox).opacity(clamp01(morph.p)).ignoresSafeArea()
            // Offline and limit notes fill the empty space at the top, so the composer never jumps.
            VStack(spacing: 14) {
                notes
                limitLine.padding(.horizontal, 12)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: 600).padding(.horizontal, 16).padding(.top, 8)
            .opacity(clamp01((morph.p - 0.6) * 2.5))
            .frame(maxHeight: .infinity, alignment: .top)
            composer
                .padding(.horizontal, 16).padding(.bottom, 4)
                .frame(maxWidth: 600 + 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .coordinateSpace(name: Self.addMenuSpace)
        .contentShape(Rectangle())
        .simultaneousGesture(DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { v in
                guard morph.held || (v.translation.height > 8 && v.translation.height > abs(v.translation.width)) else { return }
                if !morph.held { typing = false }
                morph.drag(dy: v.translation.height)
            }
            .onEnded { v in
                guard morph.held else { return }
                morph.release(velocity: v.velocity.height / 1000) { minimize() }
                if morph.isOpen { typing = true }
            })
    }

    /// Every way down: the arrow, Back, VoiceOver's escape and the swipe all end here.
    func minimize() {
        typing = false
        morph?.close()
    }

    /// Erased so `body`'s modifiers wrap a small box, not the whole tree. Optimized code puts every
    /// intermediate modifier layer on the stack at full size; inline, the tree overflowed an iPhone's
    /// 1 MB main stack (#5051).
    private var content: AnyView {
        AnyView(Group {
            if let morph { anchoredBody(morph) } else { pushedBody }
        })
    }

    var body: some View {
        content
        .sheet(isPresented: $firstPromptIntro, onDismiss: { app.prefs.firstPromptIntroSeen = true }) { FirstPromptIntroView() }
        .task(id: "\(onPhone) \(store.summariesLoaded)") { checkFirstPromptIntro() }
        .sheet(isPresented: $pickingPhoneModel) {
            PhoneModelPicker(selected: phoneModel) { p, m in
                phoneModel = (p, m)
                app.prefs.lastModel[PhoneProviders.computerId] = "\(p)::\(m)"
            }
        }
        .sheet(isPresented: $connectSheet, onDismiss: {
            if let item = pendingConnect { pendingConnect = nil; openConnect(item) }
        }) {
            ConnectChecklistSheet(rows: connectRows) { pendingConnect = $0 }
        }
        // Once a message has been sent anywhere, the checklist gives way to the note for good.
        .onChange(of: sentBefore, initial: true) { _, sent in
            if sent && !app.prefs.firstMessageSent { app.prefs.firstMessageSent = true }
        }
        .task(id: connectUndo) {
            guard connectUndo else { return }
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { connectUndo = false }
        }
        .sheet(isPresented: $showImageSettings) { MediaConfigurationsSheet(kind: .photo, params: $imageParams) }
        .sheet(isPresented: $showVideoSettings) { MediaConfigurationsSheet(kind: .video, params: $videoParams) }
        .sheet(isPresented: $showConfigurations) {
            NewChatConfigurationsSheet(configurations: store.pcSettings.savedModes ?? [], current: configuration, approvals: toolsChoice, pick: choose)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(palette.paper)
        }
        .sheet(isPresented: $showModels) {
            ModelPicker(selected: (model?.0, model?.1), effort: selectedEffort,
                        setEffort: effortSetter) { p, m in
                if model?.0 != p || model?.1 != m { effort = nil }
                model = (p, m)
                autoChoseModel = false
                if let id = store.activeId { app.prefs.lastModel[id] = "\(p)::\(m)" }
                autoPick = nil
                autoRun += 1
            }
        }
        .sheet(isPresented: $foldersOpen) {
            NavigationStack {
                FoldersView().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { foldersOpen = false } } }
            }
        }
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 4, matching: .images)
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { fileTray.add(urls) }
        }
        .task(id: photos) {
            guard !photos.isEmpty else { return }
            loadingPhotos = true
            let loaded = await ImageAttachments.load(photos)
            if !Task.isCancelled { images = loaded }
            loadingPhotos = false
        }
        .onAppear(perform: restoreDraft)
        .onAppear(perform: takeKind)
        .onChange(of: app.newChatKind) { _, _ in takeKind() }
        .onAppear(perform: pickDefault)
        .onAppear(perform: pickPlace)
        .onAppear {
            guard let morph else { return }
            if morph.entry == .photos && !attachmentsOff { pickingPhotos = true }
            else { typing = true }
        }
        .onAppear(perform: takeShared)
        .onAppear { autoOn = app.prefs.chatsFilter == nil }
        .task(id: autoRun) { await runAuto() }
        .task(id: "\(store.activeId ?? "") \(store.conn == .online)") { await loadStartContext() }
        .task(id: cloud.fleetRefreshKey) {
            guard cloud.fleetEnabled, cloud.signedIn else { return }
            try? await cloud.loadMachines()
        }
        // The computer's providers may arrive after this screen opened.
        .onChange(of: isLocal) { _, local in if local && autoPick == nil && !autoFinding { autoRun += 1 } }
        // Kept on the phone like a chat's composer: text, photos, model, folder and tool policy.
        .task(id: onlineReusableComputer) { await loadReusableSkills() }
        .task(id: greetingAccount) { await loadGreetingName() }
        .onChange(of: reusableComputer) { _, id in
            if id != skillComputer { clearSkill() }
        }
        .onChange(of: imageChat) { _, _ in saveDraft() }
        .onChange(of: videoChat) { _, _ in saveDraft() }
        .onChange(of: voiceChat) { _, _ in saveDraft() }
        .onChange(of: skill) { _, _ in saveDraft() }
        .onChange(of: imageParams) { _, _ in saveDraft() }
        .onChange(of: text) { _, _ in saveDraft() }
        .onChange(of: images) { _, _ in saveDraft() }
        .onChange(of: model?.0) { _, _ in saveDraft() }
        .onChange(of: model?.1) { _, _ in saveDraft() }
        .onChange(of: folder) { _, _ in saveDraft(); autoRun += 1 }
        .onChange(of: choseFolder) { _, _ in saveDraft() }
        .onChange(of: cachedSupportingFolders) { _, _ in saveDraft() }
        .onChange(of: mode) { _, _ in saveDraft() }
        .onChange(of: effort) { _, _ in saveDraft() }
        .onChange(of: configurationId) { _, _ in saveDraft() }
        // A chat started offline that the computer turned down comes back here.
        .onChange(of: store.drafts.drafts[DraftStore.newChat]) { _, d in adopt(d) }
        .onChange(of: app.sharedText) { _, _ in takeShared() }
        // The computer's defaults may arrive after this screen opened.
        .onChange(of: store.pcSettings.defaultWorkspaceIds) { _, _ in pickDefaultFolder() }
        .onChange(of: store.workspaces) { _, _ in pickDefaultFolder() }
        .onChange(of: store.defaults) { _, _ in pickDefault() }
    }

    private func checkFirstPromptIntro() {
        guard !firstPromptIntro, FirstPromptIntroView.shouldShow(seen: app.prefs.firstPromptIntroSeen, onPhone: onPhone, listLoaded: store.summariesLoaded,
                                                                 chats: store.chats(on: nil) + phone.summaries) else { return }
        typing = false
        firstPromptIntro = true
    }

    // MARK: Connect checklist (#2921)

    private var connectedComputer: String? {
        store.computers.isEmpty ? nil : store.active?.name ?? store.computers.first?.name
    }

    private var connectRows: [ConnectChecklist.Row] {
        ConnectChecklist.rows(computer: connectedComputer, folder: store.computers.isEmpty ? nil : store.workspaces.first?.name,
                              git: connectors.gitProvider?.label, tasks: connectors.tasks.first?.label)
    }

    private var sentBefore: Bool {
        ConnectChecklist.sentBefore(remembered: app.prefs.firstMessageSent,
                                    exchangeCounts: (store.chats(on: nil) + phone.summaries).map(\.exchangeCount))
    }

    private var connectShown: ConnectChecklist.Shown {
        // Until the chat list is read, someone who already chatted would see the checklist for a moment.
        guard !imageChat, !videoChat, !voiceChat, store.computers.isEmpty || store.summariesLoaded else { return .nothing }
        return ConnectChecklist.shown(computer: connectedComputer, folder: store.computers.isEmpty ? nil : store.workspaces.first?.name,
                                      git: connectors.gitProvider?.label, tasks: connectors.tasks.first?.label,
                                      sentBefore: sentBefore, closed: app.prefs.connectChecklistClosed)
    }

    @ViewBuilder private var connectHints: some View {
        Group {
            switch connectShown {
            case .checklist(let rows):
                ConnectChecklistGroup(rows: rows, open: openConnect, close: closeConnect).padding(.top, 6)
            case .note:
                ConnectNote(connect: { connectSheet = true }, close: closeConnect)
            case .nothing:
                if connectUndo {
                    ConnectUndoLine {
                        app.prefs.connectChecklistClosed = false
                        connectUndo = false
                    }
                }
            }
        }
        .transition(.opacity)
        .animation(.easeOut(duration: 0.16), value: connectShown)
        .animation(.easeOut(duration: 0.16), value: connectUndo)
    }

    private func closeConnect() {
        app.prefs.connectChecklistClosed = true
        connectUndo = true
    }

    /// Each row opens the setup it names: pairing, the computer's folders, or this phone's connectors.
    private func openConnect(_ item: ConnectChecklist.Item) {
        switch item {
        case .computer: path.append(.pair)
        case .folder: if store.computers.isEmpty { path.append(.pair) } else { foldersOpen = true }
        case .git, .tasks: path.append(.connectors)
        }
    }

    /// The photos, message, actions and compact options, in the desktop composer's panel.
    /// Erased for the same reason as `content`.
    private var composer: AnyView {
        AnyView(Group {
            if let morph { morphComposer(morph) } else { pushedComposer }
        })
    }

    /// The phone's one panel: the slim bar grows into it as `p` runs 0 to 1. The text slides left, the +
    /// drops into the row below, and the settings fade in under it.
    private func morphComposer(_ morph: ComposerMorph) -> some View {
        let p = morph.p
        return ComposerMorphLayout(p: p) {
            ComposerDrawerGround(style: .glass).opacity(clamp01((p - 0.6) * 2.8))
            Color.clear.composerPanel(.glass, radius: 26 - clamp01(p) * 6).listeningGlow(dictation.recording).glowBox(glowBox)
            addMenu
            VStack(alignment: .leading, spacing: 6) {
                if loadingPhotos {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text("Adding photos…").font(.caption)
                    }.foregroundStyle(palette.inkSoft)
                }
                if !images.isEmpty {
                    ComposerPhotos(photos: images) { index in
                        images.remove(at: index)
                        photos = []
                    }
                }
                prompt
            }
            HStack(spacing: 4) {
                modeChip
                Spacer(minLength: 0)
                if !imageChat && !videoChat && !voiceChat { voiceButton }
                startButton
            }
            .opacity(clamp01((p - 0.45) * 2.5))
            .allowsHitTesting(p > 0.9)
            options
                .opacity(clamp01((p - 0.6) * 2.8))
                .allowsHitTesting(p > 0.9)
                .environment(\.inComposerDrawer, true)
        }
        // Nekko and his greeting come up from behind the panel's top edge, which clips them.
        .overlay(alignment: .top) {
            NekkoPerch(morph: morph, eyeShift: text.isEmpty ? 0 : min(2, -1 + CGFloat(text.count) * 0.12)) {
                NewChatGreeting(paused: !text.isEmpty || !images.isEmpty || selectedSkill != nil, name: greetingName, showsCat: false)
            }
            .offset(y: -96)
        }
        .overlay(alignment: .topLeading) {
            NekkoPaws().frame(width: 80, height: 75)
                .scaleEffect(y: clamp01(morph.paws), anchor: UnitPoint(x: 0.5, y: 62.5 / 75))
                .opacity(clamp01(morph.paws * 4))
                .offset(x: 9, y: -62.5)
                .allowsHitTesting(false)
        }
        .accessibilityAction(.escape) { minimize() }
    }

    private var pushedComposer: some View {
        VStack(spacing: 0) {
            pushedBox
            options.padding(.horizontal, 6).composerDrawer(.glass)
        }
    }

    private var pushedBox: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Photos sit above the message, as in a chat's box.
            if loadingPhotos {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("Adding photos…").font(.caption)
                }.foregroundStyle(palette.inkSoft)
            }
            if !images.isEmpty {
                ComposerPhotos(photos: images) { index in
                    images.remove(at: index)
                    photos = []
                }
            }
            if let selectedSkill {
                HStack(spacing: 8) {
                    Label("/\(selectedSkill.name)", systemImage: "wand.and.stars").font(.caption.weight(.semibold))
                    Button(action: clearSkill) {
                        Image(systemName: "xmark.circle.fill").frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove skill")
                }
                .foregroundStyle(palette.accent)
                .accessibilityIdentifier("newChat.skill")
            }
            reusableSuggestions
            if !filesOff {
                if let why = fileTray.error { Text(why).font(.caption).foregroundStyle(palette.danger) }
                if !fileTray.files.isEmpty { ComposerFiles(tray: fileTray) }
            }
            prompt
            actionRow
        }
        .padding(12)
        .composerPanel(.glass)
        .listeningGlow(dictation.recording).glowBox(glowBox)
    }

    private var prompt: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !imageChat && !videoChat && !voiceChat { ComposerDictationStatus(dictation: dictation) }
            MarkdownComposerField(text: $text, focused: $typing,
                                  placeholder: imageChat ? "Describe an image to generate" : voiceChat ? "Write or paste what to read aloud" : videoChat ? "What story should we make?" : onPhone || anchored ? "Ask anything" : "What should your computer do?",
                                  identifier: "newChat.prompt", onPasteImages: pasteImages, boxed: false,
                                  preview: dictation.preview)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { fieldFrame.rect = $0 }
        }
    }

    private var addMenu: some View {
        ComposerAddMenu(identifier: "newChat.add", spaceAbove: Self.addMenuSpace) {
            // What to attach (composer-add-menu-design.html); the kind of chat is the mode chip's.
            if !attachmentsOff {
                AddMenuRow(title: "Photos", detail: "From your library", symbol: "photo.on.rectangle", identifier: "newChat.photos") { pickingPhotos = true }
            }
            if !filesOff {
                AddMenuRow(title: "Files", detail: "Any file up to 50 MB", symbol: "doc", identifier: "newChat.files") { pickingFiles = true }
            }
            // Asked for by the user, so iOS shows its paste prompt only then.
            if !attachmentsOff && UIPasteboard.general.hasImages {
                AddMenuRow(title: "Paste image", detail: "From the clipboard", symbol: "doc.on.clipboard", identifier: "newChat.paste") { pasteImages() }
            }
            let owner = onlineReusableComputer
            if !reusablePrompts.isEmpty || !reusableSkills.isEmpty { AddMenuRule() }
            if !reusablePrompts.isEmpty {
                AddMenuSubmenu(title: "Saved prompts", detail: "\(reusablePrompts.count) on \(store.active?.name ?? String(localized: "your computer"))", symbol: "text.badge.star", identifier: "newChat.savedPrompts") {
                    ForEach(reusablePrompts) { prompt in
                        AddMenuRow(title: "/\(prompt.name)", symbol: "text.badge.star", identifier: "newChat.prompt.\(prompt.name)") { insert(prompt, from: owner, slash: false) }
                    }
                }
            }
            if !reusableSkills.isEmpty {
                AddMenuSubmenu(title: "Skills", detail: "\(reusableSkills.count) on \(store.active?.name ?? String(localized: "your computer"))", symbol: "wand.and.stars", identifier: "newChat.skills") {
                    ForEach(reusableSkills) { skill in
                        AddMenuRow(title: "/\(skill.name)", detail: skill.description.isEmpty ? nil : "\(skill.description)", symbol: "wand.and.stars", identifier: "newChat.skill.\(skill.name)") { select(skill, from: owner, slash: false) }
                    }
                }
            }
        }
    }

    private var reusableComputer: String? { onPhone || imageChat || videoChat || voiceChat ? nil : store.activeId }
    private var onlineReusableComputer: String? { store.conn == .online ? reusableComputer : nil }
    private var selectedSkill: SkillSummary? { reusableComputer == skillComputer ? skill : nil }
    private var reusableSkills: [SkillSummary] {
        guard let id = onlineReusableComputer, catalog?.computer == id else { return [] }
        return catalog?.skills ?? []
    }
    private var reusablePrompts: [SavedPrompt] {
        onlineReusableComputer == nil ? [] : store.pcSettings.prompts
    }

    private func loadReusableSkills() async {
        guard !Task.isCancelled else { return }
        catalog = nil
        guard let id = onlineReusableComputer, let remote = try? store.remote(),
              let result = try? await remote.call(Channels.skillsRunnable),
              !Task.isCancelled, onlineReusableComputer == id, (try? store.remote()) === remote else { return }
        catalog = (id, SkillSummary.list(result))
    }

    @ViewBuilder private var reusableSuggestions: some View {
        if let owner = onlineReusableComputer, let query = SlashMenu.trigger(text)?.query {
            let prompts = reusablePrompts.filter { $0.name.lowercased().hasPrefix(query.lowercased()) }.prefix(6)
            let skills = reusableSkills.filter { $0.name.lowercased().hasPrefix(query.lowercased()) }.prefix(8)
            if !prompts.isEmpty || !skills.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(prompts) { prompt in
                            Button { insert(prompt, from: owner, slash: true) } label: {
                                reusableLabel(prompt.name, systemImage: "text.badge.star")
                            }
                        }
                        ForEach(skills) { skill in
                            Button { select(skill, from: owner, slash: true) } label: {
                                reusableLabel(skill.name, systemImage: "wand.and.stars")
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func reusableLabel(_ name: String, systemImage: String) -> some View {
        Label("/\(name)", systemImage: systemImage)
            .font(.caption.weight(.semibold)).foregroundStyle(palette.inkSoft)
            .padding(.horizontal, 8).frame(minHeight: 44)
    }

    private func insert(_ prompt: SavedPrompt, from owner: String?, slash: Bool) {
        guard let owner, owner == onlineReusableComputer, reusablePrompts.contains(prompt) else { return }
        clearSkill()
        text = SlashMenu.inserting(prompt, into: text, replacingSlash: slash)
    }

    private func select(_ picked: SkillSummary, from owner: String?, slash: Bool) {
        guard let owner, owner == onlineReusableComputer, reusableSkills.contains(picked) else { return }
        // Auto must not move a draft once the user picked a host-specific skill.
        autoOn = false
        autoPick = nil
        autoRun += 1
        skillComputer = owner
        skill = picked
        if slash { text = SlashMenu.textAfterSkill(text) }
    }

    private func clearSkill() {
        skill = nil
        skillComputer = nil
    }

    private var greetingAccount: String? { cloud.signedIn ? cloud.account?.id : nil }
    private var greetingName: String? {
        guard let account = greetingAccount, greetingProfile?.account == account else { return nil }
        return greetingProfile?.name
    }

    private func loadGreetingName() async {
        greetingProfile = nil
        guard let account = greetingAccount, let name = try? await cloud.fetchGreetingName(),
              !Task.isCancelled, greetingAccount == account else { return }
        greetingProfile = (account, name)
    }

    private var kind: NewChatKind { imageChat ? .photo : videoChat ? .video : voiceChat ? .voice : .agent }

    private func choose(_ kind: NewChatKind) {
        imageChat = kind == .photo
        videoChat = kind == .video
        voiceChat = kind == .voice
        // Switching to Photo or Video opens its Configurations panel; Chat and Voice do not.
        if kind == .photo { showImageSettings = true }
        if kind == .video && !onPhone { showVideoSettings = true }
    }

    /// A kind asked for from a chat's + menu (`AppModel.requestNewChat`).
    private func takeKind() {
        guard let asked = app.newChatKind else { return }
        app.newChatKind = nil
        choose(asked)
    }

    /// Files go to a computer's chat: not to an image chat, nor a chat on this iPhone.
    private var filesOff: Bool { imageChat || voiceChat || onPhone }

    /// Photos cannot go in an image chat, or to a phone model that does not read them.
    private var attachmentsOff: Bool {
        imageChat || voiceChat || (onPhone && phoneModel.map { !phone.acceptsImages(providerId: $0.0, modelId: $0.1) } == true)
    }

    private var modeChip: some View { ComposerModeChip(kind: kind, scope: "newChat") { choose($0) } }

    /// + and the mode lead; the two voice/send targets stay at the trailing edge.
    private var actionRow: some View {
        HStack(spacing: 6) {
            addMenu
            modeChip
            Spacer(minLength: 0)
            voiceButton
            startButton
        }
    }

    @ViewBuilder private var modelControls: some View {
        let showModel = onPhone || app.prefs.shows("model") || model == nil
        let levels = !onPhone && app.prefs.shows("effort") ? effortLevels : []
        if showModel || !levels.isEmpty { modelButton(showModel: showModel, levels: levels) }
    }

    private var voiceButton: some View {
        ComposerDictationMic(dictation: dictation, draft: $text, allowComputer: !onPhone,
                             enabled: !imageChat && !videoChat && !voiceChat && !busy && (morph?.isOpen ?? true),
                             showTalk: startTalk)
    }

    @ViewBuilder private var startButton: some View {
        if offline {
            Button(action: start) {
                Text(imageChat ? "Connect to generate" : voiceChat ? "Connect to start" : videoChat ? "Connect to start" : supportingFolders.isEmpty ? "Start when online" : "Connect to start").font(.footnote.weight(.semibold)).lineLimit(1)
                    .padding(.horizontal, 12).frame(minHeight: 36)
                    .background(canStart ? palette.accent : palette.surface2, in: Capsule())
                    .foregroundStyle(canStart ? palette.onAccent : palette.inkFaint)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canStart)
            .accessibilityIdentifier("newChat.start")
        } else {
            Button(action: start) {
                Group { if busy { ProgressView().tint(palette.onAccent) } else { Image(systemName: "arrow.up").font(.body.weight(.bold)) } }
                    .frame(width: 36, height: 36)
                    .background(canStart ? palette.accent : palette.surface2, in: Circle())
                    .foregroundStyle(canStart ? palette.onAccent : palette.inkFaint)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canStart)
            .accessibilityLabel("Start")
            .accessibilityIdentifier("newChat.start")
        }
    }

    /// The model and effort, where the chat runs and what it may do: computer, Nekko Cloud, folder and tool policy.
    private var options: some View {
        VStack(alignment: .leading, spacing: 8) {
            if videoChat && onPhone {
                computerMenu
                Text("Video chats run on a paired computer, not this iPhone. Choose Chat to chat here.")
                    .font(.caption).foregroundStyle(palette.inkSoft)
            } else if voiceChat {
                computerMenu
                Text(onPhone ? "Voice chats run on a paired computer, not this iPhone. Choose a computer above, or pick Chat to chat here." : "Voice work runs on your computer. Pick a task and a voice next, then write or attach what to work on.")
                    .font(.caption).foregroundStyle(palette.inkSoft)
                    .accessibilityIdentifier("newChat.voiceIntro")
            } else if imageChat {
                computerMenu
                Button { showImageSettings = true } label: {
                    chip(imageParams.modelId ?? "Choose an image model", icon: "photo.badge.plus", faint: imageParams.modelId == nil)
                }.accessibilityIdentifier("newChat.imageSettings")
                Text("\(imageParams.width)×\(imageParams.height) · \(imageParams.steps) steps · guidance \(imageParams.cfgScale, specifier: "%g")")
                    .font(.caption).foregroundStyle(palette.inkSoft)
                Text(onPhone ? "Image chats run on a paired computer, not this iPhone. Choose a computer above, or pick Chat to chat here." : !store.imageGeneration ? "Connect to an image-capable host. Older hosts need an update." : "Text prompts only · local image model · Change confirmation required")
                    .font(.caption).foregroundStyle(palette.inkSoft)
            } else {
                if videoChat {
                    Button { showVideoSettings = true } label: {
                        chip(mediaSummary(videoParams.modelId == nil ? nil : videoParams, store.imageModels), icon: "film", faint: videoParams.modelId == nil)
                    }.accessibilityIdentifier("newChat.videoSettings")
                }
                textOptions
            }
        }
        // The chips' 44pt targets are room enough under them; the notes need their own.
        .padding(.bottom, imageChat || voiceChat || (videoChat && onPhone) ? 10 : 0)
    }

    private var computerMenu: some View {
        Menu {
            ForEach(store.computers) { computer in
                Button(computer.name) { onPhone = false; place(computer.id) }
            }
        } label: { chip(onPhone ? "Choose a computer" : store.active?.name ?? "Choose a computer", icon: "desktopcomputer") }
    }

    /// The ring before the chat exists: the computer's starting context, the catalog's window
    /// for the picked model when it reports one, and the draft.
    private var startReading: ContextReading? {
        let catalog = model.flatMap { m in store.models[m.0]?.first { $0.id == m.1 }?.contextLength }
        return ContextReading(usage: startContext, catalogWindow: catalog, draft: ContextReading.draftTokens(text))
    }

    private func loadStartContext() async {
        guard !onPhone, store.conn == .online, let r = try? store.remote(),
              let raw = try? await r.call(MonitorChannels.contextPreview, [.string(Self.startContextId)]) else { return }
        if !Task.isCancelled { startContext = ContextUsage.from(raw) }
    }

    /// No chat has this id, so the computer counts what a new chat starts with.
    static let startContextId = "new-chat"

    /// The chosen provider's limits, one text line under the box, whenever they are reported (#2923).
    @ViewBuilder private var limitLine: some View {
        if imageChat || videoChat || voiceChat {
            EmptyView()
        } else if onPhone, let provider = phoneModel?.0 {
            PhoneLimitLine(providerId: provider) { pickingPhoneModel = true }
        } else if !onPhone, let provider = model?.0 {
            ComputerLimitLine(providerId: provider, modelId: model?.1) { showModels = true }
        }
    }

    private var textOptions: some View {
        VStack(alignment: .leading, spacing: 0) {
            // The desktop's row on two lines, so nothing starts off screen: where it runs and the folder,
            // then what an open chat's shelf holds.
            ComposerChipRow {
                placeMenu
                if !onPhone { folderMenu }
            }
            HStack(spacing: 0) {
                ComposerChipRow {
                    if !onPhone {
                        if store.pcSettings.savedModes != nil {
                            configurationsChip
                        } else if app.prefs.shows("asks") {
                            toolsPicker
                        }
                    }
                    modelControls
                }
                startGauge
            }
            if autoShown, let line = autoLine {
                Label(line, systemImage: autoFinding ? "ellipsis" : "sparkles")
                    .font(.caption).foregroundStyle(palette.inkSoft)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 8)
                    .accessibilityIdentifier("newChat.auto")
            }
            if !onPhone && cloud.fleetConnected {
                let fleet = cloud.fleet(pairedComputerIds: Set(store.computers.map(\.id)))
                if let row = fleet.rows.first(where: { $0.computerId != nil && $0.explanation == nil }), let id = row.computerId {
                    Button { switchComputer(id) } label: {
                        chip(row.machine.name, icon: store.activeId == id ? "checkmark.icloud" : "cloud", caret: false)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(store.activeId == id ? .isSelected : [])
                    .accessibilityIdentifier("newChat.cloud")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var startGauge: some View {
        if !onPhone && app.prefs.shows("context") {
            ContextGauge(reading: startReading, countShown: app.prefs.expertMode).fixedSize()
                .task(id: model?.0) { if let p = model?.0 { _ = try? await store.loadModels(p) } }
        }
    }

    private var configurationsChip: some View {
        let changed = configuration.map { $0.options.mode != selectedTools } == true
        let name = configuration.map { changed ? "\($0.name) (edited)" : $0.name } ?? String(localized: "Custom")
        let marks = (configuration.map { SavedModes.iconParts($0.options) } ?? [])
            .compactMap { p in SavedModeGlyphs.part(p).map { ChatConfigurationsButton.Mark(symbol: $0, name: p.label) } }.prefix(4)
        return Button { showConfigurations = true } label: {
            ConfigurationChipLabel(icon: configuration?.icon, approvals: selectedTools, name: name, marks: app.prefs.expertMode ? Array(marks) : [], open: showConfigurations)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Configurations")
        .accessibilityValue(([name] + marks.map(\.name)).joined(separator: ", "))
        .accessibilityIdentifier("newChat.configurations")
    }

    private var chosenModel: (name: String, provider: String)? {
        onPhone ? phoneModel.map(phoneModelParts) : model.map(modelParts)
    }

    private func modelButton(showModel: Bool, levels: [Effort]) -> some View {
        let parts = chosenModel
        let level = selectedEffort.flatMap { levels.firstIndex(of: $0) }
        let modelLabel = parts.map { "\($0.name) · \($0.provider)" } ?? String(localized: "Choose a model")
        return Button { if onPhone { pickingPhoneModel = true } else { showModels = true } } label: {
            HStack(spacing: 6) {
                // Effort is the bar under the name; with no name it stands on its own.
                if !showModel, !levels.isEmpty {
                    EffortBar(level: level, count: levels.count).frame(width: 28)
                }
                if showModel {
                    Group {
                        if let parts {
                            Text(verbatim: parts.name)
                        } else {
                            Text("Choose a model")
                        }
                    }
                    .lineLimit(1).truncationMode(.middle)
                }
                ChipCaret()
            }
            .font(.footnote.weight(.medium))
            .foregroundStyle(parts == nil ? palette.inkSoft : palette.ink)
            .effortUnderline(level: level, count: showModel ? levels.count : 0)
            .frame(minWidth: 44)
            .liftedChip(open: showModels || pickingPhoneModel)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(showModel ? modelLabel : String(localized: "Effort"))
        .accessibilityValue(levels.isEmpty ? "" : level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default"))
        .accessibilityIdentifier("newChat.model")
    }

    /// Where it runs, whenever there is a choice (2026-11-04): it starts on the
    /// computer the list was showing, or the one used last, and every paired
    /// computer is already connected, so picking another is instant.
    private var placeMenu: some View {
                Menu {
                    Picker("Run on", selection: Binding(get: { autoShown ? Self.autoTag : onPhone ? PhoneProviders.computerId : store.activeId }, set: { if let id = $0 { place(id) } })) {
                        if autoOffered {
                            Label {
                                Text("Automatic")
                                Text("A free computer")
                            } icon: { Image(systemName: "sparkles") }
                            .tag(Optional(Self.autoTag))
                        }
                        ForEach(store.computers) { c in
                            Label {
                                Text(c.name)
                                Text(stateName(store.state(of: c.id)))
                            } icon: {
                                if let icon = c.icon { Image("computer-\(icon)") } else { Image(systemName: cloud.machine(forComputer: c.id) == nil ? "desktopcomputer" : "cloud") }
                            }
                            .tag(Optional(c.id))
                        }
                        if phone.available {
                            Label {
                                Text(ChatPlace.phoneName)
                                Text("Its own models")
                            } icon: { Image(systemName: "iphone") }
                            .tag(Optional(PhoneProviders.computerId))
                        }
                    }
                    if !onPhone, let c = store.active {
                        Divider()
                        Button { computerName = c.name; renamingComputer = c } label: { Label("Rename \(c.name)…", systemImage: "pencil") }
                            .accessibilityIdentifier("newChat.computer.rename")
                    }
                } label: {
                    if onPhone {
                        chip(ChatPlace.phoneName, icon: "iphone")
                    } else if autoShown {
                        chip(String(localized: "Auto · \(store.active?.name ?? String(localized: "Computer"))"), icon: "sparkles")
                    } else {
                        chip(store.active?.name ?? String(localized: "Computer"), icon: "desktopcomputer", computerIcon: store.active?.icon)
                    }
                }
                .accessibilityLabel(String(localized: "Runs on \(placeName)"))
                .accessibilityHint("Where the chat runs. Choosing another computer shows its models and folders; a local model runs on that computer’s own hardware.")
                .accessibilityIdentifier("newChat.computer")
                .alert("Rename computer", isPresented: Binding(get: { renamingComputer != nil }, set: { if !$0 { renamingComputer = nil } })) {
                    TextField("Name", text: $computerName)
                    Button("Cancel", role: .cancel) {}
                    Button("Save") { if let c = renamingComputer { store.rename(c.id, to: computerName) } }
                } message: {
                    Text("Only this iPhone sees this name. Leave it empty to use the computer’s own name.")
                }
    }

    private var placeName: String {
        if onPhone { return ChatPlace.phoneName }
        let name = store.active?.name ?? String(localized: "Computer")
        return autoShown ? String(localized: "Auto · \(name)") : name
    }

    /// The workspace row’s folder picker.
    private var folderMenu: some View {
        Menu {
            Picker("Folder", selection: Binding(get: { folder }, set: { value in
                choseFolder = true
                folder = value
                if let id = store.activeId { app.prefs.lastFolder[id] = value }
            })) {
                Text("No folder").tag(String?.none)
                ForEach(store.workspaces) { w in
                    VStack(alignment: .leading) {
                        Text(w.name)
                        if let path = w.path { Text(path) }
                    }.tag(Optional(w.id))
                }
            }
            Divider()
            Button { foldersOpen = true } label: { Label("Manage folders", systemImage: "folder.badge.gearshape") }
        } label: {
            HStack(spacing: 6) {
                ComposerGlyph(name: "folder", size: 16).foregroundStyle(palette.inkSoft)
                Text(folderName).font(.footnote.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                ChipCaret()
            }
            .liftedChip()
        }
        .accessibilityLabel("Folder")
        .accessibilityValue(folderName)
        .accessibilityIdentifier("newChat.folder")
    }

    private var folderName: String {
        folder.flatMap { id in store.workspaces.first { $0.id == id }?.name } ?? (folder == nil ? String(localized: "No folder") : String(localized: "Saved folder"))
    }

    /// A computer with no saved configurations (an older one) picks the Approvals level itself.
    private var toolsPicker: some View {
        ToolPolicyPicker(selection: toolsChoice)
            .accessibilityHint("How the agent asks before it runs tools on \(store.active?.name ?? "your computer"). Ask when it matters is recommended for general use.")
            .accessibilityIdentifier("newChat.tools")
    }

    /// Quiet, compact options with the same type and touch target as effort and tools.
    /// A picker in the options row, drawn as the composer's chip; `caret` when it opens a menu or sheet.
    private func chip(_ title: String, icon: String, computerIcon: String? = nil, faint: Bool = false, caret: Bool = true) -> some View {
        HStack(spacing: 6) {
            Label {
                Text(title)
            } icon: {
                if let computerIcon { ComputerGlyph(icon: computerIcon, size: 15) } else { Image(systemName: icon) }
            }
            .font(.footnote.weight(.medium)).lineLimit(1).truncationMode(.middle)
            .foregroundStyle(faint ? palette.inkSoft : palette.ink)
            if caret { ChipCaret() }
        }
        .liftedChip()
    }

    private func note(_ label: Label<Text, Image>, color: Color) -> some View {
        label.font(.footnote).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
    }

    private var canStart: Bool {
        guard !dictation.blocksComposerSend else { return false }
        if videoChat && (onPhone || offline) { return false }
        if voiceChat { return !busy && !offline && !onPhone && store.activeId != nil }
        if imageChat {
            return !busy && !offline && !onPhone && store.imageGeneration && imageParams.valid
                && imageParams.modelId != nil && images.isEmpty && !loadingPhotos
                && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if onPhone { return !busy && !loadingPhotos && phoneModel != nil && !(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty) }
        let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty && fileTray.files.isEmpty && selectedSkill == nil
        return !busy && !autoFinding && !loadingPhotos && model != nil && !(offline && (empty || !supportingFolders.isEmpty || !fileTray.files.isEmpty))
    }

    /// Images on the clipboard, scaled like picked photos (at most four in the message).
    private func pasteImages() {
        guard !imageChat else { error = "Image generation accepts text only. Attachments are not supported."; return }
        let added = (UIPasteboard.general.images ?? []).prefix(max(0, 4 - images.count)).compactMap { ImageAttachments.encode($0) }
        if added.isEmpty { error = String(localized: "There’s no image on the clipboard."); return }
        images += added
    }

    /// Text shared from another app becomes the first message, still editable.
    private func takeShared() {
        guard let shared = app.sharedText else { return }
        text = shared
        app.sharedText = nil
    }

    private var isLocal: Bool {
        guard let p = model?.0 else { return false }
        // Auto set a local model on a computer whose providers are still being read.
        return store.providers.first { $0.id == p }?.isLocal ?? autoChoseModel
    }

    // MARK: Auto

    static let autoTag = "nekko.auto"

    /// Auto can choose here: a local model, more than one computer, and no folder (a folder decides the computer).
    private var autoOffered: Bool { !imageChat && !onPhone && isLocal && folder == nil && store.computers.count > 1 }
    private var autoShown: Bool { autoOn && autoOffered }

    private var autoLine: String? {
        if autoFinding { return String(localized: "Finding a free computer…") }
        guard let pick = autoPick, let name = store.active?.name else { return nil }
        switch pick.reason {
        case .free:
            if let busy = pick.skipped.first.flatMap({ id in store.computers.first { $0.id == id }?.name }) {
                return String(localized: "Auto picked \(name): \(busy) is busy.")
            }
            return String(localized: "Auto picked \(name): it’s free.")
        case .allBusy:
            return String(localized: "Every computer is busy, so Auto kept \(name), the one used last.")
        case .noneAvailable:
            return String(localized: "No other computer can run a local model now, so Auto kept \(name).")
        }
    }

    /// The Run on menu: Automatic, a computer, or this iPhone. Picking a place by hand turns Auto off.
    private func place(_ id: String) {
        if id == Self.autoTag {
            autoOn = true
            autoPick = nil
            autoRun += 1
            return
        }
        autoOn = false
        autoPick = nil
        autoRun += 1 // Cancel any probe still in flight, even if Auto is chosen again.
        switchPlace(id)
    }

    /// Ask every computer whether it is in use and move the chat to a free
    /// one, with a local model there: the one picked if it has it, else its
    /// last one, else one already loaded.
    private func runAuto() async {
        let run = autoRun
        let source = store.activeId
        autoFinding = false
        guard autoShown, !busy, selectedSkill == nil, let chosen = model else { return }
        autoFinding = true
        defer { if autoRun == run { autoFinding = false } }
        let pick = await store.pickMachine(lastUsed: source)
        guard !Task.isCancelled, autoRun == run, store.activeId == source, autoShown, !busy, model?.0 == chosen.0, model?.1 == chosen.1 else { return }
        guard let target = pick.computerId, target != store.activeId else { autoPick = pick; return }
        let last = app.prefs.lastModel[target].flatMap { s -> (String, String)? in
            guard let r = s.range(of: "::") else { return nil }
            return (String(s[..<r.lowerBound]), String(s[r.upperBound...]))
        }
        var prefer: [(String, String)] = [chosen]
        if let last { prefer.append(last) }
        guard let next = await store.localModel(on: target, prefer: prefer) else {
            guard !Task.isCancelled, autoShown else { return }
            // A model server may be enabled without any installed models.
            autoPick = MachinePick(computerId: store.activeId, reason: .noneAvailable, skipped: [])
            return
        }
        guard !Task.isCancelled, autoRun == run, store.activeId == source, autoShown, !busy, model?.0 == chosen.0, model?.1 == chosen.1 else { return }
        // Moved by Auto: the words carry over, the folder stays unset, and nothing is remembered as picked by hand.
        let words = text
        store.connect(target)
        model = next
        autoChoseModel = true
        effort = nil
        mode = nil
        configurationId = nil
        // Supporting folders belong to the computer they were starred on (the target's defaults load with its folders).
        cachedSupportingFolders = []
        refusal = nil
        text = words
        store.drafts.set(DraftStore.newChat, current)
        autoPick = pick
    }

    /// Run on a paired computer, or on this iPhone.
    private func switchPlace(_ id: String) {
        if id == PhoneProviders.computerId {
            pickedComputer = true
            onPhone = true
            Task { await pickPhoneDefault() }
            return
        }
        let wasPhone = onPhone
        onPhone = false
        if wasPhone && id == store.activeId { pickDefault(); return }
        switchComputer(id)
    }

    /// Start on this iPhone when the list shows only its chats, or when no computer is paired.
    private func pickPlace() {
        guard phone.isSetUp, app.prefs.chatsFilter == PhoneProviders.computerId || store.computers.isEmpty else { return }
        onPhone = true
        Task { await pickPhoneDefault() }
    }

    /// This iPhone's last model, else its first provider's newest plain chat model.
    private func pickPhoneDefault() async {
        guard phoneModel == nil else { return }
        if let last = app.prefs.lastModel[PhoneProviders.computerId], let r = last.range(of: "::") {
            let p = String(last[..<r.lowerBound])
            if phone.provider(p)?.enabled == true { phoneModel = (p, String(last[r.upperBound...])); return }
        }
        guard let first = phone.providers.first(where: \.enabled) else { return }
        var list = phone.models[first.id] ?? []
        if list.isEmpty { list = await phone.loadModels(first.id) }
        if phoneModel == nil, let m = PhoneProviders.defaultModel(list) { phoneModel = (first.id, m.id) }
    }

    private func phoneModelParts(_ m: (String, String)) -> (name: String, provider: String) {
        (phone.models[m.0]?.first { $0.id == m.1 }?.name ?? m.1, phone.provider(m.0)?.label ?? m.0)
    }

    private func switchComputer(_ id: String) {
        guard id != store.activeId else { return }
        clearSkill()
        pickedComputer = true
        let words = text
        store.connect(id)
        model = nil
        autoChoseModel = false
        effort = nil
        mode = nil
        configurationId = nil
        choseFolder = false
        cachedSupportingFolders = []
        folder = app.prefs.lastFolder[id]
        pickDefaultFolder()
        refusal = nil
        text = words
        store.drafts.set(DraftStore.newChat, current)
        pickDefault()
    }

    private func modelParts(_ m: (String, String)) -> (name: String, provider: String) {
        (store.models[m.0]?.first { $0.id == m.1 }?.name ?? m.1, store.providers.first { $0.id == m.0 }?.shortName ?? m.0)
    }

    /// The last model used for a new chat on this computer, else the computer's default.
    /// Offline (the providers aren't known yet) the last one is taken as it is.
    private func pickDefault() {
        guard model == nil else { return }
        if let id = store.activeId, let last = app.prefs.lastModel[id], let r = last.range(of: "::") {
            let p = String(last[..<r.lowerBound])
            if store.providers.isEmpty || store.providers.contains(where: { $0.id == p && $0.enabled }) {
                model = (p, String(last[r.upperBound...]))
                return
            }
        }
        if let p = store.defaults.defaultProviderId, let m = store.defaults.defaultModelId, m != autoModelId { model = (p, m) }
    }

    private var supportingFolders: [String] {
        guard !choseFolder, folder != nil else { return [] }
        if store.conn != .online { return cachedSupportingFolders }
        let valid = Set(store.workspaces.map(\.id))
        return store.pcSettings.defaultWorkspaceIds.filter { $0 != folder && valid.contains($0) }
    }

    private var current: Draft {
        Draft(text: text, skill: selectedSkill, images: images, providerId: model?.0, modelId: model?.1, workspaceId: folder, mode: mode?.rawValue, effort: effort?.rawValue, refusal: refusal, useDefaultFolders: !choseFolder, supportingWorkspaceIds: supportingFolders, imageParams: imageChat ? imageParams : nil, chatType: videoChat ? "video" : voiceChat ? "voice" : nil, savedModeId: configurationId)
    }

    private func restoreDraft() {
        guard !restored else { return }
        restored = true
        let draft = store.drafts.draft(DraftStore.newChat)
        folder = app.prefs.newChatFolder(computer: store.activeId, draft: draft)
        choseFolder = draft.useDefaultFolders.map { !$0 } ?? (draft.workspaceId != nil)
        cachedSupportingFolders = draft.supportingWorkspaceIds
        apply(draft)
        pickDefaultFolder()
    }

    private func pickDefaultFolder() {
        guard !choseFolder, store.conn == .online else { return }
        let valid = Set(store.workspaces.map(\.id))
        if let first = store.pcSettings.defaultWorkspaceIds.first(where: { valid.contains($0) }) {
            folder = first
            cachedSupportingFolders = store.pcSettings.defaultWorkspaceIds.filter { $0 != first && valid.contains($0) }
        } else { cachedSupportingFolders = [] }
    }

    private func apply(_ d: Draft) {
        imageChat = d.imageParams != nil
        videoChat = d.imageParams == nil && d.chatType == "video"
        voiceChat = d.imageParams == nil && d.chatType == "voice"
        if let params = d.imageParams { imageParams = params }
        if let defaults = d.useDefaultFolders {
            choseFolder = !defaults
            cachedSupportingFolders = d.supportingWorkspaceIds
        }
        if !d.text.isEmpty { text = d.text }
        if !d.images.isEmpty { images = d.images }
        if let restoredSkill = d.skill, let id = reusableComputer {
            skillComputer = id
            skill = restoredSkill
        }
        if let p = d.providerId, let m = d.modelId { model = (p, m) }
        if d.workspaceId != nil { folder = d.workspaceId }
        if let m = d.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) { mode = m }
        effort = d.effort.flatMap(Effort.init(rawValue:))
        configurationId = d.savedModeId
        refusal = d.refusal
    }

    private func saveDraft() {
        guard restored else { return }
        store.drafts.set(DraftStore.newChat, current)
    }

    private func adopt(_ stored: Draft?) {
        guard let d = stored, d != current, !d.isEmpty else { return }
        apply(d)
    }

    /// Talk needs a chat to talk in: it is made with these choices and opened, and its own message box
    /// takes over (`AppModel.talkIn`). What is typed here stays the draft.
    private func startTalk() {
        guard !busy else { return }
        error = nil
        busy = true
        Task {
            defer { busy = false }
            do {
                let id = try await makeTalkChat()
                app.talkIn = id
                opened(id)
            } catch { self.error = error.localizedDescription }
        }
    }

    private func makeTalkChat() async throws -> String {
        if onPhone {
            guard let picked = phoneModel else { throw RelayError(String(localized: "Choose a model to talk to first.")) }
            return phone.create(providerId: picked.0, modelId: picked.1, first: "")
        }
        guard let model else { throw RelayError(String(localized: "Choose a model to talk to first.")) }
        guard let computer = store.activeId, store.conn == .online else { throw RelayError(String(localized: "Connect to your computer to talk.")) }
        let id = try await store.createChat(providerId: model.0, modelId: model.1, workspaceId: folder,
                                            mode: selectedTools, effort: selectedEffort, supportingWorkspaceIds: supportingFolders, savedModeId: configurationId)
        guard store.activeId == computer else { throw RelayError(String(localized: "The computer changed. Start again on the one you want.")) }
        return id
    }

    /// Hand the first message over with the place it was typed, so the chat opens with it on the way to the top.
    private func startMotion(_ id: String, first: String, images: [String]) {
        guard !first.isEmpty else { return }
        app.chatStart = ChatStart(sessionId: id, text: first, images: images, field: fieldFrame.rect, boxTop: glowBox.top)
    }

    private func start() {
        guard canStart else { return }
        if imageChat { startImage(); return }
        if voiceChat { startVoice(); return }
        guard !autoFinding else { return }
        if onPhone {
            guard let picked = phoneModel else { return }
            let (p, m) = picked
            let id = phone.create(providerId: p, modelId: m, first: text, images: phone.acceptsImages(providerId: p, modelId: m) ? images : [])
            app.prefs.lastModel[PhoneProviders.computerId] = "\(p)::\(m)"
            startMotion(id, first: text.trimmingCharacters(in: .whitespacesAndNewlines), images: phone.acceptsImages(providerId: p, modelId: m) ? images : [])
            text = ""
            images = []
            photos = []
            store.drafts.clear(DraftStore.newChat)
            opened(id)
            return
        }
        guard let model else { return }
        let (p, m) = model
        let effort = selectedEffort
        rememberChoices()
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let skill = selectedSkill
        let photos = images
        let supporting = supportingFolders
        let files = fileTray
        guard let sourceComputer = store.activeId else { return }
        if offline {
            guard supporting.isEmpty else {
                error = "Reconnect to start with your starred supporting folders. Your draft has not been sent."
                return
            }
            startLater(p, m, typed, skill: skill, effort: effort)
            return
        }
        busy = true
        error = nil
        Task {
            var first = typed
            do {
                guard store.activeId == sourceComputer else { throw RelayError("The selected computer changed. Try again on the intended computer.", fromComputer: true) }
                let id = try await store.createChat(providerId: p, modelId: m, workspaceId: folder, mode: selectedTools,
                                                    effort: supportedEffort(effort, providerId: p, modelId: m), supportingWorkspaceIds: supporting,
                                                    chatType: videoChat ? "video" : nil, savedModeId: configurationId)
                if videoChat, videoParams.modelId != nil { await store.saveVideoParams(sessionId: id, params: videoParams) }
                guard store.activeId == sourceComputer else { throw RelayError("The selected computer changed. Open the new chat on its original computer.", fromComputer: true) }
                store.drafts.clear(DraftStore.newChat)
                // Files go before the first message, so it reads them. One that failed holds the
                // message back in the chat's box, with why, rather than send it without the file.
                if !files.files.isEmpty, let remote = try? store.remote() {
                    await files.upload(to: id, via: remote)
                    let failed = files.files.compactMap { f -> String? in if case .failed(let why) = f.status { "\(f.name): \(why)" } else { nil } }
                    if first.isEmpty { first = files.onlyFilesText }
                    files.sent()
                    if !failed.isEmpty {
                        store.drafts.set(id, Draft(text: first, images: photos, refusal: String(localized: "Couldn’t send \(failed.joined(separator: "; ")). Attach it again, then send.")))
                        fileTray = FileTray()
                        opened(id)
                        busy = false
                        return
                    }
                    fileTray = FileTray()
                }
                // The chat's own model sends the first message, so a failure shows
                // there and the text comes back in its composer.
                if !first.isEmpty || skill != nil || !photos.isEmpty { app.firstMessages[.init(computerId: sourceComputer, sessionId: id)] = UnsentPrompt(text: first, skill: skill, images: photos) }
                if skill == nil && !videoChat { startMotion(id, first: first, images: photos) }
                opened(id)
            } catch let e as RelayError where !e.fromComputer && !(first.isEmpty && skill == nil && photos.isEmpty && files.files.isEmpty) {
                // Multi-folder starts need foreground authorization; never drop that context. Files never wait offline.
                if store.activeId == sourceComputer {
                    if !supporting.isEmpty { error = "Reconnect to start with your starred supporting folders. Your draft has not been sent." }
                    else if !files.files.isEmpty { error = String(localized: "Reconnect to send your files. Your draft has not been sent.") }
                    else { startLater(p, m, typed, skill: skill, effort: effort) }
                }
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }

    /// Makes the Voice chat and opens it. Its settings sheet opens by itself there; what was typed waits in the
    /// chat's message box, so the task and voice are chosen before anything runs.
    private func startVoice() {
        guard let computer = store.activeId, canStart else { return }
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        busy = true
        error = nil
        Task {
            do {
                let options = try? await store.voiceOptions()
                guard let options else { throw RelayError("Update Nekko Agent on the computer to use Voice chats here.") }
                guard options.enabled else { throw RelayError("Voice is turned off on the computer. Turn on Settings > Developer > Experimental > Voice mode there.") }
                let id = try await store.createVoiceChat(workspaceId: folder)
                guard store.activeId == computer else { throw RelayError("The selected computer changed. Open the chat on its original computer.") }
                store.drafts.clear(DraftStore.newChat)
                if !first.isEmpty { store.drafts.set(id, Draft(text: first)) }
                opened(id)
            } catch { self.error = error.localizedDescription }
            busy = false
        }
    }

    private func startImage() {
        guard let computer = store.activeId, canStart else { error = "Reconnect and choose a local image model. Remove attachments before generating."; return }
        let params = imageParams
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        busy = true
        error = nil
        Task {
            do {
                let id = try await store.createImageChat(params: params, workspaceId: folder)
                store.drafts.clear(DraftStore.newChat)
                store.drafts.set(id, Draft(text: first))
                app.firstMessages[.init(computerId: computer, sessionId: id)] = UnsentPrompt(text: first, skill: nil, images: [])
                opened(id)
            } catch { self.error = error.localizedDescription }
            busy = false
        }
    }

    /// Offline: the chat and its first prompt wait in the outbox, listed under
    /// Waiting to send, and start when the computer is back.
    private func startLater(_ p: String, _ m: String, _ first: String, skill: SkillSummary?, effort: Effort?) {
        guard supportingFolders.isEmpty, !first.isEmpty || skill != nil || !images.isEmpty else { return }
        let validatedEffort = supportedEffort(effort, providerId: p, modelId: m)
        store.outbox.add(chatId: nil, text: first, skill: skill, images: images, newChat: NewChatSpec(providerId: p, modelId: m, workspaceId: folder, mode: selectedTools.rawValue, effort: validatedEffort?.rawValue, savedModeId: configurationId))
        Haptics.tap()
        store.drafts.clear(DraftStore.newChat)
        text = ""
        images = []
        photos = []
        refusal = nil
        clearSkill()
        store.flushOutbox()
        dismiss()
    }
}

/// The All / Cloud / Local tabs pinned over a model list, after the desktop picker's
/// Model source group. Every tab stays on offer; an empty one says so in the list.
struct ModelScopeTabs: View {
    @Binding var scope: ModelScope

    var body: some View {
        Picker("Model source", selection: $scope) {
            ForEach(ModelScope.allCases) { s in Text(s.title).tag(s) }
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier("modelPicker.scope")
        .padding(.horizontal)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }
}

/// Under a model with dated snapshots folded beneath it (#2925): "1 dated version" opens them.
struct DatedVersionsToggle: View {
    let count: Int
    let open: Bool
    var toggle: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                    .rotationEffect(.degrees(open ? 90 : 0))
                Text(open ? String(localized: "Hide dated versions") : count == 1 ? String(localized: "1 dated version") : String(localized: "\(count) dated versions"))
                    .font(.caption)
            }
            .foregroundStyle(palette.inkSoft)
            .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.2), value: open)
        .accessibilityIdentifier("modelPicker.dated")
    }
}

extension ModelScope {
    var title: LocalizedStringKey {
        switch self {
        case .all: "All"
        case .cloud: "Cloud"
        case .local: "Local"
        }
    }
}

/// Every enabled provider's models on the computer, in the desktop picker's order: Recent and Starred, then
/// Cloud and Local, each provider showing its current models with the rest behind Show more. A search lists
/// everything, with tabs to narrow it to the cloud APIs or the local model servers.
struct ModelPicker: View {
    let selected: (String?, String?)
    var effort: Effort? = nil
    var setEffort: ((Effort) -> Void)? = nil
    var pick: (String, String) -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var query = ""
    @State private var scope = ModelScope.all
    @State private var limits: [String: ProviderLimits] = [:]
    @State private var limitsLoading = false
    /// Which Claude account the slider shows, once the user taps one.
    @State private var viewing: String?
    /// Models whose dated snapshots are showing (`provider::model`).
    @State private var unfolded: Set<String> = []
    /// Providers whose models are all showing (Show more).
    @State private var expanded: Set<String> = []

    var body: some View {
        let recent = recent
        NavigationStack {
            List {
                if query.isEmpty {
                    pinned("Recent", recent, id: "recent")
                    pinned("Starred", favorites.filter { !recent.contains($0) }, id: "starred")
                }
                if groups.isEmpty && scope != .all {
                    Group {
                        if scope == .local { Text("No local model servers on this computer.") } else { Text("No cloud providers on this computer.") }
                    }
                        .font(.subheadline).foregroundStyle(palette.inkSoft)
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("modelPicker.emptyScope")
                }
                if query.isEmpty {
                    ForEach([ModelScope.cloud, .local]) { side in
                        let theirs = side.groups(store.modelGroups)
                        if !theirs.isEmpty {
                            Text(side.title).font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                                .listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 0, trailing: 4))
                                .accessibilityAddTraits(.isHeader)
                                .accessibilityIdentifier("modelPicker.side.\(side.rawValue)")
                            sections(theirs)
                        }
                    }
                } else {
                    sections(groups)
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) { if !query.isEmpty { ModelScopeTabs(scope: $scope) } }
            .onChange(of: query.isEmpty) { _, empty in if empty { scope = .all } }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let setEffort {
                    PickerEffort(modelEffort: catalogEffort(store, selected.0, selected.1), effort: effort, set: setEffort)
                        .id([selected.0, selected.1])
                }
            }
            .contentMargins(.top, 8, for: .scrollContent)
            .searchable(text: $query)
            .pawRefreshable { await store.loadAllModels(force: true); await loadLimits() }
            .navigationTitle("Model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .task(id: store.activeId) {
                limits = [:]
                await store.loadAllModels()
                while !Task.isCancelled {
                    await loadLimits()
                    do { try await Task.sleep(for: .seconds(30)) } catch { return }
                }
            }
        }
    }

    /// A group of picked-out models above the providers; nothing when it is empty.
    @ViewBuilder private func pinned(_ title: LocalizedStringKey, _ keys: [String], id: String) -> some View {
        if !keys.isEmpty {
            Section {
                ForEach(keys, id: \.self) { key in
                    let pm = split(key)
                    row(pm.0, pm.1, store.models[pm.0]?.first { $0.id == pm.1 }?.name ?? pm.1,
                        provider: store.providers.first { $0.id == pm.0 }?.shortName)
                }
            } header: {
                Text(title).accessibilityIdentifier("modelPicker.\(id)")
            }
        }
    }

    private func sections(_ groups: [ModelGroup]) -> some View {
        ForEach(ModelSection.of(groups, viewing: viewing, selectedProvider: selected.0, searching: !query.isEmpty)) { section in
            switch section {
            case .provider(let g):
                Section {
                    groupContent(g)
                } header: {
                    // One Claude login can be a personal plan and an organization seat: each names itself (#2488).
                    VStack(alignment: .leading, spacing: 2) {
                        Text(g.provider.accountTitle)
                        if let caption = g.provider.accountCaption {
                            Text(caption).font(.caption).foregroundStyle(palette.inkSoft).textCase(nil)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("modelPicker.provider.\(g.provider.id)")
                }
            case .accounts(let logins, let shown):
                Section {
                    accountSlider(logins, shown: shown)
                    groupContent(shown)
                } header: {
                    Text(verbatim: "Claude")
                }
            }
        }
    }

    @MainActor private func loadLimits() async {
        guard !limitsLoading else { return }
        limitsLoading = true
        defer { limitsLoading = false }
        let computer = store.activeId
        guard let remote = try? store.remote() else { limits = [:]; return }
        var found: [String: ProviderLimits] = [:]
        await withTaskGroup(of: (String, ProviderLimits?).self) { group in
            for provider in store.providers where provider.enabled {
                group.addTask { (provider.id, ProviderLimits.from(try? await remote.call(Channels.limitsGet, [.string(provider.id)]))) }
            }
            for await (id, value) in group { if let value { found[id] = value } }
        }
        guard !Task.isCancelled, store.activeId == computer else { return }
        limits = found
    }

    private var favorites: [String] { scope.favorites(store.defaults.favoriteModels, providers: store.providers) }
    /// The five models used last in this computer's chats that it still offers.
    private var recent: [String] {
        Array(ModelCuration.recent(store.summaries).lazy.filter { key in
            let pm = split(key)
            return store.models[pm.0]?.contains { $0.id == pm.1 } == true && store.providers.contains { $0.id == pm.0 && $0.enabled }
        }.prefix(5))
    }
    private var groups: [ModelGroup] { scope.groups(store.modelGroups) }

    /// One provider's limits and models, or why there are none yet.
    @ViewBuilder private func groupContent(_ g: ModelGroup) -> some View {
        if let plan = limits[g.provider.id] {
            VStack(alignment: .leading, spacing: 8) {
                // The header or the slider already says a plan login's plan ("Personal · Max"): say it once.
                if let type = plan.planType, !g.provider.titleNamesPlan { Text(type.capitalized).font(.caption).foregroundStyle(palette.inkSoft) }
                // One quiet line per window, as under New chat's model (#2925).
                ForEach(plan.windows) { window in LimitLineView(line: LimitLine(window: window)) }
                if plan.windows.isEmpty { Text("No limits reported.").font(.caption).foregroundStyle(palette.inkSoft) }
            }
            .accessibilityIdentifier("modelPicker.limits.\(g.provider.id)")
        }
        if let e = g.error {
            Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.warning)
        } else if let models = g.models {
            // A search for the account's email or name lists all of that account's models.
            let account = g.provider.accountMatches(query)
            let shown = models.filter { query.isEmpty || account || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
            let local = g.provider.isLocal
            if shown.isEmpty { Text("No models").font(.footnote).foregroundStyle(palette.inkFaint) }
            if query.isEmpty {
                // Dated snapshots fold under the model they pin; a search lists every id.
                let byId = Dictionary(shown.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                let folds = ModelSnapshots.fold(shown.map(\.id))
                let foldOf = Dictionary(folds.map { ($0.main, $0) }, uniquingKeysWith: { a, _ in a })
                let curated = ModelCuration.curate(folds.compactMap { byId[$0.main] }, local: local, keep: kept(g.provider.id, folds))
                let all = expanded.contains(g.provider.id)
                ForEach((curated.featured + (all ? curated.more : [])).compactMap { foldOf[$0.id] }) { fold in
                    let key = "\(g.provider.id)::\(fold.main)"
                    let open = unfolded.contains(key) || (selected.0 == g.provider.id && fold.dated.contains(selected.1 ?? ""))
                    if let m = byId[fold.main] { row(g.provider.id, m.id, m.name, loaded: m.loaded, meta: meta(m, local: local)) }
                    if !fold.dated.isEmpty {
                        DatedVersionsToggle(count: fold.dated.count, open: open) {
                            if unfolded.contains(key) { unfolded.remove(key) } else { unfolded.insert(key) }
                        }
                    }
                    if open {
                        ForEach(fold.dated, id: \.self) { id in
                            if let m = byId[id] { row(g.provider.id, m.id, m.name, loaded: m.loaded, meta: meta(m, local: local)).padding(.leading, 16) }
                        }
                    }
                }
                if !curated.more.isEmpty {
                    Button { if all { expanded.remove(g.provider.id) } else { expanded.insert(g.provider.id) } } label: {
                        Text(all ? String(localized: "Show less") : String(localized: "Show more (\(curated.more.count))"))
                            .font(.subheadline.weight(.medium)).foregroundStyle(palette.inkSoft)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("modelPicker.more.\(g.provider.id)")
                }
            } else {
                ForEach(shown) { m in row(g.provider.id, m.id, m.name, loaded: m.loaded, meta: meta(m, local: local)) }
            }
        } else {
            ProgressView()
        }
    }

    /// The models never folded away: the pick, the default, the starred and the recent ones.
    private func kept(_ provider: String, _ folds: [ModelSnapshots.Fold]) -> Set<String> {
        var ids = Set((favorites + recent).map(split).filter { $0.0 == provider }.map(\.1))
        if selected.0 == provider, let m = selected.1 { ids.insert(m) }
        if store.defaults.defaultProviderId == provider, let m = store.defaults.defaultModelId { ids.insert(m) }
        return Set(folds.filter { ids.contains($0.main) || !ids.isDisjoint(with: $0.dated) }.map(\.main))
    }

    private func meta(_ m: ModelInfo, local: Bool) -> String? {
        ModelMeta.line(local: local, parameters: m.parameters, sizeBytes: m.sizeBytes, contextLength: m.contextLength)
    }

    /// The desktop's account slider: one tab per Claude login ("Personal · Max", "Acme Inc · Team"),
    /// and under it the email and which account the one on show is. A tab shows that account's
    /// models; when the pick is on another of these accounts it moves to the same model there
    /// and closes, as on the desktop.
    private func accountSlider(_ logins: [ModelGroup], shown: ModelGroup) -> some View {
        let labels = PublicProvider.accountTabLabels(logins.map(\.provider))
        let tab = Binding<String>(
            get: { shown.id },
            set: { id in
                guard let tapped = logins.first(where: { $0.id == id }) else { return }
                viewing = id
                if let target = ModelSection.switchTo(logins, tapped: tapped, selected: selected), let model = selected.1 {
                    pick(target, model)
                    if setEffort == nil { dismiss() }
                }
            }
        )
        return VStack(alignment: .leading, spacing: 6) {
            Picker("Claude account", selection: tab) {
                ForEach(logins) { g in Text(labels[g.id] ?? g.provider.label).tag(g.id) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("modelPicker.accounts")
            if let who = shown.provider.accountWhoLine {
                Text(who).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
                    .accessibilityIdentifier("modelPicker.account.\(shown.id)")
            }
        }
    }

    private func split(_ f: String) -> (String, String) {
        guard let r = f.range(of: "::") else { return (f, "") }
        return (String(f[..<r.lowerBound]), String(f[r.upperBound...]))
    }

    /// What a row says beside a model from its provider's limits and plan, as the desktop's picker
    /// (#2465): a spent window ("Limit reached") or a family Claude Code refused for want of usage
    /// credits ("Needs usage credits") blocks it; a Claude plan login also says what the plan includes
    /// for it ("Uses usage credits" for Fable on Pro). `detail` is the desktop's tooltip sentence.
    private func planWords(_ p: String, _ m: String) -> (note: String?, detail: String?, blocked: Bool) {
        let provider = store.providers.first { $0.id == p }
        let plan = provider?.isClaudeLogin == true ? provider?.account?.plan : nil
        let now = Date()
        let ms = Int64(now.timeIntervalSince1970 * 1000)
        let state = ClaudePlan.rowState(modelId: m, plan: plan, limits: limits[p], now: ms)
        if let words = state.words(now: now) { return (words.label, words.detail, state.blocked) }
        guard let plan, let note = ClaudePlan.note(modelId: m, plan: plan, now: ms) else { return (nil, nil, false) }
        return (note.label, note.detail(plan: plan), false)
    }

    /// `provider` names the account beside a starred model, so the same model starred on two Claude accounts reads apart.
    private func row(_ p: String, _ m: String, _ name: String, loaded: Bool = false, provider: String? = nil, meta: String? = nil) -> some View {
        let detail = [name != m ? m : nil, provider].compactMap { $0 }.joined(separator: " · ")
        let plan = planWords(p, m)
        return Button {
            pick(p, m)
            if setEffort == nil { dismiss() }
        } label: {
            HStack {
                VStack(alignment: .leading) {
                    Text(name).foregroundStyle(plan.blocked ? palette.inkFaint : palette.ink)
                    if !detail.isEmpty { Text(detail).font(.caption2).foregroundStyle(palette.inkFaint) }
                    // The desktop shows this on hover; a phone has none, so it sits under the name.
                    if let why = plan.detail {
                        Text(why).font(.caption2).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("modelPicker.planDetail.\(m)")
                    }
                }
                Spacer()
                if plan.blocked, let blocked = plan.note {
                    Text(blocked).font(.caption).foregroundStyle(palette.danger).lineLimit(1)
                        .accessibilityIdentifier("modelPicker.blocked.\(m)")
                } else if let note = plan.note {
                    // In place of the context, as the desktop puts it in place of the price.
                    Text(note).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1)
                        .accessibilityIdentifier("modelPicker.planNote.\(m)")
                } else if let meta {
                    // Size or context (#2925): only what the provider reported.
                    Text(verbatim: meta).font(.caption.monospacedDigit()).foregroundStyle(palette.inkSoft).lineLimit(1)
                }
                if store.defaults.defaultProviderId == p && store.defaults.defaultModelId == m {
                    Text("Default").font(.caption2).foregroundStyle(palette.accent)
                }
                if loaded { Text("Loaded").font(.caption2).foregroundStyle(palette.success) }
                if selected.0 == p && selected.1 == m { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
            }
        }
        .disabled(plan.blocked)
        .accessibilityAddTraits(selected.0 == p && selected.1 == m ? .isSelected : [])
    }
}

/// The desktop's rotating clean-start question beside the peeking Nekko (CleanStartGreeting.tsx).
/// Local copy only; it holds still while there's a draft, or with Reduce Motion.
struct NewChatGreeting: View {
    var paused = false
    var name: String?
    /// False beside the phone's open composer, which draws Nekko himself, rising from behind its edge.
    var showsCat = true
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var index = 0

    static let questions: [LocalizedStringResource] = [
        "What should we work on?", "What would you like to make?", "What can we figure out together?",
        "What’s on your mind?", "What could use a fresh pair of eyes?", "What would you like to explore?",
        "What can we make simpler?", "What idea should we bring to life?", "Where should we start?",
        "What would you like a hand with?",
    ]

    private var question: LocalizedStringResource {
        guard let name else { return Self.questions[index] }
        switch index {
        case 0: return "What’s next, \(name)?"
        case 3: return "What’s on your mind, \(name)?"
        case 8: return "Where should we start, \(name)?"
        default: return Self.questions[index]
        }
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 12) {
            // Face clipping at y=25 meets the slot bottom: -2.5 + 25 × 2.5 = 60.
            // Only the downward-facing paws extend over the message box.
            if showsCat {
                Color.clear.frame(width: 64, height: 60)
                    .overlay(alignment: .topLeading) { GreetingCat().frame(width: 80, height: 75).offset(x: -8, y: -2.5) }
            }
            Text(question)
                .font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                .lineLimit(showsCat ? nil : 1)
                .minimumScaleFactor(showsCat ? 1 : 0.5)
                .frame(maxWidth: showsCat ? 260 : .infinity, minHeight: showsCat ? 60 : 40, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .id(index)
                .transition(.opacity)
        }
        .frame(maxWidth: .infinity)
        .animation(.easeInOut(duration: 0.6), value: index)
        .task(id: paused || reduceMotion) {
            #if DEBUG
            // Keep the fixture's copy identical in before/after menu evidence.
            if ProcessInfo.processInfo.arguments.contains("-uiTestNewChat") { return }
            #endif
            guard !paused && !reduceMotion else { return }
            while (try? await Task.sleep(for: .seconds(8))) != nil {
                index = (index + 1) % Self.questions.count
            }
        }
    }
}
