#if DEBUG
import NekkoKit
import NekkoProtocol
import SwiftUI

/// The production views over deterministic in-memory data; never pairs or calls a host.
struct PhoneParityFixture: View {
    @Environment(Prefs.self) private var prefs
    @Environment(ComputersStore.self) private var store
    @State private var path: [Route] = []
    @State private var step = 0
    var body: some View {
        SidePanelHost(go: { r in if let r { path.append(r) } }, edgeSwipe: false) {
            NavigationStack {
                ChatsView(path: $path)
                    .safeAreaInset(edge: .bottom) {
                        HStack {
                            Button("Advance agent") { step = (step + 1) % 4; store.seedParityFixture(step: step) }
                            NavigationLink("Folders") { FoldersView() }
                        }.buttonStyle(.bordered).padding(8)
                    }
            }
        }
        .task {
            prefs.chatListView = .standard
            store.seedParityFixture()
            if ProcessInfo.processInfo.arguments.contains("-uiTestAnimateGroups") {
                for next in 1...3 {
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled else { return }
                    step = next
                    store.seedParityFixture(step: next)
                }
            }
        }
    }
}
/// The chat list's search inside messages (#3448) over seeded chats and what they said;
/// `-uiTestChatSearchOlder`: a computer without `sessions:finderText`, summaries only.
struct ChatSearchFixture: View {
    @Environment(Prefs.self) private var prefs
    @Environment(ComputersStore.self) private var store
    @Environment(PhoneChats.self) private var phone
    @State private var path: [Route] = []
    var body: some View {
        // The real panel and destinations, so the side panel's test can open them (#4273).
        SidePanelHost(go: { r in path = r.map { [$0] } ?? [] }, edgeSwipe: path.isEmpty) {
            NavigationStack(path: $path) {
                ChatsView(path: $path)
                    .navigationDestination(for: Route.self) { r in RouteView(route: r, path: $path, openChat: { path.append(.chat($0)) }) }
            }
        }
            .task {
                prefs.chatListView = .standard
                store.seedFinderFixture(older: ProcessInfo.processInfo.arguments.contains("-uiTestChatSearchOlder"))
                if ProcessInfo.processInfo.arguments.contains("-uiTestPhoneChats") {
                    phone.seedListFixture()
                    prefs.chatListView.groupBy = .none
                }
            }
    }
}
struct PhoneComposerFixture: View {
    @Environment(PhoneChats.self) private var phone
    var body: some View {
        NavigationStack { PhoneChatView(chatId: "phone-parity") }
            .task { phone.seedComposerFixture() }
    }
}
/// The real Talk bar over a phone chat, with a scripted, silent conversation. No microphone, voice or model is used.
/// `-uiTestTalkTranslate YES` turns English and Japanese on; `-uiTestTalkInterrupt YES` talks over the first reply.
/// `-uiTestTalkSlow YES` halves the pace, for a test that checks every turn.
struct VoiceConversationFixture: View {
    @Environment(PhoneChats.self) private var phone
    @Environment(AppModel.self) private var app
    /// The chat's own Talk, held by the app like the real one.
    private var talk: Talk { app.voices.talk(for: VoiceSessions.chat("phone-parity")) }

    var body: some View {
        NavigationStack { PhoneChatView(chatId: "phone-parity") }
            .task {
                phone.seedComposerFixture()
                let translating = UserDefaults.standard.bool(forKey: "uiTestTalkTranslate")
                phone.setInterpret("phone-parity", translating ? Interpret("en", "ja") : nil)
                let interrupt = UserDefaults.standard.bool(forKey: "uiTestTalkInterrupt") ? "Start with Android" : nil
                let ready = ("What is ready?", "The iPhone changes are ready for review. The Android ones need another test.")
                talk.script(.phone("phone-parity"), turns: translating
                    ? [("今日はお酒を控えてください。", "Please avoid alcohol today."), ("Is there anything I should avoid eating?", "食べない方がいいものはありますか？")]
                    : interrupt == nil ? [ready] : [ready, ("", "Android first, then.")], phone: phone, interrupt: interrupt,
                    // Slower, so a busy Mac's test sees each turn before it ends.
                    pace: interrupt == nil && !UserDefaults.standard.bool(forKey: "uiTestTalkSlow") ? 4 : 8)
            }
    }
}

/// The agent details' Model Server section with fixed values, for captures (`-uiTestModelServer`, `-uiTestModelServerLocked`).
struct ModelServerFixture: View {
    @State private var server = ModelServerSettings.from(["maxLoaded": 2, "idleTtlSeconds": 900, "jitLoad": true,
        "clientModelSettings": .bool(!ProcessInfo.processInfo.arguments.contains("-uiTestModelServerLocked"))])!
    var body: some View {
        NavigationStack {
            List {
                Section {
                    ModelServerControls(server: server, loadable: ModelInfo.list([["id": "qwen3-coder-30b", "name": "Qwen3 Coder 30B"], ["id": "gemma-3-27b", "name": "Gemma 3 27B"]]),
                                        holdsModels: true, load: { _ in }, unloadAll: {}, set: { _ in }) { _ in }
                } header: {
                    Text("Model Server")
                } footer: {
                    Text(server.devicesChoose ? "Each change asks for Face ID." : "gomi’s Model Server keeps its own model settings. Change them there, or turn on Connected devices choose model settings.")
                }
            }
            .navigationTitle("Agent on gomi")
        }
    }
}

/// The chat's new Run settings rows and its Tools list, with fixed values, for captures.
/// #2600: Incognito on reads as a warning in Run settings, and Privacy Shield marks the
/// values it will replace in the draft (decision 0141). Production views, fixed data.
struct PrivacyMarksFixture: View {
    @Environment(\.palette) private var palette
    @State private var options: [String: JSONValue] = ["offline": false, "incognito": true]
    @State private var text = "Email jane@acme.com the invoice and call +1 555 0100 tomorrow"
    @State private var focused = false
    private let marks = [PrivacyMark(value: "jane@acme.com", token: "[PII_EMAIL_1]", kind: "email"),
                         PrivacyMark(value: "+1 555 0100", token: "[PII_PHONE_1]", kind: "phone")]
    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Run settings").font(.caption2.weight(.semibold)).foregroundStyle(palette.inkFaint)
                    ForEach(RunOption.all.filter { ["offline", "incognito"].contains($0.key) }) { option in
                        RunOptionRow(option: option, value: options[option.key]) { options[option.key] = $0 }
                    }
                }
                MarkdownComposerField(text: $text, focused: $focused, placeholder: "Message", privacyMarks: marks)
                Spacer()
            }
            .padding(16)
            .background(palette.paper)
            .navigationTitle("Privacy")
        }
    }
}

struct RunSettingsFixture: View {
    @Environment(\.palette) private var palette
    @State private var options: [String: JSONValue] = ["memory": "project", "guidance": "rules", "privacy": ["mode": "redact"]]
    @State private var off: [String] = ["web_fetch"]
    @State private var showTools = ProcessInfo.processInfo.arguments.contains("-uiTestRunSettingsTools")
    var body: some View {
        NavigationStack {
            List {
                Section("Approach") {
                    ForEach(RunOption.all.filter(\.isApproach)) { option in
                        RunOptionRow(option: option, value: options[option.key]) { options[option.key] = $0 }
                    }
                }
                Section("Run settings") {
                    ForEach(RunOption.all.filter { ["memory", "guidance", "privacy"].contains($0.key) }) { option in
                        RunOptionRow(option: option, value: options[option.key]) { options[option.key] = $0 }
                    }
                    Button { showTools = true } label: {
                        HStack { Text("Tools"); Spacer(); Text("\(off.count) off").foregroundStyle(palette.inkSoft) }
                    }
                    .accessibilityIdentifier("run.disabledTools")
                }
            }
            .navigationTitle("Run settings")
            .sheet(isPresented: $showTools) {
                        ToolsList(load: { [ToolInfo(name: "bash", description: "Run a shell command in the chat's folder."),
                                           ToolInfo(name: "read_file", description: "Read a file in the chat's folders."),
                                           ToolInfo(name: "web_fetch", description: "Fetch a web page and read it as text."),
                                           ToolInfo(name: "spawn_agent", description: "Start a sub-agent for part of the work.")] },
                                  disabled: { off },
                                  set: { name, on in off = off.filter { $0 != name } + (on ? [] : [name]) })
            }
        }
    }
}
#endif
