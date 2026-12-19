import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// Voice chat parity on phones: saved configurations, narration redo and takes, reusing an upload,
/// narrating an attached file, video models, and a Voice reply surviving in a chat's offline copy.
@MainActor
final class PhoneParityTests: XCTestCase {
    private func json(_ s: String) throws -> JSONValue { try JSONValue.parse(s) }

    // MARK: Saved configurations

    func testSavedConfigurationsAreReadPerModeWithTheirDefault() throws {
        let v = try json("""
        [{"id":"a","name":"Calm","mode":"voice","params":{"voiceId":"kokoro:af_heart","task":"narrate"}},
         {"id":"b","name":"Wide","mode":"photo","params":{"modelId":"flux","width":1024,"height":576}},
         {"id":"c","name":"Clip","mode":"video","params":{"modelId":"wan"}},
         {"id":"","name":"No id","mode":"voice"},{"id":"d","name":"  ","mode":"voice"},{"id":"e","name":"Odd","mode":"audio"}]
        """)
        let list = MediaConfiguration.list(v)
        XCTAssertEqual(list.map(\.id), ["a", "b", "c"], "rows the computer would not have written are dropped")
        let all = MediaConfigurationList(all: list, defaults: MediaConfiguration.defaults(try json(#"{"photo":"b","voice":""}"#)))
        XCTAssertEqual(all.of(.voice).map(\.id), ["a"])
        XCTAssertEqual(all.starred(.photo)?.id, "b")
        XCTAssertNil(all.starred(.voice), "an empty default is no default")
        XCTAssertEqual(list[0].detail(voiceName: { _ in "Heart" }, modelName: { _ in nil }), "Heart · Narrate")
        XCTAssertEqual(list[1].detail(voiceName: { _ in nil }, modelName: { $0 == "flux" ? "FLUX" : nil }), "FLUX · 16:9")
    }

    func testAConfigurationListIsCappedPerMode() throws {
        let rows = (0..<30).map { i in JSONValue.object(["id": .string("v\(i)"), "name": "n", "mode": "voice"]) }
        XCTAssertEqual(MediaConfiguration.list(.array(rows)).count, MediaConfiguration.maxPerMode)
    }

    func testApplyCarriesOnlyTwoIdsAndIsNotASignedCall() {
        XCTAssertEqual(MediaConfiguration.applyArgs(chatId: "s", configId: "a"), [.string("s"), .string("a")])
        XCTAssertTrue(Channels.all.contains(Channels.mediaConfigurationsApply))
        XCTAssertFalse(Channels.change.contains(Channels.mediaConfigurationsApply))
    }

    func testSettingsReadTheComputersConfigurations() throws {
        let s = try XCTUnwrap(PcSettings.from(try json(#"{"mediaConfigurations":[{"id":"a","name":"Calm","mode":"voice"}],"defaultMediaConfigurations":{"voice":"a"}}"#)))
        XCTAssertTrue(s.mediaConfigurationsKnown)
        XCTAssertEqual(s.mediaConfigurations.map(\.id), ["a"])
        XCTAssertEqual(s.defaultMediaConfigurations[.voice], "a")
        let old = try XCTUnwrap(PcSettings.from(try json("{}")))
        XCTAssertFalse(old.mediaConfigurationsKnown, "an older computer has no saved list to show")
    }

    // MARK: Video models

    func testOnlyClipModelsAreMarkedVideo() throws {
        let models = ImageChatModel.list(try json("""
        [{"id":"flux","name":"FLUX","modality":"image"},{"id":"wan","name":"Wan","modality":"image","video":true},{"id":"asr","name":"Ears","modality":"audio"}]
        """))
        XCTAssertEqual(models.map(\.id), ["flux", "wan"])
        XCTAssertEqual(models.filter(\.video).map(\.id), ["wan"])
    }

    // MARK: Redo

    func testRedoRequestsCarryNoSpeedAndAreSigned() throws {
        let redo = try XCTUnwrap(VoiceRedo.redo(task: .narrate, session: "s", message: "m", index: 1, voice: .voice("kokoro:af_heart"), text: "Hello"))
        XCTAssertEqual(redo.channel, Channels.chatNarrateRedo)
        let body = try XCTUnwrap(redo.args.first)
        XCTAssertEqual(Set(body.object?.keys.map { $0 } ?? []), ["sessionId", "messageId", "part", "voiceId", "text"])
        XCTAssertNil(body["speed"])
        XCTAssertNoThrow(try ChangeProof.canonicalJSON(.array(redo.args)))
        let line = try XCTUnwrap(VoiceRedo.redo(task: .voiceover, session: "s", message: "m", index: 0, voice: .keep, text: nil))
        XCTAssertEqual(line.channel, Channels.chatVoiceOverRedo)
        XCTAssertEqual(Set(line.args[0].object?.keys.map { $0 } ?? []), ["sessionId", "messageId", "line"])
        let standard = try XCTUnwrap(VoiceRedo.redoAll(task: .narrate, session: "s", message: "m", voice: .standard))
        XCTAssertEqual(standard.channel, Channels.chatNarrateRedoAll)
        XCTAssertEqual(standard.args[0]["voiceId"], .null, "the computer's default voice is an explicit null")
        XCTAssertEqual(VoiceRedo.redoAll(task: .voiceover, session: "s", message: "m", voice: .keep)?.channel, Channels.chatVoiceOverRedoAll)
        for c in [Channels.chatNarrateRedo, Channels.chatNarrateRedoAll, Channels.chatNarrateVersion,
                  Channels.chatVoiceOverRedo, Channels.chatVoiceOverRedoAll, Channels.chatVoiceOverVersion] {
            XCTAssertTrue(Channels.change.contains(c), c)
            XCTAssertTrue(Channels.all.contains(c), c)
        }
    }

    func testRedoRefusesWhatTheComputerWould() {
        XCTAssertNil(VoiceRedo.redo(task: .narrate, session: "s", message: "m", index: -1, voice: .keep, text: nil))
        XCTAssertNil(VoiceRedo.redo(task: .narrate, session: "s", message: "m", index: 0, voice: .keep, text: "   "))
        XCTAssertNil(VoiceRedo.redo(task: .narrate, session: "s", message: "m", index: 0, voice: .keep, text: String(repeating: "x", count: VoiceRedo.textChars + 1)))
        XCTAssertNil(VoiceRedo.redo(task: .narrate, session: "s", message: "m", index: 0, voice: .voice("../etc/passwd"), text: nil))
        XCTAssertNil(VoiceRedo.version(task: .narrate, session: "s", message: "m", index: 0, version: -1))
    }

    func testSwitchingATakeNamesThePartAndTheVersion() throws {
        let v = try XCTUnwrap(VoiceRedo.version(task: .voiceover, session: "s", message: "m", index: 2, version: 0))
        XCTAssertEqual(v.channel, Channels.chatVoiceOverVersion)
        XCTAssertEqual(v.args[0].long("line"), 2)
        XCTAssertEqual(v.args[0].long("version"), 0)
    }

    // MARK: Attachments

    func testATurnCarriesAnAttachmentNameOnly() {
        let p = VoiceChatParams()
        XCTAssertNil(p.turn(sessionId: "s", prompt: "")["attachment"])
        XCTAssertEqual(p.turn(sessionId: "s", prompt: "", attachment: "script.md")["attachment"], .string("script.md"))
    }

    func testEarlierFilesAreTheChatsOwnAndFitTheTask() {
        let paths = ["/x/a/old.txt", "/x/a/talk.m4a", "/x/a/script.md", "/x/a/old.txt", "/x/a/notes.pdf", "C:\\u\\b.mp3"]
        XCTAssertEqual(VoiceAttachments.names(of: paths, for: .narrate), ["old.txt", "script.md"], "newest first, once each")
        XCTAssertEqual(VoiceAttachments.names(of: paths, for: .transcribe), ["b.mp3", "talk.m4a"])
        XCTAssertTrue(VoiceAttachments.nameOk("script.md"))
        for bad in ["", "..", "a/b.md", "a\\b.md", " a.md", "a\u{0}.md"] { XCTAssertFalse(VoiceAttachments.nameOk(bad), bad) }
    }

    // MARK: Offline copy

    func testAVoiceReplyKeepsItsWordsPartsTakesAndTranscriptButNoRecording() async throws {
        let raw: JSONValue = [
            "id": "s", "title": "Voice", "chatType": "voice", "updatedAt": 1,
            "voiceParams": ["task": "narrate"],
            "messages": [
                ["id": "u", "role": "user", "content": "Good morning"],
                ["id": "a", "role": "assistant", "content": "", "audio": [["name": "narration.wav", "mime": "audio/wav", "bytes": 1000]],
                 "spoken": ["task": "narrate", "voiceId": "kokoro:af_heart", "speed": 1.0, "format": "wav", "parts": [
                    ["title": "Opening", "text": "Good morning", "start": 0.0, "version": 1,
                     "versions": [["n": 0, "text": "Good morning", "voiceId": "kokoro:af_heart"], ["n": 1, "text": "Good morning", "voiceId": "kokoro:af_sky"]]],
                    ["text": "Welcome", "start": 2.5],
                 ]]],
                ["id": "t", "role": "assistant", "content": "", "transcript": ["source": "talk.m4a", "duration": 61.0, "paragraphs": [
                    ["start": 0.0, "speaker": "Ann", "text": "Hello there"], ["start": 12.0, "text": "More"],
                 ], "files": [["name": "talk.txt", "mime": "text/plain", "bytes": 10]]]],
            ],
        ]
        let live = try XCTUnwrap(Session.from(raw))
        let files = MemoryTranscriptCache()
        let writer = SavedTranscripts(now: { 5 })
        writer.use(files, computerId: "pc")
        writer.save(live)
        await writer.flush()
        let saved = String(decoding: try XCTUnwrap(files.chats("pc").first.flatMap { files.files[$0] }), as: UTF8.self)
        XCTAssertFalse(saved.contains("base64"))
        let reader = SavedTranscripts(now: { 6 })
        reader.use(files, computerId: "pc")
        let back = try XCTUnwrap(reader.saved("s")).session
        XCTAssertEqual(back.voiceParams?.task, .narrate)
        let narration = try XCTUnwrap(back.messages.first { $0.id == "a" }?.voice)
        XCTAssertEqual(narration.parts.map(\.text), ["Good morning", "Welcome"])
        XCTAssertEqual(narration.parts[0].title, "Opening")
        XCTAssertEqual(narration.parts[0].versions.map(\.n), [0, 1])
        XCTAssertEqual(narration.parts[0].version, 1)
        XCTAssertEqual(narration.player?.name, "narration.wav", "the name stays so the row can say it needs the computer")
        XCTAssertEqual(narration.voiceId, "kokoro:af_heart")
        XCTAssertEqual(narration.revision, try XCTUnwrap(live.messages.first { $0.id == "a" }?.voice).revision)
        let transcript = try XCTUnwrap(back.messages.first { $0.id == "t" }?.voice)
        XCTAssertEqual(transcript.paragraphs.map(\.text), ["Hello there", "More"])
        XCTAssertEqual(transcript.paragraphs.first?.speaker, "Ann")
    }
}
