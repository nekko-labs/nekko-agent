import NekkoKit
import NekkoProtocol
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// One chat on the computer: the transcript as it streams, tool steps, the
/// computer's approvals and questions, and the composer.
struct ChatView: View {
    let sessionId: String
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.displayScale) private var displayScale
    @State private var listening = false
    @State private var nekkoTurn = false
    @State private var glowBox = GlowBox()
    @State private var chat: ChatModel?
    @State private var showModels = false
    /// A new Voice chat opens its settings once, by itself; closing them saves, so it does not open again.
    @State private var voiceSheetShown = false
    /// A Video chat's Configurations panel, and whether a photo is waiting in the message box (the task row follows it).
    @State private var showMedia = false
    @State private var photoInBox = false
    @State private var mediaSheetShown = false
    @State private var showChanges = false
    @State private var showAudit = false
    @State private var changedFiles = 0
    /// The chat's folder is in a git repository (`workspace:gitStatus`).
    @State private var renaming = false
    @State private var renameText = ""
    @State private var actionError: String?
    /// A switch of this chat to YOLO, waiting on the warning.
    @State private var yoloAsk: YoloAsk?
    /// The waiting call whose "Always allow this tool" a notification or the Live
    /// Activity asked for (`AppModel.alwaysAllowIn`): its card runs it once.
    @State private var alwaysNow: String?
    @State private var showGit = false
    @State private var showGitScreen = false
    @State private var showTerminals = false
    @State private var showFiles = false
    /// The chat's folder, under its title; tapping it opens Files (a phone can't move a chat to another folder).
    private func folderName(_ chat: ChatModel) -> String? {
        chat.session?.workspaceId.map { id in store.workspaces.first { $0.id == id }?.name ?? String(localized: "Saved folder") }
    }
    /// The photos open full screen.
    @State private var viewing: PhotoSet?
    /// Whether the end of the transcript is on screen: only then does it follow new output.
    @State private var atBottom = true
    /// Load earlier messages is on screen, and how often a load has left it there.
    @State private var earlierInView = false
    @State private var earlierAgain = 0
    /// The `blocksLayout` the transcript last followed: a new one means rows were added or replaced.
    @State private var followedLayout = -1
    /// The pending scroll to the end once new rows are laid out (see `settleAtEnd`).
    @State private var settling: Task<Void, Never>?
    @State private var pull = PagePull()
    /// The transcript's rows between renders (a streamed token patches only the last one).
    @State private var rowCache = TranscriptRowCache()
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(Prefs.self) private var prefs
    /// Expert mode's hardware and loaded models, read while the chat is on screen.
    @State private var monitor: HardwareMonitorModel?
    /// The pill opened into the agent's details.
    @State private var showPanel = false
    /// The pill scrolled away.
    @State private var pillHidden = false
    /// Simple: the turns whose folded steps were opened here (not saved).
    @State private var openSteps: Set<String> = []
    /// Tabletop (FD-6): the hinge in window points, from the pane host; nil elsewhere.
    @Environment(\.paneHinge) private var paneHinge
    /// In the pane host: messages can be dragged to the other pane.
    @Environment(\.inPanes) private var inPanes
    /// This chat's frame in the window, to place the hinge.
    @State private var windowFrame: CGRect = .zero
    /// Something is being dragged over the chat.
    @State private var dropping = false
    /// The GitHub star ask under the reply that reached 10 (then 50) prompts, until the next send or a choice.
    @State private var starAsk = false
    @State private var suggestions = ResponseSuggestionState()

    var body: some View {
        Group {
            if let chat {
                content(chat)
            } else {
                TranscriptSkeleton().padding(.horizontal, 16).padding(.top, 20).frame(maxHeight: .infinity, alignment: .top)
            }
        }
        // Paper that glows at both ends, brighter where the turn is (design v3); the rest of the app keeps its wash.
        .background { ChatGlow(agentTurn: chat?.running == true || nekkoTurn, listening: listening, box: glowBox) }
        .onPreferenceChange(ListeningKey.self) { listening = $0 }
        .onPreferenceChange(NekkoTurnKey.self) { nekkoTurn = $0 }
        .navigationBarTitleDisplayMode(.inline)
        .task(id: sessionId) {
            // Coming back to the same chat (a pushed screen popped) keeps the
            // model and what has streamed so far; start() re-subscribes and re-reads.
            // A chat on another computer makes that computer active first, over the
            // link the phone already holds to it, so the model talks to the right one.
            store.focus(chat: sessionId)
            if chat?.sessionId != sessionId {
                chat?.stop()
                starAsk = false
                suggestions = ResponseSuggestionState()
                chat = ChatModel(sessionId: sessionId, store: store)
            }
            chat?.start()
            app.notifier.clear(sessionId: sessionId)
            if let chat, let computer = store.activeId, chat.isOnActiveComputer,
               let first = app.firstMessages.removeValue(forKey: .init(computerId: computer, sessionId: sessionId)) {
                await chat.reload()
                do {
                    try await chat.send(first.text, skill: first.skill, images: first.images)
                    Haptics.tap()
                    if chat.isMediaChat && store.drafts.draft(sessionId).text == first.text { store.drafts.clear(sessionId) }
                } catch {
                    chat.handBack(first)
                    // It is back in the message box, so not at the top too.
                    endStart()
                    actionError = error.localizedDescription
                }
            }
        }
        .onDisappear { chat?.stop(); endStart() }
        .onChange(of: store.conn) { _, s in
            chat?.connectionChanged(s)
            // The chat says itself that the computer is out of reach.
            if s != .online { endStart() }
        }
    }

    /// This chat was just started in New chat and its first message is still on its way.
    private var start: ChatStart? { app.chatStart.flatMap { $0.sessionId == sessionId ? $0 : nil } }
    private func endStart() { if start != nil { app.chatStart = nil } }

    /// The room the transcript leaves at its top for the pill in its standard place.
    /// Above the first message: the pill's room, or enough to clear the header's fade.
    private var topRoom: CGFloat { max(HeaderBlurFade.topRoom, AgentPillLayer.room(prefs.pillPlacement, gauges: gauges)) }

    private func isCodingChat(_ chat: ChatModel) -> Bool {
        let opening = store.chats(on: nil).first { $0.id == sessionId }?.firstUserText
        let local = chat.session.flatMap { session in
            session.omittedMessages == 0 ? session.messages.first { $0.role == "user" }?.content : nil
        }
        return WorkingSteps.isCodingRequest(opening ?? local)
    }

    /// The readings the floating pill shows, while the hardware shows; no pill otherwise.
    private var gauges: HardwareMonitorModel? {
        prefs.shows("hardware", localModelLoaded: monitor?.localModelLoaded ?? false) ? monitor : nil
    }

    /// Up to this many blocks the transcript is a plain stack, not a lazy one.
    private static let eagerBlocks = 80

    /// The transcript's column. A short chat draws every row, because on iOS 27.2 a
    /// `LazyVStack` leaves some rows (a prompt bubble and its strategy line) out of the
    /// accessibility tree while they are drawn, so VoiceOver and XCTest can't reach them
    /// (#2547, #2993). A long chat keeps the lazy stack: drawing hundreds of rows costs more.
    @ViewBuilder private func transcriptStack<C: View>(blocks: Int, @ViewBuilder content: () -> C) -> some View {
        if blocks <= Self.eagerBlocks {
            VStack(alignment: .leading, spacing: 12, content: content).drawnFrameAnchor()
        } else {
            LazyVStack(alignment: .leading, spacing: 12, content: content)
        }
    }

    @ViewBuilder private func content(_ chat: ChatModel) -> some View {
        let flex = self.flex
        let suggestion = suggestions.visible(in: chat)
        ScrollViewReader { proxy in
         // Tabletop (FD-6): the transcript above the hinge, the composer and cards below it.
         // One structure either way, so the transcript keeps its place when the phone folds.
         VStack(spacing: 0) {
          // At least as tall as the space above the bottom bar, and from the top: a short chat
          // starts under the title and grows down to the reading line, then the text moves up under it.
          GeometryReader { geo in
            // Round inward in window coordinates: a fractional viewport origin
            // must not let Text's pixel rounding consume the 16pt gutters.
            let bounds = geo.frame(in: .global)
            let gutter = PromptBubbleWidth.transcriptGutter
            let left = ceil((bounds.minX + gutter) * displayScale) / displayScale
            let right = floor((bounds.maxX - gutter) * displayScale) / displayScale
            // Folded in half, the transcript is only the part above the hinge.
            let tail = ReadingLine.tail(floor: bounds.maxY, chat: flex.map { CGRect(x: windowFrame.minX, y: windowFrame.minY, width: windowFrame.width, height: CGFloat($0.top)) } ?? windowFrame)
            ScrollView {
                transcriptStack(blocks: chat.blocks.count) {
                    // Simple folds each turn's reasoning and tool steps to one line, unless chosen in Settings.
                    let rows = rowCache.rows(chat)
                    let footers = chat.turnDetails
                    let strategies = chat.turnStrategies
                    // Working steps: Smart shows coding steps and folds other conversations.
                    let reasoning = prefs.shows("thinking")
                    let foldsSteps = prefs.workingSteps.folded(coding: isCodingChat(chat))
                    let planMoment = PlanLine.moment(chat)
                    // The plan's line says Done for the last reply, so that reply's own line leaves it out.
                    let planEnding = planMoment == .done && PlanLine.shows(chat, store, prefs) ? AgentPlan.ending(chat.blocks, chat.turnDetails)?.id : nil
                    let items = foldsSteps
                        ? TranscriptRow.folded(rows, open: openSteps, live: chat.turn, footers: footers, strategies: strategies,
                                               voices: rowCache.voices, reasoning: reasoning, unconfirmed: chat.sync != .synced, wasRunning: chat.wasRunning)
                        : TranscriptRow.detailed(rows, footers: footers, strategies: strategies, reasoning: reasoning)
                    if let n = chat.session?.omittedMessages, n > 0 {
                        if chat.paged && chat.savedAt == nil && store.conn == .online {
                            earlierButton(chat, anchor: TranscriptRow.firstKept(items) ?? chat.blocks.first?.id, proxy: proxy)
                        } else {
                            Text("\(n) earlier messages are on \(store.active?.name ?? "your computer").")
                                .font(.footnote).foregroundStyle(palette.inkFaint).frame(maxWidth: .infinity)
                        }
                    }
                    // A chat with nothing to show yet types in its shape; one showing its saved messages keeps the small spinner.
                    if !chat.ready { if chat.blocks.isEmpty { TranscriptSkeleton().padding(.top, 20) } else { ProgressView().frame(maxWidth: .infinity).padding(.top, 40) } }
                    ForEach(items) { item in
                        switch item {
                        case .strategy(_, let strategy):
                            TurnStrategyView(strategy: strategy)
                        case .details(let details, let showsStatus):
                            TurnDetailsView(details: details, showsStatus: showsStatus && details.id != planEnding)
                        case .summary(let turn, let status):
                            StepsSummaryRow(status: status, open: openSteps.contains(turn)) {
                                if openSteps.contains(turn) { openSteps.remove(turn) } else { openSteps.insert(turn) }
                            }
                            .id("steps-\(turn)")
                        case .milestones(_, let items):
                            MilestoneList(items: items)
                        case .row(let row, let reasoning):
                        switch row {
                        case .block(let b):
                            let followUp = suggestion.flatMap { $0.blockID == b.id ? $0 : nil }
                            VStack(alignment: .leading, spacing: 8) {
                                BlockView(block: b, chat: chat, voice: rowCache.voices[b.id], sources: rowCache.sources[b.id] ?? [], photos: chat.photos(b.id), reasoning: reasoning,
                                          openPhoto: { i in viewing = PhotoSet(photos: chat.photos(b.id), index: i, messageId: b.id) },
                                          editPicture: chat.canEdit(b.id) ? { i in editPicture(chat, b.id, i) } : nil)
                                .id(b.id)
                                // Drag a message to the other pane's composer (FD-4); it lands as text, never sent.
                                .modifier(PaneDraggable(text: inPanes ? b.copyText : nil))
                                .contextMenu { blockMenu(chat, b) }
                                if let followUp {
                                    ResponseSuggestionRow(suggestion: followUp, use: { suggestions.selection = followUp },
                                                          dismiss: { suggestions.hide(followUp) })
                                        .transition(.opacity)
                                }
                            }
                            .animation(.easeOut(duration: 0.16), value: followUp?.replyID)
                        case .agents(let blocks):
                            // Consecutive delegations read as one group, as on the desktop.
                            SubagentGroup(blocks: blocks, chat: chat)
                                .id(row.id)
                                .contextMenu { if let first = blocks.first { blockMenu(chat, first) } }
                        case .purpose(let purpose, let blocks, let calls):
                            // Adjacent calls with one purpose: one row that says the goal, opening to the calls.
                            PurposeGroupRow(purpose: purpose, blocks: blocks, calls: calls) { b in
                                BlockView(block: b, chat: chat)
                                    .id(b.id)
                                    .contextMenu { blockMenu(chat, b) }
                            }
                            .id(row.id)
                        }
                        }
                    }
                    ForEach(chat.responseMessages) { message in
                        ResponseMessageRow(message: message,
                            retry: { chat.retryResponse(message.id) }, cancel: { chat.cancelResponse(message.id) })
                            .id("response-\(message.id)")
                    }
                    // Prompts written here that the computer doesn't have yet.
                    ForEach(chat.waiting) { item in
                        WaitingRow(item: item, sending: store.outbox.sendingId == item.id, online: store.conn == .online,
                                   // One whose settings still wait for Face ID goes back to New chat with them.
                                   edit: { if store.outbox.takeBack(item.id) == DraftStore.newChat { app.newChatRequested = true } },
                                   delete: { _ = store.outbox.remove(item.id) },
                                   sendNow: { sendNow() })
                            .id("waiting-\(item.id)")
                    }
                    // Before the first foldable step, or when steps are shown in full, use the standalone status.
                    // A plan that names the step being worked says it already.
                    let stepsLineRunning = items.contains { if case .summary(_, let status) = $0 { status.active } else { false } }
                    if chat.sync != .synced {
                        // Steps shown in full have no line of their own to say it.
                        if chat.wasRunning && !foldsSteps {
                            Text("Was working").font(.footnote).foregroundStyle(palette.inkSoft).frame(minHeight: 44).id("working")
                        }
                    } else if chat.turn.running && chat.turn.approval == nil && chat.turn.question == nil && !stepsLineRunning
                                && !(planMoment == .working && prefs.planDisplay != .hidden && AgentPlan.named(PlanLine.plan(chat, store), planMoment) != nil) {
                        // A compaction holds the whole turn until it ends, however long it takes (as on the desktop).
                        let working = chat.turn.compacting ? String(localized: "Compacting context") : String(localized: "Working…")
                        Text(working).font(.footnote).modifier(ActivityInk(active: true))
                        // A status line a full row tall: the audit measures it as a target.
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(working)
                        .accessibilityAddTraits(.isStaticText)
                        .id("working")
                    }
                    if let reason = chat.turn.compactionError {
                        Label(String(localized: "Compaction failed: \(reason)"), systemImage: "exclamationmark.triangle")
                            .font(.footnote).foregroundStyle(palette.inkSoft)
                            .accessibilityIdentifier("compaction-failed")
                    }
                    // The stopped-reply notice says a saved failure itself, so the live error doesn't say it twice.
                    if let e = chat.error, !chat.stoppedReplySays(e) {
                        Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
                    }
                    StoppedReplyRow(chat: chat)
                    // The agent's plan is the last thing in the chat, after the activity row and the reply.
                    PlanLine(chat: chat, moment: planMoment, didChange: { if atBottom { settleAtEnd(proxy) } })
                        .id(chat.session?.id)
                    // Under the reply, never over a question, an approval, a failure or a saved copy.
                    if starAsk && !chat.running && chat.turn.approval == nil && chat.turn.question == nil && chat.error == nil && chat.savedAt == nil {
                        GitHubStarAsk(stop: { prefs.stopStarAsk() }, close: { withAnimation(.easeOut(duration: 0.16)) { starAsk = false } })
                            .id("starAsk")
                            .transition(.opacity)
                    }
                    // The end is under the empty space, so scrolling to it rests the newest line on the reading line.
                    Color.clear.frame(height: 1).padding(.bottom, tail).id("bottom")
                        .onAppear { if #unavailable(iOS 18.0) { atBottom = true } }
                        .onDisappear { if #unavailable(iOS 18.0) { atBottom = false } }
                }
                // A vertical ScrollView must propose the viewport's exact column
                // width. Text's pixel-rounded ideal width can otherwise grow it
                // by a fraction of a point at accessibility sizes.
                .frame(width: max(0, right - left), alignment: .leading)
                .padding(.leading, left - bounds.minX)
                .padding(.trailing, bounds.maxX - right)
                .padding(.top, ReadingLine.top)
                .frame(minHeight: max(0, geo.size.height - topRoom), alignment: .top)
            }
            .accessibilityIdentifier("chat.transcript")
            #if DEBUG
            .modifier(TurnDetailsMeasureFrame(name: "transcript"))
            #endif
            .modifier(ChatStartStage(start: start, arrived: chat.blocks.contains(where: \.isPrompt) || !chat.waiting.isEmpty,
                                     insets: EdgeInsets(top: topRoom + ReadingLine.top, leading: left - bounds.minX, bottom: 0, trailing: bounds.maxX - right),
                                     done: endStart) { start in
                BlockView(block: .user(id: "chat-start", text: start.text, at: nil, images: start.images.count), chat: chat, photos: start.images)
            } status: {
                Text("Working…").font(.footnote).modifier(ActivityInk(active: true)).frame(minHeight: 44)
            })
            .refreshesFromEnd(pull) {
                await chat.reload()
                guard !Task.isCancelled else { return false }
                // Keep the end in view after the new transcript lays out, unless the reader has left it since.
                if atBottom { scrollAfterLayout(proxy) }
                // A failed read keeps the chat and says why in it, or shows the saved copy.
                return chat.loadError == nil && chat.savedAt == nil
            }
            .scrollDismissesKeyboard(.interactively)
            .simultaneousGesture(TapGesture().onEnded { hideKeyboard() })
            .defaultScrollAnchor(.bottom)
             .modifier(TranscriptFollow(atBottom: $atBottom,
                 readerScrolled: { settling?.cancel() }))
            .contentMargins(.top, topRoom, for: .scrollContent)
            .hidesPillOnScroll($pillHidden)
          }
            // The message box is the only glass: the transcript runs on behind it and fades softly
            // into the bar's top edge, as it does under the header, with no clip line.
            .modifier(BottomBarFade())
            .modifier(HeaderBlurFade())
            .nekkoPage()
            // Follow streamed output only while the reader is at the end, and
            // without animating every token (overlapping animations shudder).
            // Rows added or replaced (the transcript arriving, a re-read, a new step)
            // also scroll again once laid out: the lazy stack leaves the screen blank
            // when it jumps to rows it has not built yet, until the reader scrolls.
            .onChange(of: chat.blocksRevision) { _, _ in
                let layoutChanged = chat.blocksLayout != followedLayout
                followedLayout = chat.blocksLayout
                guard atBottom else { return }
                // iOS 18+ follows laid-out height, not every token. New lazy rows still settle.
                if #unavailable(iOS 18.0) {
                    proxy.scrollTo("bottom", anchor: .bottom)
                    if layoutChanged { settleAtEnd(proxy) }
                }
            }
            .onChange(of: suggestion?.replyID) { _, reply in
                // iOS 18+ follows changes in laid-out height through TranscriptFollow.
                if #unavailable(iOS 18.0) { if reply != nil && atBottom { settleAtEnd(proxy) } }
            }
            // A chat that opens with its transcript already there (the saved copy) settles too.
            .onAppear {
                guard atBottom, followedLayout != chat.blocksLayout, !chat.blocks.isEmpty else { return }
                followedLayout = chat.blocksLayout
                settleAtEnd(proxy)
            }
            .onDisappear { settling?.cancel() }
            // An approval or question card grows the bottom bar: keep the latest step above it.
            // After the card has been laid out: scrolling in the same update used the old inset.
            .onChange(of: chat.turn.approval?.call.id) { _, _ in scrollAfterLayout(proxy) }
            .onChange(of: chat.turn.question != nil) { _, _ in scrollAfterLayout(proxy) }
            // A prompt sent from here got its reply: it counts, and the 10th and 50th carry the star ask.
            .onChange(of: chat.promptReplies) { old, new in
                guard new > old, prefs.starAskAfterReply() else { return }
                withAnimation(.easeOut(duration: 0.2)) { starAsk = true }
                if atBottom { scrollAfterLayout(proxy) }
            }
            // The next send takes it away; unanswered, it was Not now.
            .onChange(of: chat.promptsSent) { _, _ in starAsk = false }
            .overlay(alignment: .bottom) {
                ScrollToLatestChip(visible: !atBottom && !chat.blocks.isEmpty) { scrollToEnd(proxy) }
            }
            // The minimal monitor while the hardware shows, floating over the
            // transcript; tapped, it opens into the agent's details.
            .agentPill(gauges: gauges, monitor: monitor, chat: chat, hidden: pillHidden, expanded: $showPanel)
            .safeAreaInset(edge: .bottom) {
                if flex == nil { bottomBar(chat).modifier(BoxSettles(from: start?.boxTop)) }
            }
            .nekkoUnderPage(pull)
            .frame(height: flex.map { CGFloat($0.top) })
          if let flex {
              // Nothing sits on the hinge.
              Color.clear.frame(height: CGFloat(flex.gap)).accessibilityHidden(true)
              ScrollView { bottomBar(chat) }
                  .scrollBounceBehavior(.basedOnSize)
                  .accessibilityIdentifier("chat.flexLower")
          }
         }
        }
        // Where this chat sits in the window, for the hinge (measured under the keyboard too).
        .background {
            GeometryReader { g in
                Color.clear.onChange(of: g.frame(in: .global), initial: true) { _, f in windowFrame = f }
            }
            .ignoresSafeArea(.keyboard)
        }
        // Text or a photo dragged from the other pane (or another app) goes into the message; nothing is sent.
        .dropDestination(for: PaneDrop.self) { items, _ in
            PaneDrop.accept(items, into: chat)
        } isTargeted: { dropping = $0 }
        .overlay {
            if dropping {
                RoundedRectangle(cornerRadius: 14).strokeBorder(palette.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
                    .padding(6).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .modifier(MonitorFollow(monitor: $monitor, panelOpen: showPanel))
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 6) {
                    ChatMascot(working: chat.running, page: pull)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(chat.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                        // The computer and the chat's folder: the model is on the message box's mode line now,
                        // and the folder moved up from it (iphone-composer-mode-line-design.html).
                        let folderName = folderName(chat)
                        if prefs.shows("ph-subtitle") || folderName != nil {
                            HStack(spacing: 3) {
                                if prefs.shows("ph-subtitle"), let computer = store.active?.name {
                                    Text(folderName == nil ? computer : "\(computer) ·").foregroundStyle(palette.inkFaint)
                                }
                                if let folderName {
                                    Button { showFiles = true } label: {
                                        HStack(spacing: 3) {
                                            ComposerGlyph(name: "folder", size: 11)
                                            Text(folderName).truncationMode(.middle)
                                        }
                                        .foregroundStyle(palette.inkSoft)
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(chat.savedAt != nil)
                                    .accessibilityLabel("Folder")
                                    .accessibilityValue(folderName)
                                    .accessibilityHint("Opens its files")
                                    .accessibilityIdentifier("chat.folder")
                                }
                            }
                            .font(.caption2).lineLimit(1)
                        }
                    }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    // Simple or Advanced is this phone's own, so it works on a saved copy too.
                    ModeMenuPicker()
                    // A saved copy is read-only: changing the chat needs the computer.
                    Group {
                        if chat.isVideoChat {
                            Button { showMedia = true } label: { Label("Video settings", systemImage: "film") }
                                .accessibilityIdentifier("chat.videoSettings")
                        }
                        if chat.isMediaChat || ModelEffortButton.parts(prefs, chat).model {
                            Button { showModels = true } label: {
                                Label(chat.isVoiceChat ? "Voice settings" : chat.isImageChat ? "Image settings" : "Model",
                                      systemImage: chat.isVoiceChat ? "waveform" : chat.isImageChat ? "photo.badge.plus" : "cpu")
                            }
                            .accessibilityIdentifier(chat.isVoiceChat ? "chat.voiceSettings" : "chat.modelMenu")
                        }
                        // Simple shows this under the message box, in plain words.
                        if !chat.isMediaChat && prefs.expertMode && prefs.shows("asks") {
                            Menu {
                                ForEach(PcSettings.ChatMode.allCases, id: \.self) { m in
                                    Button {
                                        let current = chat.session?.mode.flatMap(PcSettings.ChatMode.init(rawValue:)) ?? store.pcSettings.effectiveMode
                                        yoloAsk = prefs.gateYolo(from: current, to: m) { act { try await chat.setOptions(mode: m) } }
                                    } label: {
                                        Label {
                                            Text(modeName(m))
                                            if chat.session?.mode == m.rawValue { Image(systemName: "checkmark") }
                                        } icon: { ToolPolicyPicker.image(m) }
                                    }
                                }
                            } label: { Label("Tool policy", systemImage: "shield.lefthalf.filled") }
                        }
                        if store.pcSettings.phoneChanges && prefs.shows("changes", changes: changedFiles > 0) {
                            Button { showChanges = true } label: { Label(SimpleMode.filesChanged(changedFiles), systemImage: "plusminus") }
                        }
                        if prefs.shows("ph-git") {
                            Button { showGitScreen = true } label: { Label("Git", systemImage: "arrow.triangle.branch") }
                                .accessibilityIdentifier("chat.git")
                        }
                        Button { showFiles = true } label: { Label("Files", systemImage: "folder") }
                            .accessibilityIdentifier("chat.files")
                        if prefs.shows("ph-git") {
                            Button { showGit = true } label: { Label("Commit or open a PR", systemImage: "arrow.triangle.pull") }
                        }
                        if prefs.shows("terminal") {
                            Button { showTerminals = true } label: { Label("Terminals", systemImage: "terminal") }
                                .accessibilityIdentifier("chat.terminals")
                        }
                        // Who allowed what in this chat: read only, value-free.
                        Button { showAudit = true } label: { Label("Audit trail", systemImage: "checkmark.shield") }
                            .accessibilityIdentifier("chat.audit")
                        Button { renameText = chat.title; renaming = true } label: { Label("Rename", systemImage: "pencil") }
                        Button { act { try await store.archiveChat(sessionId) } } label: { Label("Archive", systemImage: "archivebox") }
                    }
                    .disabled(chat.savedAt != nil)
                    Button { UIPasteboard.general.string = sessionId } label: { Label("Copy chat ID", systemImage: "doc.on.doc") }
                        .accessibilityIdentifier("chat.copyID")
                    Button { pull.refresh() } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                } label: { Label("More", systemImage: "ellipsis.circle") }
                .accessibilityIdentifier("chat.more")
            }
        }
        .sheet(isPresented: $showModels) {
            if chat.isVoiceChat { VoiceChatSettingsSheet(chat: chat) }
            else if chat.isImageChat { MediaChatSettingsSheet(chat: chat, hasPhoto: photoInBox) }
            else {
                ChatModelPicker(chat: chat)
            }
        }
        .sheet(isPresented: $showMedia) { MediaChatSettingsSheet(chat: chat, hasPhoto: photoInBox) }
        // A chat left with its panel open opens it again; closing it remembers that it is folded.
        .task(id: chat.session?.id) {
            guard (chat.isImageChat || chat.isVideoChat), chat.savedAt == nil, !mediaSheetShown, chat.session?.configurationsOpen == true else { return }
            mediaSheetShown = true
            if chat.isVideoChat { showMedia = true } else { showModels = true }
        }
        .sheet(isPresented: $showChanges) { ChangesView(chat: chat) }
        .sheet(isPresented: $showAudit) {
            AuditTrailView(load: { try await chat.auditTrail() }, incognito: chat.session?.runOptions["incognito"]?.bool == true)
        }
        .task(id: chat.isVoiceChat) {
            guard chat.isVoiceChat, chat.savedAt == nil else { return }
            _ = try? await store.voiceOptions()
            if chat.session?.voiceParams == nil && !voiceSheetShown { voiceSheetShown = true; showModels = true }
        }
        // Read with the chat and after each turn: Changes shows only with something in it.
        .task(id: chat.session?.updatedAt) {
            guard store.pcSettings.phoneChanges, let c = try? await chat.changes() else { return }
            changedFiles = c.files.count + c.omittedFiles
        }
        .sheet(isPresented: $showGit) { PrSheet(chat: chat, initial: []) }
        .sheet(isPresented: $showGitScreen) { GitView(chatId: sessionId) }
        .sheet(isPresented: $showTerminals) { TerminalsView(chatId: sessionId) }
        .sheet(isPresented: $showFiles) { FilesView(root: .chat(sessionId), title: chat.title) }
        .fullScreenCover(item: $viewing) { set in
            ImageViewer(photos: set.photos, index: set.index, load: set.messageId.map { id -> (Int) async throws -> String? in { i in try await chat.fullPhoto(id, i) } })
        }
        .alert("Rename chat", isPresented: $renaming) {
            TextField("Title", text: $renameText)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { act { try await store.renameChat(sessionId, to: renameText); await chat.reload() } }
        }
        .alert("Couldn’t do that", isPresented: Binding(get: { actionError != nil }, set: { if !$0 { actionError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(actionError ?? "") }
        .yoloWarning($yoloAsk)
        // "Always allow this tool" from a notification or the Live Activity: taken once the
        // app is unlocked and this chat's card shows that very call.
        .onChange(of: app.alwaysAllowIn, initial: true) { _, _ in takeAlwaysAllow(chat) }
        .onChange(of: app.lock.locked) { _, _ in takeAlwaysAllow(chat) }
        .onChange(of: chat.turn.approval?.call.id) { _, _ in takeAlwaysAllow(chat) }
    }

    private func takeAlwaysAllow(_ chat: ChatModel) {
        guard let a = chat.turn.approval, ChatModel.offersAlwaysAllow(a.call),
              app.takeAlwaysAllow(chat.sessionId, callId: a.call.id) else { return }
        alwaysNow = a.call.id
    }

    /// The approval and question cards, the queue, the PR chip and the composer.
    private func bottomBar(_ chat: ChatModel) -> some View {
        // With no card in the way Nekko stands on the message box, and the quiet lines over it fade for him.
        let clear = chat.responseApproval == nil && chat.responseQuestion == nil && chat.queuedPrompts.isEmpty
        return VStack(spacing: 8) {
            if let a = chat.responseApproval {
                ApprovalCard(approval: a, answer: { ok in try await chat.approve(ok) },
                             alwaysAllow: ChatModel.offersAlwaysAllow(a.call) ? { try await chat.alwaysAllowTool() } : nil,
                             startAlways: alwaysNow == a.call.id, startedAlways: { alwaysNow = nil })
                    .id(a.call.id).nekkoLedge()
            }
            if let q = chat.responseQuestion {
                // A new question starts with nothing picked.
                if let offer = q.clip {
                    ClipPickerCard(request: q, offer: offer) { answers in try await chat.answer(answers) }.id(q.callId).nekkoLedge()
                } else {
                    QuestionCard(request: q, actions: .init(addFolder: { try await chat.addFolder(path: $0) },
                                                            addRepo: { try await chat.addRepository($0) },
                                                            foldersToPick: { try await chat.foldersToPick() },
                                                            addSavedFolder: { try await chat.addSavedFolder($0) },
                                                            addTypedFolder: { try await chat.addTypedFolder($0) })) { answers in try await chat.answer(answers) }.id(q.callId).nekkoLedge()
                }
            }
            if !chat.queuedPrompts.isEmpty { QueueList(chat: chat).nekkoLedge() }
            WatcherLines(watches: chat.watches) { try await chat.cancelWatch($0) }
                .givesWayToNekko(pull, clear)
            if prefs.shows("pr-status", pr: true) { PrChip(chat: chat).frame(maxWidth: .infinity, alignment: .leading).givesWayToNekko(pull, clear) }
            // What the chat last said (the saved copy, OF-5, or this screen before the connection
            // dropped) until the computer answers.
            if chat.sync != .synced {
                ChatSyncLine(phase: chat.sync, readAt: chat.lastReadAt, computer: store.active?.name ?? String(localized: "your computer"))
                    .givesWayToNekko(pull, clear)
            }
            // Always there while the provider reports limits, quiet until they near (#2923).
            if !chat.isMediaChat && chat.savedAt == nil {
                ComputerLimitLine(providerId: chat.providerId, modelId: chat.modelId) { showModels = true }.padding(.horizontal, 4).givesWayToNekko(pull, clear)
            }
            if chat.blocked == nil, let note = chat.offlineNote {
                Text(note).font(.caption).foregroundStyle(palette.inkSoft)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("chat.offlineNote")
                    .givesWayToNekko(pull, clear)
            }
            Composer(chat: chat, suggestions: suggestions, openTerminals: { showTerminals = true }, openVoiceSettings: { showModels = true },
                     openVideoSettings: { showMedia = true }, openModels: { showModels = true }, photoInBox: { photoInBox = $0 })
                .glowBox(glowBox)
                .nekkoLedge()
        }
        .padding(.horizontal, 12).padding(.bottom, 8).padding(.top, 6)
    }

    /// Tabletop: where the hinge cuts this chat, when the pane host passes one and it falls inside.
    private var flex: PaneFlex? {
        guard let h = paneHinge else { return nil }
        return PaneFlex(hingeMinY: Double(h.minY), hingeMaxY: Double(h.maxY),
                        frameMinY: Double(windowFrame.minY), frameHeight: Double(windowFrame.height))
    }

    /// Copy, and fork: a prompt comes back in a new chat to edit and send; a reply keeps the chat up to there.
    @ViewBuilder private func blockMenu(_ chat: ChatModel, _ b: Block) -> some View {
        if let text = b.copyText, !text.isEmpty {
            Button { UIPasteboard.general.string = text } label: { Label("Copy", systemImage: "doc.on.doc") }
        }
        if chat.savedAt == nil, !b.id.hasPrefix("ask-answer:"), chat.forkPoint(b) != nil {
            Button {
                act {
                    let id = try await chat.fork(from: b)
                    app.openChat = id
                }
            } label: {
                Label(b.isPrompt ? "Edit in a new chat" : "Fork from here", systemImage: "arrow.triangle.branch")
            }
            .accessibilityIdentifier("chat.fork")
        }
    }

    /// `anchor`: the first row that is still there once older messages come in, which the reader's place is held by.
    private func earlierButton(_ chat: ChatModel, anchor: String?, proxy: ScrollViewProxy) -> some View {
        func load(_ anchor: String?) {
            guard !chat.loadingEarlier else { return }
            let count = chat.session?.omittedMessages ?? 0
            Task { @MainActor in
                await chat.loadEarlier()
                guard let anchor, (chat.session?.omittedMessages ?? count) < count, !atBottom else { return }
                await Task.yield()
                proxy.scrollTo(anchor, anchor: .top)
                // Still at the top: what came in folded into a line or two, so the button never left the screen.
                try? await Task.sleep(for: .milliseconds(300))
                if earlierInView && !atBottom && !chat.earlierFailed { earlierAgain += 1 }
            }
        }
        return Button { load(anchor) } label: {
            if chat.loadingEarlier { Text("Loading earlier messages…") }
            else if chat.earlierFailed { Text("Try again") }
            else { Text("Load earlier messages") }
        }
        .disabled(chat.loadingEarlier)
        .font(.footnote).frame(maxWidth: .infinity, minHeight: 44)
        .background(GeometryReader { g in
            Color.clear.onChange(of: g.frame(in: .scrollView).minY >= 0, initial: true) { _, visible in
                earlierInView = visible
                if visible && !atBottom && !chat.earlierFailed { load(anchor) }
            }
        })
        .onChange(of: earlierAgain) { load(anchor) }
        .onDisappear { earlierInView = false }
    }

    private func scrollToEnd(_ proxy: ScrollViewProxy) {
        atBottom = true
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) }
    }

    /// Scroll to the end again after the new rows are laid out, then once more when the
    /// lazy stack has measured the rows it estimated: scrolling to an id makes it build
    /// the rows there, which a jump inside the same update did not. Coalesced and never
    /// animated. Not gated on `atBottom` again: the unbuilt end can read as scrolled away.
    /// It is over in under 0.2 s, before a reader's own scroll gets going.
    private func settleAtEnd(_ proxy: ScrollViewProxy) {
        settling?.cancel()
        settling = Task { @MainActor in
            for wait in [30, 150] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled else { return }
                proxy.scrollTo("bottom", anchor: .bottom)
            }
        }
    }

    private func scrollAfterLayout(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 80_000_000)
            scrollToEnd(proxy)
        }
    }

    private func act(_ body: @escaping () async throws -> Void) {
        Task {
            do { try await body() } catch { actionError = error.localizedDescription }
        }
    }

    /// Edit under a made picture: it goes into the message box as a photo to edit
    /// (as large as the computer sends it, scaled as the desktop does), never sent by itself.
    private func editPicture(_ chat: ChatModel, _ messageId: String, _ index: Int) {
        act {
            let picture = try await chat.pictureToEdit(messageId, index)
            guard let photo = ImageAttachments.forEdit(picture) else { throw RelayError(String(localized: "That picture couldn’t be read.")) }
            chat.attach(images: [photo])
            Haptics.tap()
        }
    }

    /// Send now on a waiting prompt: deliver at once, or dial the computer now rather than after the backoff.
    private func sendNow() {
        if store.conn == .online { store.flushOutbox(asking: true) } else { store.reconnect() }
    }
}

/// A prompt in the outbox, shown where it will land in the transcript: it
/// goes when the computer is back. Edit puts it back in the message box.
struct WaitingRow: View {
    let item: OutboxItem
    let sending: Bool
    let online: Bool
    var edit: () -> Void
    var delete: () -> Void
    var sendNow: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            VStack(alignment: .trailing, spacing: 4) {
                // Markdown as the sent bubble draws it; `preview` folds the lines, so a list read as dashes.
                if item.skill == nil, item.text.contains(where: { !$0.isWhitespace }) {
                    MarkdownText(text: item.text).foregroundStyle(palette.ink)
                } else {
                    Text(item.preview).foregroundStyle(palette.ink).textSelection(.enabled)
                }
                if !item.images.isEmpty {
                    Label(item.images.count == 1 ? "1 photo" : "\(item.images.count) photos", systemImage: "photo")
                        .font(.caption2).foregroundStyle(palette.inkSoft)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(palette.line, style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
            .promptBubbleWidth()
            HStack(spacing: 6) {
                if sending {
                    ProgressView().controlSize(.mini)
                    Text("Sending…")
                } else {
                    Image(systemName: "clock").accessibilityHidden(true)
                    Text("Waiting to send")
                }
            }
            .font(.caption2).foregroundStyle(palette.inkSoft)
            if let e = item.lastError, !sending {
                Text(e).font(.caption2).foregroundStyle(palette.inkFaint).multilineTextAlignment(.trailing)
            }
            if !sending {
                HStack(spacing: 2) {
                    action("Edit", palette.accent, edit)
                    action("Delete", palette.danger, delete)
                    action(online ? "Send now" : "Try now", palette.accent, sendNow)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Waiting to send: \(item.preview)")
        .accessibilityIdentifier("chat.waiting")
    }

    /// A text button with a full 44 pt target, in a colour that reads on the transcript.
    private func action(_ title: String, _ color: Color, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(color)
                .padding(.horizontal, 8)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

func modeName(_ m: PcSettings.ChatMode) -> String {
    SimpleMode.asksName(m)
}

/// The transcript's rows: each block on its own, except adjacent calls with one
/// purpose, which are one row that says the goal (spec/chat/tool-calls-grouped-by-purpose.md).
/// A run of delegations is the Delegate purpose, drawn as the subagent group.
enum TranscriptRow: Identifiable {
    case block(Block)
    case agents([Block])
    case purpose(ToolPurpose, [Block], [PurposeCall])

    var id: String {
        switch self {
        case .block(let b): return b.id
        case .agents(let blocks): return "agents-" + (blocks.first?.id ?? "")
        case .purpose(_, let blocks, _): return "purpose-" + (blocks.first?.id ?? "")
        }
    }

    /// Simple's transcript: each turn's tool steps and reasoning folded behind one
    /// summary line at the first of them. Opening the turn reveals the steps and
    /// progress notes (the `working` voice); the live turn's line says the latest note.
    static func folded(_ rows: [TranscriptRow], open: Set<String>, live: LiveTurn = LiveTurn(), footers: [String: TurnDetails] = [:],
                       strategies: [String: TurnStrategy] = [:], voices: [String: Voice] = [:], reasoning: Bool = true,
                       unconfirmed: Bool = false, wasRunning: Bool = false) -> [FoldItem] {
        func note(_ row: TranscriptRow) -> String? {
            guard case .block(.assistant(let id, let text, _, _, _)) = row, voices[id] == .working else { return nil }
            return text
        }
        // Turns start at each prompt; rows before the first one are turn "start".
        var turnOf: [Int] = []
        var turnIds: [String] = ["start"]
        for row in rows {
            if case .block(let b) = row, b.isPrompt, !row.isWake { turnIds.append(b.id) }
            turnOf.append(turnIds.count - 1)
        }
        var steps = Array(repeating: 0, count: turnIds.count)
        var thought = Array(repeating: false, count: turnIds.count)
        var first = Array(repeating: Int?.none, count: turnIds.count)
        var latest = Array(repeating: String?.none, count: turnIds.count)
        var endings = Array(repeating: TurnDetails?.none, count: turnIds.count)
        var unfinished = Array(repeating: false, count: turnIds.count)
        var interrupted = Array(repeating: false, count: turnIds.count)
        var work = Array(repeating: [TurnMilestones.Work](), count: turnIds.count)
        for (i, row) in rows.enumerated() {
            let t = turnOf[i]
            // Only an anchored saved ending can confirm success. Any newer reply or work
            // in the same prompt group makes an earlier ending insufficient evidence.
            if !footers.isEmpty, row.isStep || row.isAssistant {
                endings[t] = row.anchoredDetails(footers).last
            }
            unfinished[t] = unfinished[t] || row.unfinished
            if case .block(.assistant(_, _, _, _, true)) = row { interrupted[t] = true }
            if let w = row.work { work[t].append(w) }
            if row.isStep {
                steps[t] += row.stepCount
                if first[t] == nil { first[t] = i }
            } else if let text = note(row) {
                latest[t] = text
                if first[t] == nil { first[t] = i }
            } else if case .block(.assistant(_, _, let r, _, _)) = row, let r, !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                thought[t] = true
                if first[t] == nil { first[t] = i }
            }
        }
        // A turn's approach line opens with its steps; a turn with none to fold keeps it under the prompt.
        var approach = Array(repeating: FoldItem?.none, count: turnIds.count)
        for (i, row) in rows.enumerated() where first[turnOf[i]] != nil {
            if let section = row.strategyItem(strategies) { approach[turnOf[i]] = section }
        }
        var out: [FoldItem] = []
        for (i, row) in rows.enumerated() {
            let t = turnOf[i]
            let isOpen = open.contains(turnIds[t])
            if first[t] == i {
                let isLatest = t == turnIds.count - 1
                let state: StepFold.State
                if isLatest && unconfirmed && wasRunning { state = .wasWorking }
                else if isLatest && (live.approval != nil || live.question != nil) { state = .waiting }
                else if isLatest && live.compacting { state = .compacting }
                else if isLatest && live.running { state = .working }
                else if steps[t] > 0 && endings[t]?.successful == true && !unfinished[t] && !(isLatest && live.error != nil) { state = .completed }
                else if interrupted[t] || (isLatest && live.error != nil) { state = .stopped }
                else { state = .settled }
                out.append(.summary(turn: turnIds[t], status: StepFold(steps: steps[t], thought: thought[t], state: state,
                                                                      wallMs: endings[t]?.stats.wallMs, note: latest[t])))
                if isOpen, let section = approach[t] { out.append(section) }
                // A larger task says what it got done; the opened steps say it themselves.
                let milestones = isOpen ? [] : TurnMilestones.of(work[t])
                if !milestones.isEmpty { out.append(.milestones(turn: turnIds[t], milestones)) }
            }
            if !(row.isStep || note(row) != nil) || isOpen {
                out.append(.row(row, reasoning: isOpen && reasoning))
                if first[t] == nil, let section = row.strategyItem(strategies) { out.append(section) }
            }
            // Keep the metrics visible, but the folded line owns this turn's status.
            out += row.footerItems(footers, showsStatus: first[t] == nil)
        }
        return out
    }

    /// The first message drawn as itself. A turn's steps line and groups change as earlier steps join them.
    static func firstKept(_ items: [FoldItem]) -> String? {
        for case .row(let row, _) in items {
            if case .block(let b) = row, !row.isStep { return b.id }
        }
        return nil
    }

    /// Its calls as milestones weigh them; nil for a row that is not a tool step.
    var work: TurnMilestones.Work? {
        let calls = blocks.compactMap { b -> (PurposeCall, Bool)? in
            guard case .tool(_, let name, _, let status, _, let input) = b else { return nil }
            return (PurposeCall(name: name, input: input, failed: status == .error), status == .running)
        }
        guard let first = calls.first?.0 else { return nil }
        let purpose: ToolPurpose
        switch self {
        case .purpose(let p, _, _): purpose = p
        case .agents: purpose = .delegate
        case .block: purpose = Purpose.of(name: first.name, input: first.input)
        }
        return .init(id: id, purpose: purpose, calls: calls.map(\.0), running: calls.contains { $0.1 })
    }

    /// How many tool calls a step row holds.
    var stepCount: Int {
        switch self {
        case .block(.tool): return 1
        case .block: return isWake ? 1 : 0
        case .agents(let blocks), .purpose(_, let blocks, _): return blocks.count
        }
    }

    /// A tool step or a group of them, which Simple mode keeps out of sight (`thinking`).
    var isStep: Bool {
        switch self {
        case .block(.tool): return true
        case .block: return isWake
        case .agents, .purpose: return true
        }
    }

    /// A watch's wake-up arrives as a user block, but it is a step of the run, not a new prompt.
    var isWake: Bool {
        if case .block(.user(_, let text, _, 0)) = self { return AgentRows.parseWake(text) != nil }
        return false
    }

    /// Every row, steps open. `reasoning`: the Reasoning piece, what the model thought inside the steps.
    static func detailed(_ rows: [TranscriptRow], footers: [String: TurnDetails], strategies: [String: TurnStrategy] = [:],
                         reasoning: Bool = true) -> [FoldItem] {
        rows.flatMap { row in
            var items: [FoldItem] = [.row(row, reasoning: reasoning)]
            if let section = row.strategyItem(strategies) { items.append(section) }
            return items + row.footerItems(footers)
        }
    }

    private func strategyItem(_ strategies: [String: TurnStrategy]) -> FoldItem? {
        guard case .block(.user(let id, _, _, _)) = self, let strategy = strategies[id] else { return nil }
        return .strategy(promptId: id, strategy)
    }

    private var blocks: [Block] {
        switch self {
        case .block(let b): return [b]
        case .agents(let bs), .purpose(_, let bs, _): return bs
        }
    }

    private var isAssistant: Bool {
        if case .block(.assistant) = self { return true }
        return false
    }

    private var unfinished: Bool {
        blocks.contains {
            switch $0 {
            case .assistant(_, _, _, let streaming, let interrupted): return streaming || interrupted
            case .tool(_, _, _, let status, _, _): return status == .running || status == .waiting
            default: return false
            }
        }
    }

    private func anchoredDetails(_ footers: [String: TurnDetails]) -> [TurnDetails] {
        blocks.compactMap { footers[$0.id] }
    }

    private func footerItems(_ footers: [String: TurnDetails], showsStatus: Bool = true) -> [FoldItem] {
        guard !footers.isEmpty else { return [] }
        return anchoredDetails(footers).map { .details($0, showsStatus: showsStatus) }
    }

    static func of(_ blocks: [Block], footers: [String: TurnDetails] = [:]) -> [TranscriptRow] {
        // A turn footer ends a purpose group. Otherwise two tool-only replies
        // with the same purpose could put both footers under the second reply.
        var out: [TranscriptRow] = []
        var chunk: [Block] = []
        for b in blocks {
            chunk.append(b)
            if footers[b.id] != nil {
                out += grouped(chunk)
                chunk = []
            }
        }
        return out + grouped(chunk)
    }

    private static func grouped(_ blocks: [Block]) -> [TranscriptRow] {
        Purpose.group(blocks, role: Purpose.role(of:)).map { run in
            switch run {
            case .single(let b):
                return .block(b)
            case .group(let purpose, let items, let calls):
                let subagents = items.allSatisfy { b in
                    if case .tool(_, let name, _, _, _, _) = b { return name == AgentRows.subagentTool }
                    return false
                }
                return purpose == .delegate && subagents ? .agents(items) : .purpose(purpose, items, calls)
            }
        }
    }
}

/// `TranscriptRow.of`, kept between renders. While a reply streams, each token
/// changes only the chat's last block (`ChatModel.blocksLayout` stays put), so
/// only the last row is replaced instead of grouping the whole transcript again.
/// A plain class in `@State`: reading it in `body` is memoization, not state.
@MainActor
final class TranscriptRowCache {
    private var chat: ObjectIdentifier?
    private var layout = -1
    private var rows: [TranscriptRow] = []
    private var running = false
    /// How each reply reads in its turn (spec/chat/thinking-and-replies.md), as of the last `rows`.
    private(set) var voices: [String: Voice] = [:]
    /// Each turn's sources by its reply's id (#4677), as of the last `rows`.
    private(set) var sources: [String: [ReplySource]] = [:]

    func rows(_ chat: ChatModel) -> [TranscriptRow] {
        let blocks = chat.blocks
        // A streaming reply has no voice yet, so growing it changes none.
        if ObjectIdentifier(chat) == self.chat, chat.blocksLayout == layout, chat.turn.running == running, let last = blocks.last,
           case .block(let shown)? = rows.last, shown.id == last.id, Self.breaker(shown), Self.breaker(last),
           Self.streaming(shown), Self.streaming(last) {
            rows[rows.count - 1] = .block(last)
            return rows
        }
        self.chat = ObjectIdentifier(chat)
        layout = chat.blocksLayout
        running = chat.turn.running
        rows = TranscriptRow.of(blocks, footers: chat.turnDetails)
        voices = Dictionary(zip(blocks.map(\.id), ReplyTopics.voices(blocks, running: running)).compactMap { id, v in v.map { (id, $0) } }) { a, _ in a }
        sources = ReplySources.byReply(blocks)
        return rows
    }

    private static func streaming(_ b: Block) -> Bool {
        if case .assistant(_, _, _, let streaming, _) = b { return streaming }
        return false
    }

    /// A reply with text ends any purpose group (`Purpose.role`): its own row
    /// whatever the text grows to. A reply still blank (reasoning only) may not be.
    private static func breaker(_ b: Block) -> Bool {
        if case .assistant(_, let text, _, _, _) = b { return text.contains { !$0.isWhitespace } }
        return false
    }
}

struct BlockView: View {
    let block: Block
    /// The chat, for rows that read more than the block (watch chips, subagent children). Nil in previews.
    var chat: ChatModel? = nil
    /// How a reply reads in its turn: a note, something left for the reader, or the reply.
    var voice: Voice? = nil
    /// The pages the turn read, when this is its reply (#4677).
    var sources: [ReplySource] = []
    /// A prompt's photos as the computer sent them (small copies; `""` for one it kept back).
    var photos: [String] = []
    /// Simple mode hides what the model thought (`thinking`).
    var reasoning = true
    var openPhoto: (Int) -> Void = { _ in }
    /// An image chat's made picture: Edit puts picture `i` in the message box. Nil: no Edit (a clip, or no picture).
    var editPicture: ((Int) -> Void)? = nil
    @Environment(\.palette) private var palette
    @Environment(AppModel.self) private var app
    @State private var showReasoning = false
    @State private var showContext = false

    /// The chat's folder on its computer, for relative links and named files in a reply (#5181).
    private func folderPath(_ chat: ChatModel) -> String? {
        chat.session?.workspaceId.flatMap { id in app.store.workspaces.first { $0.id == id }?.path }
    }

    var body: some View {
        switch block {
        case .user(_, let text, let at, let images):
            if images == 0, let wake = AgentRows.parseWake(text) {
                // A watch's wake-up is a step of the run, not something the user typed.
                WatchWakeRow(wake: wake, content: text, at: at)
            } else if images == 0, let context = ConversationContext.parts(text) {
                DisclosureGroup(isExpanded: $showContext) {
                    MarkdownText(text: context.summary).textSelection(.enabled)
                } label: {
                    Label("Conversation summary", systemImage: "text.alignleft")
                        .font(.footnote).foregroundStyle(palette.inkSoft)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("chat.contextSummary")
                if let prompt = context.prompt, !prompt.isEmpty {
                    MarkdownText(text: prompt, bubble: true, selectable: false)
                        .foregroundStyle(palette.userInk)
                        .padding(10)
                        .userBubble(palette)
                        .promptBubbleWidth()
                }
            } else {
                VStack(alignment: .trailing, spacing: 4) {
                    // Markdown, as on the desktop (T101). No text selection here: touch and
                    // hold opens the menu (Copy, Edit in a new chat); a table keeps its own menu.
                    if block.id.hasPrefix("ask-answer:") {
                        Text(text).foregroundStyle(palette.userInk)
                    } else {
                        MarkdownText(text: text, bubble: true, selectable: false).foregroundStyle(palette.userInk)
                    }
                    if photos.contains(where: { !$0.isEmpty }) {
                        PhotoStrip(photos: photos, open: openPhoto)
                            .fittingPromptPhotos()
                    } else if images > 0 {
                        Label(images == 1 ? "1 image" : "\(images) images", systemImage: "photo").font(.caption2).foregroundStyle(palette.userInk.opacity(0.8))
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 10)
                .userBubble(palette)
                .promptBubbleWidth()
                // A text-only prompt is one leaf element that says everything it shows. A merged
                // element can come out of the lazy transcript missing from the accessibility tree
                // while its bubble is on screen (#2547: the first prompt, then the second, in the
                // recordings of run 43282129948), which VoiceOver and XCTest then can't reach.
                // A prompt with photos keeps its buttons as children.
                .accessibilityElement(children: photos.contains(where: { !$0.isEmpty }) ? .combine : .ignore)
                .accessibilityLabel(images > 0 ? "You: \(text), with \(images == 1 ? "1 image" : "\(images) images")" : "You: \(text)")
                .accessibilityAddTraits(.isStaticText)
            }
        case .compaction(let id, let text, let at, let result):
            CompactionSection(summary: text, at: at, result: result).id(id)
        case .assistant(_, let text, let reasoning, let streaming, let interrupted):
            VStack(alignment: .leading, spacing: 6) {
                if self.reasoning, let reasoning, !reasoning.isEmpty {
                    DisclosureGroup(isExpanded: $showReasoning) {
                        MarkdownText(text: reasoning).font(.footnote).foregroundStyle(palette.inkSoft)
                    } label: {
                        Label(streaming && text.isEmpty ? "Thinking…" : "Thought", systemImage: "brain").font(.footnote).foregroundStyle(palette.inkFaint)
                    }
                }
                // A progress note shows in full wherever it shows: the folded turn's line already holds it.
                // The text still being written streams by whole words (#4676).
                let shown = streaming ? StreamingText.wholeWords(text) : text
                if !shown.isEmpty {
                    replyText(shown, streaming: streaming)
                        .modifier(Voiced(voice: voice))
                }
                if !photos.isEmpty {
                    if photos.contains(where: { !$0.isEmpty }) {
                        PhotoStrip(photos: photos, open: openPhoto)
                        if let editPicture { EditPictureButtons(count: photos.count, edit: editPicture) }
                    } else { Label("Image unavailable in this copy", systemImage: "photo") }
                } else if let count = chat?.session?.messages.first(where: { $0.id == block.id })?.imageCount, count > 0 {
                    Label("Reconnect to view generated images", systemImage: "photo")
                }
                if let chat, let reply = chat.voiceReply(block.id) { VoiceReplyCard(chat: chat, messageId: block.id, reply: reply) }
                if !sources.isEmpty { ReplySourcesRow(sources: sources).padding(.top, 4) }
                if interrupted { Label("Interrupted", systemImage: "pause.circle").font(.caption).foregroundStyle(palette.warning) }
            }
        case .tool(_, let name, let label, let status, let output, let input):
            // The agent's work, drawn as the desktop draws it: no fill, no stroke, one line each.
            switch name {
            case AgentRows.watchTool:
                WatchRow(input: input, status: status, output: output, watches: chat?.watches ?? [])
            case AgentRows.subagentTool:
                if let chat { SubagentRow(input: input, status: status, output: output, chat: chat) } else { ToolRow(label: label, status: status, output: output) }
            default:
                VStack(alignment: .leading, spacing: 4) {
                    ToolRow(label: label, status: status, output: output)
                    if let chat, let found = chat.toolPictures(callId: block.id, tool: name) { ToolPicturesRow(chat: chat, found: found) }
                }
            }
        }
    }

    /// What this reply's choices block sends into: only a saved reply in a chat that can be written in.
    private func choices(_ chat: ChatModel, _ text: String, streaming: Bool) -> ReplyChoicesContext? {
        guard text.localizedCaseInsensitiveContains("choices") else { return nil }
        let id = chat.savedMessageId(block.id)
        guard !streaming, let session = chat.session, session.messages.contains(where: { $0.id == id }) else { return ReplyChoicesContext() }
        var context = ReplyChoicesContext(next: session.nextUserMessage(after: id))
        if !chat.readOnly { context.send = { text in _ = try await chat.send(text) } }
        return context
    }

    /// What ends this reply's secure-run card. Nothing runs from an archived chat, so there the block stays code.
    private func secureRunReplies(_ chat: ChatModel, _ text: String, streaming: Bool) -> [String]? {
        guard !streaming, text.localizedCaseInsensitiveContains("secure-run"), !chat.readOnly || chat.savedAt != nil else { return nil }
        return chat.session?.saidAfter(chat.savedMessageId(block.id))
    }

    @ViewBuilder
    private func replyText(_ text: String, streaming: Bool) -> some View {
        if let chat {
            AssistantReply(text: text, streaming: streaming, sessionId: chat.sessionId, voice: voice, folder: folderPath(chat))
                .modifier(StreamingReply(active: streaming, text: text))
                .environment(\.replyChoices, choices(chat, text, streaming: streaming))
                .environment(\.secureRunReplies, secureRunReplies(chat, text, streaming: streaming))
        } else {
            MarkdownText(text: text, topics: true, askTail: voice == .reply || voice == .attention, streaming: streaming)
                .foregroundStyle(voice == .working ? palette.inkSoft : palette.ink)
                .modifier(StreamingReply(active: streaming, text: text))
        }
    }
}

/// Who a reply's text is for (spec/chat/thinking-and-replies.md). A note is
/// quiet with the thought icon; a reply, or anything left for the reader
/// mid-turn, sits on a panel. The icon and the panel's edge live in the
/// transcript's 16pt side padding, so a block that settles its voice keeps its
/// width and does not re-wrap.
private struct Voiced: ViewModifier {
    let voice: Voice?
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        switch voice {
        case .working?:
            content.overlay(alignment: .topLeading) {
                Image(systemName: "brain").font(.system(size: 9)).foregroundStyle(palette.inkFaint)
                    .frame(width: 12).offset(x: -14, y: 6).accessibilityHidden(true)
            }
        case .reply?, .attention?:
            let tone = voice == .reply ? palette.accent : palette.warning
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(tone.opacity(0.08))
                .overlay(alignment: .leading) { tone.frame(width: 2) }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .padding(.horizontal, -10)
        case nil:
            content
        }
    }
}

/// The computer asks before running a tool: show exactly what, and why.
struct ApprovalCard: View {
    let approval: Approval
    var answer: (Bool) async throws -> Void
    /// "Always allow this tool", offered for MCP tools only (decision 0054): saves the
    /// tool for this chat, then allows the call. Never switches the chat to YOLO.
    var alwaysAllow: (() async throws -> Void)? = nil
    /// Run "Always allow this tool" once, as if tapped: asked for from a notification
    /// or the Live Activity. A refusal or failure shows on this card, nothing allowed.
    var startAlways = false
    var startedAlways: () -> Void = {}
    @Environment(\.palette) private var palette
    @State private var busy = false
    @State private var failed: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Approve this tool?", systemImage: "hand.raised").font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Text(approval.severity.rawValue.capitalized).font(.caption2.weight(.bold)).padding(.horizontal, 7).padding(.vertical, 2)
                    .background(color.opacity(0.12), in: Capsule()).foregroundStyle(color)
            }
            Text(Transcript.toolLabel(approval.call)).font(.footnote.monospaced()).foregroundStyle(palette.ink).lineLimit(4)
                .fixedSize(horizontal: false, vertical: true)
            if let detail { ScrollView { Text(detail).font(.caption.monospaced()).foregroundStyle(palette.inkSoft).textSelection(.enabled) }.frame(maxHeight: 120) }
            if !approval.reason.isEmpty { Text(approval.reason).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
            if let failed {
                Label(failed, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
            }
            HStack {
                Button(role: .destructive) { decide(false) } label: { Text("Deny").frame(maxWidth: .infinity).foregroundStyle(palette.ink) }
                    .buttonStyle(.bordered).tint(palette.inkSoft).buttonBorderShape(.roundedRectangle(radius: 8))
                // Drawn rather than .borderedProminent, which the audit reports as clipping its label.
                Button { decide(true) } label: {
                    Group { if busy { ProgressView().tint(palette.onAccent) } else { Text("Allow").font(.body.weight(.semibold)) } }
                        .foregroundStyle(palette.onAccent)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(palette.accent, in: RoundedRectangle(cornerRadius: 8))
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
            }
            .controlSize(.large)
            .disabled(busy)
            if alwaysAllow != nil {
                // Its own full-width row, so a long translation wraps instead of squeezing Deny and Allow.
                Button { decide(true, always: true) } label: {
                    Text("Always allow this tool").font(.subheadline.weight(.semibold)).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(palette.accent)
                        .padding(.vertical, 8).padding(.horizontal, 12)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(RoundedRectangle(cornerRadius: 8).stroke(palette.accent.opacity(0.6)))
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityHint("Allows this call and stops asking for this tool in this chat. Other tools still ask.")
                .accessibilityIdentifier("approval.alwaysAllow")
            }
        }
        .padding(14)
        // A card, because it needs you; tinted by its risk rather than outlined.
        .background { RoundedRectangle(cornerRadius: 12).fill(palette.surface).overlay(RoundedRectangle(cornerRadius: 12).fill(color.opacity(0.09))) }
        // The haptic comes from AppModel, per the user's vibration setting; VoiceOver gets told here.
        .onAppear { AccessibilityNotification.Announcement("Approval needed: \(Transcript.toolLabel(approval.call))").post() }
        .task(id: startAlways) {
            guard startAlways, alwaysAllow != nil, !busy else { return }
            startedAlways()
            decide(true, always: true)
        }
    }

    private func decide(_ ok: Bool, always: Bool = false) {
        busy = true
        failed = nil
        Task {
            do {
                if always, let alwaysAllow { try await alwaysAllow() } else { try await answer(ok) }
            } catch { failed = "Couldn’t send that: \(error.localizedDescription) Try again." }
            busy = false
        }
    }

    private var color: Color {
        switch approval.severity {
        case .high: return palette.danger
        case .medium: return palette.warning
        case .low: return palette.info
        }
    }

    /// The exact input when the label doesn't already show all of it.
    private var detail: String? {
        let input = approval.call.input
        guard !input.isEmpty else { return nil }
        if input.count == 1, let s = input.values.first?.string, Transcript.toolLabel(approval.call).hasSuffix(s) { return nil }
        return JSONValue.object(input).serialized()
    }
}

/// The agent's `ask_user` questions: options, multi-select, or "Something else" with a note.
struct QuestionCard: View {
    /// What the card does for an option's environment action (#2415); each returns the note the agent reads with the answer.
    struct Actions {
        var addFolder: (String) async throws -> String
        var addRepo: (RemoteRepo) async throws -> String
        /// "Choose the folder…": the computer's saved folders the chat lacks, one of them, or a typed path.
        var foldersToPick: () async throws -> [WorkspaceFolder]
        var addSavedFolder: (WorkspaceFolder) async throws -> String
        var addTypedFolder: (String) async throws -> String
    }

    let request: AskRequest
    var actions: Actions?
    var submit: ([AskAnswer]) async throws -> Void
    @Environment(\.palette) private var palette
    @State private var step = 0
    @State private var picked: [String: Set<String>] = [:]
    @State private var notes: [String: String] = [:]
    @State private var busy = false
    @State private var failed: String?
    /// What each question's picked option did, sent with its answer.
    @State private var actionNotes: [String: ChatEnvironment.ActionNote] = [:]
    /// The question whose repository list is open.
    @State private var repoFor: String?
    /// The question whose folder choice is open.
    @State private var folderFor: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Button { step = max(0, step - 1); failed = nil } label: {
                    Image(systemName: "chevron.left").font(.footnote)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("Previous question").disabled(step == 0 || busy)
                Spacer()
                Text("\(step + 1) of \(request.questions.count)").font(.caption).foregroundStyle(palette.inkSoft)
                Spacer()
                Button {
                    guard let q = current else { return }
                    picked[q.id] = nil; notes[q.id] = nil
                    advance()
                } label: {
                    Text("Skip").font(.footnote).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(busy)
            }
            if let q = current {
                VStack(alignment: .leading, spacing: 6) {
                    if !q.header.isEmpty { Text(q.header).font(.caption.weight(.semibold)).foregroundStyle(palette.accent) }
                    Text(q.question).font(.subheadline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                    FlowOptions(options: q.options.map(\.label) + [askOtherLabel], selected: picked[q.id] ?? []) { label in
                        var s = picked[q.id] ?? []
                        if q.multiSelect { if s.contains(label) { s.remove(label) } else { s.insert(label) } } else { s = [label] }
                        picked[q.id] = s
                    }
                    if picked[q.id]?.contains(askOtherLabel) == true {
                        TextField("Your answer", text: Binding(get: { notes[q.id] ?? "" }, set: { notes[q.id] = $0 }),
                                  prompt: Text("Your answer").foregroundStyle(palette.inkFaint), axis: .vertical)
                            .font(.subheadline).foregroundStyle(palette.ink)
                            // With the keyboard up the bottom bar is short, and the field was the view
                            // that gave way: it stayed one line and cut the answer off. It keeps its height now.
                            .lineLimit(1...6).fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, 12).padding(.vertical, 8)
                            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 8))
                    }
                }.disabled(busy)
            }
            if let failed {
                Label(failed, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
            }
            Button(action: advance) {
                Group { if busy { ProgressView().tint(palette.onAccent) } else { Text(step == request.questions.count - 1 ? "Send answers" : "Next").font(.footnote.weight(.semibold)) } }
                    .foregroundStyle(ready ? palette.onAccent : palette.inkFaint)
                    .frame(maxWidth: .infinity, minHeight: 36)
                    .background(ready ? palette.accent : palette.surface2, in: RoundedRectangle(cornerRadius: 8))
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
                .buttonStyle(.plain)
                .disabled(!ready || busy)
        }
        .padding(14)
        // The message box's own surface and edge, so the two read as one panel.
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.line))
        .sheet(isPresented: Binding(get: { repoFor != nil }, set: { if !$0 { repoFor = nil } })) {
            RepositoryPicker { repo in try await repoPicked(repo) }
        }
        .sheet(isPresented: Binding(get: { folderFor != nil }, set: { if !$0 { folderFor = nil } })) {
            if let actions {
                FolderPicker(load: actions.foldersToPick, addSaved: actions.addSavedFolder, addTyped: actions.addTypedFolder) { note in folderPicked(note) }
            }
        }
    }

    private var current: AskQuestion? { request.questions.indices.contains(step) ? request.questions[step] : nil }
    private var ready: Bool {
        guard let q = current else { return false }
        return !(picked[q.id] ?? []).subtracting([askOtherLabel]).isEmpty || !(notes[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    private func advance() {
        guard !busy else { return }
        // The picked option's action runs once, before the answer moves on: a folder the agent found
        // is added, or the repository list or the folder choice opens. A failed one keeps this question open.
        if let actions, let q = current,
           let opt = ChatEnvironment.pendingAction(q, chosen: picked[q.id] ?? [], done: actionNotes), let action = opt.action {
            switch action {
            case .connectRepo:
                failed = nil
                repoFor = q.id
                return
            case .addFolder(let path):
                busy = true
                failed = nil
                Task {
                    do {
                        let note = try await actions.addFolder(path)
                        actionNotes[q.id] = .init(label: opt.label, note: note)
                        busy = false
                        proceed()
                    } catch {
                        failed = "Couldn’t add that folder: \(error.localizedDescription)"
                        busy = false
                    }
                }
                return
            case .pickFolder:
                failed = nil
                folderFor = q.id
                return
            }
        }
        proceed()
    }

    private func proceed() {
        if step < request.questions.count - 1 { step += 1; failed = nil } else { send() }
    }

    /// A repository picked from the list: cloned and added, then the answer moves on.
    private func repoPicked(_ repo: RemoteRepo) async throws {
        guard let actions, let q = request.questions.first(where: { $0.id == repoFor }) else { return }
        let note = try await actions.addRepo(repo)
        let label = ChatEnvironment.pendingAction(q, chosen: picked[q.id] ?? [], done: [:])?.label ?? ""
        actionNotes[q.id] = .init(label: label, note: note)
        repoFor = nil
        proceed()
    }
    /// A folder chosen in the folder choice: added, then the answer moves on.
    private func folderPicked(_ note: String) {
        guard let q = request.questions.first(where: { $0.id == folderFor }) else { return }
        let label = ChatEnvironment.pendingAction(q, chosen: picked[q.id] ?? [], done: [:])?.label ?? ""
        actionNotes[q.id] = .init(label: label, note: note)
        folderFor = nil
        proceed()
    }
    private func send() {
        guard !busy else { return }
        let answers = ChatEnvironment.withActionNotes(request.questions.compactMap { q -> AskAnswer? in
            let labels = q.options.map(\.label).filter { (picked[q.id] ?? []).contains($0) }
            let note = (notes[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return labels.isEmpty && note.isEmpty ? nil : AskAnswer(questionId: q.id, labels: labels, note: note.isEmpty ? nil : note)
        }, actionNotes)
        busy = true
        failed = nil
        Task {
            do { try await submit(answers) } catch { failed = "Couldn’t send that: \(error.localizedDescription) Try again." }
            busy = false
        }
    }
}

struct FlowOptions: View {
    let options: [String]
    let selected: Set<String>
    var tap: (String) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { chips }
            VStack(alignment: .leading, spacing: 0) { chips }
        }
    }

    private var chips: some View {
        ForEach(options, id: \.self) { o in
            let on = selected.contains(o)
            Button { tap(o) } label: {
                // A checkmark as well as the colour, and a 44 pt target around the slim chip.
                HStack(spacing: 5) {
                    if on { Image(systemName: "checkmark").font(.caption.weight(.bold)) }
                    Text(o)
                }
                .font(.footnote).padding(.horizontal, 12).frame(minHeight: 36)
                .background(on ? palette.accent : palette.surface2, in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(on ? palette.onAccent : palette.ink)
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? .isSelected : [])
        }
    }
}

/// Text, the computer's skills (`/`), photos, dictation, Send / Stop, with + and Send inside the box.
struct Composer: View {
    let chat: ChatModel
    let suggestions: ResponseSuggestionState
    /// + → Terminal: the chat's terminals sheet.
    var openTerminals: () -> Void = {}
    /// A Voice chat's chip under the message box: its settings sheet.
    var openVoiceSettings: () -> Void = {}
    /// A Video chat's chip under the message box: its Configurations panel.
    var openVideoSettings: () -> Void = {}
    /// The photo note's way to another model: the chat's model picker.
    var openModels: () -> Void = {}
    /// Told when a photo comes into or leaves the box, so the panel's task row can follow.
    var photoInBox: (Bool) -> Void = { _ in }
    @Environment(AppModel.self) private var app
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @State private var text = ""
    @State private var skill: SkillSummary?
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingPhotos = false
    @State private var pickingFiles = false
    /// Files picked from + → Files: they go to the computer at once and attach to this chat.
    @State private var fileTray = FileTray()
    /// A file already attached to this Voice chat, picked to be used again instead of uploading it twice.
    @State private var pickedAttachment: String?
    /// The repository list is open, and the last repository added (shown briefly).
    @State private var pickingRepo = false
    @State private var repoAdded: String?
    @State private var images: [String] = []
    @State private var loadedPhotos: [PhotosPickerItem] = []
    // Selection changes before its loading task starts; Send must already see it as pending.
    private var loadingPhotos: Bool { !photos.isEmpty && photos != loadedPhotos }
    @State private var error: String?
    /// Listening, its commands and Talk are held by the app, per chat: turning a large iPhone rebuilds this box,
    /// and what is being said carries on (#6077).
    private var voiceKey: String { VoiceSessions.chat(chat.sessionId) }
    private var dictation: Dictation { app.voices.dictation(for: voiceKey) }
    /// "Nekko, ..." commands in what is dictated, and the words for the message box.
    private var voice: VoiceRunner { app.voices.runner(for: voiceKey) }
    /// Transcribed segments can still be applying to the box after the microphone and spinner stop.
    @State private var suggestionVoiceWork = 0
    /// Send was pressed while dictating and waits for the last words.
    @State private var finishingVoice = false
    /// The first tap of the mic opens the first-use sheet instead of listening.
    @State private var intro = VoiceIntroGate()
    /// The mic: when it was last tapped (a second tap within `MicTaps.window` is Talk), and the tip.
    @State private var lastMicTap: Date?
    /// The first-use sheet waits out the double tap, so it knows which of the two was asked for.
    @State private var firstTap: Task<Void, Never>?
    /// The spoken conversation in the message box's place.
    private var talk: Talk { app.voices.talk(for: voiceKey) }
    @Environment(PhoneChats.self) private var phone
    @State private var voiceTip = false
    /// Talk was opened by a double tap once on this iPhone: the tip stops showing.
    @AppStorage("talkLearned") private var talkLearned = false
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var phase
    @Environment(Prefs.self) private var prefs
    /// The message box has the keyboard (its formatting keys show in the panel then).
    @State private var focused = false
    /// The formatting keys' state, shared with the field: the keys sit in the panel, not on the keyboard.
    @State private var editor = MarkdownEditorState()
    /// *Aa*: the formatting keys in place of the mode line while typing, remembered as before.
    @AppStorage("composerToolbar") private var formatting = true
    /// The mode chip's change is on its way to the computer.
    @State private var changingMode = false
    /// Why the computer turned down the prompt now in the box (it came back from the outbox).
    @State private var refusal: String?
    /// The draft as last saved from here: a different one in the store was handed back (Edit, a refusal).
    @State private var lastSaved: Draft?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let blocked = chat.blocked {
                Text(blocked).font(.caption).foregroundStyle(palette.warning)
            }
            if let refusal {
                HStack(alignment: .top, spacing: 6) {
                    Label(refusal, systemImage: "exclamationmark.bubble").font(.caption).foregroundStyle(palette.danger)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Button { self.refusal = nil } label: { Image(systemName: "xmark.circle.fill") }
                        .foregroundStyle(palette.inkSoft).accessibilityLabel("Dismiss")
                }
            }
            if let error { Text(error).font(.caption).foregroundStyle(palette.danger) }
            if let repoAdded {
                Label("Added \(repoAdded) to this chat", systemImage: "checkmark.circle").font(.caption).foregroundStyle(palette.inkSoft)
                    .accessibilityIdentifier("composer.repositoryAdded")
            }
            if let skill {
                HStack(spacing: 6) {
                    Label("/\(skill.name)", systemImage: "wand.and.stars").font(.caption.weight(.semibold))
                    Button { self.skill = nil } label: { Image(systemName: "xmark.circle.fill") }.accessibilityLabel("Remove skill")
                }
                .padding(.horizontal, 10).padding(.vertical, 4).background(palette.accent.opacity(0.15), in: Capsule()).foregroundStyle(palette.accent)
            }
            if !skillMatches.isEmpty || !promptMatches.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(promptMatches) { p in
                            Button {
                                insertSavedPrompt(p, replacingSlash: true)
                            } label: {
                                slashChip("/\(p.name)", p.body, saved: true)
                            }.buttonStyle(.plain)
                        }
                        ForEach(skillMatches) { s in
                            Button {
                                guard availableSkills.contains(s) else { return }
                                skill = s
                                text = SlashMenu.textAfterSkill(text)
                            } label: {
                                slashChip("/\(s.name)", s.description, saved: false)
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }
            // Simple: a long chat suggests starting fresh, with what that saves.
            if !prefs.expertMode, !prefs.longChatDismissed.contains(chat.sessionId),
               let saving = SimpleMode.longChatSaving(longChatContext, used: chat.contextTokens, window: longChatWindow) {
                LongChatNote(tokens: saving, startFresh: startFresh, dismiss: { prefs.dismissLongChat(chat.sessionId) })
            }
            // Voice and dictation say what they heard above the box, with the other notes.
            if let pending = voice.pending { voicePending(pending) }
            if let said = voice.notice {
                Text(said.text).font(.caption2).foregroundStyle(palette.inkSoft).accessibilityIdentifier("composer.voiceNotice")
            }
            if dictation.recording {
                VoiceTurnLine(turn: chat.running ? .nekko : .you,
                              detail: chat.running ? String(localized: "Still listening: what you say waits in the message box") : dictation.status)
            } else if dictation.transcribing { Text(dictation.status).font(.caption2).foregroundStyle(palette.inkFaint) }
            else if let n = dictation.notice { Text(n).font(.caption2).foregroundStyle(palette.inkSoft) }
            // The desktop's box (phone-composer-configurations-design.html): the message on top, then + · the mode
            // chip · mic · Send, and on the shelf under it the configuration, the model and the context.
            if talk.open {
                TalkBar(talk: talk, owner: voiceKey)
            } else {
            if let pair = chat.interpret { TranslatingChip(pair: pair, stop: stopTranslating) }
            VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                if loadingPhotos {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(photos.contains(where: \.isVideo) ? "Adding video…" : "Adding photos…").font(.caption)
                    }
                    .foregroundStyle(palette.inkSoft)
                    .padding(.horizontal, 12).padding(.top, 10)
                }
                if !images.isEmpty {
                    ComposerPhotos(photos: images) { index in
                        images.remove(at: index)
                        photos = []
                    }
                    .padding(.horizontal, 12).padding(.top, 10)
                    if let note = photoNote {
                        PhotoNoteLine(note: note, model: chat.modelName ?? "", use: { useModel($0.id) }, choose: openModels)
                            .padding(.horizontal, 12).padding(.top, 4)
                    }
                }
                if let why = fileTray.error {
                    Text(why).font(.caption).foregroundStyle(palette.danger).padding(.horizontal, 12).padding(.top, 10)
                }
                if let name = pickedAttachment, chat.isVoiceChat {
                    HStack(spacing: 8) {
                        Label(name, systemImage: VoiceAttachments.isScript(name) ? "doc.text" : "waveform").font(.footnote.weight(.medium)).lineLimit(1).truncationMode(.middle)
                            .foregroundStyle(palette.ink)
                        Spacer(minLength: 4)
                        Button { pickedAttachment = nil } label: {
                            Image(systemName: "xmark.circle.fill").foregroundStyle(palette.inkFaint).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityLabel("Use the newest file instead")
                    }
                    .padding(.horizontal, 12).padding(.top, 4)
                    .accessibilityIdentifier("composer.pickedAttachment")
                }
                if !fileTray.files.isEmpty {
                    ComposerFiles(tray: fileTray, retry: { fileTray.retry($0); uploadFiles() })
                        .padding(.horizontal, 12).padding(.top, 10)
                }
                field
                    .padding(.horizontal, 14).padding(.top, 11).padding(.bottom, 2)
                HStack(spacing: 2) {
                    addMenu
                    if chat.savedAt == nil {
                        ComposerModeChip(kind: NewChatKind(chatType: chat.session?.chatType), scope: "chat", choose: changeMode)
                            .disabled(chat.running || chat.sending || changingMode || store.conn != .online)
                    }
                    Spacer(minLength: 0)
                    micButton
                    sendButton
                }
                .padding(.horizontal, 3).padding(.bottom, 2)
            }
            .frame(maxWidth: .infinity)
            .composerPanel(.solid)
            .listeningGlow(dictation.recording)
            .overlay(alignment: .topTrailing) {
                if voiceTip { VoiceTip { voiceTip = false }.offset(y: -44).transition(.opacity.animation(.easeOut(duration: 0.2))) }
            }
            .zIndex(1)
            modeLine.padding(.horizontal, 6).composerDrawer()
            }
            }
        }
        .modifier(SwipeHidesKeyboard(editor: editor, focused: $focused))
        .preference(key: ListeningKey.self, value: dictation.recording || talk.turn != nil)
        .preference(key: NekkoTurnKey.self, value: talk.turn == .nekko)
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 4,
                      matching: takesFiles ? .any(of: [.images, .videos]) : .images)
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: chat.isVoiceChat ? [.audio, .movie, .plainText, .text, UTType(filenameExtension: "md") ?? .plainText, UTType(filenameExtension: "markdown") ?? .plainText] : [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            guard store.conn == .online else { fileTray.error = String(localized: "Files go only while your computer is connected."); return }
            fileTray.add(urls)
            uploadFiles()
        }
        .sheet(isPresented: $pickingRepo) {
            RepositoryPicker { repo in
                _ = try await chat.addRepository(repo)
                pickingRepo = false
                repoAdded = repo.fullName
                Task {
                    try? await Task.sleep(nanoseconds: 5_000_000_000)
                    if repoAdded == repo.fullName { repoAdded = nil }
                }
            }
        }
        // Send waits for the photos (it used to send without them, and they came back later).
        .task(id: photos) {
            let selection = photos
            guard !selection.isEmpty else { loadedPhotos = []; return }
            // Videos go as files. Leaving the selection runs this again for the photos alone.
            let videos = photos.filter(\.isVideo)
            if !videos.isEmpty {
                if store.conn == .online {
                    await fileTray.add(videos: videos)
                    guard !Task.isCancelled else { return }
                    uploadFiles()
                } else { fileTray.error = String(localized: "Files go only while your computer is connected.") }
                photos.removeAll(where: \.isVideo)
                return
            }
            let loaded = await ImageAttachments.load(selection, toEdit: chat.isImageChat)
            guard !Task.isCancelled, photos == selection else { return }
            images = loaded
            loadedPhotos = selection
        }
        .onChange(of: dictation.error) { _, e in if let e { error = e } }
        // What is typed is kept on the phone (drafts survive leaving the chat and iOS ending the app).
        .onAppear(perform: restoreDraft)
        .onChange(of: canUseSuggestion, initial: true) { _, canUse in suggestions.canUse = canUse }
        .onChange(of: suggestions.selection) { _, selected in
            guard let selected else { return }
            suggestions.selection = nil
            // The row can be a render behind: recheck both the live composer and the reply before writing.
            guard canUseSuggestion, suggestions.visible(in: chat) == selected else { return }
            text = selected.text
            saveDraft()
            suggestions.hide(selected)
        }
        .onDisappear { suggestions.canUse = false; suggestions.selection = nil }
        .onChange(of: text) { _, _ in saveDraft() }
        .onChange(of: skill) { _, _ in saveDraft() }
        .onChange(of: images) { _, now in saveDraft(); photoInBox(!now.isEmpty) }
        .onChange(of: refusal) { _, _ in saveDraft() }
        // Edit on a waiting prompt, or a refusal: the prompt comes back into the box.
        .onChange(of: store.drafts.drafts[chat.sessionId]) { _, d in adopt(d) }
        .onAppear(perform: bindVoice)
        // The Live Activity's mic on iOS 17 opens this chat listening (tap mode only: a hold needs
        // a finger), once the app is unlocked and the chat list has this chat.
        .onChange(of: app.listenIn, initial: true) { _, _ in takeListen() }
        .onChange(of: app.lock.locked) { _, _ in takeListen() }
        .onChange(of: store.summariesLoaded) { _, _ in takeListen() }
        .sheet(isPresented: $intro.showing, onDismiss: {
            // Turn on is the one way out that listens: in hold mode there is no hold to start from.
            intro.closed(prefs) { mode in
                if mode == .talk { startTalk() }
                else if !prefs.dictationHold { Task { await dictation.startComposerListening(store: store) } }
            }
        }) { VoiceFirstUseSheet(allowComputer: true, onStart: intro.turnOn) }
        // New chat made this chat to talk in.
        .onChange(of: app.talkIn, initial: true) { _, _ in if app.takeTalk(chat.sessionId) { openTalk() } }
        .onChange(of: chat.interpret, initial: true) { _, pair in dictation.pair = pair }
        .onChange(of: dictation.recording) { _, on in
            if on { return voice.started() }
            let afterHold = dictation.released
            Task { await voice.stopped(afterHold: afterHold, after: dictation.drain) }
        }
        // Listening never outlives the screen: lock, app switch, or leaving the chat stops it, and it never restarts by itself.
        .onChange(of: phase) { _, p in if Dictation.leavesScreen(p, starting: dictation.starting) { dictation.abort() } }
        .onDisappear(perform: unbindVoice)
        .task(id: voice.notice) {
            guard let said = voice.notice else { return }
            try? await Task.sleep(for: .seconds(4))
            voice.clearNotice(said.id)
        }
        // "Ask about this" in Changes: the quote goes after what's typed, never sent.
        .onChange(of: chat.insert) { _, q in
            guard q != nil, let quote = chat.takeInsert() else { return }
            text += (text.isEmpty || text.hasSuffix("\n") ? "" : "\n\n") + quote
        }
        // A photo dropped on the chat (from the other pane): into the message, at most four, never sent.
        .onChange(of: chat.insertImages) { _, dropped in
            guard !dropped.isEmpty else { return }
            // In an image chat they are photos to edit: sized as the desktop sizes them.
            let taken = chat.isImageChat ? chat.takeImages().compactMap(ImageAttachments.forEdit) : chat.takeImages()
            let room = max(0, 4 - images.count)
            images += taken.prefix(room)
            if taken.count > room { error = "A message takes four photos at most." }
        }
        // A prompt that never reached the computer comes back, with its skill and photos.
        .onChange(of: chat.unsent) { _, u in
            guard u != nil, let back = chat.takeUnsent() else { return }
            text = text.isEmpty ? back.text : "\(back.text)\n\n\(text)"
            if skill == nil { skill = back.skill }
            if images.isEmpty { images = back.images }
        }
    }

    /// Files, and so videos: not in a Photo or Voice chat, nor a saved copy.
    private var takesFiles: Bool { !chat.isMediaChat && chat.savedAt == nil }

    private var addMenu: some View {
        ComposerAddMenu(identifier: "composer.add") {
            // What to attach first, then this chat's tools; a new chat of each kind last (composer-add-menu-design.html).
            if chat.isVoiceChat {
                // A recording or video goes to the computer at once, as a file does; the task reads the newest one.
                if chat.savedAt == nil {
                    AddMenuRow(title: "Attach a file", detail: "Recording, video, text or Markdown, up to 50 MB", symbol: "waveform.badge.plus", identifier: "composer.recordings") { pickingFiles = true }
                    // Earlier uploads of this chat that the task can use again, without sending them twice.
                    let earlier = chat.attachedNames(for: chat.session?.voiceParams?.task ?? .narrate)
                    if !earlier.isEmpty {
                        AddMenuSubmenu(title: "Earlier files", detail: "\(earlier.count) in this chat", symbol: "clock.arrow.circlepath", identifier: "composer.earlierFiles") {
                            ForEach(earlier.prefix(12), id: \.self) { name in
                                AddMenuRow(title: LocalizedStringKey(name), symbol: VoiceAttachments.isScript(name) ? "doc.text" : "waveform", selected: pickedAttachment == name, identifier: "composer.earlier.\(name)") { pickedAttachment = name }
                            }
                        }
                    }
                }
            } else {
                AddMenuRow(title: chat.isImageChat ? "Photos to edit" : takesFiles ? "Photos and videos" : "Photos", detail: "From your library", symbol: "photo.on.rectangle", identifier: "composer.pickPhotos") { pickingPhotos = true }
            }
            if takesFiles {
                AddMenuRow(title: "Files", detail: "Any file up to 50 MB", symbol: "doc", identifier: "composer.files") { pickingFiles = true }
            }
            // Asked for by the user, so iOS shows its paste prompt only then.
            if !chat.isVoiceChat && UIPasteboard.general.hasImages {
                AddMenuRow(title: "Paste image", detail: "From the clipboard", symbol: "doc.on.clipboard", identifier: "composer.paste") { pasteImages() }
            }
            let terminal = prefs.shows("terminal") && chat.savedAt == nil
            let repository = !chat.isMediaChat && chat.savedAt == nil && store.conn == .online
            let prompts = availablePrompts
            let skills = availableSkills
            if terminal || repository || !prompts.isEmpty || !skills.isEmpty { AddMenuRule() }
            if repository {
                AddMenuRow(title: "Add repository", detail: "Work on it in this chat", symbol: "arrow.down.to.line", identifier: "composer.addRepository") { pickingRepo = true }
            }
            if terminal {
                AddMenuRow(title: "Terminal", detail: "Beside this chat", symbol: "terminal", identifier: "composer.terminal", action: openTerminals)
            }
            if !prompts.isEmpty {
                AddMenuSubmenu(title: "Saved prompts", detail: "\(prompts.count) on \(store.active?.name ?? String(localized: "your computer"))", symbol: "text.badge.star", identifier: "composer.savedPrompts") {
                    ForEach(prompts) { p in
                        AddMenuRow(title: "/\(p.name)", symbol: "text.badge.star", identifier: "composer.prompt.\(p.name)") { insertSavedPrompt(p, replacingSlash: false) }
                    }
                }
            }
            if !skills.isEmpty {
                AddMenuSubmenu(title: "Skills", detail: "\(skills.count) on \(store.active?.name ?? String(localized: "your computer"))", symbol: "wand.and.stars", identifier: "composer.skills") {
                    ForEach(skills) { s in
                        AddMenuRow(title: "/\(s.name)", detail: s.description.isEmpty ? nil : "\(s.description)", symbol: "wand.and.stars", identifier: "composer.skill.\(s.name)") { if availableSkills.contains(s) { skill = s } }
                    }
                }
            }
            AddMenuRule()
            // As on the desktop's create menu: another agent, a photo or a video chat.
            AddMenuSubmenu(title: "New chat", detail: "Chat, Photo, Video or Voice", symbol: "plus.bubble", identifier: "composer.newChat") {
                AddMenuRow(title: NewChatKind.agent.title, detail: NewChatKind.agent.detail, symbol: NewChatKind.agent.symbol, identifier: "composer.newAgent") { app.requestNewChat(.agent) }
                AddMenuRow(title: NewChatKind.photo.title, detail: NewChatKind.photo.detail, symbol: NewChatKind.photo.symbol, identifier: "composer.newPhoto") { app.requestNewChat(.photo) }
                AddMenuRow(title: NewChatKind.video.title, detail: NewChatKind.video.detail, symbol: NewChatKind.video.symbol, identifier: "composer.newVideo") { app.requestNewChat(.video) }
                AddMenuRow(title: NewChatKind.voice.title, detail: NewChatKind.voice.detail, symbol: NewChatKind.voice.symbol, identifier: "composer.newVoice") { app.requestNewChat(.voice) }
            }
        }
    }

    /// Sends the picked files to this chat on the computer, one after another.
    private func uploadFiles() {
        guard let remote = try? store.remote() else { fileTray.error = String(localized: "Files go only while your computer is connected."); return }
        Task { await fileTray.upload(to: chat.sessionId, via: remote) }
    }

    /// The mode chip: Photo, Video and Voice open their Configurations, as a new chat of that kind does.
    private func changeMode(_ kind: NewChatKind) {
        changingMode = true
        error = nil
        Task {
            do {
                try await chat.setChatType(kind.chatType)
                if kind == .video { openVideoSettings() } else if kind != .agent { openVoiceSettings() }
            } catch { self.error = error.localizedDescription }
            changingMode = false
        }
    }

    /// Markdown source; its formatting keys are drawn in the panel's second row (`modeLine`), not on the
    /// keyboard. VoiceOver's "Hide keyboard" action is on the text view itself.
    private var field: some View {
        MarkdownComposerField(text: $text, focused: $focused,
                              placeholder: chat.isVoiceChat ? (chat.session?.voiceParams?.task.needsRecording == true ? "Attach a recording, then send" : "Write or paste what to read aloud") : chat.isImageChat ? (images.isEmpty ? "Describe an image to generate" : "Describe the change") : chat.running ? "Queue a follow-up" : "Message",
                              onPasteImages: pasteImages, boxed: false, privacyMarks: chat.privacyMarks,
                              keyboardBar: false, state: editor, preview: dictation.preview)
            // Privacy Shield's marks, asked of the computer once typing pauses (decision 0141).
            .task(id: text) {
                guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                await chat.previewPrivacy(text)
            }
    }

    /// The row under the box. Keyboard down: the configuration, the model and effort, and the context count.
    /// Keyboard up: *Aa*, then the formatting keys or (with them folded) the same chips, then Hide keyboard.
    private var modeLine: some View {
        HStack(spacing: 0) {
            if focused {
                MarkdownToolbar(editor: editor, text: text, shown: $formatting) { lineControls(compact: true) }
                Button { focused = false } label: {
                    Image(systemName: "keyboard.chevron.compact.down").font(.system(size: 18))
                        .foregroundStyle(palette.inkSoft)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Hide keyboard")
                .accessibilityIdentifier("composer.hideKeyboard")
            } else {
                lineControls(compact: false)
            }
        }
        .frame(minHeight: 44)
    }

    /// The configuration (a Photo, Video or Voice chat's own settings), the model and the context.
    @ViewBuilder private func lineControls(compact: Bool) -> some View {
        HStack(spacing: 0) {
            ComposerChipRow {
                if chat.isVoiceChat { VoiceSettingsChip(chat: chat, open: openVoiceSettings) }
                else if chat.isImageChat { MediaSettingsChip(chat: chat, open: openVoiceSettings) }
                else {
                    if chat.isVideoChat { MediaSettingsChip(chat: chat, open: openVideoSettings) }
                    ChatConfigurationsButton(chat: chat, compact: compact)
                    ModelEffortButton(chat: chat)
                }
            }
            if prefs.shows("context") && !chat.isVoiceChat {
                ContextGauge(reading: chat.contextReading(draft: ContextReading.draftTokens(text)), animated: !chat.running)
            }
        }
        // The chip's name, effort and usage, and the catalog's context window (#5568).
        .watchingProvider(chat.providerId)
    }

    /// Send (or Queue), beside the mic at all times as on the desktop; Stop while the agent works with
    /// nothing to queue. Changing, the old glyph shrinks to 0.6 and fades as the new one grows in.
    private var sendButton: some View {
        Group { roundContent }.transition(Self.morph)
    }

    private static let morph: AnyTransition = .asymmetric(
        insertion: .scale(scale: 0.6).combined(with: .opacity).animation(.easeOut(duration: 0.2)),
        removal: .scale(scale: 0.6).combined(with: .opacity).animation(.easeOut(duration: 0.16)))

    @ViewBuilder private var micButton: some View {
        // Listening (tap mode) keeps its stop button while earlier segments are transcribed.
        if dictation.recording && !prefs.dictationHold {
            Button { if !secondMicTap() { voiceTip = false; dictation.stopComposerListening() } } label: {
                Image(systemName: "stop.circle.fill").font(.title2).foregroundStyle(palette.danger)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Stop dictation")
            .accessibilityIdentifier("composer.stopDictation")
        } else if dictation.starting && !prefs.dictationHold {
            // Permissions or the computer are being asked; a second tap would open a second microphone,
            // so only a double tap (Talk) does anything here.
            Button { _ = secondMicTap() } label: { ProgressView().frame(width: 44, height: 44) }
                .buttonStyle(.plain)
                .accessibilityLabel("Starting dictation")
                .accessibilityIdentifier("composer.dictationStarting")
        } else if dictation.transcribing {
            ProgressView().frame(width: 44, height: 44).accessibilityLabel("Transcribing")
        } else if !chat.isMediaChat && chat.savedAt == nil {
            // One tap dictates after what is typed, a double tap talks (design v3, Voice).
            Button(action: micTapped) {
                ComposerGlyph(name: "voice-mic")
                    .foregroundStyle(palette.inkSoft).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(PressScale())
            .accessibilityLabel("Dictate")
            .accessibilityHint("Double-tap the mic quickly to talk instead.")
            .accessibilityIdentifier("composer.mic")
            // VoiceOver's double tap is one press: Talk is the mic's named action.
            .accessibilityAction(named: "Talk") { openTalk() }
        }
    }

    @ViewBuilder private var roundContent: some View {
        if chat.running && ((!hasContent && !dictation.endsWithSend && !finishingVoice) || chat.isMediaChat) {
            // Stop while running with nothing to queue; a photo or skill alone can be queued.
            Button { chat.abort() } label: {
                Image(systemName: "stop.fill").font(.footnote.weight(.bold)).frame(width: 32, height: 32)
                    .background(palette.danger, in: Circle()).foregroundStyle(.white)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Stop")
        } else if chat.sendsLater {
            // Offline: the prompt waits on this iPhone (the outbox) and goes when the computer is back.
            Button { sendTapped() } label: {
                Text("Send when online").font(.footnote.weight(.semibold)).lineLimit(1)
                    .padding(.horizontal, 12).frame(minHeight: 32)
                    .background(sendReady ? palette.accent : palette.surface2, in: Capsule())
                    .foregroundStyle(sendReady ? palette.onAccent : palette.inkFaint)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!sendReady)
            .accessibilityIdentifier("chat.sendLater")
        } else {
            Button { sendTapped() } label: {
                Image(systemName: "arrow.up").font(.body.weight(.bold)).frame(width: 32, height: 32)
                    .background(sendReady ? palette.accent : palette.surface2, in: Circle())
                    .foregroundStyle(sendReady ? palette.onAccent : palette.inkFaint)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .disabled(!sendReady)
            .accessibilityLabel(chat.running ? "Queue" : "Send")
        }
    }

    /// One tap on the mic: dictation starts at once. In hold mode there is no tap to listen, so it talks.
    private func micTapped() {
        guard !prefs.dictationHold else { return openTalk() }
        if firstTap != nil, secondMicTap() { return }
        lastMicTap = .now
        if !prefs.voiceIntroSeen {
            firstTap?.cancel()
            firstTap = Task {
                guard (try? await Task.sleep(for: .seconds(MicTaps.window))) != nil else { return }
                firstTap = nil
                _ = intro.intercept(prefs)
            }
            return
        }
        Task { await dictation.startComposerListening(store: store) }
        if !intro.showing && !talkLearned && !voiceOver && !chat.sendsLater { voiceTip = true }
    }

    /// The tap after the mic's: within `MicTaps.window` it drops that dictation and opens Talk.
    private func secondMicTap() -> Bool {
        guard MicTaps.isSecond(lastMicTap), !chat.sendsLater else { return false }
        dictation.discard()
        openTalk()
        return true
    }

    private func openTalk() {
        // Offline, a spoken turn has nowhere to go.
        guard !chat.sendsLater else { return }
        lastMicTap = nil
        firstTap?.cancel()
        firstTap = nil
        voiceTip = false
        talkLearned = true
        if !intro.intercept(prefs, for: .talk) { startTalk() }
    }

    private func stopTranslating() {
        Task { do { try await chat.setInterpret(nil) } catch { self.error = error.localizedDescription } }
    }

    private func startTalk() {
        guard let computer = store.activeId else { return }
        focused = false
        talk.start(.computer(chat, computerId: computer), store: store, phone: phone)
    }

    /// A suggestion cannot replace a local or just-restored draft, attachments, or words still arriving.
    private var canUseSuggestion: Bool {
        let stored = store.drafts.draft(chat.sessionId)
        return phase == .active && !app.lock.locked && text.isEmpty && stored.text.isEmpty && stored.isEmpty
            && skill == nil && photos.isEmpty && images.isEmpty && !loadingPhotos && fileTray.files.isEmpty
            && error == nil && refusal == nil && !talk.open && !intro.showing && voice.pending == nil
            && !dictation.starting && !dictation.recording && !dictation.transcribing && dictation.preview.isEmpty
            && suggestionVoiceWork == 0
    }

    private var hasContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || skill != nil || !images.isEmpty || !fileTray.arrived.isEmpty || (chat.isVoiceChat && pickedAttachment != nil)
    }

    private func slashChip(_ name: String, _ detail: String, saved: Bool) -> some View {
        VStack(alignment: .leading) {
            Label(name, systemImage: saved ? "text.badge.star" : "wand.and.stars").font(.caption.weight(.semibold))
            if !detail.isEmpty { Text(detail).font(.caption2).lineLimit(1).foregroundStyle(palette.inkSoft) }
        }
        .padding(8).frame(minHeight: 44).frame(maxWidth: 200, alignment: .leading)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
        .accessibilityHint(saved ? "A saved prompt from your computer" : "A skill on your computer")
    }

    private var availablePrompts: [SavedPrompt] {
        chat.isOnActiveComputer && !chat.isMediaChat ? store.pcSettings.prompts : []
    }

    private var availableSkills: [SkillSummary] {
        chat.isOnActiveComputer && !chat.isMediaChat ? chat.skills : []
    }

    private func insertSavedPrompt(_ prompt: SavedPrompt, replacingSlash: Bool) {
        guard availablePrompts.contains(prompt) else { return }
        skill = nil
        text = SlashMenu.inserting(prompt, into: text, replacingSlash: replacingSlash)
    }

    /// `/fi` → the computer's saved prompts starting with "fi", at the start or after what's typed.
    private var promptMatches: [SavedPrompt] {
        guard skill == nil, let q = SlashMenu.trigger(text)?.query.lowercased() else { return [] }
        return availablePrompts.filter { q.isEmpty || $0.name.lowercased().hasPrefix(q) }.prefix(6).map { $0 }
    }

    /// Images on the clipboard, scaled like picked photos (at most four in the message).
    private func pasteImages() {
        let pasted = UIPasteboard.general.images ?? []
        let room = max(0, 4 - images.count)
        // An image chat edits them: attached as the desktop attaches photos to edit (photoEdit.ts).
        let toEdit = chat.isImageChat
        let added = pasted.prefix(room).compactMap { toEdit ? ImageAttachments.encode($0, maxSide: CGFloat(PhotoEdit.maxEdge)) : ImageAttachments.encode($0) }
        if added.isEmpty {
            error = "There’s no image on the clipboard."
            return
        }
        images += added
    }

    /// While dictating Send is ready before the first words are: it ends the dictation and sends what was said.
    private var sendReady: Bool { !finishingVoice && !dictation.starting && sendOpen && (hasContent || dictation.endsWithSend) }

    private var canSend: Bool { sendOpen && hasContent }

    private var sendOpen: Bool { chat.blocked == nil && !loadingPhotos && !fileTray.sending && (!chat.isMediaChat || (!chat.running && !chat.sending && skill == nil)) }

    /// The chat's model can't see the photos in the box (#6060).
    private var photoNote: PhotoNote? {
        guard !chat.isMediaChat, let provider = chat.providerId else { return nil }
        return PhotoNote.of(store.models[provider], modelId: chat.modelId, installsForFiles: store.pcSettings.installsForFiles)
    }

    private func useModel(_ id: String) {
        Task {
            do { try await chat.setOptions(providerId: chat.providerId, modelId: id) } catch { self.error = error.localizedDescription }
        }
    }

    private var current: Draft { Draft(text: text, skill: skill, images: images, refusal: refusal) }

    private func restoreDraft() {
        let d = store.drafts.draft(chat.sessionId)
        lastSaved = d
        guard !d.isEmpty else { return }
        text = d.text
        skill = d.skill
        images = d.images
        refusal = d.refusal
    }

    private func saveDraft() {
        let d = current
        guard d != lastSaved else { return }
        lastSaved = d
        store.drafts.set(chat.sessionId, d)
    }

    /// A draft changed in the store, not from here: a waiting prompt taken back, or one refused.
    private func adopt(_ stored: Draft?) {
        // Initial image generation keeps its prompt durable while authorization
        // is open. Clear that box only when the same saved draft was accepted.
        if chat.isMediaChat, stored == nil, store.drafts.drafts[chat.sessionId] == nil, current == lastSaved {
            lastSaved = Draft()
            text = ""; skill = nil; images = []; refusal = nil
            return
        }
        let d = stored ?? Draft()
        guard d != lastSaved, !d.isEmpty else { return }
        lastSaved = d
        text = d.text
        skill = d.skill
        images = d.images
        refusal = d.refusal
    }

    /// `/re` → the computer's skills starting with "re", at the start or after what's typed.
    private var skillMatches: [SkillSummary] {
        guard skill == nil, let q = SlashMenu.trigger(text)?.query.lowercased() else { return [] }
        return availableSkills.filter { q.isEmpty || $0.name.lowercased().hasPrefix(q) }.prefix(8).map { $0 }
    }

    /// A confirm or a choice from a voice command: answered by voice or a tap.
    private func voicePending(_ p: VoiceRunner.Pending) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(p.message).font(.caption).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
            if p.confirm {
                HStack {
                    Button("Confirm") { answer(.yes) }.buttonStyle(.borderedProminent).accessibilityIdentifier("composer.voiceConfirm")
                    Button("Cancel") { answer(.no) }.buttonStyle(.bordered)
                }
                .frame(minHeight: 44)
            } else {
                // A question answered by voice has only Cancel.
                ForEach(Array(p.options.enumerated()), id: \.offset) { i, o in
                    Button { answer(.pick(i + 1)) } label: {
                        Text(o.label).font(.footnote).lineLimit(1).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.accent)
                }
                Button("Cancel") { answer(.no) }.font(.footnote).frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityIdentifier("composer.voicePending")
    }

    /// Each segment once, in order, while this composer is on screen: words into the message, "Nekko, ..." commands run.
    private func bindVoice() {
        let store = store, id = chat.sessionId
        app.voices.attach(voiceKey, "composer")
        dictation.previewEnabled = true
        voice.park = nil
        dictation.park = { Self.park($0, in: id, store.drafts) }
        // A Talk turn that was going on when the screen was rebuilt goes on with this screen's model of the chat.
        if talk.open, let computer = store.activeId { talk.retarget(.computer(chat, computerId: computer)) }
        // Words kept while the screen was rebuilt come first.
        dictation.attach { words in
            voice.host = voiceHost
            suggestionVoiceWork += 1
            Task {
                defer { suggestionVoiceWork -= 1 }
                await voice.hear([words])
            }
        }
    }

    private func takeListen() {
        guard app.takeListen(chat.sessionId) else { return }
        if !prefs.dictationHold, dictation.available, !intro.intercept(prefs) { Task { await dictation.startComposerListening(store: store) } }
    }

    /// The chat closed: listening stops, and words still on their way go to its saved draft as plain text.
    ///
    /// A rotation rebuilds this box and brings it back at once (#6077): the listening ends only if no box for this chat
    /// is on screen a moment later.
    private func unbindVoice() {
        let dictation = dictation, voice = voice
        app.voices.leave(voiceKey, "composer", now: {
            dictation.detachSink()
            voice.park = dictation.park
        }, stop: {
            dictation.releaseSink()
            dictation.stopListening()
        })
    }

    /// Words for a chat whose composer is not on screen: after its saved draft, which the composer shows when it opens.
    static func park(_ words: String, in chatId: String, _ drafts: DraftStore) {
        var d = drafts.draft(chatId)
        d.text += (d.text.isEmpty || d.text.last?.isWhitespace == true ? "" : " ") + words
        drafts.set(chatId, d)
    }

    private func answer(_ intent: VoiceIntent) {
        voice.host = voiceHost
        Task { await voice.answer(intent) }
    }

    /// What voice commands act on: this composer, this chat, and the app's routes.
    private var voiceHost: VoiceRunner.Host {
        let chat = chat, store = store, app = app
        return VoiceRunner.Host(
            text: $text,
            send: { await dictation.sendSpoken { canSend ? await send().value : false } },
            toast: { AccessibilityNotification.Announcement($0).post() },
            tap: { Haptics.tap() },
            chats: { store.summaries.filter(\.isVisible) },
            open: { app.openChat = $0 },
            park: { Self.park($0, in: chat.sessionId, store.drafts) },
            newChat: { app.newChatRequested = true },
            openSettings: { app.openSettings = true },
            status: {
                let lane = switch store.activity[chat.sessionId] {
                case .needsYou: "Needs you"
                case .running: "Working"
                case .failed: "Error"
                case nil: chat.running ? "Working" : "Idle"
                }
                let watching = chat.watches.contains { $0.kind == .pr && $0.status == .active }
                return "\(chat.title): \(lane)\(watching ? ", Watching PR" : "")"
            },
            ship: { VoiceRunner.ShipFacts(prs: try await chat.pullRequests(refresh: true), running: chat.running, question: chat.turn.question) },
            merge: { pr in
                let r = await GitModel(store: store, chatId: chat.sessionId).prAction(pr.url, .merge)
                if r?.ok == true { return nil }
                return r.map { $0.message.isEmpty ? "Git refused it." : $0.message } ?? "Couldn’t merge \(VoiceRunner.label(pr))."
            },
            answer: { q, note in try await chat.answer(q.questions.map { AskAnswer(questionId: $0.id, labels: [], note: note) }) },
            archive: { try await store.archiveChat(chat.sessionId) },
            title: { chat.title },
            commands: { app.voice.lists.commands },
            saveCommand: { say, text in
                var saved = false
                try await app.voice.change { saved = $0.save(say: say, text: text) }
                return saved
            },
            lastSent: { chat.session?.messages.last { $0.role == "user" }?.content ?? "" },
            interpret: { try await chat.setInterpret($0) })
    }

    /// The chat's context window, or (screenshot captures, `-uiTestLongChat`) a nearly full one.
    private var longChatContext: ContextUsage? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestLongChat") {
            let json = #"{"usedTokens":176000,"contextWindow":200000,"sources":{"system":6000,"conversation":112000,"attached-file":58000}}"#
            return ContextUsage.from(try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)))
        }
        #endif
        return chat.context
    }

    /// The ring's window for the long-chat note, so both measure against the
    /// catalog's size (#4182); the screenshot capture keeps its own.
    private var longChatWindow: Int64? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestLongChat") { return nil }
        #endif
        return chat.contextReading()?.window
    }

    /// A new chat on the same computer with this chat's model (the long-chat note's Start fresh).
    private func startFresh() {
        if let id = store.activeId, let p = chat.providerId, let m = chat.modelId { prefs.lastModel[id] = "\(p)::\(m)" }
        app.newChatRequested = true
    }

    /// One press of Send while dictating ends the dictation, waits for the last words (and any command in them) and sends.
    private func sendTapped() {
        guard dictation.endsWithSend else { send(); return }
        guard !finishingVoice else { return }
        finishingVoice = true
        voiceTip = false
        let visit = dictation.composerVisit
        Task {
            defer { finishingVoice = false }
            let finished = await dictation.finish(visit: visit) {
                while suggestionVoiceWork > 0 { await voice.hear([]); await Task.yield() }
            }
            if finished && visit == dictation.composerVisit && canSend { send() }
        }
    }

    /// Sends what is in the box; the task says whether the computer took it (a refusal puts the text back).
    @discardableResult
    private func send() -> Task<Bool, Never> {
        var body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var s = skill
        // "/name rest" typed out in full runs that skill.
        if !chat.isMediaChat, s == nil, body.hasPrefix("/"), let space = body.firstIndex(of: " ") ?? Optional(body.endIndex) {
            let name = String(body[body.index(after: body.startIndex)..<space])
            if let match = availableSkills.first(where: { $0.name == name }) {
                s = match
                body = String(body[space...]).trimmingCharacters(in: .whitespaces)
            } else if let saved = availablePrompts.first(where: { $0.name == name }) {
                body = saved.text(input: String(body[space...]))
            }
        }
        // Files alone: the chat shows what went. They're already attached on the computer.
        if body.isEmpty && s == nil && images.isEmpty && !chat.isVoiceChat { body = fileTray.onlyFilesText }
        // A Voice chat names the file it should read: the one picked, else the one just uploaded (a script for Narrate).
        let voiceTask = chat.session?.voiceParams?.task ?? .narrate
        let voiceFile: String? = chat.isVoiceChat
            ? (pickedAttachment ?? fileTray.arrived.last { voiceTask == .narrate ? VoiceAttachments.isScript($0.name) : VoiceAttachments.isRecording($0.name) }?.name)
            : nil
        fileTray.sent()
        let sentImages = images
        let sentBody = body
        let sentSkill = s
        let saved = text
        if chat.isMediaChat {
            // Unlike text turns there is no exactly-once image outbox. Keep the
            // prompt durable during authorization/generation and never replay it.
            saveDraft()
            return Task {
                do {
                    try await chat.send(sentBody, skill: sentSkill, images: sentImages, attachment: voiceFile)
                    pickedAttachment = nil
                    if text == saved {
                        text = ""
                        // The photos were edited: they leave the box with the prompt.
                        if images == sentImages { images = []; photos = [] }
                        saveDraft()
                    }
                    Haptics.tap()
                    return true
                } catch { self.error = error.localizedDescription; return false }
            }
        }
        text = ""
        skill = nil
        images = []
        photos = []
        error = nil
        refusal = nil
        // The prompt is on disk in the outbox from here until the computer lists it.
        store.drafts.clear(chat.sessionId)
        lastSaved = nil
        return Task {
            do {
                try await chat.send(sentBody, skill: sentSkill, images: sentImages)
                Haptics.tap()
                return true
            } catch {
                self.error = error.localizedDescription
                // Words dictated since stay after the refused message.
                text = text.isEmpty ? saved : saved + " " + text
                skill = sentSkill
                images = sentImages
                return false
            }
        }
    }
}

enum ImageAttachments {
    /// Photos → JPEG data URLs the computer's vision models take, scaled so a
    /// few of them stay well under the relay's frame cap.
    /// `toEdit`: photos an image chat edits, as the desktop attaches them (photoEdit.ts):
    /// at most `PhotoEdit.maxEdge` px, and a PNG stays a PNG (it may be transparent).
    static func load(_ items: [PhotosPickerItem], toEdit: Bool = false) async -> [String] {
        var out: [String] = []
        for item in items.prefix(4) {
            guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
                  let url = toEdit ? encode(image, maxSide: CGFloat(PhotoEdit.maxEdge), png: isPNG(data)) : encode(image) else { continue }
            out.append(url)
        }
        return out
    }

    /// One image as a JPEG (or PNG) data URL, at most `maxSide` px on its long side.
    static func encode(_ image: UIImage, maxSide: CGFloat = 1600, png: Bool = false) -> String? {
        // Whole pixels, rounded as the desktop's fitWithin: the computer reads the edit's shape from them.
        let fitted = PhotoEdit.fit(PixelSize(width: Int(image.size.width.rounded()), height: Int(image.size.height.rounded())), max: Int(maxSide))
        let size = CGSize(width: fitted.width, height: fitted.height)
        // Scale 1: `size` is in pixels. The default (the screen's 3x) made 4,800 px JPEGs.
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        format.opaque = !png
        let resized = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        if png, let data = resized.pngData() { return "data:image/png;base64," + data.base64EncodedString() }
        guard let jpeg = resized.jpegData(compressionQuality: 0.8) else { return nil }
        return "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }

    /// A picture (a data URL) ready to edit: kept as it is when the computer's gate
    /// takes it and it is small enough, else scaled like a picked photo to edit.
    static func forEdit(_ dataURL: String) -> String? {
        if PhotoEdit.accepts(dataURL), let size = PhotoEdit.size(of: dataURL), max(size.width, size.height) <= PhotoEdit.maxEdge {
            return dataURL
        }
        guard let image = DataURLImage.decode(dataURL) else { return nil }
        return encode(image, maxSide: CGFloat(PhotoEdit.maxEdge), png: dataURL.hasPrefix("data:image/png"))
    }

    private static func isPNG(_ data: Data) -> Bool { data.starts(with: [0x89, 0x50, 0x4E, 0x47]) }
}

/// Simple mode's note above the message box once a chat fills 85% of its
/// window: starting fresh saves about the conversation's tokens.
struct LongChatNote: View {
    let tokens: Int64
    var startFresh: () -> Void
    var dismiss: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            Text("This chat is getting long. Starting fresh saves about \(MonitorFormat.tokens(tokens)) tokens.")
                .font(.caption).foregroundStyle(palette.inkSoft)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Start fresh", action: startFresh)
                .font(.caption.weight(.semibold)).foregroundStyle(palette.accent)
                .frame(minHeight: 44).contentShape(Rectangle())
                .accessibilityIdentifier("chat.startFresh")
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    .frame(width: 32, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
        }
        .padding(.leading, 12).padding(.trailing, 4)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.line))
        .accessibilityIdentifier("chat.longChat")
    }
}

/// A transcript row as the chat draws it: a row (with or without its reasoning),
/// or Simple's one-line summary of a turn's steps.
enum FoldItem: Identifiable {
    case row(TranscriptRow, reasoning: Bool)
    case summary(turn: String, status: StepFold)
    case milestones(turn: String, [TurnMilestone])
    case details(TurnDetails, showsStatus: Bool)
    case strategy(promptId: String, TurnStrategy)

    var id: String {
        switch self {
        case .row(let row, _): return row.id
        case .summary(let turn, _): return "steps-" + turn
        case .milestones(let turn, _): return "milestones-" + turn
        case .details(let details, _): return "turn-details-" + details.id
        case .strategy(let promptId, _): return "turn-strategy-" + promptId
        }
    }
}

/// The status and words on Simple's single turn disclosure.
struct StepFold {
    /// `wasWorking`: running when last heard from, and the computer has not answered since.
    /// `stopped`: cut short. `settled`: over, with nothing saved that proves how it went.
    enum State { case working, wasWorking, waiting, compacting, completed, stopped, settled }

    let steps: Int
    let thought: Bool
    let state: State
    var wallMs: Double? = nil
    var note: String? = nil

    var active: Bool { state == .working || state == .waiting || state == .compacting }

    var text: String {
        if state == .waiting { return String(localized: "Needs you") }
        if state == .compacting { return String(localized: "Compacting context") }
        if state == .wasWorking {
            return steps == 0 ? String(localized: "Was working") : String(localized: "Was working · \(steps) steps so far")
        }
        if state == .stopped {
            return withDuration(steps == 0 ? String(localized: "Stopped") : String(localized: "Stopped after \(steps) steps"))
        }
        // Say the latest useful progress note in plain words. A settled turn with
        // only notes still has something more informative than an empty step count.
        if state == .working || steps == 0,
           let line = note.flatMap({ MarkdownParser.plainText($0).split(whereSeparator: \.isNewline)
               .first(where: { $0.contains(where: { !$0.isWhitespace }) }) }) {
            return withDuration(String(line).trimmingCharacters(in: .whitespaces))
        }
        if state == .working {
            switch steps {
            case 0: return String(localized: "Working")
            case 1: return String(localized: "Working · 1 step so far")
            default: return String(localized: "Working · \(steps) steps so far")
            }
        }
        if state == .completed { return withDuration(String(localized: "Completed \(steps) tasks")) }
        if steps == 0 { return withDuration(thought ? String(localized: "Thought it through") : String(localized: "No steps")) }
        return withDuration(String(localized: "Finished \(steps) steps"))
    }

    private func withDuration(_ text: String) -> String {
        guard !active, let wallMs, wallMs > 0,
              let seconds = Int(exactly: max(1, (wallMs / 1000).rounded())) else { return text }
        let elapsed = Duration.seconds(seconds).formatted(.units(allowed: [.minutes, .seconds], width: .narrow))
        return String(localized: "\(text) · \(elapsed)")
    }
}

/// The whole status row opens the turn's reasoning and tool steps.
struct StepsSummaryRow: View {
    let status: StepFold
    let open: Bool
    var toggle: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let text = status.text
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { toggle() }
        } label: {
            HStack(spacing: 8) {
                if status.state == .completed {
                    Image(systemName: "checkmark").font(.footnote.weight(.semibold))
                        .foregroundStyle(palette.inkFaint).accessibilityHidden(true)
                }
                Text(text).font(.subheadline).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    .modifier(ActivityInk(active: status.active))
                Image(systemName: open ? "chevron.down" : "chevron.forward")
                    .font(.caption.weight(.semibold)).foregroundStyle(palette.inkSoft).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(text)
        .accessibilityValue(open ? Text("Expanded") : Text("Collapsed"))
        .accessibilityHint(open ? Text("Hide steps") : Text("Show steps"))
        .accessibilityIdentifier("chat.steps")
    }
}

extension View {
    /// A prompt's bubble: the user colour, a touch lighter at the top, lifted off the page.
    func userBubble(_ palette: Palette, radius: CGFloat = 18) -> some View {
        background(LinearGradient(colors: [palette.userBubble.opacity(0.8), palette.userBubble], startPoint: .top, endPoint: .bottom),
                   in: RoundedRectangle(cornerRadius: radius))
            .shadow(color: palette.userBubble.opacity(0.3), radius: 10, y: 5)
    }
}
