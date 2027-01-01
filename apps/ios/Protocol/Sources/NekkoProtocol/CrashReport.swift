import Foundation

/// The note *Send report* fills in after the app crashed: what kind of crash and
/// where in the code, for the person to read, add to and send themselves.
/// Never an exception's message, which can quote a chat.
public enum CrashReport {
    /// The frames nearest the crash say where it was; more would only fill the note.
    static let maxFrames = 25

    /// `json` is `MXCrashDiagnostic.jsonRepresentation()`; nil when it isn't one.
    /// Each frame is `binary uuid +offset`, which the build's dSYM turns into a function and line.
    public static func note(diagnostic json: Data) -> String? {
        guard let crash = try? JSONDecoder().decode(Diagnostic.self, from: json) else { return nil }
        let meta = crash.diagnosticMetaData
        let kind = [
            meta.appBuildVersion.map { "build \($0)" },
            meta.exceptionType.map { "exception \($0)" },
            meta.exceptionCode.map { "code \($0)" },
            meta.signal.map { "signal \($0)" },
        ].compactMap { $0 }.joined(separator: ", ")

        let stacks = crash.callStackTree.callStacks
        var frame = (stacks.first { $0.threadAttributed == true } ?? stacks.first)?.callStackRootFrames.first
        var frames: [String] = []
        var binaries: [String: String] = [:]
        while let f = frame, frames.count < maxFrames {
            let name = f.binaryName ?? "?"
            frames.append("\(name) +\(f.offsetIntoBinaryTextSegment ?? 0)")
            if let uuid = f.binaryUUID { binaries[name] = uuid }
            frame = f.subFrames?.first
        }
        // Only our own code needs its build id: Apple's frames are found by the OS version.
        let ours = binaries.filter { $0.key.hasPrefix("Nekko") }.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }
        return text([kind] + frames + ours)
    }

    static func text(_ details: [String]) -> String {
        "Right before it stopped, I: \n\nNekko Agent stopped unexpectedly.\n" + details.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    private struct Diagnostic: Decodable {
        let diagnosticMetaData: Meta
        let callStackTree: Tree
    }

    private struct Meta: Decodable {
        let appBuildVersion: String?
        let exceptionType: Int?
        let exceptionCode: Int?
        let signal: Int?
    }

    private struct Tree: Decodable {
        let callStacks: [Stack]
    }

    private struct Stack: Decodable {
        let threadAttributed: Bool?
        let callStackRootFrames: [Frame]
    }

    private struct Frame: Decodable {
        let binaryName: String?
        let binaryUUID: String?
        let offsetIntoBinaryTextSegment: Int?
        let subFrames: [Frame]?
    }
}
