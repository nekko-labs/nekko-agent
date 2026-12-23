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
                Button(action: carryOn) {
                    Text(stopped.continues ? "Continue" : "Retry")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(early ? palette.ink : palette.onAccent)
                        .padding(.horizontal, 16).frame(minHeight: 44)
                        .background(early ? palette.surface2 : palette.accent, in: RoundedRectangle(cornerRadius: 8))
                        .contentShape(RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .fixedSize()
                .padding(.top, 4)
                .accessibilityHint("Picks up from the work saved so far")
                .accessibilityIdentifier("stoppedReply.resume")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(tone.opacity(0.35)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("stoppedReply")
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
