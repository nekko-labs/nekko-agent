import NekkoKit
import NekkoProtocol
import SwiftUI
import UIKit

/// Changing a file someone shared, with Can edit (#5733). `SharedEdits` and `SharedEditing` (NekkoKit) hold the rules;
/// this draws the text being typed, the line that says how sending went, and what to do when it could not go.

/// The file's own text, as it is written: what the viewer draws from.
struct SharedEditor: View {
    enum Style { case markdown, plain, code }

    let editing: SharedEditing
    let style: Style

    var body: some View { SharedTextView(editing: editing, text: editing.text, selection: editing.selection, style: style) }
}

private struct SharedTextView: UIViewRepresentable {
    typealias Style = SharedEditor.Style

    let editing: SharedEditing
    /// What the model holds: someone's edit changes it, and the caret with it.
    let text: String
    let selection: NSRange
    let style: Style
    @Environment(\.palette) private var palette

    func makeCoordinator() -> Coordinator { Coordinator(editing) }

    func makeUIView(context: Context) -> UITextView {
        let tv = FocusedTextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.adjustsFontForContentSizeCategory = true
        tv.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 24, right: 16)
        tv.alwaysBounceVertical = true
        tv.keyboardDismissMode = .interactive
        tv.allowsEditingTextAttributes = false
        tv.smartDashesType = .no
        tv.smartQuotesType = .no
        if style == .code {
            tv.autocapitalizationType = .none
            tv.autocorrectionType = .no
            tv.spellCheckingType = .no
        }
        tv.accessibilityLabel = String(localized: "The file’s text")
        tv.accessibilityIdentifier = "library.edit.field"
        tv.text = text
        context.coordinator.restyle(tv, style, palette)
        tv.selectedRange = NSRange(location: 0, length: 0)
        return tv
    }

    func updateUIView(_ tv: UITextView, context: Context) {
        var changed = false
        if !TextMerge.same(tv.text, text), tv.markedTextRange == nil {
            context.coordinator.applying = true
            let offset = tv.contentOffset
            tv.text = text
            tv.selectedRange = selection
            tv.setContentOffset(offset, animated: false)
            context.coordinator.applying = false
            changed = true
        }
        context.coordinator.restyle(tv, style, palette, force: changed)
    }

    /// Takes the keyboard once it is on screen.
    private final class FocusedTextView: UITextView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { _ = becomeFirstResponder() }
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        let editing: SharedEditing
        /// While the model's text goes in, the text view's own delegate calls are not typing.
        var applying = false
        private var style = Style.plain
        private var colors: [Color] = []
        private var palette: Palette?
        private var pending: Task<Void, Never>?

        init(_ editing: SharedEditing) { self.editing = editing }

        func textViewDidChange(_ tv: UITextView) {
            guard !applying else { return }
            report(tv)
            guard style == .markdown else { return }
            pending?.cancel()
            pending = Task { [weak self, weak tv] in
                do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                guard let self, let tv, !Task.isCancelled else { return }
                self.paint(tv)
            }
        }

        func textViewDidChangeSelection(_ tv: UITextView) {
            // Text and selection change in two calls: a selection alone is only reported once the text is the same.
            guard !applying, TextMerge.same(tv.text, editing.text) else { return }
            report(tv)
        }

        private func report(_ tv: UITextView) {
            editing.typed(tv.text, selection: tv.selectedRange, composing: tv.markedTextRange != nil)
        }

        func restyle(_ tv: UITextView, _ style: Style, _ palette: Palette, force: Bool = false) {
            let now = [palette.ink, palette.inkFaint, palette.accent]
            guard force || now != colors || style != self.style else { return }
            colors = now
            self.style = style
            self.palette = palette
            paint(tv)
        }

        private func paint(_ tv: UITextView) {
            guard let palette, tv.markedTextRange == nil else { return }
            let body = UIFont.preferredFont(forTextStyle: .body)
            let font = style == .code
                ? UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular) : body
            let ink = UIColor(palette.ink)
            tv.tintColor = UIColor(palette.accent)
            let selected = tv.selectedRange
            let storage = tv.textStorage
            storage.beginEditing()
            storage.setAttributes([.font: font, .foregroundColor: ink], range: NSRange(location: 0, length: storage.length))
            if style == .markdown {
                storage.styleMarkdown(MarkdownHighlight.spans(storage.string), body: body, faint: UIColor(palette.inkFaint), accent: UIColor(palette.accent))
            }
            storage.endEditing()
            if tv.selectedRange != selected { tv.selectedRange = selected }
            tv.typingAttributes = [.font: font, .foregroundColor: ink]
        }
    }
}

/// The line under a shared file's name; nil says only that it is shared with you.
@MainActor
func sharedCheckLine(_ check: CopyCheck?, held: Bool, canEdit: Bool) -> String? {
    if held { return String(localized: "Not sent") }
    switch check {
    case .gone: return String(localized: "No longer shared. This is the last version you opened")
    case .updated: return String(localized: "Updated to the newest version")
    case .sending: return String(localized: "Sending your changes…")
    case .saved: return String(localized: "Saved. Everyone with access sees it")
    case .current where canEdit: return String(localized: "Up to date")
    default: return nil
    }
}

/// Why an edit is still here, and what can be done about it.
struct SharedHeldBanner: View {
    let check: CopyCheck?
    let url: URL?
    var choose: (KeepVersion) -> Void

    var body: some View {
        LibraryBanner(text: words, warns: true, id: "library.edit.held") {
            if check == .conflict {
                LibraryBannerButton("Keep mine", "library.edit.mine") { choose(.mine) }
            }
            if check == .conflict || check == .refused {
                LibraryBannerButton("Use theirs", "library.edit.theirs") { choose(.theirs) }
            }
            if check != .conflict, let url {
                ShareLink(item: url) { Text("Send a copy") }
                    .buttonStyle(LibraryBannerStyle()).accessibilityIdentifier("library.edit.copy")
            }
        }
    }

    private var words: String {
        switch check {
        case .conflict: return String(localized: "Someone changed the same lines as you. Your changes are kept here and not sent yet.")
        case .refused, .unchecked(.denied): return String(localized: "You can no longer edit this file. Your last changes are only on this phone.")
        case .gone: return String(localized: "No longer shared. Your last changes are only on this phone.")
        case .unchecked(.signIn): return String(localized: "Your changes are kept here. Sign in as someone it was shared with to send them.")
        default: return String(localized: "Your changes are kept here and go out when Nekko Cloud answers.")
        }
    }
}

/// On the iPhone that shared it: what is shown has other people's edits, which the file on the computer doesn't.
struct SharedOwnBanner: View {
    let computer: String
    let conflict: Bool
    var choose: (KeepVersion) -> Void
    var useComputers: () -> Void

    var body: some View {
        LibraryBanner(text: conflict ? String(localized: "The file on \(computer) and someone you shared it with changed the same lines.")
                          : String(localized: "Has edits from people you shared it with. The file on \(computer) hasn’t changed."),
                      warns: conflict, id: "library.edit.own") {
            LibraryBannerButton("Use the computer’s file", "library.edit.computers") { if conflict { choose(.mine) } else { useComputers() } }
            if conflict {
                LibraryBannerButton("Use theirs", "library.edit.theirs") { choose(.theirs) }
            }
        }
    }
}

private struct LibraryBanner<Buttons: View>: View {
    let text: String
    let warns: Bool
    let id: String
    @ViewBuilder var buttons: Buttons
    @Environment(\.palette) private var palette
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(text).font(.subheadline).foregroundStyle(warns ? palette.warning : palette.inkSoft)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(id)
            let row = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 20))
            row { buttons }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 2)
        .background(palette.surface2)
        // Said when it appears, and again when the reason changes.
        .onChange(of: text, initial: true) { _, now in UIAccessibility.post(notification: .announcement, argument: now) }
    }
}

private struct LibraryBannerStyle: ButtonStyle {
    @Environment(\.palette) private var palette

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
            .frame(minHeight: 44).contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

private struct LibraryBannerButton: View {
    let title: LocalizedStringKey
    let id: String
    let action: () -> Void

    init(_ title: LocalizedStringKey, _ id: String, action: @escaping () -> Void) {
        self.title = title
        self.id = id
        self.action = action
    }

    var body: some View {
        Button(action: action) { Text(title) }.buttonStyle(LibraryBannerStyle()).accessibilityIdentifier(id)
    }
}
