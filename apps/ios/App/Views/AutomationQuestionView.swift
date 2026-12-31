import NekkoKit
import NekkoProtocol
import SwiftUI

/// The automations that wait for a yes, on top of the Automations list (#5806).
struct WaitingAutomationsSection: View {
    let runs: [WaitingAutomation]
    @Environment(\.palette) private var palette

    var body: some View {
        Section {
            ForEach(runs) { run in
                NavigationLink(value: Route.automationQuestion(run.runId)) {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(palette.warning)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(run.title).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                            if !run.step.isEmpty {
                                Text(run.step).font(.footnote).foregroundStyle(palette.inkSoft).lineLimit(3)
                            }
                            Text("See what it asks").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent).padding(.top, 2)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .accessibilityIdentifier("automations.waiting")
            }
        } header: { SectionTitle(String(localized: "Needs you")) }
    }
}

extension WaitingAutomation {
    var title: String { name.isEmpty ? String(localized: "An automation") : name }
}

/// What one run asks before it goes on: all of it, then yes or not now (#5806).
/// The answer names the exact question on screen, and what is on screen never
/// changes by itself: a new question is shown only when the person asks for it.
struct AutomationQuestionView: View {
    let runId: String
    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var model: WaitingAutomationsModel?
    /// The question on screen: what an answer is given to.
    @State private var shown: WaitingAutomation?
    @State private var text = ""
    @State private var busy = false
    @State private var failed: String?
    @State private var over: WaitingAutomation.Reply?
    @State private var file: WaitingAutomation.File?
    @FocusState private var editing: Bool

    private var computer: String { store.active?.name ?? String(localized: "your computer") }
    private var now: WaitingAutomation? { model?.runs.first { $0.runId == runId } }
    /// It asks about something else now than what is on screen.
    private var moved: Bool { shown.map { s in now.map { $0.hash != s.hash } ?? false } ?? false }

    var body: some View {
        Group {
            if let over {
                ended(over)
            } else if let shown {
                question(shown)
            } else if model?.supported == false {
                note(String(localized: "Answer it on \(computer)"),
                     String(localized: "Answering from a phone needs a newer Nekko Agent on \(computer)."))
            } else if let e = model?.error {
                VStack(spacing: 12) {
                    note(String(localized: "Couldn’t read the question"), e)
                    Button("Try again") { Task { await read() } }.buttonStyle(.bordered)
                }
            } else if model?.loaded == true {
                ended(.answered)
            } else {
                ProgressView().accessibilityIdentifier("question.loading")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .appBackground()
        .navigationTitle(shown?.title ?? String(localized: "Automation"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if model == nil { model = WaitingAutomationsModel(store: store) }
            model?.follow()
            await read()
        }
        .onDisappear { model?.unfollow() }
        .onChange(of: model?.runs) { _, _ in follow() }
        .alert("Your answer didn’t go through", isPresented: Binding(get: { failed != nil }, set: { if !$0 { failed = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failed ?? "") }
        .fullScreenCover(item: $file) { f in
            if let model, let shown {
                PreviewWindow(link: WaitingAutomationsModel.link(f), sessionId: shown.runId, loader: model.files(of: shown))
            }
        }
    }

    private func read() async {
        await model?.load()
        follow()
    }

    /// The first question shows by itself. After that a new one waits to be looked at, and one that is gone says so.
    private func follow() {
        guard over == nil, model?.loaded == true, model?.error == nil else { return }
        if shown == nil { show(now) } else if now == nil, !busy { over = .answered }
    }

    private func show(_ q: WaitingAutomation?) {
        shown = q
        text = q?.text ?? ""
        editing = false
    }

    private func question(_ q: WaitingAutomation) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Label("Waiting for you", systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote.weight(.semibold)).foregroundStyle(palette.warning)
                Text(q.step.isEmpty ? String(localized: "It needs your yes") : q.step)
                    .font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                    .accessibilityAddTraits(.isHeader)
                if q.changed {
                    Text("A file changed after it asked, so it asks again.").font(.subheadline).foregroundStyle(palette.inkSoft)
                }
                if q.editable && q.block == nil {
                    TextEditor(text: $text)
                        .focused($editing)
                        .scrollContentBackground(.hidden)
                        .font(.body).foregroundStyle(palette.ink)
                        .frame(minHeight: 220)
                        .padding(10)
                        .background(palette.surface, in: .rect(cornerRadius: 12))
                        .disabled(busy || moved)
                        .accessibilityLabel("What it will use")
                        .accessibilityIdentifier("question.edit")
                } else if !q.text.isEmpty {
                    Text(verbatim: q.text)
                        .font(.body).foregroundStyle(palette.ink).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .background(palette.surface, in: .rect(cornerRadius: 12))
                        .accessibilityIdentifier("question.text")
                }
                ForEach(q.files) { f in fileRow(f) }
                if let when = q.expiresAt {
                    Text("Nothing more happens until you answer. Without an answer it stops on \(Date(timeIntervalSince1970: Double(when) / 1000), format: .dateTime.weekday(.wide).month().day().hour().minute()).")
                        .font(.footnote).foregroundStyle(palette.inkSoft)
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) { answers(q) }
    }

    private func fileRow(_ f: WaitingAutomation.File) -> some View {
        Button { file = f } label: {
            HStack(spacing: 10) {
                Image(systemName: f.block == nil ? "doc.text" : "eye.slash").foregroundStyle(palette.inkSoft).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: f.name).font(.subheadline.weight(.medium)).foregroundStyle(palette.ink).multilineTextAlignment(.leading)
                    Text(ByteCountFormatter.string(fromByteCount: f.size, countStyle: .file)).font(.caption).foregroundStyle(palette.inkSoft)
                }
                Spacer(minLength: 8)
                if f.block == nil { Text("Open").font(.footnote.weight(.semibold)).foregroundStyle(palette.accent) }
            }
            .padding(.horizontal, 14).frame(minHeight: 52)
            .background(palette.surface, in: .rect(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(f.block != nil || moved)
        .accessibilityIdentifier("question.file")
    }

    @ViewBuilder private func answers(_ q: WaitingAutomation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if moved {
                Text("What it asks about has changed. Look again before you answer.")
                    .font(.subheadline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                Button { show(now) } label: { Text("Look again").foregroundStyle(palette.onAccent).frame(maxWidth: .infinity, minHeight: 32) }
                    .buttonStyle(.borderedProminent).tint(palette.accent)
                    .accessibilityIdentifier("question.look")
            } else {
                if let why = q.block {
                    Label(reason(why), systemImage: "eye.slash")
                        .font(.subheadline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("question.blocked")
                }
                HStack(spacing: 10) {
                    Button { answer(q, yes: false) } label: { Text("Not now").frame(maxWidth: .infinity, minHeight: 32) }
                        .buttonStyle(.bordered).tint(palette.ink)
                        .accessibilityIdentifier("question.no")
                    if q.block == nil {
                        Button { answer(q, yes: true) } label: {
                            Group { if busy { ProgressView() } else { Text("Yes, go on").foregroundStyle(palette.onAccent) } }.frame(maxWidth: .infinity, minHeight: 32)
                        }
                        .buttonStyle(.borderedProminent).tint(palette.accent)
                        .disabled(q.editable && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("question.yes")
                    }
                }
                .disabled(busy)
            }
        }
        .padding(16)
        .background(.bar)
    }

    private func reason(_ why: WaitingAutomation.Block) -> String {
        switch why {
        case .hidden:
            return String(localized: "Part of this looks like a password or key, so it stays on \(computer). You can’t say yes to it from here. Answer it on \(computer).")
        case .size:
            return String(localized: "A file is too big to show here in full, so you can’t say yes from here. Answer it on \(computer).")
        case .kind(let name):
            return String(localized: "This phone can’t open \(name), so you can’t say yes from here. Answer it on \(computer).")
        case .other:
            return String(localized: "This phone can’t show all of it, so you can’t say yes from here. Answer it on \(computer).")
        }
    }

    private func answer(_ q: WaitingAutomation, yes: Bool) {
        guard let model, !busy, !moved else { return }
        editing = false
        busy = true
        Task {
            do {
                switch try await model.answer(q, yes: yes, text: text) {
                case .counted:
                    Haptics.done()
                    dismiss()
                case .changed: break // The question there now is read again: `moved` says so.
                case let reply: over = reply
                }
            } catch {
                failed = error.localizedDescription
                await model.load()
            }
            busy = false
            follow()
        }
    }

    private func ended(_ why: WaitingAutomation.Reply) -> some View {
        note(why == .expired ? String(localized: "Its time to answer has passed") : String(localized: "It’s no longer waiting"),
             why == .expired ? String(localized: "It did not go on.") : String(localized: "It was already answered, or it stopped."))
    }

    private func note(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 8) {
            Text(title).font(.headline).foregroundStyle(palette.ink)
            Text(detail).font(.subheadline).foregroundStyle(palette.inkSoft)
        }
        .multilineTextAlignment(.center).padding(24)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("question.note")
    }
}
