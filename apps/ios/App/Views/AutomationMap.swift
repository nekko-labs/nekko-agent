import NekkoKit
import NekkoProtocol
import SwiftUI

/// The Automations map on the phone (spec/automation/flow-map.md), shown when the connected computer has
/// *New automations* on. Fleet groups by computer and Automations by kind; apps stand on a rail at the trailing edge
/// with a line from each row to each app it uses; tapping or sliding makes a tag in the message box; one opens in place
/// as stops down a line; a change drawn by the agent sits on that line until the person presses Keep.
struct AutomationMapView: View {
    let model: AutomationMapModel
    let waiting: WaitingAutomationsModel?
    let allocation: FleetAllocationModel?
    /// The mic is the app's own and needs its environment: the isolated fixture goes without.
    var mic = true
    /// Shows the examples again, while the computer has no automations.
    var onExamples: (() -> Void)? = nil

    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var stepHeights: [String: CGFloat] = [:]
    /// Allocation takes the place of the rows, as a filter does: the switch and the filters stay.
    @State private var allocating = false
    @State private var text = ""
    @State private var lens: String?
    @State private var anchors: [String: LineAnchor] = [:]
    @State private var rail: [String: CGRect] = [:]
    @State private var unfolded: FlowItems.Group.Head?
    @State private var connecting: MapComputer?
    @State private var dictation = Dictation()
    @FocusState private var typing: Bool

    @Environment(\.verticalSizeClass) private var height
    @Environment(\.dynamicTypeSize) private var typeSize
    private let space = "map"

    /// Read again when the active computer changes, or any computer comes or goes.
    private var loadKey: String { "\(store.activeId ?? "")/" + store.computers.map { store.state(of: $0.id).rawValue }.joined(separator: ",") }
    private var tags: FlowTags { model.tags }
    private var open: FlowItem? { model.openKey.flatMap { k in model.items.first { $0.key == k } } }
    private var railApps: [(app: String, uses: Int)] { FlowItems.rail(model.items) }
    private var lit: String? { lens ?? tags.app ?? open.flatMap { _ in nil } }

    /// What Allocation shows, while it is chosen and the computer has one.
    private var shownAllocation: FleetAllocation? { allocating && model.page == .fleet ? allocation?.allocation : nil }

    var body: some View {
        Group {
            if let allocation, let now = shownAllocation {
                VStack(spacing: 0) { header; AllocationView(model: allocation, allocation: now) }
            } else {
                map
            }
        }
        .task(id: loadKey) { await model.load() }
        // On Fleet, as often as the desktop looks: someone starts using a computer, a task ends, or Fleet is turned on there.
        .task(id: "\(loadKey)/\(model.page == .fleet)") {
            await allocation?.load()
            while model.page == .fleet, (try? await Task.sleep(for: .seconds(15))) != nil { await allocation?.load() }
        }
        .onAppear { model.follow() }
        .onDisappear { model.unfollow() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("map.screen")
    }

    private var map: some View {
        GeometryReader { geo in
            // Two columns need room for words: at the accessibility sizes only a large iPad on its side has it.
            let wide = geo.size.width >= (typeSize.isAccessibilitySize && height != .compact ? 1100 : 700)
            if wide, height == .compact {
                // A phone on its side is too short for a box across the bottom: it goes under what is open, and the list keeps its height.
                HStack(spacing: 0) {
                    VStack(spacing: 0) { header; zone(showOpenInline: false) }.frame(width: geo.size.width * 0.52)
                    Divider()
                    openPane.safeAreaInset(edge: .bottom, spacing: 0) { box }
                }
            } else {
                VStack(spacing: 0) {
                    header
                    if wide {
                        HStack(spacing: 0) {
                            zone(showOpenInline: false).frame(width: geo.size.width * 0.56)
                            Divider()
                            openPane
                        }
                    } else {
                        zone(showOpenInline: true)
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) { box }
            }
        }
        .confirmationDialog(connecting.map { String(localized: "Connect to \($0.name)?") } ?? "", isPresented: Binding(get: { connecting != nil }, set: { if !$0 { connecting = nil } }), titleVisibility: .visible) {
            Button("Connect") { if let c = connecting { store.connect(c.id) }; connecting = nil }
            Button("Cancel", role: .cancel) { connecting = nil }
        } message: { Text("It shows what it last told this phone. Connect to open it or change it.") }
    }

    // MARK: Header: the switch and the filters

    private var header: some View {
        VStack(spacing: 4) {
            Picker("", selection: Bindable(model).page) {
                Text("Fleet").tag(FlowItems.Page.fleet)
                Text("Automations").tag(FlowItems.Page.automations)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16).padding(.top, 4)
            .accessibilityIdentifier("map.switch")
            filters
            if model.page == .fleet, allocation?.allocation == nil, let notice = allocation?.notice {
                Label(AllocationText.notice(notice), systemImage: "exclamationmark.triangle")
                    .font(.subheadline).foregroundStyle(palette.danger).padding(.horizontal, 16)
                    .accessibilityIdentifier("alloc.notice")
            }
        }
    }

    private var filters: some View {
        let counts = FlowItems.counts(model.items)
        let kinds = FlowKind.allCases.filter { k in model.items.contains { $0.kind == k } }
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                if model.page == .fleet, allocation?.allocation != nil {
                    chip(selected: shownAllocation != nil, id: "map.filter.allocation") { allocating.toggle() } label: {
                        Text("Allocation").foregroundStyle(shownAllocation != nil ? palette.ink : palette.inkSoft)
                    }
                }
                ForEach([FlowState.needs, .running, .waiting], id: \.self) { s in
                    if let n = counts[s], n > 0 {
                        chip(selected: shownAllocation == nil && tags.state == s, id: "map.filter.\(s.rawValue)") { filter(.state, s.rawValue) } label: {
                            HStack(spacing: 6) {
                                Image(systemName: s.symbol).font(.system(size: 9, weight: .bold)).foregroundStyle(color(s))
                                Text(MapText.state(s)).foregroundStyle(color(s))
                                Text("\(n)").foregroundStyle(palette.inkSoft)
                            }
                        }
                    }
                }
                ForEach(kinds, id: \.self) { k in
                    chip(selected: shownAllocation == nil && tags.kind == k, id: "map.filter.\(k.rawValue)") { filter(.kind, k.rawValue) } label: {
                        Text(MapText.kind(k)).foregroundStyle(palette.inkSoft)
                    }
                }
            }
            .padding(.horizontal, 12)
        }
        .accessibilityIdentifier("map.filters")
    }

    /// From Allocation, a filter goes back to the rows it filters; one that was already on stays on.
    private func filter(_ kind: FlowTags.Kind, _ value: String) {
        let back = shownAllocation != nil
        allocating = false
        if !(back && (kind == .state ? tags.state?.rawValue : tags.kind?.rawValue) == value) { model.tap(kind, value) }
    }

    private func chip<L: View>(selected: Bool, id: String, action: @escaping () -> Void, @ViewBuilder label: () -> L) -> some View {
        Button(action: action) {
            label().font(.subheadline).padding(.horizontal, 10).frame(minHeight: 44)
                .background(selected ? palette.accent.opacity(0.18) : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    private func color(_ s: FlowState) -> Color {
        switch s {
        case .needs: palette.attention
        case .running: palette.success
        case .waiting: palette.warning
        case .off, .ready: palette.inkSoft
        }
    }

    // MARK: The zone: rows (or the open automation), the lines and the rail

    private func zone(showOpenInline: Bool) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                // Behind the words, so a line never crosses what a step says.
                if !railApps.isEmpty { LinesCanvas(anchors: anchors, rail: rail, lit: lit, animate: animates) }
                ScrollViewReader { reader in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            if showOpenInline, let item = open { openInline(item) } else { list }
                        }
                        .padding(.leading, 16).padding(.trailing, railApps.isEmpty ? 16 : AppRail.width + 12)
                        .padding(.bottom, 24)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .pawRefreshable { await model.load() }
                    .task(id: model.step) { await showStep(reader, room: geo.size.height) }
                }
                if !railApps.isEmpty { railView(height: geo.size.height) }
            }
            .coordinateSpace(name: space)
            .onPreferenceChange(LineAnchors.self) { anchors = $0 }
            .onPreferenceChange(RailFrames.self) { rail = $0 }
            .clipped()
        }
    }

    /// A tapped step low on the screen opens below the message box: move just enough to show it.
    private func showStep(_ reader: ScrollViewProxy, room: CGFloat) async {
        guard let step = model.step else { return }
        // Once the step is open and its tag has made the message box taller.
        try? await Task.sleep(for: .milliseconds(80))
        guard !Task.isCancelled else { return }
        // One taller than the room there is starts at its top.
        let anchor: UnitPoint? = stepHeights[step, default: 0] > room ? .top : nil
        if reduceMotion { reader.scrollTo(step, anchor: anchor) } else { withAnimation(.easeOut(duration: 0.2)) { reader.scrollTo(step, anchor: anchor) } }
    }

    /// Dots travel only on what runs, while it is seen, in the foreground, and never with reduced motion.
    private var animates: Bool {
        !reduceMotion && phase == .active && anchors.values.contains { $0.running }
    }

    private func railView(height: CGFloat) -> some View {
        let apps = railApps
        let used = Set(model.visible.flatMap(\.apps))
        let dim = Set(apps.map(\.app)).subtracting(open.map { Set($0.apps) } ?? used)
        let lensed = lens.flatMap { l in apps.first { $0.app == l } }
        let view = AppRail(apps: apps, dimmed: dim, tagged: tags.app, lens: lens, space: space,
                           onLens: { lens = $0 }, onKeep: { model.tap(.app, $0) })
        let fits = CGFloat(apps.count) * 48 <= height - 8
        return ZStack(alignment: .topTrailing) {
            Group {
                if fits { view.frame(maxHeight: .infinity, alignment: .center) }
                else { ScrollView(.vertical, showsIndicators: false) { view } }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            if let l = lensed, let frame = rail[l.app] {
                RailLens(app: l.app, uses: l.uses).position(x: frame.minX - 60, y: frame.midY).transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: The list

    static func pausedNote(_ store: ComputersStore) -> String {
        let computer = store.active?.name ?? String(localized: "your computer")
        return String(localized: "Automations are paused on \(computer). Run now still works.")
    }

    @ViewBuilder private var list: some View {
        if store.pcSettings.automationsPaused {
            Label(Self.pausedNote(store), systemImage: "pause.circle").font(.footnote).foregroundStyle(palette.warning).padding(.vertical, 8)
                .accessibilityIdentifier("map.paused")
        }
        if model.computerIsOlder {
            Label(String(localized: "Update Nekko Agent on \(model.activeName) to change automations from this phone."), systemImage: "arrow.down.circle")
                .font(.footnote).foregroundStyle(palette.inkSoft).padding(.vertical, 8).accessibilityIdentifier("map.older")
        }
        if let waiting, !waiting.runs.isEmpty { waitingList(waiting.runs) }
        if let p = model.proposal, p.isNew { newDraft(p) }
        if let e = model.error {
            Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger).padding(.vertical, 12)
        }
        let rows = model.visible
        let folds = rows.count > FlowItems.foldAfter
        ForEach(FlowItems.groups(rows, page: model.page, computers: model.computers.map(\.id))) { group in
            groupHead(group, folds: folds)
            if !folds || unfolded == group.head {
                ForEach(group.items) { item in
                    MapRow(item: item, selected: model.openKey == item.key, space: space, computerName: model.name(of: item.computer) ?? "") {
                        if item.remote, let c = model.computers.first(where: { $0.id == item.computer }) { connecting = c } else { Task { await model.open(item.key) } }
                    }
                }
            }
        }
        if model.loaded, rows.isEmpty, model.error == nil {
            Text(tags.isEmpty ? String(localized: "No automations yet.") : String(localized: "Nothing matches.")).font(.subheadline).foregroundStyle(palette.inkSoft).padding(.vertical, 16)
            if let onExamples { Button("Show examples", action: onExamples).foregroundStyle(palette.accent).frame(minHeight: 44) }
        }
    }

    private func waitingList(_ runs: [WaitingAutomation]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Needs you").font(.headline).foregroundStyle(palette.accent).frame(minHeight: 44, alignment: .bottom).accessibilityAddTraits(.isHeader)
            ForEach(runs) { run in
                NavigationLink(value: Route.automationQuestion(run.runId)) {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(palette.warning).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(run.title).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                            if !run.step.isEmpty { Text(run.step).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(3) }
                            Text("See what it asks").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44).padding(.vertical, 6).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("automations.waiting")
            }
        }
    }

    @ViewBuilder private func groupHead(_ group: FlowItems.Group, folds: Bool) -> some View {
        let needs = group.items.filter { $0.state == .needs }.count
        switch group.head {
        case .computer(let id):
            let c = model.computers.first { $0.id == id }
            Button {
                if folds { unfolded = unfolded == group.head ? nil : group.head } else { model.tap(.computer, id) }
            } label: {
                HStack(alignment: .top, spacing: 8) {
                    if let place = ChatPlace.of(id, store: store) { PlaceMark(place: place, size: 18).padding(.top, 4) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(c?.name ?? "").font(.headline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                        Text(c?.online == true ? String(localized: "Online") : String(localized: "Asleep")).font(.footnote).foregroundStyle(palette.inkSoft)
                    }
                    Spacer(minLength: 0)
                    if folds { foldCount(group.items.count, needs, open: unfolded == group.head) }
                }
                .frame(minHeight: 44).padding(.top, 10).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("map.computer")
            if let at = c?.asOf, c?.online != true {
                Text(MapText.asOf(at)).font(.caption).foregroundStyle(palette.inkFaint)
            }
        case .kind(let k):
            Button {
                if folds { unfolded = unfolded == group.head ? nil : group.head } else { model.tap(.kind, k.rawValue) }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: k.symbol).foregroundStyle(palette.inkSoft).accessibilityHidden(true)
                    Text(MapText.kind(k)).font(.headline).foregroundStyle(palette.ink)
                    Spacer(minLength: 0)
                    if folds { foldCount(group.items.count, needs, open: unfolded == group.head) }
                }
                .frame(minHeight: 44).padding(.top, 10).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("map.kind")
        }
    }

    private func foldCount(_ n: Int, _ needs: Int, open: Bool) -> some View {
        HStack(spacing: 6) {
            if needs > 0 { Text("\(needs) need you").foregroundStyle(palette.attention) }
            Text("\(n)").foregroundStyle(palette.inkSoft)
            Image(systemName: open ? "chevron.up" : "chevron.down").foregroundStyle(palette.inkFaint)
        }
        .font(.footnote)
    }

    // MARK: A new automation, drawn all new

    private func newDraft(_ p: Proposal) -> some View {
        let stops = model.draftStops
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text("New").font(.caption.weight(.bold)).foregroundStyle(palette.info)
                Text(p.name.isEmpty ? String(localized: "An automation") : p.name).font(.headline).foregroundStyle(palette.accent)
            }
            .padding(.top, 12)
            ForEach(Array(stops.enumerated()), id: \.element.key) { i, s in
                StopRow(stop: s, selected: false, last: i == stops.count - 1, older: false, space: space) {}
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("map.newDraft")
    }

    // MARK: One open

    private func openInline(_ item: FlowItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { model.close() } label: {
                Label("All automations", systemImage: "chevron.left").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                    .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .accessibilityIdentifier("map.back")
            openBody(item)
        }
    }

    private var openPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if let item = open {
                    Button { model.close() } label: {
                        Label("Close", systemImage: "xmark").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                            .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("map.back")
                    openBody(item, full: true)
                } else {
                    Text("Tap an automation to open it here.").font(.subheadline).foregroundStyle(palette.inkSoft).padding(.top, 24)
                }
            }
            .padding(16)
        }
        .frame(maxWidth: .infinity)
        // Nothing of it shows below the message box.
        .clipped()
        .accessibilityIdentifier("map.pane")
    }

    private func openState(_ item: FlowItem) -> some View {
        Label(MapText.state(item.state), systemImage: item.state.symbol).font(.footnote.weight(.semibold)).foregroundStyle(color(item.state))
    }

    private func openNote(_ item: FlowItem) -> some View {
        // Once it is read, what it needs has a name.
        let named: FlowNote = if case .needs = item.note, let n = model.detail?.needs, !n.isEmpty { .needs(n) } else { item.note }
        return Text(MapText.note(named)).font(.footnote).foregroundStyle(palette.inkSoft)
    }

    @ViewBuilder private func openBody(_ item: FlowItem, full: Bool = false) -> some View {
        let stops = model.stops
        Text(item.title).font(.title2.weight(.bold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
        // On two lines when one is too narrow, so no word is broken.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { openState(item); openNote(item) }
            VStack(alignment: .leading, spacing: 2) { openState(item); openNote(item).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.bottom, 8)
        switch model.flow {
        case .loading: ProgressView().padding(.vertical, 8)
        case .failed(let e): Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
        case .gone: Text("This automation no longer exists.").font(.footnote).foregroundStyle(palette.inkSoft)
        case .older where item.shapeless || item.isTask || item.remote:
            Text("Open on the computer to see what each step does.").font(.footnote).foregroundStyle(palette.inkSoft).padding(.bottom, 6)
        case .older:
            Text("Open on the computer to see what each step does.").font(.footnote).foregroundStyle(palette.inkSoft).padding(.bottom, 6)
        default: EmptyView()
        }
        if let d = model.detail, !model.problems.isEmpty {
            ProblemView(problems: model.problems, detail: d, computer: model.name(of: item.computer) ?? model.activeName, working: model.working) { Task { await model.turnBackOn() } }
        }
        ForEach(Array(stops.enumerated()), id: \.element.key) { i, s in
            StopRow(stop: s, selected: model.step == s.key, last: i == stops.count - 1, older: { if case .older = model.flow { true } else { false } }(), space: space,
                    detail: model.detail, full: full) {
                model.pick(step: s.key)
            }
            .id(s.key)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { stepHeights[s.key] = $0 }
            if let b = model.bubble, b.at == s.key { bubbleView(b).padding(.bottom, 12) }
        }
        if item.isTask, !item.remote, let answer = model.results[item.id] {
            Text(answer).font(.subheadline).foregroundStyle(palette.inkSoft).textSelection(.enabled).padding(.vertical, 6).accessibilityIdentifier("map.result")
        }
        if !item.remote, item.state != .off || item.isTask {
            Button { Task { await model.run(item) } } label: {
                Text(model.started.contains(item.key) ? "Started" : "Run now").font(.subheadline.weight(.semibold))
                    .foregroundStyle(model.started.contains(item.key) ? palette.inkSoft : palette.accent).frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .disabled(model.started.contains(item.key))
            .accessibilityIdentifier("automations.run")
        }
    }

    // MARK: The message box

    private var box: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let n = model.notice {
                HStack(alignment: .top, spacing: 8) {
                    Text(MapText.notice(n, computer: model.activeName)).font(.footnote).foregroundStyle(noticeIsGood(n) ? palette.success : palette.ink)
                        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    Button { model.clearNotice() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.foregroundStyle(palette.inkSoft)
                        .accessibilityLabel("Close")
                }
                .accessibilityIdentifier("map.notice")
            }
            if let b = model.bubble, b.at == nil || b.at.map({ at in !model.stops.contains { $0.key == at } }) == true { bubbleView(b) }
            if let p = model.proposal { dock(p) }
            // The box keeps to a size that leaves room for the map above it, at any text size.
            Group { tagChips; inputRow }.dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 24))
        .shadow(color: .black.opacity(0.14), radius: 12, y: 3)
        .padding(.horizontal, 10).padding(.bottom, 6)
    }

    private func noticeIsGood(_ n: MapNotice) -> Bool { n == .kept || n == .turnedOn }

    private func bubbleView(_ b: MapBubble) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if b.busy && b.text.isEmpty {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Thinking").font(.subheadline).foregroundStyle(palette.inkSoft) }
            } else if let done = b.settled {
                Text(MapText.notice(done, computer: model.activeName)).font(.subheadline).foregroundStyle(palette.success).frame(maxWidth: .infinity, alignment: .leading)
            } else if !b.text.isEmpty {
                Text(verbatim: b.text).font(.subheadline).foregroundStyle(palette.ink).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
            }
            if b.asks { Text("I need an answer from you in the chat.").font(.footnote).foregroundStyle(palette.inkSoft) }
            HStack {
                if let id = b.chatId {
                    NavigationLink(value: Route.chat(id)) { Text("Open chat").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle()) }
                        .accessibilityIdentifier("map.openChat")
                }
                Spacer()
                if b.busy, b.chatId != nil {
                    Button { model.stop(words: MapText.scope) } label: { Text("Stop").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle()) }
                        .accessibilityIdentifier("map.stopAsking")
                }
                Button { model.clearBubble() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.foregroundStyle(palette.inkSoft).accessibilityLabel("Close")
            }
        }
        .padding(12)
        .background(palette.surface2, in: UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 16))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("map.bubble")
    }

    @ViewBuilder private func dock(_ p: Proposal) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if p.atComputer {
                Text("Part of this is kept on \(model.openComputer.flatMap(model.name(of:)) ?? model.activeName). Keep it there.").font(.footnote).foregroundStyle(palette.ink)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("map.atComputer")
            }
            if let why = p.refused {
                Text(why).font(.footnote).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                Text("Turn it on on \(model.activeName).").font(.footnote).foregroundStyle(palette.inkSoft)
            }
            HStack(spacing: 8) {
                dockButton(p.isNew ? String(localized: "Not now") : String(localized: "Undo"), prominent: false, id: p.isNew ? "map.notNow" : "map.undo") { Task { await model.dismiss() } }
                if !p.atComputer, p.refused == nil {
                    dockButton(p.isNew ? String(localized: "Turn on") : String(localized: "Keep"), prominent: true, id: p.isNew ? "map.turnOn" : "map.keep") {
                        Task { if p.isNew { await model.turnOn() } else { await model.keep() } }
                    }
                    // A button, not a bar, where the screen is wide.
                    .frame(maxWidth: 420)
                }
            }
        }
    }

    private func dockButton(_ title: String, prominent: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Group { if model.working && prominent { ProgressView() } else { Text(title) } }
                .font(.body.weight(.semibold)).foregroundStyle(prominent ? palette.onAccent : palette.ink)
                .padding(.horizontal, 20).frame(maxWidth: prominent ? .infinity : nil, minHeight: 50)
                .background(prominent ? palette.accent : palette.surface2, in: Capsule())
        }
        .buttonStyle(.plain).disabled(model.working)
        .accessibilityIdentifier(id)
    }

    private var tagChips: some View {
        let stepName = model.step.flatMap { k in model.stops.first { $0.key == k } }.map { MapText.name($0.name) }
        return WrapLayout(spacing: 6, lineSpacing: 6) {
            if let k = model.openKey, let item = model.items.first(where: { $0.key == k }) {
                tagChip(item.title, id: "map.tag.open") { model.close() }
            }
            ForEach(Array(tags.list.enumerated()), id: \.offset) { _, t in
                tagChip(tagWord(t.kind, t.value), id: "map.tag.\(t.value)") { model.untag(t.kind) }
            }
            if let stepName { tagChip(String(localized: "at \(stepName)"), id: "map.tag.step") { model.pick(step: model.step ?? "") } }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tagWord(_ kind: FlowTags.Kind, _ value: String) -> String {
        switch kind {
        case .computer: model.name(of: value) ?? value
        case .app: FlowApps.label(value)
        case .kind: FlowKind(rawValue: value).map(MapText.kind) ?? value
        case .state: FlowState(rawValue: value).map(MapText.state) ?? value
        }
    }

    private func tagChip(_ word: String, id: String, remove: @escaping () -> Void) -> some View {
        HStack(spacing: 2) {
            Text(word).font(.subheadline).foregroundStyle(palette.ink).padding(.leading, 10)
            Button(action: remove) { Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(palette.inkSoft).frame(width: 44, height: 44).contentShape(Rectangle()) }
                .accessibilityLabel(String(localized: "Remove \(word)"))
        }
        .background(palette.accent.opacity(0.16), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityIdentifier(id)
    }

    private var inputRow: some View {
        HStack(spacing: 4) {
            ZStack(alignment: .topLeading) {
                // The hint wraps instead of being cut short at the largest text size.
                if text.isEmpty {
                    Text("Ask or change anything").font(.body).foregroundStyle(palette.inkFaint).fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 11).allowsHitTesting(false).accessibilityHidden(true)
                }
                TextField(text: $text, axis: .vertical) { Text("") }
                    .accessibilityLabel("Ask or change anything")
                    .lineLimit(1...4).focused($typing).font(.body).frame(minHeight: 44)
                    .submitLabel(.send).onSubmit(send)
                    .accessibilityIdentifier("map.input")
            }
            .contentShape(Rectangle()).onTapGesture { typing = true }
            if mic {
                ComposerDictationMic(dictation: dictation, draft: $text, allowComputer: true, owner: VoiceSessions.chat("automations-map"), showTalk: {})
            }
            Button(action: send) {
                Image(systemName: "arrow.up.circle.fill").font(.system(size: 30)).foregroundStyle(canSend ? palette.accent : palette.inkFaint).frame(width: 44, height: 44)
            }
            .disabled(!canSend)
            .accessibilityLabel("Send")
            .accessibilityIdentifier("map.send")
        }
    }

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && model.bubble?.busy != true }

    private func send() {
        guard canSend else { return }
        let t = text
        text = ""
        typing = false
        Task { await model.ask(t, words: MapText.scope) }
    }
}

// MARK: - A row

/// One automation: its name, kind, state (an icon and a word, never colour alone) and when it runs or what it is doing.
private struct MapRow: View {
    let item: FlowItem
    let selected: Bool
    let space: String
    let computerName: String
    var onTap: () -> Void
    @Environment(\.palette) private var palette

    private var color: Color {
        switch item.state {
        case .needs: palette.attention
        case .running: palette.success
        case .waiting: palette.warning
        case .off, .ready: palette.inkSoft
        }
    }

    var body: some View {
        Button(action: onTap) {
            HStack(alignment: .top, spacing: 0) {
                // The words of the row, as wide as the widest of them: a line starts to the right of all of it.
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: item.kind.symbol).font(.system(size: 13)).foregroundStyle(palette.inkFaint).frame(width: 22).accessibilityHidden(true)
                        Text(item.title).font(.body.weight(.medium)).foregroundStyle(palette.ink).multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        stateLabel
                        whenText
                    }
                    .padding(.leading, 32)
                }
                .lineStart(item.key, apps: item.apps, running: item.state == .running && !item.remote, space: space)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .padding(.vertical, 6)
            .opacity(item.remote ? 0.55 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("map.row")
    }

    @ViewBuilder private var stateLabel: some View {
        if item.state != .ready { Label(MapText.state(item.state), systemImage: item.state.symbol).font(.footnote.weight(.semibold)).foregroundStyle(color) }
    }

    @ViewBuilder private var whenText: some View {
        if !whenWords.isEmpty { Text(whenWords).font(.footnote).foregroundStyle(palette.inkFaint).fixedSize(horizontal: false, vertical: true) }
    }

    /// When it runs or what it is doing, without saying again what the state and the kind already say.
    private var whenWords: String {
        if item.remote, let asOf = item.asOf { return MapText.asOf(asOf) }
        var parts: [String] = []
        let sameAsState: Bool = {
            switch (item.note, item.state) {
            case (.running(nil), .running), (.off, .off): true
            default: false
            }
        }()
        if !sameAsState { parts.append(MapText.note(item.note)) }
        if let n = item.next {
            let sameAsKind: Bool = {
                if case .starts(.words(let w)) = n {
                    switch (w, item.kind) {
                    case (.onSchedule, .scheduled), (.whenYouStartIt, .hand): return true
                    default: return false
                    }
                }
                return false
            }()
            if !sameAsKind { parts.append(MapText.next(n)) }
        }
        return parts.joined(separator: " · ")
    }

    private var spoken: String {
        let apps = item.apps.map(FlowApps.label)
        return ([item.title, MapText.kind(item.kind), MapText.state(item.state), whenWords].filter { !$0.isEmpty } + (apps.isEmpty ? [] : [apps.formatted(.list(type: .and))])).joined(separator: ", ")
    }
}
