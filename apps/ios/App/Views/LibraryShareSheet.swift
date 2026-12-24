import NekkoKit
import SwiftUI
import UIKit

/// Share, for one Library file (#5711, design: nekko-designs/phone-library-tour-and-cards-design-v2.html): one sheet
/// with a few faces (sign in, the people on it, who can open it, stop sharing, and why it can't be shared).
/// `ShareSheetModel` (NekkoKit) holds the rules; this only draws them.
struct LibraryShareSheet: View {
    /// What the file says once the sheet has closed: Invite sent, Link copied, No longer shared.
    struct Done {
        let text: String
        var undo: (@MainActor () async -> Bool)?
        /// What it says once undone.
        var undone = String(localized: "Shared again")
        /// Something to act on, so it stays up longer.
        var stays = false
    }

    let url: URL?
    var done: (Done) -> Void
    @State private var model: ShareSheetModel
    @State private var height: CGFloat = 320
    @State private var typed = ""
    @State private var hits: [ShareSuggestion] = []
    /// What `hits` answers, so a hint never speaks of half-typed text.
    @State private var asked = ""
    @State private var codeSent = false
    @State private var removed: (person: SharePerson, undo: @MainActor () async -> Bool)?
    /// The choice on "Who can open it", until Done.
    @State private var choice: ShareAccess = .people
    @State private var choiceOrg: String?
    @State private var choiceRole = SharedEdits.viewer
    /// Which button is working, so only it spins.
    @State private var working = ""
    @FocusState private var typing: Bool
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.reduceMotion) private var reduceMotion

    init(entry: LibraryEntry, url: URL?, cloud: CloudSync, done: @escaping (Done) -> Void) {
        self.url = url
        self.done = done
        _model = State(initialValue: ShareSheetModel(entry: entry, url: url, cloud: cloud))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { face }
                .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 12)
                .onGeometryChange(for: CGFloat.self) { $0.size.height.rounded(.up) } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
        .presentationDetents([.height(height)])
        .presentationCornerRadius(28)
        .presentationBackground(palette.surface)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.face)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.people)
        .task { await model.load() }
        .accessibilityIdentifier("library.share")
    }

    @ViewBuilder private var face: some View {
        switch model.face {
        case .loading:
            header(shareTitle)
            ProgressView().frame(maxWidth: .infinity, minHeight: 160).accessibilityLabel("Opening")
        case .signIn: signIn
        case .plan: plan
        case .unavailable:
            header(shareTitle)
            sub("Your plan includes sharing, but it’s currently unavailable on Nekko Cloud.")
            sendCopy(prominent: true)
        case .refused(let why):
            header(shareTitle)
            sub(words(why))
            if why != .missing { sendCopy(prominent: true) }
        case .main: main
        case .access: access
        case .stop: stop
        }
    }

    private var shareTitle: Text { Text("Share “\(model.entry.displayTitle)”") }

    // MARK: Pieces

    private func header(_ title: Text, back: Bool = false) -> some View {
        HStack(spacing: 0) {
            if back {
                Button { model.show(.main) } label: { icon("chevron.left") }
                    .accessibilityLabel("Back").accessibilityIdentifier("library.share.back")
                    .padding(.leading, -12)
            }
            title.font(.title3.weight(.semibold)).foregroundStyle(palette.ink).lineLimit(1)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("library.share.title")
            Spacer(minLength: 8)
            Button { dismiss() } label: { icon("xmark") }
                .accessibilityLabel("Close").accessibilityIdentifier("library.share.close")
                .padding(.trailing, -10)
        }
        .frame(minHeight: 44)
        .padding(.bottom, 8)
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.body.weight(.semibold)).foregroundStyle(palette.inkSoft)
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }

    private func sub(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.subheadline).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
            .padding(.bottom, 12)
    }

    private func words(_ why: ShareRefusal) -> LocalizedStringKey {
        switch why {
        case .kind: return "This kind of file can’t be shared yet. Pages, documents, designs, data and pictures can."
        case .tooLarge: return "This file is over 1 MB, too large to share yet."
        case .pictureTooLarge: return "This picture is too large to share."
        case .missing: return "This file could not be opened."
        }
    }

    /// The file itself, through the system's own share sheet.
    @ViewBuilder private func sendCopy(prominent: Bool = false) -> some View {
        if let url {
            ShareLink(item: url) {
                if prominent {
                    Text("Send a copy instead")
                } else {
                    Text("Send a copy")
                }
            }
            .buttonStyle(ShareSheetLink())
            .accessibilityIdentifier("library.share.copy-file")
        }
    }

    // MARK: Sign in

    @ViewBuilder private var signIn: some View {
        header(codeSent ? Text("Check your email") : Text("Sign in to share"))
        if !codeSent { sub("So people know it’s from you.") }
        CloudSignInView(inSheet: true, codeSent: $codeSent) { Task { await model.load() } }
    }

    // MARK: No sharing on this plan

    @ViewBuilder private var plan: some View {
        header(shareTitle)
        sub("Inviting people is part of a Nekko Cloud plan.")
        Button {
            if let url = URL(string: "https://nekkoagent.com/account") { openURL(url) }
        } label: { Text("Manage your account at nekkoagent.com") }
            .buttonStyle(ShareSheetButton(kind: .neutral))
            .accessibilityIdentifier("library.share.account")
        sendCopy(prominent: true)
    }

    // MARK: The people on it

    private var fresh: [SharePerson] { model.freshPeople }

    @ViewBuilder private var main: some View {
        header(shareTitle)
        TextField("Name or email", text: $typed)
            .font(.body).foregroundStyle(palette.ink)
            .textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.done).focused($typing)
            .onSubmit { if let first = hits.first { add(first) } }
            .modifier(ShareField(focused: typing))
            .accessibilityIdentifier("library.share.field")
            .task(id: typed) { await suggest() }
        suggestions
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                ShareFace(person: SharePerson(email: model.email ?? "", opened: true))
                Text("You").font(.body).foregroundStyle(palette.ink)
                Spacer()
                Text("Owner").font(.subheadline).foregroundStyle(palette.inkFaint)
            }
            .frame(minHeight: 56)
            .accessibilityElement(children: .combine)
            ForEach(model.people) { person($0) }
        }
        .padding(.top, 8)
        if let removed { removedLine(removed.person, removed.undo) }
        accessRow
        buttons
        seal
    }

    private func suggest() async {
        let q = typed.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { hits = []; asked = ""; return }
        do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
        let found = await model.suggestions(q)
        guard !Task.isCancelled else { return }
        hits = found
        asked = q
    }

    private func add(_ s: ShareSuggestion) {
        model.add(s)
        typed = ""
        hits = []
        asked = ""
    }

    @ViewBuilder private var suggestions: some View {
        ForEach(hits.prefix(4)) { s in
            Button { add(s) } label: {
                HStack(spacing: 12) {
                    ShareFace(person: SharePerson(email: s.email, name: s.name, opened: true))
                    VStack(alignment: .leading, spacing: 0) {
                        if let name = s.name, !name.isEmpty {
                            Text(verbatim: name).font(.body).foregroundStyle(palette.ink).lineLimit(1)
                            Text(verbatim: s.email).font(.footnote).foregroundStyle(palette.inkFaint).lineLimit(1)
                        } else {
                            Text("Invite \(s.email)").font(.body).foregroundStyle(palette.ink).lineLimit(1)
                            Text("They can join from the invite").font(.footnote).foregroundStyle(palette.inkFaint).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 56).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("library.share.suggestion")
        }
        if hits.isEmpty, !asked.isEmpty {
            Text(hint).font(.subheadline).foregroundStyle(palette.inkSoft).padding(.top, 12)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("library.share.hint")
        }
    }

    private var hint: LocalizedStringKey {
        // A whole address with nothing to offer is one that is already here.
        if ShareSheetModel.isEmail(asked) { return "They’re already on it." }
        return asked.contains("@") ? "Keep typing the whole address." : "Nobody by that name yet. Type their email to invite them."
    }

    private func person(_ p: SharePerson) -> some View {
        let new = model.fresh.contains(p.email)
        let detail: LocalizedStringKey = new ? "Gets an invite by email" : p.opened ? "Opened it" : "Not opened yet"
        return HStack(spacing: 12) {
            ShareFace(person: p, faint: !new && !p.opened)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: p.displayName).font(.body).foregroundStyle(palette.ink).lineLimit(1)
                Text(detail).font(.footnote).foregroundStyle(palette.inkFaint).lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("library.share.person")
            Spacer(minLength: 8)
            Menu {
                // Can edit is for text only: a picture is replaced whole, and a design changes by a new version.
                Picker("What they can do", selection: Binding(get: { p.role }, set: { r in Task { await model.setRole(p, r) } })) {
                    if model.editable || p.role != SharedEdits.editor {
                        Text("Can view").tag(SharedEdits.viewer)
                    }
                    if model.editable || p.role == SharedEdits.editor {
                        Text("Can edit").tag(SharedEdits.editor)
                    }
                }
                Button(role: .destructive) { Task { await remove(p) } } label: { Label("Remove", systemImage: "person.badge.minus") }
                    .accessibilityIdentifier("library.share.remove")
            } label: {
                HStack(spacing: 4) {
                    Text(role(p))
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                }
                .font(.subheadline).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
            }
            .disabled(model.busy)
            .accessibilityIdentifier("library.share.role")
        }
        .frame(minHeight: 56)
    }

    private func role(_ p: SharePerson) -> LocalizedStringKey { p.role == SharedEdits.editor ? "Can edit" : "Can view" }

    private func remove(_ p: SharePerson) async {
        guard let undo = await model.remove(p) else { return }
        removed = (p, undo)
        UIAccessibility.post(notification: .announcement, argument: String(localized: "\(p.displayName) can’t open it now"))
    }

    private func removedLine(_ p: SharePerson, _ undo: @escaping @MainActor () async -> Bool) -> some View {
        HStack(spacing: 12) {
            Text("\(p.displayName) can’t open it now").font(.subheadline).foregroundStyle(palette.ink)
                .accessibilityIdentifier("library.share.removed")
            Spacer(minLength: 8)
            Button { Task { if await undo() { removed = nil } } } label: {
                Text("Undo").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44)
            }
            .disabled(model.busy)
            .accessibilityIdentifier("library.share.undo")
        }
        .padding(.horizontal, 14)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.vertical, 4)
    }

    private var accessRow: some View {
        Button {
            choice = model.access
            choiceOrg = model.orgId
            choiceRole = model.linkRole
            typing = false
            model.show(.access)
        } label: {
            let (symbol, title, detail) = words(model.access, org: model.org, role: model.linkRole)
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.title3).foregroundStyle(palette.inkSoft).frame(width: 30)
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(.body).foregroundStyle(palette.ink)
                    Text(detail).font(.footnote).foregroundStyle(palette.inkFaint)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
            }
            .frame(minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
        .disabled(model.busy)
        .accessibilityIdentifier("library.share.access")
    }

    private func words(_ access: ShareAccess, org: ShareOrg?, role: String) -> (String, LocalizedStringKey, LocalizedStringKey) {
        switch access {
        case .people: return ("lock", "Only people you add", "They sign in with the email you invited")
        case .org:
            let name = org?.name ?? ""
            return ("building.2", "Anyone at \(name)", "Signed in as a member of \(name)")
        case .link:
            return ("globe", "Anyone with the link", role == SharedEdits.editor ? "Editing needs the app and an account"
                : "Whoever has it can open it, once they confirm an email")
        }
    }

    // MARK: Send, Copy link, Stop

    @ViewBuilder private var buttons: some View {
        if fresh.isEmpty {
            Button { Task { await copyLink() } } label: { Text("Copy link") }
                .buttonStyle(ShareSheetButton(kind: .main, busy: working == "link"))
                .accessibilityIdentifier("library.share.link")
                .disabled(model.busy).padding(.top, 12)
            if model.shared {
                Button { model.show(.stop) } label: { Text("Stop sharing") }
                    .buttonStyle(ShareSheetLink(danger: true)).disabled(model.busy)
                    .accessibilityIdentifier("library.share.stop")
            }
        } else {
            Button { Task { await send() } } label: {
                if model.sendFailed {
                    Text("Try again")
                } else if fresh.count == 1 {
                    Text("Send invite")
                } else {
                    Text("Send \(fresh.count) invites")
                }
            }
            .buttonStyle(ShareSheetButton(kind: .main, busy: working == "send"))
            .accessibilityIdentifier("library.share.send")
            .disabled(model.busy).padding(.top, 12)
            Button { Task { await copyLink() } } label: { Text("Copy link") }
                .buttonStyle(ShareSheetLink()).disabled(model.busy)
                .accessibilityIdentifier("library.share.link")
        }
        sendCopy()
    }

    /// The promise under the buttons, or in its place what went wrong.
    @ViewBuilder private var seal: some View {
        if let trouble = model.trouble {
            troubleLine(trouble)
        } else {
            HStack(spacing: 6) {
                Image(systemName: "lock").accessibilityHidden(true)
                Text("Sealed on this phone. The key is only in the link.")
            }
            .font(.footnote).foregroundStyle(palette.inkFaint).frame(maxWidth: .infinity).padding(.top, 4)
        }
    }

    private func troubleLine(_ trouble: ShareSheetModel.Trouble) -> some View {
        Text(words(trouble)).font(.footnote).foregroundStyle(palette.danger).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity).padding(.top, 4)
            .accessibilityIdentifier("library.share.trouble")
            .onAppear { UIAccessibility.post(notification: .announcement, argument: words(trouble)) }
    }

    private func words(_ trouble: ShareSheetModel.Trouble) -> String {
        switch trouble {
        case .offline:
            return model.sendFailed ? String(localized: "Couldn’t reach Nekko Cloud. Nothing was sent.")
                : String(localized: "Couldn’t reach Nekko Cloud. Check the connection and try again.")
        case .noAnswer: return String(localized: "Nekko Cloud didn’t answer. Try again.")
        case .full: return String(localized: "Your Nekko Cloud storage is full.")
        case .stopped: return String(localized: "Sharing was stopped somewhere else. Share it again for a new link.")
        case .said(let text): return text
        }
    }

    private func send() async {
        typing = false
        working = "send"
        defer { working = "" }
        guard let sent = await model.send() else { return }
        let text: String
        switch sent {
        case .invited(let who):
            text = who.count == 1 ? String(localized: "Invite sent to \(who[0].displayName)") : String(localized: "\(who.count) invites sent")
        case .unsent:
            close(Done(text: String(localized: "They can open it, but the invite email didn’t go out. Copy the link and send it yourself."), stays: true))
            return
        case .shared(let who):
            text = who.count == 1 ? String(localized: "\(who[0].displayName) can open it now") : String(localized: "\(who.count) people can open it now")
        }
        close(Done(text: text))
    }

    private func copyLink() async {
        typing = false
        working = "link"
        defer { working = "" }
        guard let link = await model.link() else { return }
        UIPasteboard.general.url = link
        close(Done(text: model.access == .people ? String(localized: "Link copied. Only people you added can open it.") : String(localized: "Link copied")))
    }

    private func close(_ result: Done) {
        dismiss()
        done(result)
    }

    // MARK: Who can open it

    @ViewBuilder private var access: some View {
        header(Text("Who can open it"), back: true)
        option(.people, nil)
        ForEach(model.orgs) { option(.org, $0) }
        option(.link, nil)
        // People you add each have their own.
        if choice != .people, model.editable || choiceRole == SharedEdits.editor {
            HStack(spacing: 12) {
                Text("They can").font(.body).foregroundStyle(palette.ink).accessibilityHidden(true)
                Spacer(minLength: 8)
                Picker("They can", selection: $choiceRole) {
                    Text("View").tag(SharedEdits.viewer)
                    Text("Edit").tag(SharedEdits.editor)
                }
                .pickerStyle(.segmented).fixedSize()
                .accessibilityIdentifier("library.share.they")
            }
            .frame(minHeight: 56)
        }
        Button {
            Task {
                working = "access"
                await model.setAccess(choice, orgId: choice == .org ? choiceOrg : nil, linkRole: choice == .people ? SharedEdits.viewer : choiceRole)
                working = ""
            }
        } label: { Text("Done") }
            .buttonStyle(ShareSheetButton(kind: .main, busy: working == "access"))
            .disabled(model.busy).padding(.top, 12)
            .accessibilityIdentifier("library.share.access.done")
        if let trouble = model.trouble { troubleLine(trouble) }
    }

    private func option(_ access: ShareAccess, _ org: ShareOrg?) -> some View {
        let (symbol, title, detail) = words(access, org: org, role: choiceRole)
        let on = choice == access && (access != .org || choiceOrg == org?.id)
        return Button {
            choice = access
            choiceOrg = org?.id
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.title3).foregroundStyle(palette.inkSoft).frame(width: 30)
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).font(.body).foregroundStyle(palette.ink)
                    Text(detail).font(.footnote).foregroundStyle(palette.inkFaint)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if on { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(palette.accent) }
            }
            .frame(minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("library.share.access.\(access.rawValue)")
    }

    // MARK: Stop sharing

    @ViewBuilder private var stop: some View {
        header(Text("Stop sharing?"))
        if model.people.count == 1, let p = model.people.first {
            sub("The link stops working and \(p.displayName) loses access. You can turn it back on for 30 days.")
        } else {
            sub("The link stops working and everyone loses access. You can turn it back on for 30 days.")
        }
        Button { Task { await stopSharing() } } label: { Text("Stop sharing") }
            .buttonStyle(ShareSheetButton(kind: .danger, busy: working == "stop")).disabled(model.busy)
            .accessibilityIdentifier("library.share.stop.confirm")
        Button { model.show(.main) } label: { Text("Keep sharing") }
            .buttonStyle(ShareSheetLink()).disabled(model.busy)
            .accessibilityIdentifier("library.share.keep")
        if let trouble = model.trouble { troubleLine(trouble) }
    }

    private func stopSharing() async {
        working = "stop"
        defer { working = "" }
        guard let undo = await model.stop() else { return }
        close(Done(text: String(localized: "No longer shared"), undo: undo))
    }
}

// MARK: Parts

/// The sheet's one main button: 50 high, a capsule, a spinner while it works.
struct ShareSheetButton: ButtonStyle {
    enum Kind { case main, neutral, danger }
    let kind: Kind
    var busy = false
    @Environment(\.palette) private var palette

    func makeBody(configuration: Configuration) -> some View {
        let fill = kind == .main ? palette.accent : kind == .danger ? palette.danger : palette.surface2
        let ink = kind == .main ? palette.onAccent : kind == .danger ? palette.paper : palette.ink
        return configuration.label
            .font(.body.weight(.semibold)).multilineTextAlignment(.center).foregroundStyle(ink)
            .opacity(busy ? 0 : 1)
            .overlay { if busy { ProgressView().tint(ink) } }
            .padding(.horizontal, 16).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(fill, in: Capsule())
            .contentShape(Capsule())
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// A quiet button under the main one.
struct ShareSheetLink: ButtonStyle {
    var danger = false
    @Environment(\.palette) private var palette

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body).foregroundStyle(danger ? palette.danger : palette.accent)
            .frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}

/// The sheet's text field, with a plum ring while it is being typed in.
struct ShareField: ViewModifier {
    let focused: Bool
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content.padding(.horizontal, 14).frame(minHeight: 48)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                if focused { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(palette.accent, lineWidth: 2) }
            }
    }
}

/// Someone's initial on their own colour; faint and outlined until they open the file.
struct ShareFace: View {
    let person: SharePerson
    var faint = false
    var size: CGFloat = 30
    @Environment(\.palette) private var palette

    /// Fixed colours, all light enough for the same dark letter.
    private static let colors = [0xE0A44A, 0x7CC4A0, 0x8FB4F0, 0xD49CC8, 0xEF9A8A, 0x9FC9D9]

    private var color: Color {
        Color(hex: Self.colors[person.email.unicodeScalars.reduce(0) { ($0 + Int($1.value)) % Self.colors.count }])
    }

    var body: some View {
        Text(verbatim: person.initial).font(.system(size: size * 0.46, weight: .semibold))
            .foregroundStyle(faint ? palette.inkSoft : Color(hex: 0x17171D))
            .frame(width: size, height: size)
            .background(faint ? palette.surface2 : color, in: Circle())
            .overlay { if faint { Circle().strokeBorder(color, lineWidth: 1.5) } }
            .accessibilityHidden(true)
    }
}

/// Up to three faces of the people a file is shared with, on its card and beside its Share button.
struct ShareFaces: View {
    let people: [SharePerson]
    var ring: Color

    var body: some View {
        HStack(spacing: -8) {
            ForEach(people.prefix(3)) { p in
                ShareFace(person: p, faint: !p.opened, size: 26)
                    .overlay { Circle().stroke(ring, lineWidth: 2) }
            }
        }
        .accessibilityHidden(true)
    }
}

/// One line that rises in at the foot of a page and goes, with Undo when there is one.
struct LibraryToast: View {
    let text: String
    var undo: (() -> Void)?
    @Environment(\.palette) private var palette

    var body: some View {
        HStack(spacing: 12) {
            Text(text).font(.subheadline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("library.toast")
            Spacer(minLength: 0)
            if let undo {
                Button(action: undo) {
                    Text("Undo").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .padding(.vertical, -12)
                .accessibilityIdentifier("library.toast.undo")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .shadow(color: .black.opacity(0.2), radius: 12, y: 6)
        .padding(.horizontal, 20).padding(.bottom, 20)
        .transition(.opacity.combined(with: .offset(y: 8)))
    }
}

/// Kitt's face on Nekko's 32 x 32 grid, to sit beside `PixelCat`.
struct KittFace: View {
    @Environment(\.palette) private var palette

    var body: some View {
        Canvas { ctx, size in
            ctx.scaleBy(x: size.width / 32, y: size.height / 32)
            WelcomeArt.kittFace(ctx, eyes: .look, line: palette.ink)
        }
        .accessibilityHidden(true)
    }
}
