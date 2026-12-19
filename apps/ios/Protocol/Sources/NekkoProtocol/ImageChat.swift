import Foundation

/// The local diffusion turn's wire parameters (shared/chat.ts). No provider or file paths.
public struct ImageChatParams: Equatable, Sendable, Codable {
    public var modelId: String?
    public var width = 1024
    public var height = 1024
    public var steps = 28
    // Existing Change proofs accept safe integers only. Do not silently round
    // a fractional CFG read from a desktop-created image session.
    public var cfgScale = 4.0
    public var seed: Int64 = -1

    public init(modelId: String? = nil) { self.modelId = modelId }

    public static func from(_ v: JSONValue?) -> ImageChatParams? {
        guard let v, v.object != nil else { return nil }
        var p = ImageChatParams(modelId: v.str("modelId"))
        p.width = Int(v.long("width") ?? 1024)
        p.height = Int(v.long("height") ?? 1024)
        p.steps = Int(v.long("steps") ?? 28)
        p.cfgScale = v.dbl("cfgScale") ?? 4.5
        p.seed = v.long("seed") ?? -1
        return p
    }

    public var valid: Bool {
        (256...2048).contains(width) && width % 64 == 0
            && (256...2048).contains(height) && height % 64 == 0
            && (1...100).contains(steps) && cfgScale.isFinite && cfgScale == cfgScale.rounded() && (0...30).contains(cfgScale)
            && (-1...2_147_483_647).contains(seed)
    }

    public var json: JSONValue {
        var o: [String: JSONValue] = ["width": .int(Int64(width)), "height": .int(Int64(height)),
            "steps": .int(Int64(steps)), "cfgScale": .double(cfgScale), "seed": .int(seed)]
        if let modelId { o["modelId"] = .string(modelId) }
        return .object(o)
    }

    public var sessionOptions: JSONValue { .object(["chatType": .string("image"), "imageParams": json]) }

    /// A Video chat keeps a model and a shape only (the clip's sampling is the computer's): saved as a partial `imageParams`.
    public var videoOptions: JSONValue {
        var o: [String: JSONValue] = ["width": .int(Int64(width)), "height": .int(Int64(height))]
        if let modelId { o["modelId"] = .string(modelId) }
        return .object(["chatType": .string("video"), "imageParams": .object(o)])
    }

    /// The shape rule alone (a Video chat has no steps or guidance of its own).
    public var shapeValid: Bool {
        (256...2048).contains(width) && width % 64 == 0 && (256...2048).contains(height) && height % 64 == 0
    }

    /// The shape as `1024x576`, as the desktop names it.
    public var size: String { "\(width)x\(height)" }
    /// The `chat:generateImage` argument, signed as a whole. With photos it is
    /// an edit (decision 0069): `images` (at most `PhotoEdit.maxPhotos`) and
    /// `size`, the first photo's shape at this chat's pixel count. Without
    /// photos neither key is present.
    public func generation(sessionId: String, prompt: String, images: [String] = []) -> JSONValue {
        var o: [String: JSONValue] = ["sessionId": .string(sessionId), "prompt": .string(prompt), "params": json]
        let photos = Array(images.prefix(PhotoEdit.maxPhotos))
        if let first = photos.first {
            let chosen = PixelSize(width: width, height: height)
            let size = PhotoEdit.size(of: first).map { PhotoEdit.editSize(photo: $0, chosen: chosen) } ?? chosen
            o["images"] = .array(photos.map { .string($0) })
            o["size"] = .object(["width": .int(Int64(size.width)), "height": .int(Int64(size.height))])
        }
        return .object(o)
    }
}

/// Only the safe, local image-model projection of engine:models is retained.
/// Never infer generation support from a name or from vision-input support.
public struct ImageChatModel: Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let format: String?
    public let state: String?
    /// The model makes clips (a Video chat lists only these).
    public let video: Bool

    public init(id: String, name: String, format: String? = nil, state: String? = nil, video: Bool = false) {
        self.id = id; self.name = name; self.format = format; self.state = state; self.video = video
    }

    public static func list(_ v: JSONValue?) -> [ImageChatModel] {
        (v?.array ?? []).compactMap { m in
            guard let id = m.str("id"), !id.isEmpty,
                  m.str("modality") == "image" || m.str("kind") == "image" else { return nil }
            return ImageChatModel(id: id, name: m.str("name") ?? id, format: m.str("format"), state: m.str("state"), video: m["video"]?.bool == true)
        }
    }
}


/// The five shapes of the desktop's Photo and Video panels, drawn as their own proportion.
public struct ImageShape: Equatable, Sendable, Identifiable {
    public let width: Int
    public let height: Int
    public let ratio: String
    public var id: String { "\(width)x\(height)" }

    public static let all: [ImageShape] = [
        ImageShape(width: 1024, height: 1024, ratio: "1:1"),
        ImageShape(width: 1024, height: 576, ratio: "16:9"),
        ImageShape(width: 576, height: 1024, ratio: "9:16"),
        ImageShape(width: 1024, height: 768, ratio: "4:3"),
        ImageShape(width: 768, height: 1024, ratio: "3:4"),
    ]

    /// The shape a chat's size is, or nil for a custom one kept from before.
    public static func of(width: Int, height: Int) -> ImageShape? { all.first { $0.width == width && $0.height == height } }
}
