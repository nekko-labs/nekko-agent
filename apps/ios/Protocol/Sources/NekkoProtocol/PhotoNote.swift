/// What a composer says about its photos when the picked model can't see them (#6060); nil when it can, or
/// its provider doesn't say. The same rules as Android's `PhotoNote`.
public struct PhotoNote: Equatable, Sendable {
    public enum Reason: Sendable {
        case blind
        /// A local model without its vision file, which only the computer can download.
        case needsFile
        /// The same, on a computer that downloads it by itself: the reply waits for it.
        case downloads
    }

    public let reason: Reason
    /// A model on the same local server that can see: switching costs nothing.
    public let use: ModelInfo?

    public init(reason: Reason, use: ModelInfo? = nil) {
        self.reason = reason
        self.use = use
    }

    /// `models`: the chosen provider's list.
    public static func of(_ models: [ModelInfo]?, modelId: String?, installsForFiles: Bool) -> PhotoNote? {
        guard let models, let model = models.first(where: { $0.id == modelId }), model.takesPhotos == false else { return nil }
        let missing = model.details["visionFile"] == "missing"
        if missing && installsForFiles { return PhotoNote(reason: .downloads) }
        let seeing = models.filter { $0.takesPhotos == true && ($0.loaded || $0.sizeBytes != nil) }
        return PhotoNote(reason: missing ? .needsFile : .blind, use: seeing.first(where: \.loaded) ?? seeing.first)
    }
}

extension ModelInfo {
    /// Whether its provider lists photos among what it takes; nil when it doesn't say.
    public var takesPhotos: Bool? {
        guard let inputs = details["inputModalities"], !inputs.isEmpty else { return nil }
        return inputs.split(separator: ",").contains { $0.lowercased().filter { $0 != " " } == "image" }
    }
}
