import NekkoKit
import NekkoProtocol
import SwiftUI

/// Next up (#5368): the paired computer's own to-dos and notes, the ones its
/// Next up panel keeps. Add, tick off, edit and delete them here; every change
/// goes straight to the computer (`notebook:update`) and the screen follows
/// changes made anywhere else (`notebook:changed`). The order is the desktop's:
/// open to-dos in the order added, then done ones, newest done first; notes
/// newest edited first. A delete can be undone for a few seconds.
struct NextUpView: View {
    var panelIsOpen = true
    var close: (() -> Void)? = nil

    enum Tab: String, Hashable { case todos, notes }

    @Environment(ComputersStore.self) private var store
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion
    @AccessibilityFocusState private var closeFocused: Bool
    @State private var model: NextUpModel?
    @State private var tab: Tab = .todos
    @State private var newTodo = ""
    @State private var newNote = ""
    /// Words being edited in place, by item id; saved on Return (to-dos) or when the field is left.
    @State private var drafts: [String: String] = [:]
    @FocusState private var focus: Field?
    @State private var deleted: Deleted?
    @State private var failed: String?

    enum Field: Hashable {
        case newTodo, newNote
        case todo(String), note(String)
    }

    struct Deleted: Equatable {
        let item: NotebookItem
        let at: Date
    }

    private var computer: String { store.active?.name ?? String(localized: "your computer") }

    var body: some View {
        if let close {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Text("Next up").font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close Next up")
                    .accessibilityIdentifier("nextUp.close")
                    .accessibilityFocused($closeFocused)
                }
                .foregroundStyle(palette.ink)
                .padding(.leading, 20)
                .padding(.trailing, 8)
                notebook
            }
            .onChange(of: panelIsOpen, initial: true) { _, open in
                if open { closeFocused = true }
            }
        } else {
            notebook
                .navigationTitle("Next up")
                .navigationBarTitleDisplayMode(.inline)
        }
    }

    private var notebook: some View {
        List {
            Section {
                Picker("Show", selection: $tab) {
                    Text("To-dos").tag(Tab.todos)
                    Text("Notes").tag(Tab.notes)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("nextUp.tab")
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
            }
            if let model {
                if let e = model.error {
                    Label(e, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(palette.danger)
                        .listRowBackground(Color.clear)
                        .accessibilityIdentifier("nextUp.error")
                }
                switch tab {
                case .todos: todos(model)
                case .notes: notes(model)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background { if close == nil { AppBackdrop() } }
        .overlay { if model?.loaded != true { ProgressView() } }
        .pawRefreshable { await model?.load() }
        .safeAreaInset(edge: .bottom) { undoLine }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model?.book)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: deleted)
        .task(id: LoadKey(computer: store.activeId, visible: panelIsOpen)) {
            guard panelIsOpen else { return }
            if model == nil { model = NextUpModel(store: store) }
            model?.start()
            await model?.load()
        }
        // Back on line (or another computer): read it again, as when the screen appears.
        .onChange(of: store.conn) { _, conn in
            if panelIsOpen && conn == .online { Task { await model?.load() } }
        }
        .onChange(of: panelIsOpen) { _, visible in
            guard !visible else { return }
            commit(focus)
            focus = nil
            model?.stop()
        }
        .onDisappear { model?.stop() }
        .onChange(of: focus) { old, _ in commit(old) }
        .alert("Couldn’t change it", isPresented: Binding(get: { failed != nil }, set: { if !$0 { failed = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(failed ?? "") }
    }

    private struct LoadKey: Equatable {
        let computer: String?
        let visible: Bool
    }

    private var rowBackground: Color? { close == nil ? nil : .clear }

    // MARK: To-dos

    @ViewBuilder private func todos(_ model: NextUpModel) -> some View {
        Section {
            HStack(spacing: 12) {
                Image(systemName: "plus").foregroundStyle(palette.inkFaint).frame(width: 24).accessibilityHidden(true)
                TextField("Add a to-do", text: $newTodo)
                    .focused($focus, equals: .newTodo)
                    .submitLabel(.done)
                    .onSubmit { addTodo(model) }
                    .accessibilityIdentifier("nextUp.addTodo")
            }
            .frame(minHeight: 44)
            .listRowBackground(rowBackground)
            if model.loaded && model.todos.isEmpty {
                Text("No to-dos yet.").font(.subheadline).foregroundStyle(palette.inkSoft)
                    .accessibilityIdentifier("nextUp.todos.empty")
                    .listRowBackground(rowBackground)
            }
            ForEach(model.todos) { t in todoRow(model, t) }
        }
    }

    private func todoRow(_ model: NextUpModel, _ t: NotebookTodo) -> some View {
        HStack(spacing: 12) {
            Button {
                Haptics.tap()
                act { try await model.toggle(t.id) }
            } label: {
                Image(systemName: t.done ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(t.done ? palette.success : palette.inkFaint)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, -10)
            .accessibilityLabel(t.done ? Text("Mark \(t.text) not done") : Text("Mark \(t.text) done"))
            .accessibilityIdentifier("nextUp.todo.check")
            if drafts[t.id] != nil {
                // Editing: one line, Return saves (a to-do is a line; Return never adds another).
                TextField("To-do", text: draft(t.id, t.text))
                    .focused($focus, equals: .todo(t.id))
                    .submitLabel(.done)
                    .onSubmit { focus = nil }
                    .accessibilityIdentifier("nextUp.todo.field")
            } else {
                Text(t.text)
                    .strikethrough(t.done, color: palette.inkFaint)
                    .foregroundStyle(t.done ? palette.inkSoft : palette.ink)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { startEditing(t) }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint("Edit")
                    .accessibilityIdentifier("nextUp.todo.text")
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(role: .destructive) { delete(model, .todo, t.id) } label: { Label("Delete", systemImage: "trash") }
        }
        .contextMenu {
            Button(role: .destructive) { delete(model, .todo, t.id) } label: { Label("Delete", systemImage: "trash") }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nextUp.todo")
        .listRowBackground(rowBackground)
    }

    // MARK: Notes

    @ViewBuilder private func notes(_ model: NextUpModel) -> some View {
        Section {
            VStack(alignment: .trailing, spacing: 8) {
                TextField("Write a note", text: $newNote, axis: .vertical)
                    .lineLimit(2...8)
                    .focused($focus, equals: .newNote)
                    .accessibilityIdentifier("nextUp.addNote")
                if !newNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button("Save") { addNote(model) }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(palette.accent)
                        .frame(minWidth: 44, minHeight: 44)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("nextUp.saveNote")
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(rowBackground)
        }
        if model.loaded && model.notes.isEmpty {
            Text("No notes yet. They stay on \(computer).").font(.subheadline).foregroundStyle(palette.inkSoft)
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("nextUp.notes.empty")
        }
        ForEach(model.notes) { n in
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    TextField("Note", text: draft(n.id, n.text), axis: .vertical)
                        .focused($focus, equals: .note(n.id))
                        .foregroundStyle(palette.ink)
                        .accessibilityIdentifier("nextUp.note.text")
                    Text("Edited \(Date(timeIntervalSince1970: Double(n.updatedAt) / 1000), format: .relative(presentation: .named))")
                        .font(.caption).foregroundStyle(palette.inkFaint)
                }
                .padding(.vertical, 4)
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button(role: .destructive) { delete(model, .note, n.id) } label: { Label("Delete", systemImage: "trash") }
                }
                .contextMenu {
                    Button(role: .destructive) { delete(model, .note, n.id) } label: { Label("Delete", systemImage: "trash") }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("nextUp.note")
                .listRowBackground(rowBackground)
            }
        }
    }

    // MARK: Undo

    @ViewBuilder private var undoLine: some View {
        if let deleted {
            HStack(spacing: 8) {
                Text(deleted.item.kind == .todo ? "To-do deleted." : "Note deleted.").font(.footnote).foregroundStyle(palette.inkSoft)
                Button("Undo") { undo(deleted) }
                    .font(.footnote.weight(.semibold)).foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("nextUp.undo")
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20)
            .background(close == nil ? palette.paper : palette.surface)
            .transition(.opacity)
            .task(id: deleted.at) {
                try? await Task.sleep(nanoseconds: 6_000_000_000)
                if self.deleted == deleted { self.deleted = nil }
            }
        }
    }

    // MARK: Actions

    private func draft(_ id: String, _ text: String) -> Binding<String> {
        Binding(get: { drafts[id] ?? text }, set: { drafts[id] = $0 })
    }

    private func startEditing(_ t: NotebookTodo) {
        drafts[t.id] = t.text
        // The field is there on the next pass; focus it then.
        DispatchQueue.main.async { focus = .todo(t.id) }
    }

    /// Save what was typed into a field the person just left.
    private func commit(_ field: Field?) {
        guard let model else { return }
        switch field {
        case .todo(let id)?:
            guard let text = drafts.removeValue(forKey: id) else { return }
            act { if let gone = try await model.edit(todo: id, text: text) { show(gone) } }
        case .note(let id)?:
            guard let text = drafts.removeValue(forKey: id) else { return }
            act { if let gone = try await model.edit(note: id, text: text) { show(gone) } }
        default:
            return
        }
    }

    private func addTodo(_ model: NextUpModel) {
        let text = newTodo
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        newTodo = ""
        // Stay in the field, ready for the next one, as Enter does on the desktop.
        focus = .newTodo
        act(restore: { newTodo = text }) { _ = try await model.addTodo(text) }
    }

    private func addNote(_ model: NextUpModel) {
        let text = newNote
        newNote = ""
        focus = nil
        act(restore: { newNote = text }) { _ = try await model.addNote(text) }
    }

    private func delete(_ model: NextUpModel, _ kind: NotebookKind, _ id: String) {
        drafts[id] = nil
        act { if let gone = try await model.delete(kind, id) { show(gone) } }
    }

    private func show(_ item: NotebookItem) {
        deleted = Deleted(item: item, at: Date())
    }

    private func undo(_ d: Deleted) {
        deleted = nil
        guard let model else { return }
        act { try await model.restore(d.item) }
    }

    /// Run a change; a refusal says why and puts back what was typed.
    private func act(restore: (() -> Void)? = nil, _ body: @escaping () async throws -> Void) {
        Task {
            do {
                try await body()
            } catch {
                restore?()
                failed = error.localizedDescription
            }
        }
    }
}
