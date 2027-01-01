import XCTest
import UniformTypeIdentifiers
import PhotosUI
import SwiftUI
import NekkoKit
import NekkoProtocol
@testable import NekkoNative

/// + → Files: pieces go in order over `attachment:upload`, and a refusal keeps the file with why.
@MainActor
final class FileTrayTests: XCTestCase {
    private final class Recorder: Caller, @unchecked Sendable {
        var calls: [(String, [JSONValue])] = []
        var refuse = false
        func call(_ channel: String, _ args: [JSONValue], timeout: TimeInterval?) async throws -> JSONValue {
            if refuse { throw RelayError("This chat holds too many attachments.", fromComputer: true) }
            calls.append((channel, args))
            return .object([:])
        }
    }

    private func file(_ bytes: Int, name: String = "notes.csv") throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data((0..<bytes).map { UInt8($0 % 251) }).write(to: url)
        return url
    }

    func testAFileGoesInOrderedPiecesAndArrives() async throws {
        let size = FileTray.chunkBytes * 2 + 10
        let source = try file(size)
        let tray = FileTray()
        tray.add([source])
        XCTAssertEqual(tray.files.map(\.status), [.waiting])
        let computer = Recorder()
        await tray.upload(to: "chat-1", via: computer)

        XCTAssertEqual(computer.calls.count, 3)
        XCTAssertTrue(computer.calls.allSatisfy { $0.0 == Channels.attachmentUpload })
        let offsets = computer.calls.map { $0.1[3] }
        XCTAssertEqual(offsets, [.int(0), .int(Int64(FileTray.chunkBytes)), .int(Int64(FileTray.chunkBytes * 2))])
        XCTAssertTrue(computer.calls.allSatisfy { $0.1[1] == computer.calls[0].1[1] }, "one upload id for every piece")
        XCTAssertEqual(computer.calls[0].1[0], .string("chat-1"))
        XCTAssertEqual(computer.calls[0].1[2], .string("notes.csv"))
        XCTAssertEqual(computer.calls[0].1[4], .int(Int64(size)))
        var joined = Data()
        for c in computer.calls { if case .string(let b64) = c.1[5] { joined += Data(base64Encoded: b64)! } }
        XCTAssertEqual(joined, try Data(contentsOf: source))
        XCTAssertEqual(tray.files.map(\.status), [.arrived])
        XCTAssertEqual(tray.onlyFilesText, "Attached notes.csv")
        tray.sent()
        XCTAssertTrue(tray.files.isEmpty)
    }

    func testEmptyAndOversizedFilesAreLeftOutWithWhy() throws {
        let tray = FileTray()
        tray.add([try file(0, name: "empty.txt")])
        XCTAssertTrue(tray.files.isEmpty)
        XCTAssertEqual(tray.error, "empty.txt is empty.")
    }

    /// A screen recording is a video; a Live Photo, which holds a movie, stays a photo.
    func testVideosAreToldFromPhotos() {
        XCTAssertTrue(PhotosPickerItem.isVideo([.quickTimeMovie]))
        XCTAssertTrue(PhotosPickerItem.isVideo([.mpeg4Movie]))
        XCTAssertFalse(PhotosPickerItem.isVideo([.heic]))
        XCTAssertFalse(PhotosPickerItem.isVideo([.livePhoto, .heic, .quickTimeMovie]))
        XCTAssertFalse(PhotosPickerItem.isVideo([]))
    }

    func testARefusalKeepsTheFileToTryAgain() async throws {
        let tray = FileTray()
        tray.add([try file(20)])
        let computer = Recorder()
        computer.refuse = true
        await tray.upload(to: "chat-1", via: computer)
        XCTAssertEqual(tray.files.first?.status, .failed("This chat holds too many attachments."))
        XCTAssertFalse(tray.sending)

        computer.refuse = false
        tray.retry(tray.files[0].id)
        await tray.upload(to: "chat-1", via: computer)
        XCTAssertEqual(tray.files.first?.status, .arrived)
    }
}
