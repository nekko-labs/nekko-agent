import AppIntents
import NekkoProtocol
import SwiftUI

/// The card for all of the user's chats: one headline, the chat it is about, and
/// buttons only when there is something to answer. The same view renders the
/// Lock Screen, the expanded Island and the inert Settings preview.
struct LiveCardView: View {
    let state: LiveCardState
    let level: LiveLevel
    let interactive: Bool
    var computerId = ""
    var computerName = ""
    var stale = false

    /// The card is always dark, whatever the phone's appearance: the Nekko plum
    /// ground, the app icon's tile and the launch screen's colour.
    static let background = BrandColor.plum
    /// The app's coloured ground (`AppBackdrop` in dark): the accent washed in
    /// from the top. Drawn over `background` on the Lock Screen and in the
    /// Settings preview; the Dynamic Island stays black.
    static var wash: LinearGradient {
        LinearGradient(colors: [accent.opacity(0.16), accent.opacity(0.04)], startPoint: .top, endPoint: .bottom)
    }
    /// Plum, not the retired lavender `#8B7DFF` (spec/brand/colour-palette.md).
    static let accent = BrandColor.accentOnDark
    private static let onAccent = Color(red: 0x0C/255, green: 0x0C/255, blue: 0x11/255)
    private static let grey = Color(red: 0xA3/255, green: 0xA1/255, blue: 0xB0/255)
    /// A secondary button: the plum of the app's own message bubbles.
    private static let raised = Color(red: 0x3A/255, green: 0x14/255, blue: 0x38/255)
    static let attention = Color(red: 0xED/255, green: 0xBE/255, blue: 0x79/255)
    static let chatsURL = URL(string: "nekko-agent://chats")!
    // Kept for existing composer deep links; the dashboard never uses this route.
    static func listenURL(_ sessionId: String) -> URL {
        var c = URLComponents()
        c.scheme = "nekko-agent"
        c.host = "chat"
        c.path = "/" + sessionId
        c.queryItems = [URLQueryItem(name: "listen", value: "1")]
        return c.url!
    }

    /// "Always allow this tool" (an MCP tool only): open the chat, which saves the
    /// tool for that chat and then allows the call, as its own card does. It
    /// opens the app because the save is signed with Face ID or the passcode,
    /// which a Lock Screen button can't do in the background.
    static func alwaysAllowURL(_ sessionId: String, callId: String) -> URL {
        var c = URLComponents()
        c.scheme = "nekko-agent"
        c.host = "chat"
        c.path = "/" + sessionId
        c.queryItems = [URLQueryItem(name: "alwaysAllow", value: callId)]
        return c.url!
    }

    /// Where a tap on the card goes: the chat in the headline, or the list.
    static func tapURL(_ state: LiveCardState, now: Date = .now) -> URL {
        state.headline(at: now).chat.map { chatURL($0.id) } ?? chatsURL
    }

    static func chatURL(_ sessionId: String) -> URL {
        var c = URLComponents()
        c.scheme = "nekko-agent"
        c.host = "chat"
        c.path = "/" + sessionId
        return c.url!
    }

    private var headline: LiveHeadline { state.headline(at: .now) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                // No taller than the 11 pt line beside it: the card is capped at 160 pt.
                PixelCat().frame(width: 13, height: 13)
                Text("Nekko Agent").fontWeight(.semibold)
                Spacer(minLength: 4)
                Group {
                    // A card the phone built covers every chat its list shows; a computer's push, that computer.
                    Text(verbatim: state.scope ?? computerName).privacySensitive()
                    if case .needsYou = headline, state.count(.working) > 0 {
                        Text("\(state.count(.working)) working")
                    }
                }
                .foregroundStyle(Self.grey)
            }
            .font(.system(size: 11)).lineLimit(1)
            if state.listening && !stale {
                voicePhase
                if state.heard == LiveCardVoice.processing {
                    HStack(spacing: 8) {
                        button(CancelTalkIntent()) { action(Text("Cancel"), primary: false) }
                        link(Self.chatsURL) { action(Text("Open app"), primary: false) }
                    }
                } else if state.heard == LiveCardVoice.sending {
                    link(Self.chatsURL) { action(Text("Open app"), primary: false) }
                } else {
                    HStack(spacing: 8) {
                        button(CancelTalkIntent()) { action(Text("Cancel"), primary: false) }
                        button(FinishTalkIntent()) { action(Text("Stop listening"), primary: true) }
                    }
                }
            } else if !stale, !state.heard.isEmpty {
                Text(verbatim: state.heard)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(3).minimumScaleFactor(0.85)
                    .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            } else {
                main
                if case .needsYou(let chat) = headline { answers(chat) } else { footer }
            }
        }
        .foregroundStyle(.white)
        .environment(\.colorScheme, .dark)
    }

    // MARK: The headline

    /// The call's text, once Review read it. A stale card hides it again.
    private var reviewed: CardReview? {
        guard !stale, let review = state.review, headline.chat?.callId == review.callId else { return nil }
        return review
    }

    @ViewBuilder
    private var main: some View {
        if let review = reviewed, review.phase == .ready {
            // Full width and never cut: what is allowed here has to be readable here.
            VStack(alignment: .leading, spacing: 2) {
                title.font(.system(size: 15, weight: .semibold)).foregroundStyle(Self.attention).lineLimit(1)
                Text(verbatim: review.text)
                    .font(.system(size: 11, design: .monospaced))
                    .fixedSize(horizontal: false, vertical: true)
                    .privacySensitive()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        } else {
            HStack(spacing: 10) {
                LiveIslandCat(headline: headline).frame(width: 36, height: 36)
                VStack(alignment: .leading, spacing: 2) {
                    title.font(.system(size: 15, weight: .semibold)).foregroundStyle(tint).lineLimit(1)
                    line.font(.system(size: 12)).foregroundStyle(Self.grey).lineLimit(2).minimumScaleFactor(0.85)
                }
                .privacySensitive()
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        }
    }

    private var tint: Color {
        switch headline {
        case .needsYou: return Self.attention
        case .failed: return BrandColor.dangerOnDark
        default: return .white
        }
    }

    /// The chat's name, nil at Minimal (and from a push that left it out).
    static func name(_ chat: LiveChat?) -> String? {
        guard let chat else { return nil }
        let name = chat.title.isEmpty ? chat.short : chat.title
        return name.isEmpty ? nil : name
    }

    private var title: Text {
        switch headline {
        case .needsYou(let chat):
            guard let name = Self.name(chat) else { return Text("A chat needs you") }
            if reviewed?.phase == .ready, chat?.step == "Run" { return Text("\(name) wants to run") }
            return chat?.callId == nil && chat?.step.isEmpty == false ? Text("\(name) has a question") : Text("\(name) needs you")
        case .failed(let chat):
            return Self.name(chat).map { Text("\($0) stopped") } ?? Text("A chat stopped")
        case .working(let chat):
            let n = state.count(.working)
            if n == 1 { return Self.name(chat).map { Text(verbatim: $0) } ?? Text("1 chat working") }
            return Text("\(n) chats working")
        case .watching(let chat):
            let n = state.count(.watching)
            if n == 1 { return Self.name(chat).map { Text(verbatim: $0) } ?? Text("1 chat watching") }
            return Text("\(n) chats watching")
        case .allDone: return Text("All done")
        case .none: return Text("No chats working")
        }
    }

    /// Under the title: what it asks for or does. Never the command itself before Review.
    private var line: Text {
        switch headline {
        case .needsYou(let chat):
            switch reviewed?.phase {
            case .reading: return Text("Reading the request from your computer…")
            case .tooLong: return Text("Too much to show here. Open the chat to decide.")
            case .changed: return Text("It asks for something else now. Review it again.")
            case .ready, nil: break
            }
            guard let chat, level != .minimal else { return Text("Open the app to answer.") }
            guard chat.callId != nil else { return chat.step.isEmpty ? Text("Waiting for your answer") : Text(verbatim: chat.step) }
            return Self.request(chat.step)
        case .failed: return Text("Stopped with an error. Open to see why.")
        case .working(let chat), .watching(let chat):
            guard let chat else { return Text("Open the app to see them.") }
            // One chat is the title already.
            let name = state.count(chat.state) > 1 ? Self.name(chat) : nil
            let parts = [name, chat.step.isEmpty ? chat.state.phaseLine : chat.step].compactMap { $0 }
            return Text(verbatim: parts.joined(separator: " · "))
        case .allDone:
            let failed = state.count(.failed), done = state.count(.done)
            let stopped = Text("\(failed) stopped with an error")
            if done == 0 { return stopped }
            let finished = Text("\(done) finished")
            return failed == 0 ? finished : finished + Text(verbatim: ", ") + stopped
        case .none: return Text(verbatim: "")
        }
    }

    /// What kind of action waits, from the verb the card carries (`Transcript.toolVerb`).
    static func request(_ verb: String) -> Text {
        switch verb {
        case "Run": return Text("Wants to run a command")
        case "Write", "Edit": return Text("Wants to change a file")
        case "Fetch": return Text("Wants to open a web page")
        case "Delegate": return Text("Wants to start another agent")
        case "": return Text("Wants your approval")
        default: return Text("Wants to use \(verb)")
        }
    }

    /// Deny and Review, then Deny and Allow for the call that was read. A
    /// high-risk or long one, a question, and every one at Minimal go to the app.
    @ViewBuilder
    private func answers(_ chat: LiveChat?) -> some View {
        let open = chat.map { Self.chatURL($0.id) } ?? Self.chatsURL
        if let chat, let callId = chat.callId, level != .minimal {
            HStack(spacing: 8) {
                button(AnswerApprovalIntent(sessionId: chat.id, callId: callId, allow: false)) { action(Text("Deny"), primary: false) }
                if chat.severity == "high" || reviewed?.phase == .tooLong {
                    link(open) { action(Text("Open"), primary: true) }
                } else {
                    switch reviewed?.phase {
                    case .ready: button(AllowToolIntent(sessionId: chat.id, callId: callId)) { action(Text("Allow"), primary: true) }
                    case .reading: action(Text("Reading…"), primary: false).opacity(0.6)
                    default: button(ReviewToolIntent(sessionId: chat.id, callId: callId)) { action(Text("Review"), primary: true) }
                    }
                }
            }
        } else if chat != nil, level != .minimal {
            link(open) { action(Text("Answer"), primary: true) }
        } else {
            link(open) { action(Text("Open"), primary: true) }
        }
    }

    /// The last chat that finished (at Detailed, the headline chat's latest line), and how many have.
    private var footer: some View {
        HStack(spacing: 8) {
            if stale {
                Text("Status may be out of date")
            } else if case .failed = headline, state.count(.working) > 0 {
                Text("\(state.count(.working)) still working")
            } else if let reply = headline.chat?.reply, !reply.isEmpty {
                Text(verbatim: reply).privacySensitive()
            } else if let last = state.chats.first(where: { $0.state == .done }), let name = Self.name(last), let at = last.finishedAt {
                (Text("Last done: \(name)") + Text(verbatim: " · ") + Text(at, style: .time)).privacySensitive()
            }
            Spacer(minLength: 4)
            if headline != .allDone, state.count(.done) > 0 { Text("\(state.count(.done)) done").fixedSize() }
        }
        .font(.system(size: 11)).foregroundStyle(Self.grey)
        .lineLimit(1)
        .frame(minHeight: 14)
    }

    /// While the mic is up: what it is doing and what to say.
    /// Speech ends at the first pause by itself; Stop listening ends it sooner.
    private var voicePhase: some View {
        let hearing = state.heard == LiveCardVoice.hearing
        let capturing = LiveCardVoice.capturing(state)
        return HStack(alignment: .center, spacing: 8) {
            MicGlyph().stroke(hearing ? Self.attention : Self.accent, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
                .frame(width: 17, height: 17)
            VStack(alignment: .leading, spacing: 2) {
                if state.heard == LiveCardVoice.listening {
                    Text("Listening… speak now").font(.system(size: 13, weight: .medium))
                } else {
                    Text(verbatim: state.heard).font(.system(size: 13, weight: .medium))
                }
                if hearing {
                    Text("Pause when you’re done. Nothing is sent until you confirm.")
                } else if capturing {
                    Text("Say “status”, or “send to” a chat name, “saying”, then the message.")
                }
            }
            .font(.system(size: 10)).foregroundStyle(.white)
            .lineLimit(2).minimumScaleFactor(0.85)
            Spacer(minLength: 4)

        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func action(_ label: Text, primary: Bool) -> some View {
        label.font(.system(size: 12, weight: .semibold)).lineLimit(1)
            .foregroundStyle(primary ? Self.onAccent : .white)
            .frame(maxWidth: .infinity).frame(height: 44)
            .background(primary ? Self.accent : Self.raised, in: RoundedRectangle(cornerRadius: 12))
    }

    @ViewBuilder
    private func link(_ url: URL, @ViewBuilder label: () -> some View) -> some View {
        if interactive { Link(destination: url, label: label) }
        else { label() }
    }

    @ViewBuilder
    private func button(_ intent: some AppIntent, @ViewBuilder label: () -> some View) -> some View {
        if interactive { Button(intent: intent, label: label).buttonStyle(.plain) }
        else { label() }
    }
}

extension LiveHeadline {
    /// The status glyph and tint it is drawn in.
    var state: LiveChatState {
        switch self {
        case .needsYou: return .needsYou
        case .failed: return .failed
        case .working, .none: return .working
        case .watching: return .watching
        case .allDone: return .done
        }
    }
}

/// Nekko's face for a headline: startled when something waits or broke, pleased when all is done.
struct LiveIslandCat: View {
    let headline: LiveHeadline

    var body: some View {
        switch headline {
        case .needsYou, .failed: PixelCat(shocked: true)
        case .allDone: PixelCat(happy: true)
        case .working, .watching, .none: PixelCat()
        }
    }
}

/// The compact Island's few letters: what it waits for, or how many chats work.
struct LiveIslandLabel: View {
    let state: LiveCardState
    let headline: LiveHeadline

    var body: some View {
        Group {
            switch headline {
            case .needsYou(let chat): chat?.callId == nil ? Text("Answer?") : Text("Allow?")
            case .failed: Text("Stopped")
            case .working: Text(state.count(.working), format: .number).monospacedDigit()
            case .watching: Text(state.count(.watching), format: .number).monospacedDigit()
            case .allDone: Text("Done")
            case .none: EmptyView()
            }
        }
        .font(.caption2.weight(.semibold))
        .foregroundStyle(headline.state.tint)
        .lineLimit(1)
    }
}

/// The compact and minimal Dynamic Island while the card's mic is up: a microphone,
/// amber once speech is heard, so listening shows even with the island collapsed.
struct LiveMicIndicator: View {
    let state: LiveCardState
    var size: CGFloat = 14

    var body: some View {
        MicGlyph()
            .stroke(state.heard == LiveCardVoice.hearing ? LiveCardView.attention : LiveCardView.accent,
                    style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
            .frame(width: size, height: size)
            .accessibilityLabel(Text("Listening"))
    }
}
