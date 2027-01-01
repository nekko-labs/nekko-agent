import NekkoKit
import NekkoProtocol
import SwiftUI

/// All, Cloud or Local over a model list, after the desktop picker's Model source group. Every side stays
/// on offer; an empty one says so in the list.
struct ModelScopeTabs: View {
    @Binding var scope: ModelScope

    var body: some View {
        PillSwitch(options: ModelScope.allCases.map { .init(value: $0, title: Text($0.title), id: "modelPicker.scope.\($0.rawValue)") },
                   selection: scope, height: 32) { scope = $0 }
            .accessibilityLabel("Model source")
            .accessibilityIdentifier("modelPicker.scope")
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 8)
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
                    .font(.footnote)
            }
            .foregroundStyle(palette.inkSoft)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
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

// MARK: - The page both pickers share

/// A model picker's page (nekko-brain phone-model-picker-design.html): the title and Done, a list on the
/// app's own paper, and a foot that stays in reach.
struct ModelPage<Top: View, Rows: View, Foot: View>: View {
    var done: () -> Void
    @ViewBuilder var top: Top
    @ViewBuilder var rows: Rows
    @ViewBuilder var foot: Foot
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Model").font(.title3.weight(.semibold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 12)
                Button("Done", action: done)
                    .font(.body.weight(.semibold)).foregroundStyle(palette.accent)
                    .buttonStyle(.plain).frame(minWidth: 44, minHeight: 44)
            }
            .padding(.horizontal, 20).padding(.top, 16)
            top.padding(.horizontal, 20)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) { rows }
                    .padding(.horizontal, 8).padding(.bottom, 20)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { foot }
        .background(palette.paper.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .presentationBackground(palette.paper)
    }
}

/// The raised foot of a picker; nothing when it has nothing to say.
struct ModelPageFoot<Content: View>: View {
    @ViewBuilder var content: Content
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 16) { content }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24, style: .continuous).fill(palette.surface)
                    .shadow(color: .black.opacity(0.14), radius: 12, y: -4)
                    .ignoresSafeArea(edges: .bottom)
            }
    }
}

/// A heading over a stretch of models: a provider or account, with what tells it apart beside it.
struct ModelHeading: View {
    let title: Text
    var caption: String?
    @Environment(\.palette) private var palette

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 8) { words }
            VStack(alignment: .leading, spacing: 2) { words }
        }
        .padding(.horizontal, 12).padding(.top, 20).padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var words: some View {
        title.font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
        if let caption { Text(caption).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle) }
    }
}

/// One model. The picked one carries the accent, a tint and a check.
struct ModelRow<Trailing: View>: View {
    let name: String
    var detail: String?
    /// Why it can't be picked, or what the plan charges for it: its own line.
    var why: String?
    var whyId = ""
    let selected: Bool
    var blocked = false
    var pick: () -> Void
    @ViewBuilder var trailing: Trailing
    @Environment(\.palette) private var palette

    var body: some View {
        Button(action: pick) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(selected ? .body.weight(.semibold) : .body)
                        .foregroundStyle(blocked ? palette.inkFaint : selected ? palette.accent : palette.ink)
                    if let detail, !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(palette.inkSoft) }
                    if let why {
                        Text(why).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(whyId)
                    }
                }
                Spacer(minLength: 8)
                trailing.font(.footnote.monospacedDigit()).foregroundStyle(palette.inkSoft).lineLimit(1)
                if selected {
                    Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent).accessibilityHidden(true)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background { if selected { RoundedRectangle(cornerRadius: 14, style: .continuous).fill(palette.accent.opacity(0.14)) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(blocked)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The usage limits of the account the chat will use: each window that counts for the model, how much of it
/// is spent and when it resets.
struct PickerLimits: View {
    let title: String
    var plan: String?
    let windows: [ProviderLimits.Window]
    @Environment(\.palette) private var palette

    var body: some View {
        if !windows.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                    if let plan { Text(plan).font(.footnote).foregroundStyle(palette.inkSoft) }
                }
                .lineLimit(1).truncationMode(.middle)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 20), GridItem(.flexible())], alignment: .leading, spacing: 12) {
                    ForEach(windows) { window($0) }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("modelPicker.limits")
        }
    }

    private func window(_ w: ProviderLimits.Window) -> some View {
        let line = LimitLine(window: w)
        let tone = palette.limitTone(line.level)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(line.shortLabel).foregroundStyle(palette.inkSoft).lineLimit(1)
                Spacer(minLength: 4)
                Text("\(line.percent)%").fontWeight(.semibold).monospacedDigit()
                    .foregroundStyle(line.level == .quiet ? palette.ink : tone)
            }
            .font(.footnote)
            ThinBar(fraction: Double(line.percent) / 100, tint: tone, height: 3).accessibilityHidden(true)
            if let words = Self.resets(w.resetAt) { Text(words).font(.caption).foregroundStyle(palette.inkSoft).lineLimit(1) }
        }
        .accessibilityElement(children: .combine)
    }

    /// "Resets 13:30" today, "Resets Thu 13:30" this week, "Resets 4 Jan" after that.
    static func resets(_ at: Int64?, now: Date = Date()) -> String? {
        guard let at, at > 0 else { return nil }
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        let words = Calendar.current.isDate(date, inSameDayAs: now) ? date.formatted(date: .omitted, time: .shortened)
            : date.timeIntervalSince(now) < 6 * 86_400 ? date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
            : date.formatted(.dateTime.month(.abbreviated).day())
        return String(localized: "Resets \(words)")
    }
}

// MARK: - A computer's models

/// Each provider's catalog as the picker lists it, worked out again only when the catalog or what stays out changes.
@MainActor
private final class ModelCatalogs {
    private struct CurateInput: Equatable { let models: [ModelInfo]; let local: Bool; let keep: Set<String> }
    private var folded: [String: LastAnswer<[ModelInfo], [ModelSnapshots.Fold]>] = [:]
    private var curated: [String: LastAnswer<CurateInput, (featured: [ModelInfo], more: [ModelInfo])>] = [:]

    func folds(_ provider: String, _ models: [ModelInfo]) -> [ModelSnapshots.Fold] {
        folded[provider, default: .init()].of(models) { ModelSnapshots.fold(models.map(\.id)) }
    }

    func curated(_ provider: String, _ models: [ModelInfo], local: Bool, keep: Set<String>) -> (featured: [ModelInfo], more: [ModelInfo]) {
        curated[provider, default: .init()].of(CurateInput(models: models, local: local, keep: keep)) {
            ModelCuration.curate(models, local: local, keep: keep)
        }
    }
}

/// Every enabled provider's models on the computer, in the desktop picker's order: Recent and Starred, then
/// Cloud and Local, each provider showing its current models with the rest behind Show N more. A search lists
/// everything, with tabs to narrow it to the cloud APIs or the local model servers. The foot holds the picked
/// model's effort and its account's usage limits.
struct ModelPicker: View {
    let selected: (String?, String?)
    var effort: Effort? = nil
    var setEffort: ((Effort) -> Void)? = nil
    var pick: (String, String) -> Void
    @Environment(ComputersStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var inspected: ModelInfo?
    @State private var query = ""
    @FocusState private var searching: Bool
    @State private var scope = ModelScope.all
    /// Which Claude account the switch shows, once the user taps one.
    @State private var viewing: String?
    /// Models whose dated snapshots are showing (`provider::model`).
    @State private var unfolded: Set<String> = []
    /// Providers whose models are all showing.
    @State private var expanded: Set<String> = []
    /// Reading a long catalog's names takes a while, and the list redraws as the effort moves (#5956).
    @State private var catalogs = ModelCatalogs()

    var body: some View {
        let recent = recent
        ModelPage(done: { dismiss() }) {
            search
            if !query.isEmpty { ModelScopeTabs(scope: $scope) }
        } rows: {
            if query.isEmpty {
                pinned("Recent", recent, id: "recent")
                pinned("Starred", favorites.filter { !recent.contains($0) }, id: "starred")
            }
            if groups.isEmpty && scope != .all {
                Group {
                    if scope == .local { Text("No local model servers on this computer.") } else { Text("No cloud providers on this computer.") }
                }
                .font(.subheadline).foregroundStyle(palette.inkSoft).padding(12)
                .accessibilityIdentifier("modelPicker.emptyScope")
            }
            if query.isEmpty {
                ForEach([ModelScope.cloud, .local]) { side in
                    let theirs = side.groups(store.modelGroups)
                    if !theirs.isEmpty {
                        Text(side.title).font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                            .padding(.horizontal, 12).padding(.top, 28)
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("modelPicker.side.\(side.rawValue)")
                        sections(theirs)
                    }
                }
            } else {
                sections(groups)
            }
        } foot: {
            // The keyboard takes its room while someone searches.
            if !searching { foot }
        }
        .pawRefreshable { await store.loadAllModels(force: true); await store.loadAllLimits() }
        .onChange(of: query.isEmpty) { _, empty in if empty { scope = .all } }
        .sheet(item: $inspected) { LocalModelDetails(computer: store.activeId, model: $0) }
        .watchingProvider(selected.0)
        .task(id: [store.activeId, store.conn == .online ? "online" : nil]) {
            await store.loadAllModels()
            // Once per opening, for the models a spent limit blocks; the picked account stays live.
            await store.loadAllLimits()
        }
    }

    private var search: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.inkFaint).accessibilityHidden(true)
            TextField("Search models", text: $query, prompt: Text("Search models").foregroundStyle(palette.inkFaint))
                .foregroundStyle(palette.ink).tint(palette.accent)
                .focused($searching)
                .autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                .accessibilityIdentifier("modelPicker.search")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkSoft)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).padding(.trailing, -14)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 14).frame(minHeight: 44)
        .background(Capsule().fill(palette.ink.opacity(0.08)))
        .contentShape(Capsule()).onTapGesture { searching = true }
        .padding(.top, 4).padding(.bottom, 8)
    }

    @ViewBuilder private var foot: some View {
        let levels = setEffort == nil ? nil : catalogEffort(store, selected.0, selected.1).flatMap { $0.levels.isEmpty ? nil : $0 }
        let account = selected.0.flatMap { id in store.providers.first { $0.id == id } }
        let limits = selected.0.flatMap { store.limits[$0] }
        let windows = limits?.windows(covering: selected.1) ?? []
        if levels != nil || !windows.isEmpty {
            ModelPageFoot {
                if let levels, let setEffort {
                    PickerEffort(modelEffort: levels, effort: effort, set: setEffort).id([selected.0, selected.1])
                }
                PickerLimits(title: account.map { $0.isClaudeLogin ? $0.shortName : $0.label } ?? "",
                             plan: (account?.account?.plan ?? limits?.planType)?.capitalized, windows: windows)
                    .padding(.top, levels == nil ? 8 : 0)
            }
            .animation(.easeOut(duration: 0.2), value: windows)
        }
    }

    /// A group of picked-out models above the providers; nothing when it is empty.
    @ViewBuilder private func pinned(_ title: LocalizedStringKey, _ keys: [String], id: String) -> some View {
        if !keys.isEmpty {
            ModelHeading(title: Text(title)).accessibilityIdentifier("modelPicker.\(id)")
            ForEach(keys, id: \.self) { key in
                let pm = split(key)
                row(pm.0, pm.1, store.models[pm.0]?.first { $0.id == pm.1 }?.name ?? pm.1,
                    provider: store.providers.first { $0.id == pm.0 }?.shortName)
            }
        }
    }

    private func sections(_ groups: [ModelGroup]) -> some View {
        ForEach(ModelSection.of(groups, viewing: viewing, selectedProvider: selected.0, searching: !query.isEmpty)) { section in
            switch section {
            case .provider(let g):
                // One Claude login can be a personal plan and an organization seat: each names itself (#2488).
                ModelHeading(title: Text(g.provider.accountTitle), caption: g.provider.accountCaption)
                    .accessibilityIdentifier("modelPicker.provider.\(g.provider.id)")
                groupContent(g)
            case .accounts(let logins, let shown):
                ModelHeading(title: Text(verbatim: "Claude"))
                accountSwitch(logins, shown: shown)
                groupContent(shown)
            }
        }
    }

    private var favorites: [String] {
        scope.favorites(store.defaults.favoriteModels, providers: store.providers).filter { key in
            let (provider, model) = split(key)
            return store.models[provider]?.contains { $0.id == model } == true
        }
    }
    /// The five models used last in this computer's chats that it still offers.
    private var recent: [String] {
        Array(ModelCuration.recent(store.summaries).lazy.filter { key in
            let pm = split(key)
            return store.models[pm.0]?.contains { $0.id == pm.1 } == true && store.providers.contains { $0.id == pm.0 && $0.enabled }
        }.prefix(5))
    }
    private var groups: [ModelGroup] { scope.groups(store.modelGroups) }

    /// One provider's models, or why there are none yet.
    @ViewBuilder private func groupContent(_ g: ModelGroup) -> some View {
        // The picked account's limits are in the foot; another one says so here only as it runs out.
        if g.id != selected.0, let line = LimitLine.tightest(store.limits[g.id]), line.level != .quiet {
            LimitLineView(line: line).padding(.horizontal, 12)
        }
        if let e = g.error {
            Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.warning).padding(12)
        } else if let models = g.models {
            // A search for the account's email or name lists all of that account's models.
            let account = g.provider.accountMatches(query)
            let shown = models.filter { query.isEmpty || account || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
            let local = g.provider.isLocal
            if shown.isEmpty { Text("No models").font(.footnote).foregroundStyle(palette.inkSoft).padding(12) }
            if query.isEmpty {
                // Dated snapshots fold under the model they pin; a search lists every id.
                let byId = Dictionary(shown.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                let folds = catalogs.folds(g.provider.id, shown)
                let foldOf = Dictionary(folds.map { ($0.main, $0) }, uniquingKeysWith: { a, _ in a })
                let curated = catalogs.curated(g.provider.id, folds.compactMap { byId[$0.main] }, local: local, keep: kept(g.provider.id, folds))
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
                        Text(all ? String(localized: "Show fewer") : String(localized: "Show \(curated.more.count) more"))
                            .font(.subheadline.weight(.medium)).foregroundStyle(palette.inkSoft).padding(.horizontal, 12)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("modelPicker.more.\(g.provider.id)")
                }
            } else {
                ForEach(shown) { m in row(g.provider.id, m.id, m.name, loaded: m.loaded, meta: meta(m, local: local)) }
            }
        } else {
            ProgressView().padding(12)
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

    /// The desktop's account slider: one side per Claude login ("Personal · Max", "Acme Inc · Team"),
    /// and under it the email and which account the one on show is. A side shows that account's
    /// models; when the pick is on another of these accounts it moves to the same model there
    /// and closes, as on the desktop.
    private func accountSwitch(_ logins: [ModelGroup], shown: ModelGroup) -> some View {
        let labels = PublicProvider.accountTabLabels(logins.map(\.provider))
        return VStack(alignment: .leading, spacing: 6) {
            ScrollViewReader { scroll in
                ScrollView(.horizontal) {
                    PillSwitch(options: logins.map { g in
                        .init(value: g.id, title: Text(verbatim: labels[g.id] ?? g.provider.label), id: "modelPicker.accounts.\(g.id)")
                    }, selection: shown.id, height: 32) { id in
                        guard let tapped = logins.first(where: { $0.id == id }) else { return }
                        viewing = id
                        if let target = ModelSection.switchTo(logins, tapped: tapped, selected: selected), let model = selected.1 {
                            pick(target, model)
                            if setEffort == nil { dismiss() }
                        }
                    }
                    .accessibilityLabel("Claude account")
                    .accessibilityIdentifier("modelPicker.accounts")
                }
                .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .clipShape(Capsule())
                // The account on show stays whole in view, also when the pick moves to it from Recent.
                .onAppear { scroll.scrollTo(shown.id, anchor: .center) }
                .onChange(of: shown.id) { _, id in withAnimation(.easeOut(duration: 0.2)) { scroll.scrollTo(id, anchor: .center) } }
            }
            if let who = shown.provider.accountWhoLine {
                Text(who).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(1).truncationMode(.middle)
                    .padding(.horizontal, 4)
                    .accessibilityIdentifier("modelPicker.account.\(shown.id)")
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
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
        let state = ClaudePlan.rowState(modelId: m, plan: plan, limits: store.limits[p], now: ms)
        if let words = state.words(now: now) { return (words.label, words.detail, state.blocked) }
        guard let plan, let note = ClaudePlan.note(modelId: m, plan: plan, now: ms) else { return (nil, nil, false) }
        return (note.label, note.detail(plan: plan), false)
    }

    /// `provider` names the account beside a starred model, so the same model starred on two Claude accounts reads apart.
    private func row(_ p: String, _ m: String, _ name: String, loaded: Bool = false, provider: String? = nil, meta: String? = nil) -> some View {
        let plan = planWords(p, m)
        let local = store.providers.first { $0.id == p }?.isLocal == true || p.hasPrefix("computer:")
        let title = local ? shortLocalName(name) : name
        return HStack(spacing: 0) {
            ModelRow(name: title, detail: [!local && name != m ? m : nil, provider].compactMap { $0 }.joined(separator: " · "),
                     // The desktop shows this on hover; a phone has none, so it sits under the name.
                     why: plan.detail, whyId: "modelPicker.planDetail.\(m)",
                     selected: selected.0 == p && selected.1 == m, blocked: plan.blocked) {
                // The account slider follows the pick, also from Recent after looking at another account.
                viewing = nil
                pick(p, m)
                if setEffort == nil { dismiss() }
            } trailing: {
                if plan.blocked, let blocked = plan.note {
                    Text(blocked).foregroundStyle(palette.danger).accessibilityIdentifier("modelPicker.blocked.\(m)")
                } else if let note = plan.note {
                    // In place of the context, as the desktop puts it in place of the price.
                    Text(note).accessibilityIdentifier("modelPicker.planNote.\(m)")
                } else if !local, let meta {
                    // Size or context (#2925): only what the provider reported.
                    Text(verbatim: meta)
                }
                if store.defaults.defaultProviderId == p && store.defaults.defaultModelId == m {
                    Text("Default").foregroundStyle(palette.accent)
                }
                if loaded { Text("Loaded").foregroundStyle(palette.success) }
            }
            if local, let model = store.models[p]?.first(where: { $0.id == m }) {
                Button { inspected = model } label: {
                    Image(systemName: p == engineProviderId ? "slider.horizontal.3" : "info.circle").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(palette.inkSoft)
                .accessibilityLabel(p == engineProviderId ? Text("Configure: \(title)") : Text("Model details: \(title)"))
                .accessibilityIdentifier(p == engineProviderId ? "modelPicker.configure" : "modelPicker.info")
            }
        }
    }
}

private func shortLocalName(_ name: String) -> String {
    let leaf = String(name.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last ?? Substring(name))
    return leaf.lowercased().hasSuffix(".gguf") ? String(leaf.dropLast(5)) : leaf
}

private struct LocalModelDetails: View {
    let computer: String?
    let model: ModelInfo
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss

    private var facts: some View {
        ForEach(fields, id: \.0) { label, value in
            if let value, !value.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text(label).font(.footnote).foregroundStyle(palette.inkSoft)
                    Text(verbatim: value).textSelection(.enabled)
                }
            }
        }
    }

    private var fields: [(String, String?)] {
        let d = model.details, c = model.loadSettings
        let path = d["path"] ?? (model.id.contains("/") || model.id.contains("\\") ? model.id : nil)
        let active = d["activeParams"] ?? d["activeParameters"] ?? d["active_params"]
        let quant = d["quantization"] ?? d["quantization_level"] ?? d["quant"]
        let spec = c["speculative"].flatMap { Bool($0) }.map { $0 ? String(localized: "On") : String(localized: "Off") }
        return [
            (String(localized: "Parameters"), model.parameters ?? d["parameter_size"]),
            (String(localized: "Active parameters"), active),
            (String(localized: "Context window"), model.contextLength?.formatted()),
            (String(localized: "Configured context"), c["contextTokens"]),
            (String(localized: "Quantization"), quant),
            (String(localized: "GPU layers"), c["gpuLayers"]),
            (String(localized: "KV cache"), c["kvCacheDtype"]),
            (String(localized: "Parallel slots"), c["parallelSlots"]),
            (String(localized: "Draft model"), c["draftModelId"]),
            (String(localized: "Speculative decoding"), spec),
            (String(localized: "File size"), model.sizeBytes.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) }),
            (String(localized: "File path"), path),
            (String(localized: "Model ID"), path == model.id ? nil : model.id),
        ]
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text(shortLocalName(model.name)).font(.headline)
                    Spacer()
                    Button("Done") { dismiss() }.frame(minHeight: 44)
                }
                if model.providerId == engineProviderId {
                    ModelSetupEditor(model: model.id, computer: computer) { facts }
                } else { facts }

            }
            .frame(maxWidth: .infinity, alignment: .leading).padding().foregroundStyle(palette.ink)
        }
        .presentationDetents(model.providerId == engineProviderId ? [.large] : [.medium, .large]).presentationDragIndicator(.visible)
    }
}
