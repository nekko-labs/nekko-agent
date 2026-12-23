import NekkoKit
import NekkoProtocol
import SwiftUI

/// Why the chat's last reply ended early, under the transcript: the usage limit, a stop, a cut-off or an error,
/// with when the limit resets and the way on. The desktop's notice (`describeInterruption`), so a chat opened
/// later on the phone still says what happened to it.
struct StoppedReplyNotice: View {
    let chat: ChatModel
    let stopped: StoppedReply
    @Environment(\.palette) private var palette
    @State private var failure: String?
    @State private var editing: EditedPrompt?

    private struct EditedPrompt: Identifiable {
        let prompt: ChatMessage
        var id: String { prompt.id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label {
                Text(title).foregroundStyle(tone)
            } icon: {
                Image(systemName: symbol).foregroundStyle(tone)
            }
            .font(.subheadline.weight(.semibold))
            .accessibilityAddTraits(.isHeader)
            Text(detail)
                .font(.footnote).foregroundStyle(palette.inkSoft)
                .textSelection(.enabled)
                .accessibilityIdentifier("stoppedReply.detail")
            if let when {
                Text(when).font(.footnote.weight(.medium)).foregroundStyle(palette.ink)
                    .accessibilityIdentifier("stoppedReply.when")
            }
            if let failure { Text(failure).font(.footnote).foregroundStyle(palette.danger) }
            if chat.canCarryOn {
                // Side by side while they fit; stacked at large text sizes and in longer languages.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { actions }
                    VStack(alignment: .leading, spacing: 8) { actions }
                }
                .padding(.top, 4)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(tone.opacity(0.35)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("stoppedReply")
        .sheet(item: $editing) { e in
            PromptEditor(prompt: e.prompt) { try await chat.editPrompt(e.prompt, text: $0) }
        }
    }

    @ViewBuilder private var actions: some View {
        Button(action: carryOn) { label(resumeTitle, quiet: early) }
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityHint(resumeHint)
            .accessibilityIdentifier("stoppedReply.resume")
        if stopped.continues, let prompt = chat.session?.promptToEdit {
            Button { editing = EditedPrompt(prompt: prompt) } label: { label("Edit message", quiet: true) }
                .buttonStyle(.plain)
                .fixedSize()
                .accessibilityIdentifier("stoppedReply.edit")
        }
    }

    private func label(_ title: LocalizedStringKey, quiet: Bool) -> some View {
        Text(title)
            .font(.subheadline.weight(.semibold)).foregroundStyle(quiet ? palette.ink : palette.onAccent)
            .padding(.horizontal, 16).frame(minHeight: 44)
            .background(quiet ? palette.surface2 : palette.accent, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(RoundedRectangle(cornerRadius: 8))
    }

    private var changed: Bool { stopped.continues && chat.optionsChanged }

    private var resumeHint: LocalizedStringKey {
        changed ? "Picks up from the work saved so far, with the settings you changed" : "Picks up from the work saved so far"
    }

    private var resumeTitle: LocalizedStringKey {
        if !stopped.continues { return "Retry" }
        return changed ? "Continue with changes" : "Continue"
    }

    /// Before the limit resets a retry most likely stops again (unless the model or plan changed), so it stays quiet.
    private var early: Bool { stopped.resetAt != nil }

    private var tone: Color { stopped.continues ? palette.warning : palette.danger }

    private var symbol: String {
        switch stopped.kind {
        case .limit: "hourglass"
        case .paused: "pause.circle"
        case .interrupted, .failed: "exclamationmark.triangle"
        }
    }

    private var title: LocalizedStringKey {
        switch stopped.kind {
        case .limit: "Usage limit reached"
        case .paused: "Reply paused"
        case .interrupted: "Reply interrupted"
        case .failed: "Reply failed"
        }
    }

    private var detail: String {
        switch stopped.kind {
        case .paused where stopped.nothingWritten:
            String(localized: "This reply was stopped before it wrote anything. Continue sends your message again.")
        case .paused: String(localized: "This reply was stopped. The work so far is saved.")
        case .interrupted: String(localized: "This reply was cut off before it finished. The work so far is saved.")
        case .limit, .failed: stopped.message
        }
    }

    private var when: String? {
        if let at = stopped.continueAt { return String(localized: "Your computer continues it by itself: \(Self.time(at))") }
        if stopped.hasReset { return String(localized: "The limit has reset. You can retry now.") }
        return stopped.resetAt.map { String(localized: "This chat has stopped until you retry. The limit resets: \(Self.time($0))") }
    }

    /// The time alone today, with the day otherwise.
    static func time(_ ms: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(ms) / 1000)
        return Calendar.current.isDateInToday(date)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute())
    }

    private func carryOn() {
        failure = nil
        do {
            try chat.resume()
            Haptics.tap()
        } catch { failure = error.localizedDescription }
    }
}

/// The prompt's words, to change and send again in its place.
struct PromptEditor: View {
    let prompt: ChatMessage
    var send: (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var text: String
    @State private var busy = false
    @State private var failed: String?
    @FocusState private var focused: Bool

    init(prompt: ChatMessage, send: @escaping (String) async throws -> Void) {
        self.prompt = prompt
        self.send = send
        _text = State(initialValue: Self.words(prompt))
    }

    private static func words(_ prompt: ChatMessage) -> String { prompt.skill?.input ?? prompt.content }
    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Message", text: $text, axis: .vertical)
                        .lineLimit(3...12)
                        .focused($focused)
                        .disabled(busy)
                        .accessibilityIdentifier("stoppedReply.editor")
                } header: {
                    if let skill = prompt.skill { Text(verbatim: "/\(skill.name)").textCase(nil) }
                } footer: {
                    Text("This replaces your message and everything after it.")
                }
                if let failed {
                    Section { Label(failed, systemImage: "exclamationmark.triangle").foregroundStyle(palette.danger) }
                }
            }
            .navigationTitle("Edit message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save & send", action: run)
                        .disabled(busy || (trimmed.isEmpty && prompt.images.isEmpty && prompt.skill == nil))
                        .accessibilityIdentifier("stoppedReply.send")
                }
            }
        }
        .presentationDetents([.medium, .large])
        // A swipe down doesn't drop an edit (as QueueEditor): Cancel does, on purpose.
        .interactiveDismissDisabled(busy || text != Self.words(prompt))
        .onAppear { focused = true }
    }

    private func run() {
        busy = true
        failed = nil
        Task {
            do {
                try await send(trimmed)
                Haptics.tap()
                dismiss()
            } catch { failed = error.localizedDescription }
            busy = false
        }
    }
}

/// The notice while there is one to show. A limit whose message names no reset time asks the computer for the
/// provider's own windows, once, and the words change when the reset time comes.
struct StoppedReplyRow: View {
    let chat: ChatModel
    @Environment(ComputersStore.self) private var store
    @State private var limits: ProviderLimits?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            if let stopped = chat.stoppedReply(limits: limits, now: Int64(context.date.timeIntervalSince1970 * 1000)) {
                StoppedReplyNotice(chat: chat, stopped: stopped)
                    .task(id: stopped.message) {
                        guard stopped.kind == .limit, stopped.resetAt == nil, !stopped.hasReset, store.conn == .online,
                              let id = chat.providerId, let remote = try? store.remote() else { return }
                        limits = ProviderLimits.from(try? await remote.call(Channels.limitsGet, [.string(id)]))
                    }
            }
        }
    }
}
