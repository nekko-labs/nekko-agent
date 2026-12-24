import Foundation
import NekkoKit

/// Library files synced through Nekko Cloud (NekkoKit `LibraryFiles`): each file's bytes and thumbnail as files
/// in a folder of their own in Application Support. Like the other offline files they are encrypted by the system
/// until the iPhone is first unlocked and left out of iCloud and computer backups. Signing out, forgetting
/// everything and removal from sync delete the folder. Copies opened from a share link (#4729) use a folder of
/// their own, `SharedWithYou`, one per share id, that only Remove from Library deletes.
@MainActor
final class LibraryFileStore: LibraryFiles {
    private let dir: URL
    private let fm: FileManager

    init(folder: String = "LibraryFiles", fileManager: FileManager = .default) {
        fm = fileManager
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        dir = base.appendingPathComponent(folder, isDirectory: true)
    }

    @discardableResult
    func write(_ id: String, name: String, data: Data) -> Bool { put(data, in: folder(id), as: name) }

    @discardableResult
    func writeThumbnail(_ id: String, data: Data) -> Bool { put(data, in: folder(id), as: "thumbnail") }

    func url(_ id: String, name: String) -> URL? {
        let url = folder(id).appendingPathComponent(name)
        return fm.fileExists(atPath: url.path) ? url : nil
    }

    func thumbnail(_ id: String) -> Data? { try? Data(contentsOf: folder(id).appendingPathComponent("thumbnail")) }

    /// Only the path: whether it is there is found out by whoever reads it, off the main thread.
    nonisolated func thumbnailURL(_ id: String) -> URL? { Self.folder(id, in: dir).appendingPathComponent("thumbnail") }

    func remove(_ id: String) { try? fm.removeItem(at: folder(id)) }

    func removeAll() { try? fm.removeItem(at: dir) }

    private func put(_ data: Data, in folder: URL, as name: String) -> Bool {
        do {
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: folder.appendingPathComponent(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            // The folder is left out of backups, and so is everything in it.
            var root = dir
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try root.setResourceValues(values)
            return true
        } catch {
            return false
        }
    }

    /// One folder per file, named by its object id (base64url), kept to safe characters regardless.
    private func folder(_ id: String) -> URL { Self.folder(id, in: dir) }

    private nonisolated static func folder(_ id: String, in dir: URL) -> URL {
        let kept = String(id.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" })
        return dir.appendingPathComponent(kept.isEmpty ? "file" : kept, isDirectory: true)
    }
}
