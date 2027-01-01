import NekkoKit
import NekkoProtocol
import SwiftUI

/// The computer's chats, grouped like the desktop's sidebar (General, then
/// each project folder) or as the view menu says, with Working / Needs you
/// badges, search, swipe to archive / delete, and the computer switcher in the title.
struct ChatsView: View {
    @Binding var path: [Route]
    /// iPad (regular width): the split view's selected chat. Nil on iPhone, where rows push.
    var selection: Binding<Route?>? = nil
    /// In a pane: the chat open in the other pane, marked like a selection.
    var highlighted: String? = nil
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var query = ""
    /// Read the shared preference directly so recreated lists and iPad panes agree.
    private var opened: Set<String> { prefs.openedChatGroups }
    /// Groups showing every chat, past the first few recent ones.
    @State private var expanded: Set<String> = []
    @State private var subagentFolds = SubagentFolds()
    @State private var reorderingGroups = false
    @State private var sendingFeedback = false
    /// The heading a dragged group is over.
    @State private var dropTarget: String?
    @State private var renaming: SessionSummary?
    /// The chat whose watchers are being chosen from (**Cancel watchers…**).
    @State private var watchersOf: SessionSummary?
    @State private var renameText = ""
    @State private var confirmDelete: SessionSummary?
    @State private var actionError: String?
    /// The computer's monitors: the pill's gauges, the Monitors row and the agent's details.
    @State private var monitor: HardwareMonitorModel?
    /// False while a page is pushed over the list: its 3 s hardware reads stop, so they can't hitch that page.
    @State private var onScreen = true
    @State private var showPanel = false
    /// The search field shows under the title.
    @State private var searching = false
    /// The pill scrolled away.
    @State private var pillHidden = false
    @Environment(Prefs.self) private var prefs
    /// Pull to refresh, played by the toolbar mascot.
    @State private var pull = PawPull()
    @State private var syncPill = SyncPillState()
    /// The slim bar's open composer: it grows from the bar in place, and Agents fades behind it.
    /// RootView's, so it outlives this list when a large iPhone turns and the list is rebuilt in a pane.
    @Environment(ComposerMorph.self) private var hosted: ComposerMorph?
    @State private var ownMorph = ComposerMorph()
    @State private var keptSections = LastAnswer<SectionInput, [ChatSection]>()
    private var morph: ComposerMorph { hosted ?? ownMorph }
    private var phoneBar: Bool { UIDevice.current.userInterfaceIdiom == .phone && selection == nil }

    var body: some View {
        // Resolve the combined list once per render. Keep these reads observable
        // so updates from a running agent reach the list on the next render.
        let summaries = listSummaries
        let list = ChatListSnapshot(summaries, activity: listActivity, groupBy: view.groupBy,
                                    query: query, texts: query.isEmpty ? [:] : store.finderTexts)
        let sections = sections(for: list)
        Group {
            if let selection {
                List(selection: selection) { rows(list, sections: sections, empty: summaries.isEmpty).listRowSeparator(.hidden).listSectionSeparator(.hidden) }
            } else {
                List { rows(list, sections: sections, empty: summaries.isEmpty).listRowSeparator(.hidden).listSectionSeparator(.hidden) }
            }
        }
        // What scrolls toward the slim bar dissolves before it, and the last row can still rest clear of the fade.
        .contentMargins(.bottom, phoneBar && !searching ? FloatingBarFade.reach : nil, for: .scrollContent)
        .modifier(FloatingBarFade(bar: phoneBar && !searching, open: morph.mounted))
        .modifier(GivesWay(morph: morph))
        // Quiet surfaces (docs/design-system.md): flat rows straight on the
        // ground, kept apart by space and type, never a rule, on iPhone and iPad.
        .listStyle(.plain)
        // Sub-agent rows sit close under their chat, as on the desktop.
        .environment(\.defaultMinListRowHeight, 36)
        .animation(reduceMovement ? nil : .smooth(duration: 0.35), value: sections)
        .appBackground()
        // Room for the floating pill under the large title, while it sits there.
        .contentMargins(.top, searching ? 0 : AgentPillLayer.room(prefs.pillPlacement, gauges: gauges) + (syncPill.look == nil ? 0 : SyncPill.room), for: .scrollContent)
        .animation(reduceMovement ? nil : .smooth(duration: 0.3), value: syncPill.look == nil)
        .hidesPillOnScroll($pillHidden)
        .modifier(PanelPull())
        .pawRefreshable(pull) {
            await store.refresh()
            await store.refreshFleet()
        }
        // The rows' PR states: looked up as chats name PRs or move on, and every few minutes.
        .task(id: rowPrsKey(summaries)) { await store.loadRowPrs(summaries) }
        // What the chats said, from each chat's computer, only while someone searches (#3448).
        .task(id: finderKey(summaries)) {
            guard !query.isEmpty else { return }
            await store.loadFinderTexts(summaries)
        }
        // The desktop calls them agents; so does the side panel (2026-12-07).
        .navigationTitle("Agents")
        .toolbar {
            RootMascot(working: list.activity.values.contains(.running), pull: pull)
            ToolbarItem(placement: .topBarLeading) {
                MenuOrMinimize(morph: morph, minimize: minimizeComposer) {
                    ComputerMenu(path: $path, feedback: $sendingFeedback, search: { searching = true }, newChat: { newChat() })
                }
            }
            ToolbarItem(placement: .topBarTrailing) { NextUpButton().disabled(morph.mounted) }
            // Native toolbar glass stays visible, so disable the actions without fading out their icons.
            ToolbarItem(placement: .topBarTrailing) { viewMenu.disabled(morph.mounted) }
            ToolbarItem(placement: .topBarTrailing) {
                // Offline too: a chat started now begins when the computer is back.
                Button { newChat() } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New chat")
                    .disabled(morph.mounted)
            }
        }
        // Search (from the computer menu) under the title; the pill steps aside meanwhile.
        .safeAreaInset(edge: .top, spacing: 0) {
            if searching { SearchRow(query: $query) { query = ""; searching = false } }
        }
        // The minimal monitor while the hardware shows, floating under the title.
        .agentPill(gauges: gauges, monitor: monitor, hidden: searching || pillHidden, expanded: $showPanel)
        // While the computers are read again, the rows keep their last known state and Nekko says so.
        .modifier(SyncPillLayer(sync: listSync, state: syncPill, hidden: searching || morph.mounted,
                                top: pillHidden ? 0 : AgentPillLayer.room(prefs.pillPlacement, gauges: gauges)))
        .modifier(MonitorFollow(monitor: $monitor, ids: ["hardware", "ph-monitors"], panelOpen: showPanel, paused: !onScreen))
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .overlay(alignment: .top) { if store.summariesLoading && summaries.isEmpty && visibleNewDraft == nil { RowsSkeleton().padding(.horizontal, 20).padding(.top, 80) } }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if phoneBar && !searching && !morph.mounted {
                // The slim bar: the closed composer. An unsent message waits in it.
                let draft = waitingText
                HStack(spacing: 4) {
                    Button { beginComposer(.photos) } label: {
                        ComposerGlyph(name: "plus", size: ComposerGlyph.plus).foregroundStyle(palette.accent).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Add photos")
                    .accessibilityIdentifier("agents.attach")
                    Button { beginComposer(.text) } label: {
                        Text(draft.isEmpty ? String(localized: "Ask anything") : draft).lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("agents.compose")
                }
                .buttonStyle(.plain).foregroundStyle(palette.inkSoft)
                .padding(.horizontal, 8).composerPanel(.glass, radius: 26)
                .padding(.horizontal, 16).padding(.bottom, 4)
            }
        }
        .overlay {
            if morph.mounted {
                NewChatView(path: $path, opened: { id in morph.finish(); open(.chat(id)) }, morph: morph)
            }
        }
        .onChange(of: app.composerEntry, initial: true) { _, entry in
            guard let entry, phoneBar else { return }
            app.composerEntry = nil
            morph.open(entry)
        }
        .onChange(of: reduceMotion, initial: true) { _, r in morph.reduceMotion = r }
        .onChange(of: morph.mounted) { _, mounted in if mounted { searching = false } }
        .modifier(dialogs)
        .sheet(isPresented: $reorderingGroups) {
            ReorderGroupsSheet(groups: sections.filter { $0.key != ChatGroup.general }.map { GroupName(key: $0.key, name: $0.name) }) { setGroupOrder($0) }
        }
        .sheet(isPresented: $sendingFeedback) { FeedbackSheet() }
        .sheet(item: $watchersOf) { s in
            WatcherPickerSheet(title: s.title, load: { try await store.activeWatches(of: s.id, on: owner(s)) },
                               cancel: { try await store.cancelWatches(of: s.id, [$0], on: owner(s)) })
        }
    }

    /// The readings the floating pill shows, while the hardware shows; no pill otherwise.
    private var gauges: HardwareMonitorModel? {
        prefs.shows("hardware", localModelLoaded: monitor?.localModelLoaded ?? false) ? monitor : nil
    }

    private func open(_ r: Route) {
        if let selection { selection.wrappedValue = r } else { app.inPlace(r) { path.append(r) } }
    }

    private var dialogs: ChatDialogs {
        ChatDialogs(renaming: $renaming, renameText: $renameText, confirmDelete: $confirmDelete, actionError: $actionError,
                    rename: { s in rename(s, to: renameText) },
                    delete: { s in delete(s) },
                    computer: confirmDelete.flatMap { s in place(of: s)?.name } ?? store.active?.name ?? "your computer")
    }

    // A local New draft isn't a session summary or a queued chat. Settings
    // alone can be saved by a fresh composer, so require something to send.
    static func newDraft(in drafts: DraftStore, query: String) -> Draft? {
        let draft = drafts.draft(DraftStore.newChat)
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard draft.hasContent, term.isEmpty || draft.text.localizedCaseInsensitiveContains(term) else { return nil }
        return draft
    }

    /// What the slim bar says is waiting: the words, or "Draft" for photos, a skill or files alone; empty for none.
    private var waitingText: String {
        let draft = store.drafts.draft(DraftStore.newChat)
        let words = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { return words }
        return draft.hasContent || !app.newChatFiles.files.isEmpty ? String(localized: "Draft") : ""
    }

    private var visibleNewDraft: Draft? {
        // On iPhone the slim bar holds the unsent message.
        if phoneBar && !searching { return nil }
        return Self.newDraft(in: store.drafts, query: query)
    }

    @ViewBuilder private func rows(_ list: ChatListSnapshot, sections: [ChatSection], empty: Bool) -> some View {
            let draft = visibleNewDraft
            if computersInView {
                // Every paired computer and its connection, in one slim row; a problem opens to its fix.
                ConnectionStrip(details: { open(.connection) })
                    .listRowSeparator(.hidden).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            }
            // Not while the pill says it: one of them at a time.
            if filter == nil || filter == store.activeId, listSync.phase != .syncing || syncPill.gaveUp, syncPill.look == nil, let at = store.savedListAt {
                Label(SavedListNote.text(savedAt: at, computer: store.active?.name ?? "your computer"), systemImage: "clock.arrow.circlepath")
                    .font(.footnote).foregroundStyle(palette.inkSoft)
                    .listRowSeparator(.hidden).listRowBackground(Color.clear)
                    .accessibilityIdentifier("chats.savedList")
            }
            if empty && store.summariesLoaded && !store.summariesLoading, filter == nil || filter == store.activeId, let e = store.lastError {
                // A list that failed to load is not an empty one.
                VStack(spacing: 10) {
                    Label("Couldn’t load the chats", systemImage: "exclamationmark.triangle")
                        .font(.headline).foregroundStyle(palette.ink)
                    Text(e).font(.subheadline).foregroundStyle(palette.inkSoft)
                    Button("Try again") { Task { await store.refresh() } }.buttonStyle(.bordered)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 32)
                .listRowBackground(Color.clear)
            } else if draft == nil && empty && scopeLoaded && !store.summariesLoading {
                // Not ContentUnavailableView: its fixed layout clips at large text sizes.
                VStack(spacing: 10) {
                    Image(systemName: "bubble.left.and.bubble.right").font(.largeTitle).foregroundStyle(palette.inkSoft)
                        .accessibilityHidden(true)
                    Text("No chats yet").font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                    Text(placesInView.allSatisfy(\.phone) ? String(localized: "Start one here.") : String(localized: "Start one here, or on \(emptyListPlace)."))
                        .font(.subheadline).foregroundStyle(palette.inkSoft)
                    Button { newChat() } label: { Text("New chat").foregroundStyle(palette.onAccent) }
                        .buttonStyle(.borderedProminent).padding(.top, 4)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 32)
                .listRowBackground(Color.clear)
            }
            if let draft {
                Button(action: newChat) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Draft").font(.caption).foregroundStyle(palette.inkSoft)
                        Text(draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? String(localized: "New chat") : draft.text)
                            .lineLimit(1).foregroundStyle(palette.ink)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("chats.newDraft")
            }
            if draft == nil && !query.isEmpty && list.filtered.isEmpty {
                Text("No chats match “\(query)”.").font(.subheadline).foregroundStyle(palette.inkSoft)
                    .frame(maxWidth: .infinity).padding(.vertical, 24).listRowBackground(Color.clear)
            }
            if !store.outbox.pendingNewChats.isEmpty && query.isEmpty {
                Section {
                    ForEach(store.outbox.pendingNewChats) { item in PendingChatRow(item: item, path: $path).listRowBackground(Color.clear) }
                } header: {
                    Text("Waiting to send")
                }
            }
            // Status groups lead with their own Needs you group.
            if !list.needsYou.isEmpty {
                Section { ForEach(list.needsYou) { row($0, list: list) } } header: { GroupHeading("Needs you", count: "\(list.needsYou.count)") }
            }
            ForEach(query.isEmpty || !list.filtered.isEmpty ? sections : []) { g in
                Section {
                    if g.isOpen(opened: opened, searching: !query.isEmpty) { sectionRows(g, list: list) }
                } header: {
                    if g.key != ChatGroup.general && g.key != "all" { sectionHeading(g, activity: list.activity, sections: sections) }
                }.listSectionSeparator(.hidden)
            }
            // The computer's Monitors (FD-5): hardware, running chats, what needs you, the next automations.
            if query.isEmpty && !store.computers.isEmpty && prefs.shows("ph-monitors", localModelLoaded: monitor?.localModelLoaded ?? false) {
                Section {
                    NavigationLink(value: Route.monitors) {
                        Label("Monitors", systemImage: "gauge.with.dots.needle.50percent").foregroundStyle(palette.ink)
                    }
                    .listRowBackground(Color.clear)
                    .accessibilityIdentifier("chats.monitors")
                }
            }
    }

    /// A group's chats: the recent few unless it was expanded or a search is on, then Show more / Show fewer.
    @ViewBuilder private func sectionRows(_ g: ChatSection, list: ChatListSnapshot) -> some View {
        let split = ChatSections.split(g, activity: list.activity, now: nowMs)
        let all = !query.isEmpty || expanded.contains(g.key)
        if g.chats.isEmpty {
            Text("No active agents").font(.footnote).foregroundStyle(palette.inkFaint).listRowBackground(Color.clear)
        }
        ForEach(all ? g.chats : split.shown) { row($0, list: list) }
        if query.isEmpty && split.hidden > 0 {
            Button {
                withAnimation { flip(&expanded, g.key) }
            } label: {
                Label(all ? String(localized: "Show fewer") : String(localized: "Show \(split.hidden) more"),
                      systemImage: all ? "chevron.up" : "chevron.down")
                    .font(.footnote.weight(.medium)).foregroundStyle(palette.inkSoft)
            }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("chats.showMore")
        }
    }

    /// A group's heading: tap to fold it, and on project groups, drag it to a new place.
    @ViewBuilder private func sectionHeading(_ g: ChatSection, activity: [String: Activity], sections: [ChatSection]) -> some View {
        let open = g.isOpen(opened: opened, searching: !query.isEmpty)
        let live = g.key == "status:watching" ? g.watchingCount > 0 : ["status:building", "status:verifying"].contains(g.key) && g.headerActivity(activity) == .running
            && g.chats.contains { confirmed($0) }
        let heading = Button {
            // Search reveals matching rows temporarily, without changing the saved choice.
            guard query.isEmpty else { return }
            withAnimation { flip(&prefs.openedChatGroups, g.key) }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(palette.inkSoft)
                    .rotationEffect(.degrees(open ? 90 : 0))
                // By computer: the place's mark in its colour, as on its rows.
                if let id = sourceId(g), let place = ChatPlace.of(id, store: store) {
                    PlaceMark(place: place, showIcon: view.showComputerIcons, size: 14)
                }
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(groupTitle(g)).font(.subheadline.weight(.medium)).foregroundStyle(palette.accent).lineLimit(1)
                        if live { ChatGroupActivity(kind: g.key) }
                        Spacer(minLength: 4)
                        if live || !open {
                            Text("\(g.chats.count)")
                                .font(.caption2.weight(live ? .semibold : .regular).monospacedDigit())
                                .foregroundStyle(live ? palette.success : palette.inkFaint)
                                .padding(.horizontal, 8).padding(.vertical, 2)
                                .background((live ? palette.success : palette.inkFaint).opacity(0.12), in: Capsule())
                        }
                    }.textCase(nil)
                    if let path = listFolders.first(where: { $0.id == g.key })?.path {
                        Text(path).font(.caption).foregroundStyle(palette.inkSoft).textCase(nil)
                    }
                }
            }
            .contentShape(Rectangle())
            .overlay(alignment: .top) {
                // Where a dragged group lands: before this one.
                if dropTarget == g.key { Rectangle().fill(palette.accent).frame(height: 2) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityValue(open ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .accessibilityHint("Double-tap to fold or unfold the group.")
        .accessibilityIdentifier("chats.group.\(g.key)")
        if view.canReorderGroups && query.isEmpty {
            heading
                .draggable(g.key)
                .dropDestination(for: String.self) { keys, _ in
                    guard let key = keys.first, key != g.key, sections.contains(where: { $0.key == key }) else { return false }
                    setGroupOrder(ChatGroupOrder.move(sections.map(\.key), key, before: g.key))
                    return true
                } isTargeted: { over in
                    if over { dropTarget = g.key } else if dropTarget == g.key { dropTarget = nil }
                }
                .accessibilityAction(named: "Reorder groups") { reorderingGroups = true }
        } else {
            heading
        }
    }

    /// Group by, sort by, and what is shown: the desktop Agents panel's view menu.
    /// One native menu (#2449): each row names a setting and shows its value, Card
    /// details and Show open the system's own submenus, a tap outside closes it, and
    /// Reset appears only when the view differs from the defaults.
    private var viewMenu: some View {
        Menu {
            // The quick Simple / Advanced switch atop the menu (#2055), as one compact row.
            Picker("Agent output", selection: Binding(get: { prefs.expertMode }, set: { prefs.expertMode = $0 })) {
                Text("Simple").tag(false)
                Text("Advanced").tag(true)
            }
            .pickerStyle(.palette)
            .accessibilityIdentifier("chats.view.mode")
            // Whose agents the list shows, here with the other filters (moved from the side panel, 2026-12-07).
            if places.count > 1 {
                Section {
                    Menu {
                        Picker("Show chats from", selection: Binding(get: { filter }, set: showFrom)) {
                            Label { Text("All computers") } icon: { Image("nav-computers") }.tag(String?.none)
                            ForEach(store.computers) { c in
                                // A menu reads the two texts as title and subtitle: the subtitle is its connection.
                                Label {
                                    Text(c.name)
                                    Text(stateName(store.state(of: c.id)))
                                } icon: { ComputerGlyph(icon: c.icon, size: 16) }
                                .tag(Optional(c.id))
                            }
                            if places.contains(where: \.phone) {
                                Label {
                                    Text(ChatPlace.phoneName)
                                    Text("Its own models")
                                } icon: { Image("nav-phone") }
                                .tag(Optional(PhoneProviders.computerId))
                            }
                        }
                        .pickerStyle(.inline).labelsHidden()
                    } label: {
                        Text("Show chats from")
                        Text(filter.flatMap { f in places.first { $0.id == f }?.name } ?? String(localized: "All computers"))
                    }
                    .accessibilityIdentifier("chats.view.from")
                }
            }
            // Each row names the setting with its current value under it (a menu's
            // subtitle); its choices open in the system's submenu.
            Section {
                Menu {
                    Picker("Group by", selection: bind(\.groupBy)) {
                        // By computer, as the desktop offers it, once chats come from more than one place.
                        ForEach(ChatListView.GroupBy.allCases.filter { $0 != .computer || places.count > 1 }, id: \.self) {
                            Text(Self.groupName($0)).tag($0)
                        }
                    }
                    .pickerStyle(.inline).labelsHidden()
                } label: {
                    Text("Group by")
                    Text(Self.groupName(view.groupBy))
                }
                .accessibilityIdentifier("chats.view.groupBy")
                Menu {
                    Picker("Sort by", selection: Binding(get: { view.sortBy }, set: { app.prefs.chatListView = view.withSort($0) })) {
                        ForEach(ChatListView.SortBy.allCases, id: \.self) { Text(Self.sortName($0)).tag($0) }
                    }
                    .pickerStyle(.inline).labelsHidden()
                } label: {
                    Text("Sort by")
                    Text(Self.sortName(view.sortBy))
                }
                .accessibilityIdentifier("chats.view.sortBy")
                Menu {
                    Picker("Order", selection: bind(\.ascending)) {
                        Text(orderName(ascending: true)).tag(true)
                        Text(orderName(ascending: false)).tag(false)
                    }
                    .pickerStyle(.inline).labelsHidden()
                } label: {
                    Text("Order")
                    Text(orderName(ascending: view.ascending))
                }
            }
            Section {
                // Toggles keep the submenu open, so several can be flipped in one go.
                Menu("Card details") {
                    Toggle("Model", isOn: bind(\.showModel)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showModel")
                    Toggle("Context window", isOn: bind(\.showContext)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showContext")
                    Toggle("Pull requests", isOn: bind(\.showPullRequests)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showPullRequests")
                    Toggle("Last updated", isOn: bind(\.showUpdated)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showUpdated")
                    Toggle("Sub-agents", isOn: bind(\.showSubagents)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showSubagents")
                }
                Menu("Show") {
                    Toggle("Archived chats", isOn: bind(\.showArchived)).menuActionDismissBehavior(.disabled)
                    Toggle("Always show groups", isOn: bind(\.showEmptyGroups)).menuActionDismissBehavior(.disabled)
                        .accessibilityIdentifier("chats.view.showEmptyGroups")
                    if places.count > 1 {
                        Toggle("Computer", isOn: bind(\.showComputer)).menuActionDismissBehavior(.disabled)
                        Toggle("Computer icons", isOn: bind(\.showComputerIcons)).menuActionDismissBehavior(.disabled)
                    }
                }
            }
            Section {
                if view.canReorderGroups {
                    Button { reorderingGroups = true } label: { Label("Reorder groups…", systemImage: "arrow.up.arrow.down") }
                }
                Button { open(.customize) } label: { Label("Customize…", systemImage: "slider.horizontal.3") }
            }
            // Only when there is something to reset: what does not apply is gone, not greyed.
            if !view.isStandard {
                Section {
                    Button { app.prefs.chatListView = .standard } label: { Label("Reset to defaults", systemImage: "arrow.counterclockwise") }
                        .accessibilityIdentifier("chats.view.reset")
                }
            }
        } label: {
            Image(systemName: view.isStandard ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityLabel("View options")
        .accessibilityIdentifier("chats.view")
    }

    private var view: ChatListView { app.prefs.chatListView }

    /// A sort's direction in words: names A to Z or Z to A, dates oldest or newest first.
    private func orderName(ascending: Bool) -> String {
        view.sortBy == .name
            ? (ascending ? String(localized: "A to Z") : String(localized: "Z to A"))
            : (ascending ? String(localized: "Oldest first") : String(localized: "Newest first"))
    }

    private func bind<T>(_ key: WritableKeyPath<ChatListView, T>) -> Binding<T> {
        Binding(get: { app.prefs.chatListView[keyPath: key] }, set: { app.prefs.chatListView[keyPath: key] = $0 })
    }

    static func groupName(_ g: ChatListView.GroupBy) -> String {
        switch g {
        case .project: String(localized: "Project")
        case .status: String(localized: "Status")
        case .date: String(localized: "Date")
        case .computer: String(localized: "Computer")
        case .none: String(localized: "None")
        }
    }

    static func sortName(_ s: ChatListView.SortBy) -> String {
        switch s {
        case .updated: String(localized: "Last updated")
        case .name: String(localized: "Name")
        }
    }

    /// A folder's own name, or the list's built-in group names in the phone's language.
    private func groupTitle(_ g: ChatSection) -> String {
        if listFolders.contains(where: { $0.id == g.key }) || sourceId(g) != nil { return g.name }
        return String(localized: String.LocalizationValue(g.name))
    }

    /// The place a Group by → Computer heading stands for.
    private func sourceId(_ g: ChatSection) -> String? {
        g.key.hasPrefix("computer:") ? String(g.key.dropFirst("computer:".count)) : nil
    }

    private var nowMs: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private var reduceMovement: Bool {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestReduceMotion") { return true }
        #endif
        return reduceMotion
    }

    /// What the groups are made from. Chats are compared by list, which costs nothing while neither has changed.
    private struct SectionInput: Equatable {
        let chats, phoneChats: [SessionSummary]
        let query: String
        let texts: [String: FinderChat]
        let folders: [WorkspaceFolder]
        let view: ChatListView
        let activity: [String: Activity]
        let groupOrder: [String]
        let sources: [ChatSource]
        let activeId: String?
        /// The date groups move on at midnight.
        let today: Date
    }

    /// The groups, made again only when something in them changed: sorting every chat on every redraw held up
    /// the composer over this list (#5956).
    private func sections(for list: ChatListSnapshot) -> [ChatSection] {
        let input = SectionInput(chats: computerSummaries, phoneChats: phoneSummaries, query: query, texts: query.isEmpty ? [:] : store.finderTexts,
                                 folders: listFolders, view: view, activity: list.activity,
                                 groupOrder: app.prefs.groupOrder[groupOrderKey] ?? [],
                                 sources: placesInView.map { ChatSource(id: $0.id, name: $0.name) },
                                 activeId: store.activeId, today: Calendar.current.startOfDay(for: Date()))
        return keptSections.of(input) {
            ChatSections.make(list.filtered, folders: input.folders, view: input.view, activity: input.activity,
                              groupOrder: input.groupOrder, sources: input.sources,
                              sourceOf: { placeId(of: $0) }, now: nowMs)
        }
    }

    private func flip(_ set: inout Set<String>, _ key: String) {
        if set.contains(key) { set.remove(key) } else { set.insert(key) }
    }

    private func setGroupOrder(_ keys: [String]) {
        withAnimation { app.prefs.groupOrder[groupOrderKey] = keys }
        dropTarget = nil
    }

    /// Changes when the search starts or stops, or a listed chat moves on.
    private func finderKey(_ listSummaries: [SessionSummary]) -> String {
        query.isEmpty ? "" : listSummaries.map { "\($0.id):\($0.updatedAt)" }.joined(separator: ",")
    }

    // MARK: The computers in view (2026-11-04)

    /// Whose chats the list shows: one computer, or every paired computer (nil).
    /// A forgotten computer's filter falls back to every computer.
    private var filter: String? {
        prefs.chatsFilter.flatMap { id in places.contains { $0.id == id } ? id : nil }
    }

    /// Every place chats run: the paired computers, and this iPhone when it runs chats (decision 0050).
    private var places: [ChatPlace] { ChatPlace.all(store: store, phone: phone) }

    /// Show one place's agents (a computer becomes the active one too, for New chat), this iPhone's, or every place's (nil).
    private func showFrom(_ id: String?) {
        app.prefs.chatsFilter = id
        if let id, id != store.activeId, id != PhoneProviders.computerId { store.connect(id) }
    }
    /// The places the list shows now: every one, or the one it is filtered to.
    private var placesInView: [ChatPlace] { filter.map { f in places.filter { $0.id == f } } ?? places }
    /// This iPhone's own chats are in the list.
    private var phoneInView: Bool { placesInView.contains(where: \.phone) }
    /// The one computer filtered to, or every computer (nil).
    private var computerFilter: String? { filter == PhoneProviders.computerId ? nil : filter }
    private var computersInView: Bool { filter != PhoneProviders.computerId && !store.computers.isEmpty }

    private var computerSummaries: [SessionSummary] { computersInView ? store.chats(on: computerFilter) : [] }
    private var phoneSummaries: [SessionSummary] { phoneInView ? phone.summaries : [] }
    private var listSummaries: [SessionSummary] {
        let onPhone = phoneSummaries
        return onPhone.isEmpty ? computerSummaries : computerSummaries + onPhone
    }
    private var listActivity: [String: Activity] {
        let theirs = computersInView ? store.listActivity(on: computerFilter) : [:]
        let onPhone = phoneInView ? phone.activity : [:]
        return onPhone.isEmpty ? theirs : theirs.merging(onPhone) { a, _ in a }
    }
    private var listFolders: [WorkspaceFolder] { computersInView ? store.folders(on: computerFilter) : [] }

    /// Rows say where a chat runs when they come from more than one place, unless the headings say it.
    private var showsComputer: Bool { placesInView.count > 1 && view.showComputer && view.groupBy != .computer }

    /// A computer in view has answered with its list, so an empty list is really empty.
    private var scopeLoaded: Bool {
        if phoneInView { return true }
        return (filter.map { [$0] } ?? store.computers.map(\.id)).contains { id in
            id == store.activeId
                ? store.conn == .online && store.summariesLoaded && store.savedListAt == nil
                : store.peers[id]?.loaded == true && store.peers[id]?.conn == .online
        }
    }

    /// Where an empty list suggests starting a chat.
    private var emptyListPlace: String {
        if placesInView.count == 1, let name = placesInView.first?.name { return name }
        return store.computers.count > 1 ? String(localized: "your computers") : store.active?.name ?? String(localized: "your computer")
    }

    /// The group order kept for this view: each computer's own, and one for every computer together.
    private var groupOrderKey: String { filter ?? (places.count > 1 ? Self.allComputersKey : store.activeId ?? "") }
    static let allComputersKey = "*"

    /// The computer a chat is on, from the lists the phone holds (nil: none holds it, so the active one).
    private var listSync: ListSync {
        computersInView ? store.listSync(on: computerFilter) : ListSync(places: [])
    }

    /// The row's state: the events', else the list's own word that a turn runs (one that began
    /// while this phone was away), so a chat under Building never wears the Done check.
    private func rowActivity(_ s: SessionSummary, in list: ChatListSnapshot) -> Activity? { list.activity[s.id] ?? (s.running ? .running : nil) }

    /// Its computer has said so since it connected; otherwise the row shows the last known state.
    private func confirmed(_ s: SessionSummary) -> Bool { PhoneProviders.isPhoneChat(s.id) || store.confirms(owner(s)) }

    private func owner(_ s: SessionSummary) -> String? { store.computerId(ofChat: s.id) }

    /// Where a chat runs: this iPhone, the computer that listed it, else the active one.
    private func placeId(of s: SessionSummary) -> String? {
        PhoneProviders.isPhoneChat(s.id) ? PhoneProviders.computerId : owner(s) ?? store.activeId
    }

    private func place(of s: SessionSummary) -> ChatPlace? { ChatPlace.of(placeId(of: s), store: store) }

    /// The kind of provider a chat runs on, from the list of the place that holds it:
    /// this iPhone's own providers, or the active computer's. Nil for a chat on a
    /// computer not in view, whose row then names the provider from the model.
    private func providerKind(of s: SessionSummary) -> String? {
        guard let id = s.providerId else { return nil }
        if PhoneProviders.isPhoneChat(s.id) { return phone.providers.first { $0.id == id }?.kind }
        guard (owner(s) ?? store.activeId) == store.activeId else { return nil }
        return store.providers.first { $0.id == id }?.kind
    }

    private func beginComposer(_ entry: AppModel.ComposerEntry) {
        if let filter, filter != store.activeId, filter != PhoneProviders.computerId { store.connect(filter) }
        morph.open(entry)
    }

    private func minimizeComposer() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        morph.close()
    }

    /// New chat runs on the place in view; with every place in view, on the computer used last.
    private func newChat() {
        if let filter, filter != store.activeId, filter != PhoneProviders.computerId { store.connect(filter) }
        // The pencil, the menus and the empty state open it with the bar's own motion.
        if phoneBar { morph.open(.text) } else { open(.newChat) }
    }

    // A chat's actions, on the computer it runs on or on this iPhone.

    private func rename(_ s: SessionSummary, to title: String) {
        if PhoneProviders.isPhoneChat(s.id) { phone.rename(s.id, to: title) } else { act { try await store.renameChat(s.id, to: title, on: owner(s)) } }
    }

    private func delete(_ s: SessionSummary) {
        if PhoneProviders.isPhoneChat(s.id) { phone.delete(s.id) } else { act { try await store.deleteChat(s.id, on: owner(s)) } }
    }

    private func archive(_ s: SessionSummary) {
        if PhoneProviders.isPhoneChat(s.id) { phone.archive(s.id) } else { act { try await store.archiveChat(s.id, on: owner(s)) } }
    }

    private func restore(_ s: SessionSummary) {
        if PhoneProviders.isPhoneChat(s.id) { phone.restore(s.id) } else { act { try await store.restoreChat(s.id, on: owner(s)) } }
    }

    private func pin(_ s: SessionSummary) {
        if PhoneProviders.isPhoneChat(s.id) { phone.setPinned(s.id, !s.pinned) } else { act { try await store.setPinned(s.id, !s.pinned, on: owner(s)) } }
    }

    /// "3 active · 12 archived", as the desktop's group headings count.
    private func counts(_ g: ChatSection) -> String {
        var parts: [String] = []
        if g.activeCount > 0 { parts.append(g.activeCount == 1 ? String(localized: "1 active") : String(localized: "\(g.activeCount) active")) }
        if g.archivedCount > 0 { parts.append(String(localized: "\(g.archivedCount) archived")) }
        return parts.joined(separator: " · ")
    }

    /// Changes when a row's PRs may have: a chat naming PRs moved on, a computer came online, or the five-minute mark passed.
    private func rowPrsKey(_ listSummaries: [SessionSummary]) -> String {
        let chats = listSummaries.filter { !$0.prUrls.isEmpty }.map { "\($0.id):\($0.updatedAt):\($0.prUrls.count)" }
        let tick = nowMs / ComputersStore.rowPrsFresh
        return chats.joined(separator: ",") + "|\(store.conn)|\(store.peers.values.filter { $0.conn == .online }.count)|\(tick)"
    }

    /// The sub-agents listed under a chat: those it spawned and has not archived,
    /// while the chat itself is active and the view shows them (the desktop sidebar's rule).
    private func subagents(of s: SessionSummary) -> [SessionSummary] {
        guard view.showSubagents, !s.archived, !PhoneProviders.isPhoneChat(s.id) else { return [] }
        return store.subagents(of: s.id)
    }

    /// A chat, then one row for each sub-agent it spawned, as the desktop sidebar lists them.
    /// A Done chat's sub-agents start folded (the desktop's `collapseDoneSubagents`); the
    /// "N sub-agents" line under any chat that has them shows or hides them.
    @ViewBuilder private func row(_ s: SessionSummary, list: ChatListSnapshot) -> some View {
        let kids = subagents(of: s)
        let done = ChatSections.statusKey(list.activity[s.id], chat: s) == "status:done"
        let hidden = subagentFolds.hidden(s.id, done: done)
        chatRow(s, list: list, hasSubagents: !kids.isEmpty && !hidden)
        if !kids.isEmpty {
            SubagentFoldRow(count: kids.count, open: !hidden) {
                withAnimation { subagentFolds.toggle(s.id, done: done) }
            }
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: hidden ? 6 : 0, trailing: 16))
            .listRowBackground(Color.clear)
            if !hidden {
                ForEach(Array(kids.enumerated()), id: \.element.id) { i, kid in
                    subagentRow(kid, list: list, last: i == kids.count - 1)
                }
            }
        }
    }

    /// A sub-agent: opens its own chat, on the computer its parent runs on.
    private func subagentRow(_ kid: SessionSummary, list: ChatListSnapshot, last: Bool) -> some View {
        NavigationLink(value: Route.chat(kid.id)) {
            ChatSubagentRow(summary: kid, activity: rowActivity(kid, in: list), confirmed: confirmed(kid), last: last,
                        providerKind: providerKind(of: kid), showModel: view.showModel)
        }
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .listRowBackground(RowBackground(needsYou: list.activity[kid.id] == .needsYou,
                                         selected: selection.map { $0.wrappedValue == .chat(kid.id) } ?? (highlighted == kid.id)))
        .accessibilityIdentifier("chats.subagent")
    }

    /// A chat on any computer in view. Opening one on another computer makes that
    /// computer active (`ChatView`), over the link the phone already holds to it.
    private func chatRow(_ s: SessionSummary, list: ChatListSnapshot, hasSubagents: Bool) -> some View {
        let on = owner(s)
        let snippet = list.snippets[s.id]
        return NavigationLink(value: Route.chat(s.id)) {
            VStack(alignment: .leading, spacing: 4) {
                ChatRow(summary: s, activity: rowActivity(s, in: list), confirmed: confirmed(s), waiting: on == store.activeId ? store.outbox.count(for: s.id) : 0,
                        place: showsComputer ? place(of: s) : nil, showPlaceIcon: view.showComputerIcons,
                        prs: view.showPullRequests ? store.rowPrs[s.id] ?? [] : [], providerKind: providerKind(of: s),
                        showModel: view.showModel, showContext: view.showContext, showUpdated: view.showUpdated,
                        hasSubagents: hasSubagents)
                // Where the words were found, when the title alone doesn't say (#3448).
                if let snippet {
                    Text(snippet).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(2)
                        .padding(.leading, 28)
                        .accessibilityIdentifier("chats.row.snippet")
                }
            }
        }
        .modifier(ChatRowSwipe(pinned: s.pinned) { pin(s) })
        // Straight on the ground like the rest of the list, with the attention bar on a chat that needs you.
        // A chat with sub-agents meets their rows, so its tree line runs on into them.
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: hasSubagents ? 0 : 6, trailing: 16))
        .listRowBackground(RowBackground(needsYou: list.activity[s.id] == .needsYou,
                                         selected: selection.map { $0.wrappedValue == .chat(s.id) } ?? (highlighted == s.id)))
        .accessibilityIdentifier("chats.row")
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if s.archived {
                Button { restore(s) } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                    .tint(palette.info)
            } else if store.pcSettings.effectiveAction == .delete && !PhoneProviders.isPhoneChat(s.id) {
                Button(role: .destructive) { askDelete(s) } label: { Label("Delete", systemImage: "trash") }
            } else {
                Button { archive(s) } label: { Label("Archive", systemImage: "archivebox") }
                    .tint(palette.success)
            }
        }
        .contextMenu {
            Button { renameText = s.title; renaming = s } label: { Label("Rename", systemImage: "pencil") }
            Button { pin(s) } label: { Label(s.pinned ? "Unpin" : "Pin", systemImage: "pin") }
            if Watchers.canCancel(s, activity: list.activity[s.id]) {
                Button { watchersOf = s } label: { Label("Cancel watchers…", systemImage: "eye.slash") }
                if Watchers.canMarkDone(s, activity: list.activity[s.id]) {
                    Button { act { try await store.cancelWatches(of: s.id, on: owner(s)) } } label: { Label("Mark as done", systemImage: "checkmark") }
                }
            }
            if s.archived {
                Button { restore(s) } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
            } else {
                Button { archive(s) } label: { Label("Archive", systemImage: "archivebox") }
            }
            Button(role: .destructive) { askDelete(s) } label: { Label("Delete", systemImage: "trash") }
        }
    }

    private func askDelete(_ s: SessionSummary) {
        if store.pcSettings.confirmDelete || PhoneProviders.isPhoneChat(s.id) { confirmDelete = s } else { delete(s) }
    }

    private func act(_ body: @escaping () async throws -> Void) {
        Task {
            do { try await body() } catch { actionError = error.localizedDescription }
        }
    }
}

/// Agents gives way as the bar opens into the composer, and comes back as it minimizes. It reads the motion here,
/// so a frame of it redraws this and not the whole list.
private struct GivesWay: ViewModifier {
    let morph: ComposerMorph

    func body(content: Content) -> some View {
        let p = clamp01(morph.p)
        content
            .opacity(clamp01(1 - morph.p * 1.25))
            .modifier(StepsBack(p: p).ignoredByLayout())
            .allowsHitTesting(!morph.mounted)
    }
}

/// 10 pt up and 2% smaller, only where it is drawn: moving the list itself changes its safe area, which lays every row
/// out again on every frame of a swipe.
private struct StepsBack: GeometryEffect {
    var p: CGFloat
    var animatableData: CGFloat {
        get { p }
        set { p = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        let scale = 1 - 0.02 * p
        return ProjectionTransform(CGAffineTransform(a: scale, b: 0, c: 0, d: scale, tx: size.width * (1 - scale) / 2, ty: size.height * (1 - scale) / 2 - 10 * p))
    }
}

/// The computer menu, and in its place while the composer is open the way back for anyone not swiping: the down arrow.
/// Both live in one view that is always in the toolbar. An arrow added as a view of its own never followed the
/// motion there, and stayed invisible.
private struct MenuOrMinimize<Menu: View>: View {
    let morph: ComposerMorph
    var minimize: () -> Void
    @ViewBuilder var menu: Menu

    var body: some View {
        let arrow = clamp01((morph.p - 0.5) * 2.5)
        ZStack {
            menu
                .opacity(clamp01(1 - morph.p * 1.25))
                .allowsHitTesting(!morph.mounted)
            if morph.mounted {
                Button(action: minimize) { Image(systemName: "chevron.down").font(.body.weight(.semibold)) }
                    .opacity(arrow)
                    .accessibilityLabel("Minimize to Agents")
                    .accessibilityIdentifier("newChat.minimize")
            }
        }
    }
}

/// One chat in the list, in the quiet style (docs/design-system.md): the title
/// and one line of facts, kept apart from its neighbours by space, never a rule.
///
/// 1. Our status glyph and the title, over the full width and wrapping to a
///    second line rather than cutting a long task title short (#2413).
/// 2. The desktop card's facts (`WorkspaceCard`): where it runs, the provider's
///    mark and the model, how full the context is while the chat is in
///    progress, prompts waiting on the phone. At its end, bottom right as on
///    the desktop, the PR chip and then when the chat last moved.
///
/// No preview of the transcript: the title says what the chat is, and the reply
/// is one tap away. No "Working" / "Needs you" chip either: the glyph says it once.
struct ChatRow: View {
    let summary: SessionSummary
    let activity: Activity?
    /// False while `activity` is only the last known state.
    var confirmed = true
    /// Prompts for this chat waiting on the phone (the outbox).
    var waiting = 0
    /// Where it runs, named when the list shows several places (a computer, or this iPhone).
    var place: ChatPlace? = nil
    /// ...with its icon (Show → Computer icons).
    var showPlaceIcon = true
    /// The pull requests the chat made, with their state (`pr:sessionList`).
    var prs: [PullRequest] = []
    /// The kind of provider it runs on (`providers:list`), for the mark beside the model.
    var providerKind: String? = nil
    var showModel = true
    var showContext = true
    var showUpdated = true
    /// Sub-agent rows follow: the glyph column carries the tree line down into them.
    var hasSubagents = false
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(spacing: 0) {
                ChatStatusIcon(activity: activity, archived: summary.archived, waiting: waiting > 0, watching: summary.watching, confirmed: confirmed)
                    .frame(width: 22, height: 22)
                if hasSubagents { SubagentTrunk().frame(maxHeight: .infinity) }
            }
            .frame(width: 22)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    if summary.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(palette.inkSoft).accessibilityLabel("Pinned") }
                    if summary.incognito {
                        Image("chat-incognito").resizable().frame(width: 14, height: 14).foregroundStyle(palette.inkSoft)
                            .accessibilityLabel("Incognito chat").accessibilityIdentifier("chats.row.incognito")
                    }
                    Text(title).font(.body.weight(.medium)).foregroundStyle(summary.archived ? palette.inkSoft : palette.ink)
                        .lineLimit(2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                .frame(minHeight: 22, alignment: .leading)
                if factsLine {
                    HStack(spacing: 6) {
                        if let place { PlaceChip(place: place, showIcon: showPlaceIcon) }
                        if summary.chatType == "image" {
                            Image(systemName: "photo").font(.caption2).foregroundStyle(palette.inkSoft).accessibilityLabel("Image chat")
                        }
                        if modelShown, let model = shownModelId {
                            ModelFact(model: model, mark: ChatCard.providerMark(kind: providerKind, modelId: model))
                        }
                        if let context = contextShown { ContextFact(context: context) }
                        if waiting > 0 {
                            Label("\(waiting) waiting", systemImage: "tray.and.arrow.up")
                                .font(.caption2).foregroundStyle(palette.inkSoft)
                                .accessibilityLabel(waiting == 1 ? "1 prompt waiting to send" : "\(waiting) prompts waiting to send")
                        }
                        Spacer(minLength: 4)
                        if !prs.isEmpty { RowPrChip(prs: prs) }
                        if showUpdated { updated }
                    }
                }
            }
        }
        .padding(.bottom, hasSubagents ? 4 : 0)
        .accessibilityElement(children: .combine)
    }

    // Re-rendered each minute, so "2m" doesn't stay "2m".
    private var updated: some View {
        TimelineView(.periodic(from: .now, by: 60)) { _ in
            Text(Date(timeIntervalSince1970: Double(summary.updatedAt) / 1000), format: .relative(presentation: .numeric, unitsStyle: .narrow))
                .font(.caption2.monospacedDigit()).foregroundStyle(palette.inkFaint)
        }
    }

    /// Embedded line breaks and runs of spaces read as one space; the saved title is untouched.
    private var title: String {
        let text = summary.title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return text.isEmpty ? "New chat" : text
    }

    /// An image chat shows the image model it draws with, not the chat model.
    private var shownModelId: String? { summary.chatType == "image" ? summary.imageParams?.modelId : summary.modelId }
    private var modelShown: Bool { showModel && shownModelId != nil }

    /// The context gauge, while the chat is in progress (the desktop hides it once a chat is done).
    private var contextShown: ChatCard.Context? {
        guard showContext, ChatCard.showsContext(summary, activity: activity) else { return nil }
        return ChatCard.context(summary)
    }

    /// The second line: the facts, then the PR chip and the time at its end.
    /// Each card detail hides only itself (GroupEvidenceTests), so the line
    /// stays while any of them is shown.
    private var factsLine: Bool {
        place != nil || summary.chatType == "image" || modelShown || contextShown != nil || waiting > 0
            || !prs.isEmpty || showUpdated
    }
}

/// A sub-agent a chat spawned, one line under it as the desktop sidebar's
/// `SubAgentRow`: the tree, our status glyph, its title, and at the end the
/// model it runs on with its provider's mark, so which model did the delegated
/// work reads at a glance.
struct ChatSubagentRow: View {
    let summary: SessionSummary
    let activity: Activity?
    /// False while `activity` is only the last known state.
    var confirmed = true
    /// The last of its chat's sub-agents: the tree turns the corner here.
    let last: Bool
    var providerKind: String? = nil
    var showModel = true
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 8) {
            SubagentBranch(last: last).frame(width: 12).frame(maxHeight: .infinity)
            ChatStatusIcon(activity: activity, watching: summary.watching, confirmed: confirmed)
                .scaleEffect(0.8).frame(width: 16, height: 16)
            Text(title).font(.subheadline).foregroundStyle(palette.inkSoft).lineLimit(1)
            Spacer(minLength: 6)
            if showModel, let model = summary.modelId {
                ModelFact(model: model, mark: ChatCard.providerMark(kind: providerKind, modelId: model))
                    .layoutPriority(1)
            }
        }
        // The tree hangs from the centre of the chat's glyph column above.
        .padding(.leading, 10.5)
        .frame(minHeight: 36)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityText)
    }

    private var title: String { summary.title.trimmingCharacters(in: .whitespaces).isEmpty ? String(localized: "Sub-agent") : summary.title }

    private var accessibilityText: String {
        guard showModel, let model = summary.modelId else { return String(localized: "Sub-agent \(title)") }
        return String(localized: "Sub-agent \(title), on \(ChatCard.modelName(model))")
    }
}

/// Which chats' sub-agents are folded: a Done chat's start folded, the rest open
/// (the desktop's `collapseDoneSubagents`). Only taps that differ from that default are kept.
struct SubagentFolds: Equatable {
    var hiddenIds: Set<String> = []
    var shownIds: Set<String> = []

    func hidden(_ id: String, done: Bool) -> Bool { hiddenIds.contains(id) || (done && !shownIds.contains(id)) }

    mutating func toggle(_ id: String, done: Bool) {
        if hidden(id, done: done) {
            hiddenIds.remove(id)
            if done { shownIds.insert(id) }
        } else {
            shownIds.remove(id)
            if !done { hiddenIds.insert(id) }
        }
    }
}

/// "2 sub-agents" under a chat: shows or hides the sub-agent rows, as the desktop
/// card's sub-agent chip does. Open, the tree line runs through it into the rows.
struct SubagentFoldRow: View {
    let count: Int
    let open: Bool
    var toggle: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 10) {
                Group { if open { SubagentTrunk().frame(maxHeight: .infinity) } else { Color.clear } }
                    .frame(width: 22)
                Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                    .rotationEffect(.degrees(open ? 90 : 0))
                Text(count == 1 ? String(localized: "1 sub-agent") : String(localized: "\(count) sub-agents"))
                    .font(.footnote)
                Spacer(minLength: 0)
            }
            .foregroundStyle(palette.inkSoft)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count == 1 ? String(localized: "1 sub-agent") : String(localized: "\(count) sub-agents"))
        .accessibilityValue(open ? String(localized: "Shown") : String(localized: "Hidden"))
        .accessibilityHint(open ? String(localized: "Hides this chat's sub-agents") : String(localized: "Shows this chat's sub-agents"))
        .accessibilityIdentifier("chats.subagentFold")
    }
}

/// The line down from a chat's glyph to its first sub-agent, in the desktop's
/// tree colour (the ink at a third).
struct SubagentTrunk: View {
    @Environment(\.palette) private var palette
    var body: some View {
        Rectangle().fill(palette.ink.opacity(0.32)).frame(width: 1).padding(.top, 2).accessibilityHidden(true)
    }
}

/// One sub-agent's branch: a tee, or for the last one a rounded corner.
struct SubagentBranch: View {
    let last: Bool
    @Environment(\.palette) private var palette

    var body: some View {
        BranchShape(last: last).stroke(palette.ink.opacity(0.32), lineWidth: 1).accessibilityHidden(true)
    }

    private struct BranchShape: Shape {
        let last: Bool
        func path(in r: CGRect) -> Path {
            var p = Path()
            let x = r.minX + 0.5, mid = r.midY
            p.move(to: CGPoint(x: x, y: r.minY))
            if last {
                p.addLine(to: CGPoint(x: x, y: mid - 5))
                p.addQuadCurve(to: CGPoint(x: x + 5, y: mid), control: CGPoint(x: x, y: mid))
            } else {
                p.addLine(to: CGPoint(x: x, y: r.maxY))
                p.move(to: CGPoint(x: x, y: mid))
            }
            p.addLine(to: CGPoint(x: r.maxX, y: mid))
            return p
        }
    }
}

/// The model a chat runs on, as the desktop card's line: the provider's mark,
/// tinted like the words, then "Opus 5.5". No mark for a custom endpoint.
struct ModelFact: View {
    let model: String
    let mark: String?
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 4) {
            if let mark {
                Image("provider-\(mark)").renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 11, height: 11).accessibilityHidden(true)
                    .accessibilityIdentifier("chats.row.provider.\(mark)")
            }
            Text(ChatCard.modelName(model)).lineLimit(1)
        }
        .font(.caption2.weight(.medium)).foregroundStyle(palette.accent)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Model \(ChatCard.modelName(model))")
        .accessibilityIdentifier("chats.row.model")
    }
}

/// How full the chat's context window is, `45k/1M`, in the hue of how close to
/// full it is (the desktop's `fillTone`: green, amber from 60%, red from 85%).
struct ContextFact: View {
    let context: ChatCard.Context
    @Environment(\.palette) private var palette

    var body: some View {
        Text(context.text)
            .font(.caption2.monospacedDigit()).foregroundStyle(tone).lineLimit(1)
            .accessibilityLabel("Context window \(context.percent) percent full")
            .accessibilityIdentifier("chats.row.context")
    }

    private var tone: Color {
        switch context.fill {
        case .room: return palette.success
        case .filling: return palette.warning
        case .full: return palette.danger
        }
    }
}

/// The PRs a chat made, as the desktop card's chip (`SessionPrChip`): the PR that
/// matters most with GitHub's glyph for its state, tinted as GitHub tints it, and
/// `+N` for the others. Opening the chat lists each one.
struct RowPrChip: View {
    let prs: [PullRequest]
    @Environment(\.palette) private var palette

    var body: some View {
        if let pr = ChatCard.primaryPr(prs) {
            let status = ChatCard.prStatus(pr)
            HStack(spacing: 4) {
                HStack(spacing: 2) {
                    Image(Self.glyph(status)).renderingMode(.template).resizable().scaledToFit()
                        .frame(width: 11, height: 11)
                    Text("#\(pr.number)")
                }
                .foregroundStyle(tone(status))
                if prs.count > 1 { Text("+\(prs.count - 1)").foregroundStyle(palette.inkFaint) }
            }
            .font(.caption2.weight(.semibold).monospacedDigit())
            .padding(.horizontal, 6).padding(.vertical, 1)
            .overlay(Capsule().stroke(palette.line, lineWidth: 1))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityIdentifier("chats.row.prs")
        }
    }

    static func glyph(_ s: ChatCard.PrStatus) -> String {
        switch s {
        case .open: return "pr-open"
        case .draft: return "pr-draft"
        case .merged: return "pr-merged"
        case .closed: return "pr-closed"
        }
    }

    /// Merged in the merge hue, closed in danger, a draft faint, an open one green: the desktop's `prTone`.
    private func tone(_ s: ChatCard.PrStatus) -> Color {
        switch s {
        case .merged: return palette.accent
        case .closed: return palette.danger
        case .draft: return palette.inkFaint
        case .open: return palette.success
        }
    }

    private var label: String {
        prs.map { pr in
            let s: String = switch ChatCard.prStatus(pr) {
            case .merged: String(localized: "merged")
            case .closed: String(localized: "closed")
            case .draft: String(localized: "draft")
            case .open: String(localized: "open")
            }
            return String(localized: "Pull request \(pr.number), \(s)")
        }.joined(separator: ", ")
    }
}

/// A chat row's ground: the list's paper, the selection on iPad, and for a chat
/// that needs you a warning bar down its leading edge (the desktop's attention colour).
/// The tint is a rounded tile inset from the row's edges, the same corner as the
/// app's cards, so the selection no longer reads as a hard full-width rectangle.
struct RowBackground: View {
    let needsYou: Bool
    var selected = false
    @Environment(\.palette) private var palette

    static let cornerRadius: CGFloat = 10
    static let inset = EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8)

    private var tint: Color? {
        if selected { return palette.accent.opacity(0.12) }
        if needsYou { return palette.attention.opacity(0.07) }
        return nil
    }

    var body: some View {
        ZStack(alignment: .leading) {
            Color.clear
            if let tint {
                RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
                    .fill(tint)
                    .padding(Self.inset)
            }
            if needsYou {
                Capsule().fill(palette.warning).frame(width: 3)
                    .padding(.vertical, Self.inset.top + 6).padding(.leading, Self.inset.leading)
                    .accessibilityHidden(true)
            }
        }
    }
}

struct GroupName: Identifiable {
    let key: String
    let name: String
    var id: String { key }
}

/// Project groups in the order this iPhone lists them, dragged by their handles.
struct ReorderGroupsSheet: View {
    @State var groups: [GroupName]
    var save: ([String]) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette

    init(groups: [GroupName], save: @escaping ([String]) -> Void) {
        _groups = State(initialValue: groups)
        self.save = save
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(groups) { g in Text(g.name).foregroundStyle(palette.ink) }
                        .onMove { groups.move(fromOffsets: $0, toOffset: $1) }
                } footer: {
                    Text("The order is kept on this iPhone. Touch and hold a group’s heading in the list to drag it there too.")
                        .foregroundStyle(palette.inkSoft)
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Reorder groups")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { save(groups.map(\.key)); dismiss() }.accessibilityIdentifier("groups.done")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// A chat started while the computer was out of reach: its first prompt, and
/// Edit (back to New chat), Delete and Send now. It becomes a normal row once
/// the computer has created it.
struct PendingChatRow: View {
    let item: OutboxItem
    @Binding var path: [Route]
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette

    var body: some View {
        let sending = store.outbox.sendingId == item.id
        VStack(alignment: .leading, spacing: 4) {
            Text(item.preview).font(.body.weight(.medium)).foregroundStyle(palette.ink).lineLimit(2)
            HStack(spacing: 6) {
                if sending { ProgressView().controlSize(.mini) } else { Image(systemName: "clock").accessibilityHidden(true) }
                Text(sending ? "Starting…" : "New chat · waiting to send")
            }
            .font(.caption2).foregroundStyle(palette.inkSoft)
            if let e = item.lastError, !sending { Text(e).font(.caption2).foregroundStyle(palette.inkFaint) }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chats.pending")
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if !sending {
                Button(role: .destructive) { _ = store.outbox.remove(item.id) } label: { Label("Delete", systemImage: "trash") }
            }
        }
        .contextMenu {
            if !sending {
                Button { edit() } label: { Label("Edit", systemImage: "pencil") }
                Button { sendNow() } label: { Label("Send now", systemImage: "paperplane") }
                Button(role: .destructive) { _ = store.outbox.remove(item.id) } label: { Label("Delete", systemImage: "trash") }
            }
        }
        .onTapGesture { if !sending { edit() } }
    }

    /// Back to New chat with its text, model, folder and tool policy.
    private func edit() {
        guard store.outbox.takeBack(item.id) != nil else { return }
        path.append(.newChat)
    }

    private func sendNow() {
        if store.conn == .online { store.flushOutbox(asking: true) } else { store.reconnect() }
    }
}

/// The chat list's leading button: the computers in view and their state, and
/// the way into the glass side panel (#4273), which holds whose chats the list
/// shows, search, every destination, settings and the account. Every paired
/// computer stays connected on its own, so there is nothing to connect here
/// (2026-11-04); pairing another computer, and forgetting one, are on the Computers page.
struct ComputerMenu: View {
    @Binding var path: [Route]
    /// Presents *Send feedback*; the sheet hangs on the chat list, not on the toolbar item.
    @Binding var feedback: Bool
    /// Shows the chat list's search field; nil where there is no list to search.
    var search: (() -> Void)?
    /// The chat list's New chat, offered at the top of the panel.
    var newChat: (() -> Void)?
    /// The glass side panel this button opens (#4273); RootView hosts it.
    @Environment(SidePanel.self) private var panel: SidePanel?
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @Environment(\.palette) private var palette

    var body: some View {
        Button {
            panel?.settle(open: true)
        } label: {
            // Only the panel's glyph and the computers' state: the names are in the panel (Philip, 2026-12-07, #4387).
            HStack(spacing: 6) {
                Image(systemName: "line.3.horizontal").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkSoft)
                Circle().fill(dot).frame(width: 8, height: 8)
            }
            .modifier(PillChrome())
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
            // One element with one label, which the UI tests read the state from.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
        }
        .accessibilityLabel(label)
        .accessibilityIdentifier("chats.menu")
        .onAppear { panel?.offer(search: search, feedback: { feedback = true }, newChat: newChat) }
    }

    /// The filter as the list applies it: a forgotten computer's falls back to every computer.
    private var filter: String? {
        app.prefs.chatsFilter.flatMap { id in places.contains { $0.id == id } ? id : nil }
    }

    /// The paired computers, and this iPhone when it runs chats.
    private var places: [ChatPlace] { ChatPlace.all(store: store, phone: phone) }

    /// The pill names this iPhone: the list is filtered to it, or it is the only place.
    private var showsPhone: Bool {
        filter == PhoneProviders.computerId || (filter == nil && store.computers.isEmpty && places.contains(where: \.phone))
    }

    /// The one computer the pill names: the filtered one, or the only one paired; nil for every computer.
    private var shown: Computer? {
        if let filter { return store.computers.first { $0.id == filter } }
        // With this iPhone in the list too, the pill stands for every place.
        return store.computers.count == 1 && places.count == 1 ? store.computers.first : nil
    }

    /// The connection of every computer the pill stands for.
    private var states: [RelayState] {
        // This iPhone is always there: it counts as online.
        if showsPhone { return [.online] }
        return shown.map { [store.state(of: $0.id)] } ?? store.computers.map { store.state(of: $0.id) }
    }

    /// Ends with the state the pill shows, as the UI tests read it: one computer's,
    /// or for every computer how many are online.
    private var label: String {
        if showsPhone { return String(localized: "Computers and settings, \(ChatPlace.phoneName)") }
        if shown == nil, let online = Self.online(states.filter { $0 == .online }.count, of: states.count) {
            return String(localized: "Computers and settings, all computers, \(online)")
        }
        return String(localized: "Computers and settings, \(stateName(states.first ?? .idle))")
    }

    /// The pill's second line for every computer together: how many are reachable now.
    static func online(_ online: Int, of count: Int) -> String? {
        count >= 2 ? String(localized: "\(online) of \(count) online") : nil
    }

    /// The pill's dot: the worst state among the computers it stands for.
    private var state: RelayState {
        for s in [RelayState.denied, .offline, .connecting, .idle] where states.contains(s) { return s }
        return .online
    }

    private var dot: Color {
        switch state {
        case .online: return palette.success
        case .connecting: return palette.info
        case .offline: return palette.warning
        case .denied: return palette.danger
        case .idle: return palette.inkFaint
        }
    }
}

/// The chat list's search, under the title: every word of the
/// search, in the title, first prompt or last reply. Cancel clears it.
struct SearchRow: View {
    @Binding var query: String
    var cancel: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.displayScale) private var scale
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.footnote).foregroundStyle(palette.inkFaint).accessibilityHidden(true)
                    TextField("Search chats", text: $query)
                        .focused($focused)
                        .textInputAutocapitalization(.never)
                        .submitLabel(.search)
                        .accessibilityIdentifier("chats.search")
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(palette.inkFaint) }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear")
                    }
                }
                .padding(.horizontal, 10)
                .frame(minHeight: 34)
                .background(palette.surface2, in: Capsule())
                Button("Cancel", action: cancel).font(.subheadline).frame(minHeight: 44)
                    .accessibilityIdentifier("chats.search.cancel")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 2)
            Rectangle().fill(palette.line).frame(height: 1 / scale).accessibilityHidden(true)
        }
        .background { RowGround() }
        .onAppear { focused = true }
    }
}

/// The computer pill's own capsule, before iOS 26. From iOS 26 the toolbar draws
/// a glass capsule around the item itself, and a second one inside it read as a double border.
struct PillChrome: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.padding(.horizontal, 4)
        } else {
            content.padding(.horizontal, 10).padding(.vertical, 5).background(palette.surface2, in: Capsule())
        }
    }
}

/// Rename / delete / error dialogs for the chat list.
struct ChatDialogs: ViewModifier {
    @Binding var renaming: SessionSummary?
    @Binding var renameText: String
    @Binding var confirmDelete: SessionSummary?
    @Binding var actionError: String?
    var rename: (SessionSummary) -> Void
    var delete: (SessionSummary) -> Void
    var computer: String

    func body(content: Content) -> some View {
        content
            .alert("Rename chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
                TextField("Title", text: $renameText)
                Button("Cancel", role: .cancel) {}
                Button("Rename") { if let s = renaming { rename(s) } }
            }
            .confirmationDialog("Delete this chat on \(computer)?",
                                isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }),
                                titleVisibility: .visible) {
                Button("Delete", role: .destructive) { if let s = confirmDelete { delete(s) } }
            } message: {
                Text("It is removed from the computer for good.")
            }
            .alert("Couldn’t do that", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(actionError ?? "")
            }
    }
}

/// The line above a saved chat list: when it was saved, and that it isn't live.
enum SavedListNote {
    static func text(savedAt ms: Int64, computer: String, now: Date = .now, calendar: Calendar = .current) -> String {
        "Saved list from \(when(ms, now: now, calendar: calendar)). It updates when \(computer) answers."
    }

    static func when(_ ms: Int64, now: Date = .now, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        return calendar.isDate(date, inSameDayAs: now)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(date: .abbreviated, time: .shortened)
    }

    /// The time today, else only the day: the pill has no room for both.
    static func brief(_ ms: Int64, now: Date = .now, calendar: Calendar = .current) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        return calendar.isDate(date, inSameDayAs: now)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.month(.abbreviated).day())
    }
}
