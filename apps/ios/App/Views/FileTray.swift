import Foundation
import NekkoKit
import NekkoProtocol
import Observation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Files going with a message (composer-add-menu-design.html), as Android's clips (ClipTray.kt):
/// a file is not carried in the message. It goes to the computer in pieces over `attachment:upload`,
/// and the computer attaches it to the chat, so the next message reads it. Send waits while one is
/// going. A file never waits in an outbox: it needs the computer connected.
@MainActor @Observable
final class FileTray {
    enum Status: Equatable { case waiting, sending, arrived, failed(String) }

    struct File: Identifiable, Equatable {
        let id = UUID()
        let name: String
        let size: Int
        /// The phone's own copy: the picker's access to the original ends with the picker.
        let local: URL
        var sent = 0
        var status: Status = .waiting
    }

    /// The computer's cap for one file (`PHONE_UPLOAD.maxBytes`).
    static let maxBytes = 50_000_000
    /// One piece, inside the relay's frame as base64 (`PHONE_UPLOAD.chunkBytes`).
    static let chunkBytes = 3 * 1024 * 1024

    private(set) var files: [File] = []
    var error: String?

    var sending: Bool { files.contains { $0.status == .sending } }
    var waiting: Bool { files.contains { $0.status == .waiting } }
    var arrived: [File] { files.filter { $0.status == .arrived } }

    /// Takes picked files, copying each so it can go later; a note says why any was left out.
    func add(_ urls: [URL]) {
        var refused: [String] = []
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let name = url.lastPathComponent
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if size <= 0 { refused.append(String(localized: "\(name) is empty.")); continue }
            if size > Self.maxBytes { refused.append(String(localized: "\(name) is larger than 50 MB.")); continue }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("composer-files/\(UUID().uuidString)", isDirectory: true)
            let copy = dir.appendingPathComponent(name)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                try FileManager.default.copyItem(at: url, to: copy)
                files.append(File(name: name, size: size, local: copy))
            } catch {
                refused.append(String(localized: "Couldn’t read \(name)."))
            }
        }
        error = refused.isEmpty ? nil : refused.joined(separator: " ")
    }

    /// Takes videos picked from the photo library.
    func add(videos: [PhotosPickerItem]) async {
        var copies: [URL] = [], unread = false
        for item in videos {
            if let movie = try? await item.loadTransferable(type: PickedMovie.self) { copies.append(movie.file) } else { unread = true }
        }
        defer { for copy in copies { try? FileManager.default.removeItem(at: copy.deletingLastPathComponent()) } }
        guard !Task.isCancelled else { return }
        add(copies)
        if unread { error = [error, String(localized: "Couldn’t read that video.")].compactMap(\.self).joined(separator: " ") }
    }

    /// Sends every waiting file to `chat`, each in order, piece after piece.
    func upload(to chat: String, via caller: Caller) async {
        for file in files where file.status == .waiting {
            set(file.id) { $0.status = .sending; $0.sent = 0 }
            do {
                let handle = try FileHandle(forReadingFrom: file.local)
                defer { try? handle.close() }
                let uploadId = UUID().uuidString
                var sent = 0
                while sent < file.size {
                    guard let piece = try handle.read(upToCount: Self.chunkBytes), !piece.isEmpty else {
                        throw RelayError(String(localized: "\(file.name) changed while it was sending. Pick it again."))
                    }
                    _ = try await caller.call(Channels.attachmentUpload, [
                        .string(chat), .string(uploadId), .string(file.name),
                        .int(Int64(sent)), .int(Int64(file.size)), .string(piece.base64EncodedString()),
                    ])
                    sent += piece.count
                    set(file.id) { $0.sent = sent }
                }
                set(file.id) { $0.status = .arrived }
                try? FileManager.default.removeItem(at: file.local.deletingLastPathComponent())
            } catch {
                set(file.id) { $0.status = .failed(error.localizedDescription) }
            }
        }
    }

    /// Tries a failed file again from the start (the computer drops the broken upload).
    func retry(_ id: UUID) { set(id) { if case .failed = $0.status { $0.status = .waiting; $0.sent = 0 } } }

    /// Drops a file that hasn't arrived; one that has is already attached on the computer.
    func remove(_ id: UUID) {
        guard let file = files.first(where: { $0.id == id }), file.status != .arrived, file.status != .sending else { return }
        try? FileManager.default.removeItem(at: file.local.deletingLastPathComponent())
        files.removeAll { $0.id == id }
        error = nil
    }

    /// The message went: the files that arrived went with it.
    func sent() { files.removeAll { $0.status == .arrived } }

    /// The message to send when only files were attached, so the chat shows what went.
    var onlyFilesText: String {
        arrived.isEmpty ? "" : String(localized: "Attached \(arrived.map(\.name).joined(separator: ", "))")
    }

    private func set(_ id: UUID, _ change: (inout File) -> Void) {
        guard let i = files.firstIndex(where: { $0.id == id }) else { return }
        change(&files[i])
    }
}

/// A video from the photo library, copied as it arrives: the library takes its own file back at once.
private struct PickedMovie: Transferable {
    let file: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("picked-videos/\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let copy = dir.appendingPathComponent(received.file.lastPathComponent)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(file: copy)
        }
    }
}

extension PhotosPickerItem {
    /// A Live Photo holds a movie too, and goes as the photo it is.
    var isVideo: Bool { Self.isVideo(supportedContentTypes) }

    static func isVideo(_ types: [UTType]) -> Bool {
        types.contains { $0.conforms(to: .movie) } && !types.contains { $0.conforms(to: .image) || $0.conforms(to: .livePhoto) }
    }
}

/// The files above the message: name, then size, a filling bar while it goes, or why it failed.
struct ComposerFiles: View {
    let tray: FileTray
    var retry: ((UUID) -> Void)? = nil
    @Environment(\.palette) private var palette

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(tray.files) { file in chip(file).transition(.opacity.combined(with: .scale(scale: 0.98))) }
            }
            .padding(.vertical, 2)
        }
        .animation(.easeOut(duration: 0.2), value: tray.files.map(\.id))
        .accessibilityIdentifier("composer.files")
    }

    private func chip(_ file: FileTray.File) -> some View {
        HStack(spacing: 8) {
            let ext = (file.name as NSString).pathExtension
            Text(ext.isEmpty ? "FILE" : String(ext.uppercased().prefix(4)))
                .font(.system(size: 8, weight: .bold)).foregroundStyle(palette.inkSoft)
                .frame(width: 26, height: 30)
                .background(palette.ink.opacity(0.06), in: RoundedRectangle(cornerRadius: 5))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(file.name).font(.footnote.weight(.medium)).foregroundStyle(palette.ink).lineLimit(1).truncationMode(.middle)
                switch file.status {
                case .sending:
                    ProgressView(value: Double(file.sent), total: Double(max(file.size, 1))).tint(palette.accent)
                        .animation(.easeOut(duration: 0.26), value: file.sent)
                case .failed(let why):
                    Text(why).font(.caption2).foregroundStyle(palette.danger).lineLimit(1)
                default:
                    Text(file.size.formatted(.byteCount(style: .file))).font(.caption2).foregroundStyle(palette.inkFaint)
                }
            }
            .frame(maxWidth: 150, alignment: .leading)
            if case .failed = file.status, let retry {
                Button { retry(file.id) } label: { Image(systemName: "arrow.clockwise").foregroundStyle(palette.inkSoft) }
                    .frame(width: 32, height: 32).contentShape(Rectangle())
                    .accessibilityLabel("Try again")
            }
            if file.status != .arrived && file.status != .sending {
                Button { tray.remove(file.id) } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(palette.inkFaint) }
                    .frame(width: 32, height: 32).contentShape(Rectangle())
                    .accessibilityLabel("Remove \(file.name)")
            }
        }
        .padding(.leading, 8).padding(.trailing, 4).padding(.vertical, 6)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}
