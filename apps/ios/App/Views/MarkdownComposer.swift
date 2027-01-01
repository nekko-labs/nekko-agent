import NekkoProtocol
import SwiftUI
import UIKit

/// The message box (MD-3, MD-4): Markdown source with light live styling, the
/// formatting toolbar on the keyboard (#2450), list continuation on Return,
/// and the paste choice. What is sent is exactly what was typed.
///
/// The toolbar is the text view's UIKit `inputAccessoryView`, not SwiftUI's
/// `.toolbar(placement: .keyboard)`: on iOS 26 that one floated over the send
/// button, while an accessory is part of the keyboard's frame, so the composer
/// sits above it and both move with the keyboard in one animation.
struct MarkdownComposerField: View {
    @Binding var text: String
    @Binding var focused: Bool
    var placeholder: String
    var identifier = "chat.message"
    /// Paste with only an image on the clipboard: it goes to the attachments, as before.
    var onPasteImages: () -> Void = {}
    /// Draws its own card; false when it sits in a box that holds its buttons too (the chat's composer).
    var boxed = true
    /// Privacy Shield's marks (decision 0141): each value is tinted where it stands, and
    /// listed under the box with the placeholder the model reads instead.
    var privacyMarks: [PrivacyMark] = []
    /// The placeholder is the computer's suggested next message (#4027): drawn softer than a hint,
    /// and read as one. Its Use sits on the line above the box (#5241).
    var suggested = false
    /// The formatting keys ride on the keyboard (#2450). The chat's composer turns this off and
    /// draws them in its own panel instead (iphone-composer-mode-line-design.html), sharing `state`.
    var keyboardBar = true
    /// The editor state to share with a toolbar drawn outside the field.
    var state: MarkdownEditorState?
    /// Recognition guesses are visible, but never enter undo, saved drafts or the send binding.
    var preview = ""

    private var liveWords: some View {
        Text(preview).foregroundStyle(palette.inkSoft)
            .lineLimit(4).truncationMode(.head)
            .frame(maxWidth: .infinity, alignment: .leading)
            .allowsHitTesting(false)
    }

    @State private var ownEditor = MarkdownEditorState()
    private var editor: MarkdownEditorState { state ?? ownEditor }
    @Environment(\.palette) private var palette

    /// How long the paste chip stays: 4 s (MD-4). A UI test on a loaded runner can ask for
    /// longer with `-pasteOfferSeconds`: reading the box back there took 6 s, and the chip
    /// was gone before the test looked for it (#3735).
    private static var offerSeconds: Double {
        #if DEBUG
        let asked = UserDefaults.standard.double(forKey: "pasteOfferSeconds")
        if asked > 0 { return asked }
        #endif
        return 4
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let offer = editor.pasteOffer {
                Button { editor.useFormatting(offer) } label: {
                    Text("Pasted as text · **Use formatting**").font(.caption)
                        .padding(.horizontal, 10).frame(minHeight: 32)
                        .background(palette.accent.opacity(0.14), in: Capsule())
                        .foregroundStyle(palette.ink)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Pasted as text. Use formatting")
                .accessibilityIdentifier("composer.useFormatting")
                .task(id: offer.id) {
                    try? await Task.sleep(for: .seconds(Self.offerSeconds))
                    if editor.pasteOffer?.id == offer.id { editor.pasteOffer = nil }
                }
            }
            ZStack(alignment: .topLeading) {
                // The text view is one line tall while empty, so a placeholder that wraps takes
                // taps itself below that line: anywhere on it opens the keyboard (#5241).
                if text.isEmpty && !preview.isEmpty {
                    liveWords
                } else if text.isEmpty {
                    Text(placeholder).foregroundStyle(suggested ? palette.inkSoft : palette.inkFaint)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                        .onTapGesture { focused = true }
                        .accessibilityHidden(true)
                }
                MarkdownEditor(text: $text, focused: $focused, editor: editor,
                               placeholder: suggested ? String(localized: "Message, suggested: \(placeholder)") : placeholder,
                               identifier: identifier, keyboardBar: keyboardBar, onPasteImages: onPasteImages, privacyMarks: privacyMarks)
            }
            if !text.isEmpty && !preview.isEmpty { liveWords }
            let shown = PrivacyPreview.ranges(in: text, marks: privacyMarks)
            if !shown.isEmpty { PrivacyMarksLine(marks: shown.map(\.mark)) }
        }
        .padding(.horizontal, boxed ? 12 : 0).padding(.vertical, boxed ? 8 : 0)
        .background(boxed ? palette.surface : .clear, in: RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(boxed ? palette.line : .clear))
    }
}

/// What the toolbar and the text view share: the selection, the text view to edit, a paste to offer formatting for.
@MainActor
@Observable
final class MarkdownEditorState {
    struct PasteOffer: Equatable {
        let id = UUID()
        /// Where the plain text went, and what it was.
        let range: NSRange
        let plain: String
        let markdown: String
    }

    var selection = NSRange(location: 0, length: 0)
    /// The draft, for the toolbar on the keyboard (it lives in another window, outside SwiftUI's bindings).
    var text = ""
    var pasteOffer: PasteOffer?
    @ObservationIgnored weak var textView: MarkdownTextView?

    /// A swipe down that starts at `point` (in the window) has text above to scroll back to, so it is the text
    /// view's. At the top of the text, or with nothing to scroll, it is the composer's.
    func scrollsBack(from point: CGPoint) -> Bool {
        guard let tv = textView, tv.isScrollEnabled, tv.contentOffset.y > 1 else { return false }
        return tv.convert(tv.bounds, to: nil).contains(point)
    }

    func perform(_ action: MarkdownAction) {
        guard let tv = textView else { return }
        tv.apply(MarkdownEditing.apply(action, to: tv.text, selection: tv.selectedRange))
    }

    func addRow() {
        guard let tv = textView, let e = MarkdownEditing.addRow(tv.text, selection: tv.selectedRange) else { return }
        tv.apply(e)
    }

    func addColumn() {
        guard let tv = textView, let e = MarkdownEditing.addColumn(tv.text, selection: tv.selectedRange) else { return }
        tv.apply(e)
    }

    /// The chip: swap the pasted plain text for its Markdown, as one undo step.
    func useFormatting(_ offer: PasteOffer) {
        pasteOffer = nil
        guard let tv = textView else { return }
        let s = tv.text as NSString
        guard NSMaxRange(offer.range) <= s.length, s.substring(with: offer.range) == offer.plain else { return }
        let out = s.replacingCharacters(in: offer.range, with: offer.markdown)
        tv.apply(MarkdownEdit(text: out, location: offer.range.location + (offer.markdown as NSString).length))
    }
}

// MARK: - Toolbar

/// The formatting keys' symbols.
private let markdownSymbols: [MarkdownAction: String] = [
    .bold: "bold", .italic: "italic", .strike: "strikethrough", .code: "chevron.left.forwardslash.chevron.right",
    .link: "link", .heading: "textformat.size", .bullet: "list.bullet", .ordered: "list.number", .task: "checklist",
    .indent: "increase.indent", .outdent: "decrease.indent", .quote: "text.quote", .fence: "curlybraces",
    .table: "tablecells",
]

struct MarkdownToolbar<Collapsed: View>: View {
    let editor: MarkdownEditorState
    let text: String
    @Binding var shown: Bool
    /// What sits beside *Aa* while the keys are folded away (the composer's mode line); nothing on the keyboard.
    @ViewBuilder var collapsed: () -> Collapsed
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 0) {
            Button { shown.toggle() } label: {
                Text("Aa").font(.subheadline.weight(.semibold))
                    .foregroundStyle(shown ? palette.accent : palette.inkSoft)
                    .frame(width: 44, height: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(shown ? "Hide formatting" : "Show formatting")
            .accessibilityIdentifier("composer.formatting")
            if shown {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 0) {
                        if MarkdownEditing.tableLines(text, at: editor.selection.location) != nil {
                            textButton("+ Row", "Add row", "composer.addRow") { editor.addRow() }
                            textButton("+ Column", "Add column", "composer.addColumn") { editor.addColumn() }
                        }
                        ForEach(MarkdownAction.allCases, id: \.self) { action in
                            button(action)
                        }
                    }
                }
            } else {
                collapsed()
            }
            Spacer(minLength: 0)

        }
        .frame(minHeight: 44)
    }

    private func button(_ action: MarkdownAction) -> some View {
        let on = action.toggles && MarkdownEditing.isActive(action, in: text, selection: editor.selection)
        return Button { editor.perform(action) } label: {
            Image(systemName: markdownSymbols[action] ?? "textformat")
                .font(.body.weight(on ? .semibold : .regular))
                .foregroundStyle(on ? palette.accent : palette.inkSoft)
                .frame(width: 44, height: 40)
                .background(on ? palette.accent.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 8))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(action.label)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("composer.\(action.rawValue)")
    }

    private func textButton(_ title: String, _ label: String, _ id: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(palette.accent)
                .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 40).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

// MARK: - On the keyboard

/// Who has the keyboard: a composer whose bar carries Hide keyboard, so the
/// floating one (`floatingKeyboardDismiss`) stays away and nothing stacks twice.
@MainActor
@Observable
final class ComposerKeyboard {
    static let shared = ComposerKeyboard()
    private(set) var editing: ObjectIdentifier?
    /// Where the bar riding on the keyboard starts, in window points; nil while no message box with one is focused.
    private(set) var barTop: CGFloat?
    @ObservationIgnored private weak var bar: UIView?

    init() {
        for name in [UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidChangeFrameNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.settled() }
            }
        }
    }

    func began(_ tv: UITextView) {
        editing = ObjectIdentifier(tv)
        bar = tv.inputAccessoryView
    }
    func ended(_ tv: UITextView) {
        guard editing == ObjectIdentifier(tv) else { return }
        editing = nil
        bar = nil
        barTop = nil
    }

    /// The keyboard is in place: where its bar really is.
    private func settled() {
        guard let bar, bar.window != nil else { return }
        let top = bar.convert(bar.bounds, to: nil).minY
        if barTop != top { barTop = top }
    }
}

extension View {
    /// Keep this above the bar on the keyboard. Once the photo or file picker has closed, SwiftUI's keyboard inset can
    /// leave the bar out, and what rests on the inset ends up behind it (#5956). This makes up what is missing.
    func clearsKeyboardBar() -> some View { modifier(ClearsKeyboardBar()) }
}

/// A swipe down on the message box puts the keyboard away. In a long message it scrolls the text to its top first.
struct SwipeHidesKeyboard: ViewModifier {
    let editor: MarkdownEditorState
    @Binding var focused: Bool
    @State private var textSwipe: CGPoint?

    func body(content: Content) -> some View {
        content.simultaneousGesture(DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .onChanged { v in
                guard focused, textSwipe != v.startLocation else { return }
                if editor.scrollsBack(from: v.startLocation) { textSwipe = v.startLocation; return }
                if v.translation.height > 8 && v.translation.height > abs(v.translation.width) { focused = false }
            })
    }
}

private struct ClearsKeyboardBar: ViewModifier {
    func body(content: Content) -> some View {
        // The reader is as tall as the room SwiftUI leaves, whatever the content does in it.
        GeometryReader { room in
            let short = max(0, room.frame(in: .global).maxY - (ComposerKeyboard.shared.barTop ?? .infinity))
            content
                .frame(width: room.size.width, height: max(0, room.size.height - short), alignment: .bottom)
                .animation(.easeOut(duration: 0.2), value: short)
        }
    }
}

/// What rides on top of the keyboard while the message box is focused (#2450): the
/// formatting toolbar, and Hide keyboard fixed at the trailing edge (outside the
/// scroller and the *Aa* toggle, so it stays when formatting is collapsed).
struct ComposerKeyboardBar: View {
    static let height: CGFloat = 48
    let editor: MarkdownEditorState
    var palette: Palette
    /// The *Aa* toggle, remembered.
    @AppStorage("composerToolbar") private var shown = true

    var body: some View {
        HStack(spacing: 0) {
            MarkdownToolbar(editor: editor, text: editor.text, shown: $shown) { EmptyView() }
            Button { _ = editor.textView?.resignFirstResponder() } label: {
                Image(systemName: "keyboard.chevron.compact.down")
                    .font(.system(size: 20))
                    .foregroundStyle(palette.inkSoft)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Hide keyboard")
            .accessibilityIdentifier("composer.hideKeyboard")
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, minHeight: Self.height, maxHeight: Self.height)
        .environment(\.palette, palette)
    }
}

/// The text view's `inputAccessoryView`: the SwiftUI bar, its foot on the safe area
/// so it clears the home indicator when a hardware keyboard leaves it alone at the bottom.
final class ComposerKeyboardBarView: UIView {
    let host: UIHostingController<ComposerKeyboardBar>

    init(_ bar: ComposerKeyboardBar) {
        host = UIHostingController(rootView: bar)
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: ComposerKeyboardBar.height))
        autoresizingMask = .flexibleHeight
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addSubview(host.view)
        let line = UIView()
        line.translatesAutoresizingMaskIntoConstraints = false
        addSubview(line)
        self.line = line
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: topAnchor),
            host.view.leadingAnchor.constraint(equalTo: leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            host.view.heightAnchor.constraint(equalToConstant: ComposerKeyboardBar.height),
            host.view.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor),
            line.topAnchor.constraint(equalTo: topAnchor),
            line.leadingAnchor.constraint(equalTo: leadingAnchor),
            line.trailingAnchor.constraint(equalTo: trailingAnchor),
            line.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),
        ])
        colors(bar.palette)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private weak var line: UIView?

    /// Height from the constraints (the bar plus any safe-area foot).
    override var intrinsicContentSize: CGSize { .zero }

    func update(_ bar: ComposerKeyboardBar) {
        host.rootView = bar
        colors(bar.palette)
    }

    private func colors(_ p: Palette) {
        backgroundColor = UIColor(p.surface)
        line?.backgroundColor = UIColor(p.line)
    }
}

/// Under the draft: each value Privacy Shield will replace, and what the model reads instead.
struct PrivacyMarksLine: View {
    let marks: [PrivacyMark]
    @Environment(\.palette) private var palette

    var body: some View {
        let unique = marks.reduce(into: [PrivacyMark]()) { if !$0.contains($1) { $0.append($1) } }
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "checkmark.shield").font(.caption2).foregroundStyle(palette.info)
            (unique.prefix(3).enumerated().reduce(Text("")) { line, item in
                line + Text(item.offset == 0 ? "" : "  ·  ")
                    + Text(item.element.value).foregroundStyle(palette.ink)
                    + Text(" → ").foregroundStyle(palette.inkFaint)
                    + Text(item.element.token).font(.caption2.monospaced()).foregroundStyle(palette.info)
            } + Text(unique.count > 3 ? "  +\(unique.count - 3)" : "").foregroundStyle(palette.inkSoft))
                .font(.caption2).lineLimit(2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "Privacy Shield replaces \(unique.map(\.value).joined(separator: ", ")) before the model reads it"))
        .accessibilityIdentifier("composer.privacyMarks")
    }
}

// MARK: - The text view

struct MarkdownEditor: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let editor: MarkdownEditorState
    var placeholder: String
    var identifier: String
    var maxLines: CGFloat = 6
    var keyboardBar = true
    var onPasteImages: () -> Void
    var privacyMarks: [PrivacyMark] = []
    @Environment(\.palette) private var palette

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MarkdownTextView {
        let tv = MarkdownTextView()
        tv.delegate = context.coordinator
        tv.onUnmarkText = { [weak coordinator = context.coordinator] tv in coordinator?.scheduleStyle(tv) }
        tv.backgroundColor = .clear
        tv.font = UIFont.preferredFont(forTextStyle: .body)
        tv.adjustsFontForContentSizeCategory = true
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.isScrollEnabled = false
        tv.allowsEditingTextAttributes = false
        tv.autocapitalizationType = .sentences
        tv.smartDashesType = .no
        tv.smartQuotesType = .no
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.accessibilityIdentifier = identifier
        tv.accessibilityCustomActions = [UIAccessibilityCustomAction(name: "Hide keyboard") { [weak tv] _ in
            tv?.resignFirstResponder()
            return true
        }]
        tv.text = text
        editor.textView = tv
        editor.text = text
        context.coordinator.bound = text
        let palette = context.environment.palette
        if keyboardBar { tv.inputAccessoryView = ComposerKeyboardBarView(ComposerKeyboardBar(editor: editor, palette: palette)) }
        context.coordinator.colors(palette)
        context.coordinator.marks = privacyMarks
        context.coordinator.restyle(tv)
        return tv
    }

    func updateUIView(_ tv: MarkdownTextView, context: Context) {
        context.coordinator.parent = self
        editor.textView = tv
        // Accessibility properties only when they change: the composer updates with every
        // streamed token, and resetting them each time kept VoiceOver (and UI tests) busy.
        if tv.accessibilityLabel != placeholder { tv.accessibilityLabel = placeholder }
        tv.onPasteImages = onPasteImages
        tv.onRichPaste = { range, plain, markdown in
            editor.pasteOffer = MarkdownEditorState.PasteOffer(range: range, plain: plain, markdown: markdown)
        }
        let replaced = context.coordinator.syncBindingText(text, to: tv)
        let recolored = context.coordinator.colors(palette)
        let remarked = context.coordinator.marks != privacyMarks
        context.coordinator.marks = privacyMarks
        if replaced || recolored || remarked { context.coordinator.restyle(tv) }
        if let bar = tv.inputAccessoryView as? ComposerKeyboardBarView, recolored || bar.host.rootView.editor !== editor {
            bar.update(ComposerKeyboardBar(editor: editor, palette: palette))
        }
        if focused && !tv.isFirstResponder {
            DispatchQueue.main.async { _ = tv.becomeFirstResponder() }
        } else if !focused && tv.isFirstResponder {
            DispatchQueue.main.async { _ = tv.resignFirstResponder() }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView tv: MarkdownTextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 280
        let fit = tv.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let line = tv.font?.lineHeight ?? 22
        let cap = ceil(line * maxLines)
        let scrolls = fit.height > cap
        if tv.isScrollEnabled != scrolls { tv.isScrollEnabled = scrolls }
        return CGSize(width: width, height: max(ceil(line), min(fit.height, cap)))
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MarkdownEditor
        /// The palette's colours, taken while SwiftUI updates the view (the environment isn't readable from delegate calls).
        private var ink = UIColor.label, faint = UIColor.secondaryLabel, accent = UIColor.tintColor, info = UIColor.systemTeal
        /// Privacy Shield's marks, drawn by `restyle`.
        var marks: [PrivacyMark] = []
        private var palette: [Color]?
        /// The `text` binding as the last update saw it, to tell a change made outside from a stale value.
        var bound = ""
        private(set) var pendingStyle: Task<Void, Never>?
        private var needsBaseStyle = true
        private var hasDecorations = false
        init(_ parent: MarkdownEditor) { self.parent = parent }

        /// A changed binding can be a restored draft, dictation, Send or Edit. An unchanged
        /// one may just be a stale snapshot while UIKit has already typed ahead (#2460).
        /// Never read observable editor.text here: that can invalidate this update early.
        func syncBindingText(_ text: String, to tv: UITextView) -> Bool {
            let changed = bound != text
            bound = text
            guard changed, tv.text != text else { return false }
            tv.text = text
            parent.editor.text = text
            return true
        }

        /// Only presentation waits. The delegate publishes the source and selection on
        /// each edit; this pass reads the current storage, never a captured draft/selection.
        func scheduleStyle(_ tv: UITextView) {
            pendingStyle?.cancel()
            pendingStyle = Task { [weak self, weak tv] in
                do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                guard let self, let tv, !Task.isCancelled else { return }
                self.pendingStyle = nil
                self.restyle(tv, resetBase: false)
            }
        }

        /// True when the colours changed (the text's, or the keyboard bar's).
        @discardableResult
        func colors(_ p: Palette) -> Bool {
            let now = [p.ink, p.inkSoft, p.inkFaint, p.accent, p.surface, p.line, p.info]
            if palette == now { return false }
            palette = now
            info = UIColor(p.info)
            ink = UIColor(p.ink)
            faint = UIColor(p.inkFaint)
            accent = UIColor(p.accent)
            return true
        }

        func textViewDidChange(_ tv: UITextView) {
            let source = tv.text ?? ""
            if parent.text != source { parent.text = source }
            if parent.keyboardBar, parent.editor.text != source { parent.editor.text = source }
            textViewDidChangeSelection(tv)
            scheduleStyle(tv)
        }

        func textViewDidChangeSelection(_ tv: UITextView) {
            if parent.editor.selection != tv.selectedRange { parent.editor.selection = tv.selectedRange }
        }

        func textViewDidBeginEditing(_ tv: UITextView) {
            ComposerKeyboard.shared.began(tv)
            if !parent.focused { parent.focused = true }
        }
        func textViewDidEndEditing(_ tv: UITextView) {
            ComposerKeyboard.shared.ended(tv)
            if parent.focused { parent.focused = false }
        }

        func textView(_ tv: UITextView, shouldChangeTextIn range: NSRange, replacementText repl: String) -> Bool {
            guard let tv = tv as? MarkdownTextView, !tv.applying, tv.markedTextRange == nil else { return true }
            if repl == "\n", let edit = MarkdownEditing.newline(in: tv.text, selection: range) {
                tv.apply(edit)
                return false
            }
            // Tab (a hardware keyboard, or typed): the next table cell, or one list level deeper.
            if repl == "\t", tv.tab(outdent: false) { return false }
            // Lines added or removed: a numbered list counts again.
            if repl.contains("\n") || (range.length > 0 && (tv.text as NSString).substring(with: range).contains("\n")) {
                let out = (tv.text as NSString).replacingCharacters(in: range, with: repl)
                let edit = MarkdownEditing.renumbered(MarkdownEdit(text: out, location: range.location + (repl as NSString).length))
                if edit.text != out {
                    tv.apply(edit)
                    return false
                }
            }
            return true
        }

        func textView(_ tv: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let tv = tv as? MarkdownTextView, tv.pasteboard.hasStrings || tv.pasteboard.hasURLs else { return nil }
            let ours = UIMenu(options: .displayInline, children: [
                UIAction(title: "Paste as Markdown") { _ in tv.pasteAsMarkdown() },
                UIAction(title: "Paste as plain text") { _ in tv.pasteAsPlainText() },
            ])
            // Ours right after the system's Paste.
            var children = suggestedActions
            let at = children.firstIndex { ($0 as? UIMenu)?.identifier == .standardEdit } .map { $0 + 1 } ?? min(1, children.count)
            children.insert(ours, at: at)
            return UIMenu(children: children)
        }

        /// The source with light styling: bold looks bold with its `**` dimmed, headings larger, markers tinted, code monospaced.
        func restyle(_ tv: UITextView, resetBase: Bool = true) {
            pendingStyle?.cancel()
            pendingStyle = nil
            if resetBase { needsBaseStyle = true }
            guard tv.markedTextRange == nil else { return }
            let storage = tv.textStorage
            let source = storage.string
            let spans = MarkdownHighlight.spans(source)
            let marked = PrivacyPreview.ranges(in: source, marks: marks)
            let decorated = !spans.isEmpty || !marked.isEmpty
            // UIKit already inserts plain text with the base typing attributes. Only
            // rewrite storage if styling is needed or old styling must be cleared.
            guard needsBaseStyle || hasDecorations || decorated else { return }
            needsBaseStyle = false
            hasDecorations = decorated
            let body = UIFont.preferredFont(forTextStyle: .body)
            let all = NSRange(location: 0, length: storage.length)
            let selected = tv.selectedRange
            storage.beginEditing()
            storage.setAttributes([.font: body, .foregroundColor: ink], range: all)
            storage.styleMarkdown(spans, body: body, faint: faint, accent: accent)
            // Privacy Shield: a tint behind each value it will replace, as the desktop's marks.
            for found in marked where NSMaxRange(found.range) <= storage.length {
                storage.addAttribute(.backgroundColor, value: info.withAlphaComponent(0.18), range: found.range)
            }
            storage.endEditing()
            if tv.selectedRange != selected { tv.selectedRange = selected }
            tv.typingAttributes = [.font: body, .foregroundColor: ink]
        }
    }
}

extension NSTextStorage {
    /// Light Markdown styling over plain text: headings larger, bold bold, markers tinted, code monospaced.
    func styleMarkdown(_ spans: [MarkdownSpan], body: UIFont, faint: UIColor, accent: UIColor) {
        let mono = UIFont.monospacedSystemFont(ofSize: body.pointSize * 0.94, weight: .regular)
        for span in spans where NSMaxRange(span.range) <= length {
            switch span.kind {
            case .heading(let level):
                let style: UIFont.TextStyle = level <= 1 ? .title3 : level == 2 ? .headline : .subheadline
                let f = UIFont.preferredFont(forTextStyle: style)
                addAttribute(.font, value: f.withTraits(.traitBold), range: span.range)
            case .syntax:
                addAttribute(.foregroundColor, value: faint, range: span.range)
            case .marker:
                addAttribute(.foregroundColor, value: accent, range: span.range)
            case .bold:
                let f = (attribute(.font, at: span.range.location, effectiveRange: nil) as? UIFont) ?? body
                addAttribute(.font, value: f.withTraits(.traitBold), range: span.range)
            case .italic:
                let f = (attribute(.font, at: span.range.location, effectiveRange: nil) as? UIFont) ?? body
                addAttribute(.font, value: f.withTraits(.traitItalic), range: span.range)
            case .strike:
                addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: span.range)
            case .code, .fence:
                addAttribute(.font, value: mono, range: span.range)
            case .link:
                addAttribute(.foregroundColor, value: accent, range: span.range)
            }
        }
    }
}

final class MarkdownTextView: UITextView {
    var pasteboard: UIPasteboard = .general
    var onPasteImages: (() -> Void)?
    var onRichPaste: ((NSRange, String, String) -> Void)?
    var onUnmarkText: ((MarkdownTextView) -> Void)?

    override func unmarkText() {
        let wasComposing = markedTextRange != nil
        super.unmarkText()
        // Committing the marked range can leave the source unchanged, with no didChange.
        if wasComposing { onUnmarkText?(self) }
    }

    /// A programmatic edit is going in: the delegate lets it through untouched.
    private(set) var applying = false

    /// Apply an edit as the smallest replacement (one undo step), then set the selection.
    func apply(_ edit: MarkdownEdit) {
        let old = text as NSString, new = edit.text as NSString
        let shortest = min(old.length, new.length)
        var p = 0
        while p < shortest, old.character(at: p) == new.character(at: p) { p += 1 }
        var s = 0
        while s < shortest - p, old.character(at: old.length - 1 - s) == new.character(at: new.length - 1 - s) { s += 1 }
        let replacement = new.substring(with: NSRange(location: p, length: new.length - p - s))
        if let start = position(from: beginningOfDocument, offset: p),
           let end = position(from: start, offset: old.length - p - s),
           let range = textRange(from: start, to: end) {
            applying = true
            replace(range, withText: replacement)
            applying = false
            delegate?.textViewDidChange?(self)
        }
        selectedRange = NSRange(location: min(edit.location, (text as NSString).length),
                                length: min(edit.length, max(0, (text as NSString).length - edit.location)))
        delegate?.textViewDidChangeSelection?(self)
    }

    private func insert(_ s: String) {
        guard let range = selectedTextRange else { return }
        applying = true
        replace(range, withText: s)
        applying = false
        delegate?.textViewDidChange?(self)
    }

    // MARK: Paste

    /// A normal paste stays plain text; an image alone goes to the attachments.
    /// After rich text, the composer offers its Markdown for a few seconds.
    override func paste(_ sender: Any?) {
        let pb = pasteboard
        guard let plain = RichClipboard.plainText(pb) else {
            if pb.hasImages { onPasteImages?(); return }
            return super.paste(sender)
        }
        let start = selectedRange.location
        insert(plain)
        if pb.contains(pasteboardTypes: RichClipboard.types), let md = RichClipboard.markdown(pb), md != plain {
            onRichPaste?(NSRange(location: start, length: (plain as NSString).length), plain, md)
        }
    }

    /// The clipboard's rich text as Markdown (or its plain text when it has none).
    @objc func pasteAsMarkdown() {
        let pb = pasteboard
        if let text = RichClipboard.markdown(pb) ?? RichClipboard.plainText(pb) { insert(text) }
    }

    /// The clipboard's plain text, literally (Markdown characters and all).
    @objc func pasteAsPlainText() {
        if let text = RichClipboard.plainText(pasteboard) { insert(text) }
    }

    // MARK: Hardware keyboard

    override var keyCommands: [UIKeyCommand]? {
        let indent = UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(tabIndent))
        let outdent = UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(tabOutdent))
        indent.wantsPriorityOverSystemBehavior = true
        outdent.wantsPriorityOverSystemBehavior = true
        return (super.keyCommands ?? []) + [indent, outdent]
    }

    @objc private func tabIndent() { if !tab(outdent: false) { insert("  ") } }
    @objc private func tabOutdent() { _ = tab(outdent: true) }

    /// Tab in a table goes to the next cell; on a list line it nests the item
    /// (Shift-Tab un-nests). False when neither applies.
    @discardableResult
    func tab(outdent: Bool) -> Bool {
        if !outdent, let next = MarkdownEditing.nextCell(text, selection: selectedRange) {
            apply(next)
            return true
        }
        let s = text as NSString
        let line = s.substring(with: s.lineRange(for: NSRange(location: selectedRange.location, length: 0)))
        let isList = MarkdownEditing.isActive(.bullet, in: line, selection: NSRange(location: 0, length: 0))
            || MarkdownEditing.isActive(.ordered, in: line, selection: NSRange(location: 0, length: 0))
            || MarkdownEditing.isActive(.task, in: line, selection: NSRange(location: 0, length: 0))
        guard isList || outdent else { return false }
        apply(MarkdownEditing.indent(text, selection: selectedRange, outdent: outdent))
        return true
    }
}

/// Reading the clipboard's rich text, only ever on an explicit paste.
enum RichClipboard {
    static let types = ["public.html", "public.rtf"]

    static func plainText(_ pb: UIPasteboard) -> String? {
        pb.string ?? pb.url?.absoluteString
    }

    static func markdown(_ pb: UIPasteboard) -> String? {
        let plain = plainText(pb) ?? ""
        if let data = pb.data(forPasteboardType: "public.html"),
           let html = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .utf16) {
            return RichPaste.markdown(html: html, plain: plain)
        }
        // RTF (Notes, Pages): read as an attributed string (no network, no scripts), described as simple HTML.
        if let data = pb.data(forPasteboardType: "public.rtf"),
           let attributed = try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil) {
            return RichPaste.markdown(html: html(attributed), plain: plain)
        }
        return nil
    }

    /// Bold, italic, strikethrough, monospace and links as tags, one `<p>` per line,
    /// and lines in a text list as `<li>` (nested by the list's depth).
    static func html(_ a: NSAttributedString) -> String {
        let s = a.string as NSString
        var out = ""
        var openLists: [String] = []
        var location = 0
        while location < s.length {
            let lineRange = s.lineRange(for: NSRange(location: location, length: 0))
            location = NSMaxRange(lineRange)
            var content = lineRange
            if content.length > 0, s.substring(with: NSRange(location: NSMaxRange(content) - 1, length: 1)) == "\n" { content.length -= 1 }
            let style = content.length > 0 ? a.attribute(.paragraphStyle, at: content.location, effectiveRange: nil) as? NSParagraphStyle : nil
            let lists = style?.textLists ?? []
            while openLists.count > lists.count { out += "</\(openLists.removeLast())>" }
            while openLists.count < lists.count {
                let tag = lists[openLists.count].markerFormat == .decimal ? "ol" : "ul"
                out += "<\(tag)>"
                openLists.append(tag)
            }
            var line = ""
            a.enumerateAttributes(in: content, options: []) { attrs, range, _ in
                var t = escape(s.substring(with: range))
                // The list marker RTF keeps in the text ("\t•\t").
                if !lists.isEmpty && range.location == content.location {
                    t = t.replacingOccurrences(of: #"^\t?[^\t]{0,4}\t"#, with: "", options: .regularExpression)
                }
                if let font = attrs[.font] as? UIFont {
                    let traits = font.fontDescriptor.symbolicTraits
                    if traits.contains(.traitMonoSpace) { t = "<code>\(t)</code>" }
                    if traits.contains(.traitBold) { t = "<b>\(t)</b>" }
                    if traits.contains(.traitItalic) { t = "<i>\(t)</i>" }
                }
                if let strike = attrs[.strikethroughStyle] as? Int, strike != 0 { t = "<s>\(t)</s>" }
                if let link = attrs[.link] as? URL { t = "<a href=\"\(escape(link.absoluteString))\">\(t)</a>" }
                else if let link = attrs[.link] as? String { t = "<a href=\"\(escape(link))\">\(t)</a>" }
                line += t
            }
            out += lists.isEmpty ? "<p>\(line)</p>" : "<li>\(line)</li>"
        }
        while let tag = openLists.popLast() { out += "</\(tag)>" }
        return out
    }

    private static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }
}

private extension UIFont {
    func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        guard let d = fontDescriptor.withSymbolicTraits(fontDescriptor.symbolicTraits.union(traits)) else { return self }
        return UIFont(descriptor: d, size: pointSize)
    }
}
