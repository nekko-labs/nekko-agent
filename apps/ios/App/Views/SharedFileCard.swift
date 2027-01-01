import NekkoKit
import SwiftUI

/// The card over Library while a share link opens (#4729), as on the desktop (#4720, `SharedFileLoader.tsx`):
/// "Opening “<name>”", *Shared with you · from Nekko Cloud*, a bar that fills and three steps, each ticked as it
/// finishes. A problem stays on the card with one way forward. A file for certain people is joined on the card too
/// (#5711): the invited address, its emailed code, then an account or just the file (`SharedJoin`).
struct SharedFileCard: View {
    let opening: SharedWithYou.Opening
    let shared: SharedWithYou
    /// Close the card.
    var close: () -> Void
    @Environment(CloudSync.self) private var cloud: CloudSync?
    /// Joining, once Nekko Cloud says the file is for certain people.
    @State private var join: SharedJoin?
    /// This account can't open it, and they haven't asked to use another address yet.
    @State private var refused = false
    @State private var code = ""
    @FocusState private var typing: Bool
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.reduceMotion) private var reduceMotion
    @AccessibilityFocusState private var focused: Bool

    var body: some View {
        ZStack {
            palette.paper.opacity(0.72).ignoresSafeArea().accessibilityHidden(true)
            Group {
                if let problem = opening.problem {
                    if let join { joinCard(join) } else { problemCard(problem) }
                } else {
                    loading
                }
            }
            .padding(20)
            .frame(maxWidth: 360, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .shadow(color: .black.opacity(0.12), radius: 24, y: 8)
            .padding(20)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("library.shared.card")
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: opening)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: join?.step)
        .onChange(of: opening.problem, initial: true) { _, p in
            refused = p == .denied
            join = p == .signIn || p == .denied ? cloud.map { SharedJoin(link: opening.link, cloud: $0) } : nil
            code = ""
            if p != nil { focused = true }
        }
        .onChange(of: join?.step) { _, step in
            code = ""
            focused = true
            if step == .code { typing = true }
        }
    }

    // MARK: Opening

    private static let steps: [(SharedStage, LocalizedStringKey, LocalizedStringKey)] = [
        (.download, "Downloading from Nekko Cloud", "Downloaded"),
        (.unlock, "Unlocking on this iPhone", "Unlocked"),
        (.open, "Opening in Library", "Opening in Library"),
    ]

    private var fill: Double {
        switch opening.stage {
        case .download: return 0.3
        case .unlock: return 0.7
        case .open: return 1
        }
    }

    private var title: String {
        if let name = opening.name { return String(localized: "Opening “\(name)”") }
        return String(localized: "Opening a shared file")
    }

    private var loading: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(palette.ink).lineLimit(2)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("library.shared.title")
                Text("Shared with you · from Nekko Cloud").font(.subheadline).foregroundStyle(palette.inkSoft)
            }
            ProgressView(value: fill).tint(palette.accent)
                .accessibilityLabel("Opening the shared file")
                .accessibilityValue("\(Int(fill * 100)) percent")
            VStack(alignment: .leading, spacing: 12) {
                let at = SharedStage.allCases.firstIndex(of: opening.stage) ?? 0
                ForEach(Array(Self.steps.enumerated()), id: \.offset) { i, step in
                    let state: StepState = i < at ? .done : i == at ? .on : .next
                    HStack(spacing: 12) {
                        mark(state).frame(width: 20, height: 20)
                        Text(state == .done ? step.2 : step.1).font(.body)
                            .foregroundStyle(state == .next ? palette.inkFaint : palette.ink)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("library.shared.step.\(step.0.rawValue)")
                    .accessibilityValue(state == .done ? Text("Done") : state == .on ? Text("In progress") : Text(""))
                }
            }
        }
    }

    private enum StepState { case done, on, next }

    @ViewBuilder private func mark(_ state: StepState) -> some View {
        switch state {
        case .done:
            Image(systemName: "checkmark.circle.fill").font(.body).foregroundStyle(palette.accent)
                .transition(.scale.combined(with: .opacity))
        case .on: ProgressView().controlSize(.small).tint(palette.accent)
        case .next: Image(systemName: "circle").font(.body).foregroundStyle(palette.inkFaint)
        }
    }

    // MARK: A problem

    private func words(_ problem: SharedProblem) -> (LocalizedStringKey, String) {
        switch problem {
        // Drawn by `joinCard` whenever Nekko Cloud is there to join with.
        case .signIn, .denied:
            return ("Sign in to open this file", String(localized: "Use the address the invite went to."))
        case .gone:
            return ("This file is no longer shared", String(localized: "Ask the person who sent it to share it again."))
        case .damaged:
            return ("This file can’t be opened",
                    String(localized: "The link doesn’t match the file. Ask the person who sent it for a new link."))
        case .unavailable:
            return ("Couldn’t open the shared file", opening.detail ?? String(localized: "Check the connection and try again."))
        }
    }

    private func problemCard(_ problem: SharedProblem) -> some View {
        let (heading, text) = words(problem)
        return VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 8) {
                Text(heading).font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused)
                    .accessibilityIdentifier("library.shared.problem")
                Text(text).font(.body).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 8) {
                if problem.offersWeb { web }
                if problem == .gone { backToLibrary } else { closeButton }
            }
        }
    }

    private var web: some View {
        Button {
            openURL(opening.link.web)
            close()
        } label: { Text("View on the web") }
            .buttonStyle(ShareSheetLink())
            .accessibilityIdentifier("library.shared.web")
    }

    private var closeButton: some View {
        Button { close() } label: { Text("Close").frame(maxWidth: .infinity, minHeight: 44) }
            .buttonStyle(.borderless).tint(palette.inkSoft)
            .accessibilityIdentifier("library.shared.close")
    }

    private var backToLibrary: some View {
        Button { close() } label: { Text("Back to Library") }
            .buttonStyle(ShareSheetButton(kind: .neutral))
            .accessibilityIdentifier("library.shared.close")
    }

    // MARK: Joining

    @ViewBuilder private func joinCard(_ join: SharedJoin) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            if refused {
                heading("This account can’t open the file",
                        String(localized: "Ask the person who sent it to add you, or use the address it was shared with."))
                another { refused = false }
            } else {
                switch join.step {
                case .email: emailStep(join)
                case .code: codeStep(join)
                case .choose: chooseStep(join)
                case .wrong:
                    heading("That address isn’t on the list",
                            String(localized: "Use the address the invite went to, or ask the person who sent it to add you."))
                    another { join.useAnother() }
                case .gone:
                    let (title, text) = words(.gone)
                    heading(title, text)
                    backToLibrary
                }
            }
        }
    }

    private func heading(_ title: LocalizedStringKey, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused)
                .accessibilityIdentifier("library.shared.problem")
            Text(text).font(.body).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func errorLine(_ join: SharedJoin) -> some View {
        if let error = join.error {
            Text(error).font(.footnote).foregroundStyle(palette.danger).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("library.shared.error")
        }
    }

    private func another(_ act: @escaping () -> Void) -> some View {
        VStack(spacing: 4) {
            Button(action: act) { Text("Use another address") }
                .buttonStyle(ShareSheetButton(kind: .main))
                .accessibilityIdentifier("library.shared.another")
            web
            closeButton
        }
    }

    @ViewBuilder private func emailStep(_ join: SharedJoin) -> some View {
        @Bindable var join = join
        heading("Sign in to open this file", opening.access == "link" ? String(localized: "We’ll send a code to check it’s you.")
            : String(localized: "Use the address the invite went to."))
        VStack(alignment: .leading, spacing: 12) {
            TextField("you@example.com", text: $join.email)
                .font(.body).foregroundStyle(palette.ink)
                .textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.send).focused($typing)
                .onSubmit { Task { await join.sendCode() } }
                .modifier(ShareField(focused: typing))
                .accessibilityLabel("Email address")
                .accessibilityIdentifier("library.shared.email")
            errorLine(join)
        }
        VStack(spacing: 4) {
            Button { Task { await join.sendCode() } } label: { Text("Email me a sign-in code") }
                .buttonStyle(ShareSheetButton(kind: .main, busy: join.busy))
                .disabled(!join.canSend).opacity(join.canSend || join.busy ? 1 : 0.45)
                .accessibilityIdentifier("library.shared.signin")
            web
            closeButton
        }
    }

    @ViewBuilder private func codeStep(_ join: SharedJoin) -> some View {
        heading("Check your email", String(localized: "We sent a 6-digit code to \(join.email)."))
        VStack(alignment: .leading, spacing: 12) {
            TextField("123456", text: $code)
                .textContentType(.oneTimeCode).keyboardType(.numberPad)
                .font(.title2.monospacedDigit().weight(.semibold)).tracking(8).multilineTextAlignment(.center)
                .foregroundStyle(palette.ink).focused($typing)
                .modifier(ShareField(focused: typing))
                .disabled(join.busy)
                .accessibilityLabel("Sign-in code").accessibilityIdentifier("library.shared.code")
                .onChange(of: code) { _, v in
                    let digits = String(v.filter(\.isNumber).prefix(6))
                    if digits != v { code = digits; return }
                    if digits.count == 6 { Task { await verify(join, digits) } }
                }
            errorLine(join)
        }
        VStack(spacing: 4) {
            if join.busy { ProgressView().frame(minHeight: 48).accessibilityLabel("Signing in…") } else {
                Button { join.useAnother() } label: { Text("Use a different email") }.buttonStyle(ShareSheetLink())
                    .accessibilityIdentifier("library.shared.another")
            }
            closeButton
        }
    }

    @ViewBuilder private func chooseStep(_ join: SharedJoin) -> some View {
        VStack(spacing: 16) {
            HStack(spacing: 10) {
                KittFace().frame(width: 72, height: 72)
                PixelCat(happy: true).frame(width: 72, height: 72)
            }
            VStack(spacing: 8) {
                Text("You’re invited").font(.title2.weight(.bold)).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused)
                    .accessibilityIdentifier("library.shared.problem")
                Text("Make a free account to keep this file, and open the next one without a code.")
                    .font(.body).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        VStack(spacing: 8) {
            Button { Task { await finish(join.choose(account: true)) } } label: { Text("Create account and open") }
                .buttonStyle(ShareSheetButton(kind: .main, busy: join.busy)).disabled(join.busy)
                .accessibilityIdentifier("library.shared.create")
            Text("By creating an account you agree to the [Terms](https://nekkoagent.com/terms) and [Privacy policy](https://nekkoagent.com/privacy), and confirm you are 16 or older.")
                .font(.footnote).foregroundStyle(palette.inkSoft).tint(palette.accent).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("library.shared.terms")
            Button { Task { await finish(join.choose(account: false)) } } label: { Text("Just open the file") }
                .buttonStyle(ShareSheetLink()).disabled(join.busy)
                .accessibilityIdentifier("library.shared.guest")
            errorLine(join)
        }
    }

    private func verify(_ join: SharedJoin, _ digits: String) async {
        let result = await join.verify(digits)
        if result == nil, join.step == .code { code = "" }
        finish(result)
    }

    /// They can open it now: the card goes back to its three steps, on the same link.
    private func finish(_ result: ShareJoin?) {
        guard let result, let cloud else { return }
        let link = opening.link
        Task {
            await shared.open(link) { id in
                if case .file(let file) = result { return file }
                return try await cloud.fetchShare(id)
            }
        }
    }
}
