import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Voice chats on the phone (spec/phone/voice-chats.md), the iPhone's mirror of Android's VoiceChatTest and
/// VoiceChatControllerTest: the wire shapes, the settings the computer would refuse, and the turn's route.
@MainActor
final class VoiceChatTests: XCTestCase {
    private func json(_ s: String) throws -> JSONValue { try JSONValue.parse(s) }

    private func online(params: VoiceChatParams? = nil) async throws -> (ComputersStore, SigningConnection) {
        var connections: [SigningConnection] = []
        var session: [String: JSONValue] = ["id": "s", "title": "Voice", "chatType": "voice", "messages": [], "queue": []]
        if let params { session["voiceParams"] = params.json }
        let reply = JSONValue.object(session)
        let store = ComputersStore(store: MemoryStore(), makeConnection: { config in
            let c = SigningConnection(config: config)
            c.replies = [
                Channels.appInfo: { _ in [:] },
                Channels.sessionGet: { _ in reply },
                Channels.settingsGet: { _ in [:] },
                Channels.sessionCreate: { _ in ["id": "s", "messages": []] },
                Channels.sessionSetOptions: { args in
                    // The computer saves what it was given and answers with the chat.
                    var saved = session
                    if let p = args.last?["voiceParams"] { saved["voiceParams"] = p }
                    return .object(saved)
                },
                Channels.voicePhoneOptions: { _ in
                    ["voices": [["id": "kokoro:af_heart", "name": "Heart", "engine": "kokoro"]], "ready": ["enabled": true, "kokoro": true]]
                },
            ]
            connections.append(c)
            return c
        }, deviceName: { "iPhone" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) })
        store.load()
        try await store.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        store.changeSigner = SoftwareChangeSigner()
        connections[0].online()
        for _ in 0..<50 { await Task.yield() }
        await store.refresh()
        return (store, connections[0])
    }

    func testATurnIsSignableAndCarriesNoSettingsPathOrFile() throws {
        var p = VoiceChatParams()
        p.task = .edit
        p.speed = 1.25
        let turn = p.turn(sessionId: "s1", prompt: "")
        XCTAssertEqual(Set(turn.object?.keys.map { $0 } ?? []), ["sessionId", "task"])
        XCTAssertTrue(try ChangeProof.canonicalJSON(.array([turn])).contains("\"task\":\"edit\""))
        XCTAssertEqual(Set(p.turn(sessionId: "s1", prompt: "hello").object?.keys.map { $0 } ?? []), ["sessionId", "task", "prompt"])
        XCTAssertTrue(Channels.change.contains(Channels.chatVoiceTurn))
        XCTAssertTrue(Channels.all.contains(Channels.voicePhoneOptions) && Channels.all.contains(Channels.voiceResultFetch))
        XCTAssertFalse(Channels.change.contains(Channels.voicePhoneOptions))
        XCTAssertFalse(Channels.change.contains(Channels.voiceResultFetch))
        for refused in ["voice:voiceMake", "voice:voiceRename", "voice:voiceDelete", "voice:convertVoices", "voice:packInstall", "chat:narrate", "chat:voiceOver", "chat:convert", "chat:transcribe"] {
            XCTAssertFalse(Channels.all.contains(refused), refused)
        }
    }

    func testSavedSettingsKeepFractionsAndRoundTrip() throws {
        var p = VoiceChatParams()
        p.task = .convert; p.voiceId = "kokoro:af_heart"; p.speed = 1.25; p.maxPause = 0.5; p.speakerCount = 3
        let options = p.sessionOptions
        XCTAssertEqual(options["chatType"]?.string, "voice")
        XCTAssertEqual(VoiceChatParams.from(options["voiceParams"]), p)
        XCTAssertEqual(VoiceChatParams.from(try json("{}")), VoiceChatParams())
    }

    func testValuesTheComputerWouldRefuseAreNotValid() throws {
        var bad: [VoiceChatParams] = []
        var p = VoiceChatParams(); p.speed = 3; bad.append(p)
        p = VoiceChatParams(); p.style = "loud"; bad.append(p)
        p = VoiceChatParams(); p.voiceId = "../x"; bad.append(p)
        p = VoiceChatParams(); p.voiceId = "-v"; bad.append(p)
        p = VoiceChatParams(); p.voiceId = "a\\b"; bad.append(p)
        p = VoiceChatParams(); p.speakerCount = 1; bad.append(p)
        p = VoiceChatParams(); p.maxPause = 9; bad.append(p)
        for b in bad { XCTAssertFalse(b.valid) }
        XCTAssertEqual(VoiceChatParams.from(try json(#"{"speed":9,"voiceId":"/etc","format":"flac"}"#)), VoiceChatParams())
    }

    func testOptionsListVoicesByIdAndNameAndWhichTasksAreReady() throws {
        let o = try XCTUnwrap(VoiceOptions.from(try json("""
        {"voices":[{"id":"kokoro:af_heart","name":"Heart","engine":"kokoro","locale":"en-US"},{"id":"Samantha","name":"Samantha","engine":"system"},{"id":"../x","name":"bad"}],
         "madeVoices":[{"id":"v_1","name":"Mum"}],"ready":{"kokoro":true,"convert":true,"enabled":true}}
        """)))
        XCTAssertEqual(o.speaking.map(\.id), ["kokoro:af_heart", "Samantha"])
        XCTAssertEqual(o.converting.map(\.id), ["kokoro:af_heart", "v_1"])
        XCTAssertTrue(o.kokoro && o.convert && o.enabled && !o.transcribe && !o.ffmpeg)
    }

    func testAReplyShowsItsRecordingPartsAndTranscriptFromThePhoneView() throws {
        let m = try json("""
        {"id":"m","role":"assistant","content":"","audio":[{"mime":"audio/mp4","name":"a.m4a","bytes":6}],
         "spoken":{"task":"narrate","voiceId":"kokoro:af_heart","speed":1.25,"format":"m4a","parts":[{"title":"Intro","text":"Hi","start":0},{"title":null,"text":"Bye","start":3.5}]},
         "transcript":{"files":[{"format":"txt","name":"a.txt","mime":"text/plain","bytes":2}],"paragraphs":[{"start":1.5,"speaker":"Speaker 1","text":"Hello"}]},
         "voiceOver":{"saved":true,"files":[]}}
        """)
        let r = try XCTUnwrap(VoiceReply.from(m))
        XCTAssertEqual(r.files.map(\.kind), ["audio", "transcript", "saved"])
        XCTAssertEqual(r.player?.name, "a.m4a")
        XCTAssertEqual(r.parts.map(\.start), [0, 3.5])
        XCTAssertEqual(r.detail, "1.25x · m4a")
        XCTAssertEqual(r.voiceId, "kokoro:af_heart")
        XCTAssertEqual(r.paragraphs.first?.text, "Hello")
        XCTAssertNil(VoiceReply.from(try json(#"{"role":"assistant","content":"hi"}"#)))
        XCTAssertEqual(VoiceReply.clock(65), "1:05")
        // A voice reply with no words still makes a transcript block.
        let blocks = Transcript.fromMessages([try XCTUnwrap(ChatMessage.from(m))])
        XCTAssertEqual(blocks.count, 1)
    }

    func testAFileArrivesInPiecesInOrderAndRefusesGaps() async throws {
        let whole = Data((0..<10).map { UInt8($0) })
        var asked: [Int64] = []
        var out = Data()
        let file = VoiceFile(kind: "audio", index: 0, name: "a.m4a", mime: "audio/mp4", bytes: 10)
        try await VoiceResults.download(chat: "s", message: "m", file: file, fetch: { args in
            let offset = args[4].int64 ?? -1
            XCTAssertEqual(args[2].string, "audio")
            asked.append(offset)
            let end = min(whole.count, Int(offset) + 4)
            let piece = whole.subdata(in: Int(offset)..<end)
            return ["name": "a.m4a", "mime": "audio/mp4", "total": 10, "offset": .int(offset),
                    "chunk": .string(piece.base64EncodedString()), "done": .bool(end >= whole.count)]
        }, sink: { out.append($0) })
        XCTAssertEqual(asked, [0, 4, 8])
        XCTAssertEqual(out, whole)
        do {
            try await VoiceResults.download(chat: "s", message: "m", file: file, fetch: { _ in
                ["name": "a", "mime": "audio/mp4", "total": 10, "offset": 4, "chunk": "AAAA", "done": false]
            }, sink: { _ in })
            XCTFail("an out of order piece must stop the download")
        } catch { XCTAssertTrue(error.localizedDescription.contains("out of order")) }
    }

    func testCreatingAVoiceChatNamesNoModelAndNeverSendsText() async throws {
        let (store, c) = try await online()
        let options = try await store.voiceOptions()
        XCTAssertTrue(options.enabled)
        XCTAssertEqual(store.voiceChoices?.voices.first?.name, "Heart")
        let id = try await store.createVoiceChat(workspaceId: nil)
        XCTAssertEqual(id, "s")
        XCTAssertEqual(c.callsTo(Channels.sessionSetOptions), [["s", ["chatType": "voice"]]])
        XCTAssertTrue(c.callsTo(Channels.chatSend).isEmpty)
        XCTAssertTrue(c.callsTo(Channels.chatVoiceTurn).isEmpty)
    }

    func testANarrateTurnIsSignedWithNoSettingsAndNeverQueuedAsText() async throws {
        var p = VoiceChatParams(); p.speed = 1.25
        let (store, c) = try await online(params: p)
        let chat = ChatModel(sessionId: "s", store: store)
        await chat.start()?.value
        defer { chat.stop() }
        XCTAssertTrue(chat.isVoiceChat)
        XCTAssertNil(chat.blocked, "needs no text model")
        _ = try await chat.send("Read this aloud")
        XCTAssertEqual(c.signedTo(Channels.chatVoiceTurn), [[["sessionId": "s", "task": "narrate", "prompt": "Read this aloud"]]])
        XCTAssertTrue(c.callsTo(Channels.chatSend).isEmpty)
        XCTAssertTrue(c.callsTo(Channels.chatQueue).isEmpty)
        XCTAssertTrue(store.outbox.items.isEmpty)
        XCTAssertFalse(chat.sending)
    }

    func testRefusalsBeforeAnythingIsSent() async throws {
        let (store, c) = try await online(params: VoiceChatParams())
        let chat = ChatModel(sessionId: "s", store: store)
        await chat.start()?.value
        defer { chat.stop() }
        do { _ = try await chat.send("   "); XCTFail("Narrate needs words") }
        catch { XCTAssertTrue(error.localizedDescription.contains("Write or paste")) }
        do { _ = try await chat.send("x", skill: SkillSummary(name: "s", description: "")); XCTFail("no skills") } catch {}
        do { _ = try await chat.send("x", images: ["data:image/png;base64,x"]); XCTFail("no photos") } catch {}
        var convert = VoiceChatParams(); convert.task = .convert
        let (store2, c2) = try await online(params: convert)
        let chat2 = ChatModel(sessionId: "s", store: store2)
        await chat2.start()?.value
        defer { chat2.stop() }
        do { _ = try await chat2.send(""); XCTFail("Convert needs a voice") }
        catch { XCTAssertTrue(error.localizedDescription.contains("Choose the voice")) }
        c2.status(RelayStatus(.offline))
        for _ in 0..<50 { await Task.yield() }
        XCTAssertNotNil(chat2.blocked)
        XCTAssertTrue(c.signedTo(Channels.chatVoiceTurn).isEmpty && c2.signedTo(Channels.chatVoiceTurn).isEmpty)
    }

    func testSavingSettingsSendsFractionsUnsignedAndNeedsTheComputerToConfirm() async throws {
        let (store, c) = try await online(params: VoiceChatParams())
        let chat = ChatModel(sessionId: "s", store: store)
        await chat.start()?.value
        defer { chat.stop() }
        var p = VoiceChatParams(); p.task = .transcribe; p.speed = 1.25
        try await chat.setVoiceParams(p)
        XCTAssertEqual(c.callsTo(Channels.sessionSetOptions).last, ["s", p.sessionOptions])
        XCTAssertTrue(c.signedTo(Channels.sessionSetOptions).isEmpty, "settings are an unsigned change of the chat")
        var bad = p; bad.speed = 5
        do { try await chat.setVoiceParams(bad); XCTFail("out of range") } catch {}
    }
}
