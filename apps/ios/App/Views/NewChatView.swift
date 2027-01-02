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
    /// Advanced's settings changed for this chat, by their `session:setOptions` key.
    @State private var advanced: [String: JSONValue] = [:]
    /// The computer's saved skills, for Advanced's Skills list.
    @State private var savedSkills: [SkillSummary] = []
    @State private var showConfigurations = false
    /// The computer was picked here: keep offering the choice while its models load.
    @State private var pickedComputer = false
    @State private var renamingComputer: Computer?
    @State private var computerName = ""
    @State private var text = ""
    /// Held by the app, so turning the phone (which rebuilds this screen) does not end listening (#6077).
    private var dictation: Dictation { app.voices.dictation(for: VoiceSessions.newChat()) }
    @State private var skill: SkillSummary?
    @State private var skillComputer: String?
    @State private var catalog: (computer: String, skills: [SkillSummary])?
    @State private var greetingProfile: (account: String, name: String)?
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingPhotos = false
    @State private var pickingFiles = false
    /// Files for the first message: they go to the computer once the chat exists.
    private var fileTray: FileTray {
        get { app.newChatFiles }
        nonmutating set { app.newChatFiles = newValue }
    }
    /// Set on the phone: this is the Agents bar's open composer (ComposerMorph), not a pushed page.
    var morph: ComposerMorph?
    private var anchored: Bool { morph != nil }
    private static let addMenuSpace = "newChat.addMenu"
    @State private var typing = false
    @State private var images: [String] = []
    @State private var loadedPhotos: [PhotosPickerItem] = []
    // Selection changes before its loading task starts; Send must already see it as pending.
    private var loadingPhotos: Bool { !photos.isEmpty && photos != loadedPhotos }
    @State private var busy = false
    /// Start was pressed while dictating and waits for the last words.
    @State private var finishingVoice = false
    @State private var error: String?
    @State private var showModels = false
    @State private var foldersOpen = false
    /// The same screen, opened from the Configurations sheet, which must present it itself.
    /// The message box's text view, so a swipe that starts on it can scroll it instead of minimizing.
    @State private var editor = MarkdownEditorState()
    /// Where a swipe that belongs to a scroller began, even if it later leaves the viewport.
    @State private var scrollSwipe: CGPoint?
    @State private var notesFrame = FieldFrame()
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
        advanced = NewChatStart.afterPicking(advanced)
    }

    /// The chat these choices start: what Advanced shows and the computer is asked for.
    private var chatStart: NewChatStart {
        let modes = store.pcSettings.savedModes ?? []
        let provider = store.providers.first { $0.id == model?.0 }
        return NewChatStart(starred: modes.first { $0.id == store.pcSettings.defaultSavedModeId }, picked: modes.first { $0.id == configurationId },
                            cloudModel: provider.map { !$0.isLocal } ?? false, options: advanced, mode: mode?.rawValue, effort: effort?.rawValue,
                            workspaceId: folder, supportingWorkspaceIds: supportingFolders)
    }

    private var advancedChat: NewChatSettings {
        NewChatSettings(store: store, providerId: model?.0, skills: savedSkills, current: { chatStart }, loadSkills: loadSavedSkills,
                        set: { advanced[$0] = $1 }, setFolders: { setFolders($0, $1) })
    }

    private func loadSavedSkills() async {
        guard let id = store.activeId, let remote = try? store.remote(), let raw = try? await remote.call(Channels.skillsRunnable),
              store.activeId == id else { return }
        savedSkills = SkillSummary.list(raw)
    }

    /// Folders chosen for this chat, in place of the starred ones.
    private func setFolders(_ main: String?, _ others: [String]) {
        choseFolder = true
        folder = main
        cachedSupportingFolders = others
        if let id = store.activeId { app.prefs.lastFolder[id] = main }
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
                    if !imageChat && !videoChat && !voiceChat {
                        if store.conn == .connecting {
                            ReconnectingNotice(name: computer.name)
                                .accessibilityIdentifier("newChat.offlineNote")
                        } else {
                            note(Label("\(computer.name) · \(stateName(store.conn))", systemImage: "desktopcomputer"), color: palette.inkSoft)
                                .accessibilityIdentifier("newChat.offlineNote")
                        }
                    } else {
                        note(Label(imageChat ? "Reconnect to generate images. Your image-chat draft stays here and will not be queued as text." : voiceChat ? "Reconnect to start a Voice chat. Voice work runs on your computer, and your draft stays here." : "Reconnect to start a video chat. Your draft stays here and will not be queued as text.",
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
                VStack(spacing: 0) {
                    VStack(spacing: 14) { notes }
                    // Three parts of the free space above and four below: just above the middle (2026-12-24,
                    // Philip's screenshot; the lower middle of #5577 sat too low). The stack has no spacing so
                    // the gaps between the spacers do not skew the split.
                    ForEach(0..<3, id: \.self) { _ in Spacer(minLength: 0) }
                    VStack(spacing: 14) {
                        // The desktop's clean start (2026-10-26): a peeking Nekko and a question over a glass message box.
                        NewChatGreeting(paused: !text.isEmpty || !images.isEmpty || selectedSkill != nil, name: greetingName)
                            .padding(.top, 8)
                            .zIndex(1)
                        composer.padding(.top, -14)
                        limitLine.padding(.horizontal, 12).padding(.top, -6)
                    }
                    .zIndex(1)
                    ForEach(0..<4, id: \.self) { _ in Spacer(minLength: 0) }
                }
                .frame(maxWidth: 600)
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
                .frame(maxWidth: .infinity, minHeight: page.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .clearsKeyboardBar()
        .coordinateSpace(name: Self.addMenuSpace)
        .background { ChatGlow(agentTurn: false, listening: dictation.recording, box: glowBox, openFoot: true) }
        .navigationTitle("New chat")
        .navigationBarTitleDisplayMode(.inline)
        .floatingKeyboardDismiss()
    }

    /// The Agents bar opened: the backdrop and notes fade in, Nekko rises from behind the panel's edge,
    /// and the one panel at the bottom grows from the slim bar (ComposerMorph).
    private func anchoredBody(_ morph: ComposerMorph) -> some View {
        ZStack(alignment: .bottom) {
            ChatGlow(agentTurn: false, listening: dictation.recording, box: glowBox).follows(morph) { $0 }.ignoresSafeArea()
            NotesOverComposer {
                // With a tall draft the quota line gives way to the scrolling notes; the model chip still shows
                // usage. The credit notice stays on the composer shelf, outside this height-limited area.
                ViewThatFits(in: .vertical) {
                    VStack(spacing: 14) {
                        notes
                        limitLine.padding(.horizontal, 12)
                    }
                    ScrollView { VStack(spacing: 14) { notes } }
                        .scrollBounceBehavior(.basedOnSize)
                        .accessibilityIdentifier("newChat.notesScroll")
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { notesFrame.rect = $0 }
                        .onDisappear { notesFrame.rect = .zero }
                }
                .frame(maxWidth: 600).padding(.horizontal, 16).padding(.top, 8)
                .follows(morph) { ($0 - 0.6) * 2.5 }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                composer
                    // Grows with the panel: 4 pt as the slim bar on Agents, 12 pt open, so it never touches the keyboard's bar.
                    .padding(.horizontal, 16).modifier(MorphFoot(morph: morph))
                    .frame(maxWidth: 600 + 32)
            }
            .clearsKeyboardBar()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .coordinateSpace(name: Self.addMenuSpace)
        .contentShape(Rectangle())
        .simultaneousGesture(DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { v in
                if !morph.held && (notesFrame.rect.contains(v.startLocation) || editor.scrollsBack(from: v.startLocation)) {
                    scrollSwipe = v.startLocation
                }
                guard scrollSwipe != v.startLocation, morph.held || (v.translation.height > 8 && v.translation.height > abs(v.translation.width)) else { return }
                if !morph.held { typing = false }
                morph.drag(dy: v.translation.height)
            }
            .onEnded { v in
                scrollSwipe = nil
                guard morph.held else { return }
                // Sprung back open, the keyboard stays down: the swipe put it away.
                morph.release(velocity: v.velocity.height / 1000) { minimize() }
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
            NewChatConfigurationsSheet(configurations: store.pcSettings.savedModes ?? [], start: chatStart, chat: advancedChat, approvals: toolsChoice,
                                       onPhone: onPhone, pick: choose) { placeMenu }
                // Tall enough for all of Simple, as in a chat.
                .presentationDetents(onPhone ? [.medium] : [.height(680), .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(palette.paper)
        }
        .sheet(isPresented: $showModels) {
            ModelPicker(selected: (model?.0, model?.1), effort: selectedEffort,
                        setEffort: effortSetter, pick: pickModel)
        }
        .sheet(isPresented: $foldersOpen) {
            foldersSheet
        }
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 4,
                      matching: filesOff ? .images : .any(of: [.images, .videos]))
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { fileTray.add(urls) }
        }
        .task(id: photos) {
            let selection = photos
            guard !selection.isEmpty else { loadedPhotos = []; return }
            // Videos go as files. Leaving the selection runs this again for the photos alone.
            let videos = photos.filter(\.isVideo)
            if !videos.isEmpty {
                await fileTray.add(videos: videos)
                guard !Task.isCancelled else { return }
                photos.removeAll(where: \.isVideo)
                return
            }
            let loaded = await ImageAttachments.load(selection)
            guard !Task.isCancelled, photos == selection else { return }
            images = loaded
            loadedPhotos = selection
        }
        .onAppear(perform: restoreDraft)
        .onAppear(perform: takeKind)
        .onChange(of: app.newChatKind) { _, _ in takeKind() }
        .onAppear(perform: pickDefault)
        .onAppear(perform: pickPlace)
        .onAppear {
            guard let morph else { return }
            morph.rise()
            if morph.entry == .photos && !attachmentsOff { pickingPhotos = true }
            else { typing = true }
        }
        .onAppear(perform: takeShared)
        .onAppear { autoOn = app.prefs.chatsFilter == nil }
        .task(id: autoRun) { await runAuto() }
        .task(id: "\(store.activeId ?? "") \(store.conn == .online)") { await loadStartContext() }
        .watchingProvider(onPhone ? nil : model?.0)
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
        .onChange(of: advanced) { _, _ in saveDraft() }
        // A chat started offline that the computer turned down comes back here.
        .onChange(of: store.drafts.drafts[DraftStore.newChat]) { _, d in adopt(d) }
        .onChange(of: app.sharedText) { _, _ in takeShared() }
        // The computer's defaults may arrive after this screen opened.
        .onChange(of: store.pcSettings.defaultWorkspaceIds) { _, _ in pickDefaultFolder() }
        .onChange(of: store.workspaces) { _, _ in pickDefaultFolder() }
        .onChange(of: store.defaults) { _, _ in pickDefault() }
    }

    private var foldersSheet: some View {
        NavigationStack {
            FoldersView().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { foldersOpen = false } } }
        }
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
        // Read on every keystroke, so every chat is looked through only until one was sent.
        app.prefs.firstMessageSent || ConnectChecklist.sentBefore(remembered: app.prefs.firstMessageSent,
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
    /// drops into the row below, and the settings fade in under it. Never read `morph.p` here: it changes on every
    /// frame of a swipe, and would build the whole screen again each time.
    private func morphComposer(_ morph: ComposerMorph) -> some View {
        MorphPanel(morph: morph) {
            ComposerDrawerGround(style: .glass).follows(morph) { ($0 - 0.6) * 2.8 }
            MorphGround(morph: morph).listeningGlow(dictation.recording).glowBox(glowBox)
            addMenu
            VStack(alignment: .leading, spacing: 6) {
                if loadingPhotos {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(loadingWords).font(.caption)
                    }.foregroundStyle(palette.inkSoft)
                }
                if !images.isEmpty {
                    ComposerPhotos(photos: images) { index in
                        images.remove(at: index)
                        photos = []
                    }
                    photoNoteLine
                }
                fileChips
                prompt
            }
            HStack(spacing: 4) {
                modeChip
                Spacer(minLength: 0)
                if !imageChat && !videoChat && !voiceChat { voiceButton }
                startButton
            }
            .follows(morph, tappable: true) { ($0 - 0.45) * 2.5 }
            VStack(alignment: .leading, spacing: 8) {
                if !onPhone && !imageChat && !videoChat && !voiceChat,
                   let notice = ComputerPlanNotice.read(store: store, providerId: model?.0, modelId: model?.1),
                   notice.kind == "on-credits" {
                    ComputerPlanNotice(notice: notice).padding(.top, 8)
                }
                options
            }
            .follows(morph, tappable: true) { ($0 - 0.6) * 2.8 }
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
                    Text(loadingWords).font(.caption)
                }.foregroundStyle(palette.inkSoft)
            }
            if !images.isEmpty {
                ComposerPhotos(photos: images) { index in
                    images.remove(at: index)
                    photos = []
                }
                photoNoteLine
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
            fileChips
            prompt
            actionRow
        }
        .padding(12)
        .composerPanel(.glass)
        .listeningGlow(dictation.recording).glowBox(glowBox)
    }

    /// Files and videos waiting for the chat, or why one was left out.
    @ViewBuilder private var fileChips: some View {
        if !filesOff {
            if let why = fileTray.error { Text(why).font(.caption).foregroundStyle(palette.danger).accessibilityIdentifier("newChat.fileError") }
            if !fileTray.files.isEmpty { ComposerFiles(tray: fileTray) }
        }
    }

    private var prompt: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !imageChat && !videoChat && !voiceChat { ComposerDictationStatus(dictation: dictation) }
            MarkdownComposerField(text: $text, focused: $typing,
                                  placeholder: imageChat ? "Describe an image to generate" : voiceChat ? "Write or paste what to read aloud" : videoChat ? "What story should we make?" : onPhone || anchored ? "Ask anything" : "What should your computer do?",
                                  identifier: "newChat.prompt", onPasteImages: pasteImages, boxed: false, state: editor,
                                  preview: dictation.preview)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { fieldFrame.rect = $0 }
        }
    }

    private var loadingWords: LocalizedStringKey { photos.contains(where: \.isVideo) ? "Adding video…" : "Adding photos…" }

    private var addMenu: some View {
        ComposerAddMenu(identifier: "newChat.add", spaceAbove: Self.addMenuSpace) {
            // What to attach (composer-add-menu-design.html); the kind of chat is the mode chip's.
            if !attachmentsOff {
                AddMenuRow(title: filesOff ? "Photos" : "Photos and videos", detail: "From your library", symbol: "photo.on.rectangle", identifier: "newChat.photos") { pickingPhotos = true }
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

    private func pickModel(_ p: String, _ m: String) {
        if model?.0 != p || model?.1 != m { effort = nil }
        model = (p, m)
        autoChoseModel = false
        if let id = store.activeId { app.prefs.lastModel[id] = "\(p)::\(m)" }
        autoPick = nil
        autoRun += 1
    }

    /// The picked model can't see the photos in the box (#6060).
    @ViewBuilder private var photoNoteLine: some View {
        if onPhone {
            if let phoneModel, !phone.acceptsImages(providerId: phoneModel.0, modelId: phoneModel.1) {
                PhotoNoteLine(note: PhotoNote(reason: .blind), model: phoneModelParts(phoneModel).name, use: { _ in }) { pickingPhoneModel = true }
            }
        } else if !imageChat, !videoChat, !voiceChat, let model,
                  let note = PhotoNote.of(store.models[model.0], modelId: model.1, installsForFiles: store.pcSettings.installsForFiles) {
            PhotoNoteLine(note: note, model: modelParts(model).name, use: { pickModel(model.0, $0.id) }) { showModels = true }
        }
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
        ComposerDictationMic(dictation: dictation, draft: $text, allowComputer: !onPhone, owner: VoiceSessions.newChat(),
                             enabled: !imageChat && !videoChat && !voiceChat && !busy && (morph?.isOpen ?? true),
                             parkOnLeave: {
                                  guard finishingVoice else { return nil }
                                  let drafts = store.drafts
                                  return { Composer.park($0, in: DraftStore.newChat, drafts) }
                              }, showTalk: startTalk)
    }

    @ViewBuilder private var startButton: some View {
        if offline {
            Button(action: startTapped) {
                Text(imageChat ? "Connect to generate" : voiceChat ? "Connect to start" : videoChat ? "Connect to start" : "Start when online").font(.footnote.weight(.semibold)).lineLimit(1)
                    .padding(.horizontal, 12).frame(minHeight: 36)
                    .background(startReady ? palette.accent : palette.surface2, in: Capsule())
                    .foregroundStyle(startReady ? palette.onAccent : palette.inkFaint)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!startReady)
            .accessibilityIdentifier("newChat.start")
        } else {
            Button(action: startTapped) {
                Group { if busy { ProgressView().tint(palette.onAccent) } else { Image(systemName: "arrow.up").font(.body.weight(.bold)) } }
                    .frame(width: 36, height: 36)
                    .background(startReady ? palette.accent : palette.surface2, in: Circle())
                    .foregroundStyle(startReady ? palette.onAccent : palette.inkFaint)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!startReady)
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
            ComputerLimitLine(providerId: provider, modelId: model?.1, showsCreditNotice: !anchored) { showModels = true }
        }
    }

    private var textOptions: some View {
        VStack(alignment: .leading, spacing: 0) {
            // What an open chat's shelf holds. The computer and the folder are in the Configurations sheet (#5567).
            HStack(spacing: 0) {
                ComposerChipRow {
                    configurationsChip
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
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var startGauge: some View {
        if !onPhone && app.prefs.shows("context") {
            ContextGauge(reading: startReading).fixedSize()
        }
    }

    private var configurationsChip: some View {
        let start = chatStart
        let changed = !start.changed.isEmpty
        // On the phone only the place is set here; an older computer keeps no configurations, so its Approvals level names it.
        let name = onPhone ? ChatPlace.phoneName
            : configuration.map { changed ? "\($0.name) (edited)" : $0.name }
            ?? (store.pcSettings.savedModes == nil ? ChatConfigurationsSheet.segmentName(selectedTools) : String(localized: "Custom"))
        let parts = configuration == nil && advanced.isEmpty ? []
            : SavedModes.iconParts(SavedModes.optionsOf(start.session, defaultMode: selectedTools, defaultEffort: nil))
        let marks = parts
            .compactMap { p in SavedModeGlyphs.part(p).map { ChatConfigurationsButton.Mark(symbol: $0, name: p.label) } }.prefix(4)
        return Button { showConfigurations = true } label: {
            ConfigurationChipLabel(icon: configuration?.icon, symbol: onPhone ? "iphone" : nil, approvals: selectedTools, name: name,
                                   open: showConfigurations)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Configurations")
        .accessibilityValue(([name] + (onPhone ? [] : marks.map(\.name))).joined(separator: ", "))
        .accessibilityIdentifier("newChat.configurations")
    }

    private var chosenModel: (name: String, provider: String)? {
        onPhone ? phoneModel.map(phoneModelParts) : model.map(modelParts)
    }

    private var chosenId: String? { onPhone ? phoneModel?.1 : model?.1 }

    private func modelButton(showModel: Bool, levels: [Effort]) -> some View {
        let parts = chosenModel
        let level = selectedEffort.flatMap { levels.firstIndex(of: $0) }
        let modelLabel = parts.map { "\($0.name) · \($0.provider)" } ?? String(localized: "Choose a model")
        let usage = LimitLine.tightest(onPhone ? phoneModel.flatMap { phone.rateLimits[$0.0]?.providerLimits(now: Int64(Date().timeIntervalSince1970 * 1000)) }
                                       : model.flatMap { store.limits[$0.0] }, modelId: chosenId)
        let effort = levels.isEmpty ? nil : level.map { effortLabel(levels[$0]) } ?? String(localized: "Computer default")
        return Button { if onPhone { pickingPhoneModel = true } else { showModels = true } } label: {
            HStack(spacing: 6) {
                // Effort is the bar under the name; with no name it stands on its own.
                if !showModel, !levels.isEmpty {
                    ModelBars(level: level, count: levels.count, usage: usage).frame(width: 28)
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
            .modelBars(showModel ? ModelBars(level: level, count: levels.count, usage: usage) : nil)
            .frame(minWidth: 44)
            .liftedChip(open: showModels || pickingPhoneModel)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(showModel ? modelLabel : String(localized: "Effort"))
        .accessibilityValue([effort, usage?.spoken].compactMap { $0 }.joined(separator: ", "))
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
                    ConfigurationMenuRow(title: "Computer", value: placeName) {
                        if onPhone { Image(systemName: "iphone") }
                        else if autoShown { Image(systemName: "sparkles") }
                        else if let icon = store.active?.icon { ComputerGlyph(icon: icon, size: 20) }
                        else { Image(systemName: "desktopcomputer") }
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
        let name = store.active?.name ?? String(localized: "None")
        return autoShown ? String(localized: "Auto · \(name)") : name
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

    /// While dictating Start is ready before the first words are: it ends the dictation and starts with what was said.
    private var startReady: Bool { !finishingVoice && canStart(speaking: dictation.endsWithSend) }

    private var canStart: Bool { !dictation.blocksComposerSend && canStart(speaking: false) }

    private func canStart(speaking: Bool) -> Bool {
        guard !dictation.starting else { return false }
        if videoChat && (onPhone || offline) { return false }
        if voiceChat { return !busy && !offline && !onPhone && store.activeId != nil }
        if imageChat {
            return !busy && !offline && !onPhone && store.imageGeneration && imageParams.valid
                && imageParams.modelId != nil && images.isEmpty && !loadingPhotos
                && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if onPhone { return !busy && !loadingPhotos && phoneModel != nil && (speaking || !(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty)) }
        let empty = !speaking && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty && fileTray.files.isEmpty && selectedSkill == nil
        return !busy && !autoFinding && !loadingPhotos && model != nil && !(offline && (empty || !fileTray.files.isEmpty))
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
        text = Draft.adding(shared, to: text)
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
        advanced = NewChatStart.afterMoving(advanced)
        savedSkills = []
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
        advanced = NewChatStart.afterMoving(advanced)
        savedSkills = []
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
        guard folder != nil else { return [] }
        if choseFolder { return cachedSupportingFolders }
        if store.conn != .online { return cachedSupportingFolders }
        let valid = Set(store.workspaces.map(\.id))
        return store.pcSettings.defaultWorkspaceIds.filter { $0 != folder && valid.contains($0) }
    }

    private var current: Draft {
        Draft(text: text, skill: selectedSkill, images: images, providerId: model?.0, modelId: model?.1, workspaceId: folder, mode: mode?.rawValue, effort: effort?.rawValue, refusal: refusal, useDefaultFolders: !choseFolder, supportingWorkspaceIds: supportingFolders, imageParams: imageChat ? imageParams : nil, chatType: videoChat ? "video" : voiceChat ? "voice" : nil, savedModeId: configurationId, options: advanced)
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
        advanced = d.options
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
                                            mode: selectedTools, effort: selectedEffort, supportingWorkspaceIds: supportingFolders, savedModeId: configurationId, settings: chatStart.toSend)
        guard store.activeId == computer else { throw RelayError(String(localized: "The computer changed. Start again on the one you want.")) }
        return id
    }

    /// Hand the first message over with the place it was typed, so the chat opens with it on the way to the top.
    private func startMotion(_ id: String, first: String, images: [String]) {
        guard !first.isEmpty else { return }
        app.chatStart = ChatStart(sessionId: id, text: first, images: images, field: fieldFrame.rect, boxTop: glowBox.top)
    }

    /// One press of Start while dictating ends the dictation, waits for the last words and starts the chat.
    private func startTapped() {
        guard dictation.endsWithSend else { start(); return }
        guard startReady else { return }
        let spokeOnly = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty && fileTray.files.isEmpty && selectedSkill == nil
        finishingVoice = true
        let visit = dictation.composerVisit
        Task {
            defer { finishingVoice = false }
            guard await dictation.finish(visit: visit), visit == dictation.composerVisit, morph?.isOpen ?? true else { return }
            // Nothing was heard: an empty chat is not what was asked for.
            if spokeOnly && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
            start()
        }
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
            fileTray = FileTray()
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
        let settings = chatStart.toSend
        if offline {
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
                                                    chatType: videoChat ? "video" : nil, savedModeId: configurationId, settings: settings)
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
                // Folders and settings wait with the prompt and are confirmed when it goes. Files never wait offline.
                if store.activeId == sourceComputer {
                    if !files.files.isEmpty { error = String(localized: "Reconnect to send your files. Your draft has not been sent.") }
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
                fileTray = FileTray()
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
                fileTray = FileTray()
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
        guard !first.isEmpty || skill != nil || !images.isEmpty else { return }
        let validatedEffort = supportedEffort(effort, providerId: p, modelId: m)
        store.outbox.add(chatId: nil, text: first, skill: skill, images: images, newChat: NewChatSpec(providerId: p, modelId: m, workspaceId: folder, mode: selectedTools.rawValue, effort: validatedEffort?.rawValue, savedModeId: configurationId,
                                                                                                                  supportingWorkspaceIds: supportingFolders, options: chatStart.toSend))
        advanced = [:]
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

/// The desktop's rotating clean-start question beside the peeking Nekko (CleanStartGreeting.tsx).
/// On a holiday his wish for the day comes first. Local copy only; it holds still while there's a draft, or with Reduce Motion.
struct NewChatGreeting: View {
    var paused = false
    var name: String?
    /// False beside the phone's open composer, which draws Nekko himself, rising from behind its edge.
    var showsCat = true
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var index = 0
    @State private var holiday = Holiday.today

    static let questions: [LocalizedStringResource] = [
        "What should we work on?", "What would you like to make?", "What can we figure out together?",
        "What’s on your mind?", "What could use a fresh pair of eyes?", "What would you like to explore?",
        "What can we make simpler?", "What idea should we bring to life?", "Where should we start?",
        "What would you like a hand with?",
    ]

    private var question: LocalizedStringResource {
        // In place of the first question, so the turn is the same length every day.
        if index == 0, let holiday { return holiday.greeting }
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
