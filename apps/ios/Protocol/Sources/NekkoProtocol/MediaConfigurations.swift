import Foundation

/// The computer's saved Voice, Photo and Video configurations (`settings.mediaConfigurations`, spec/chat/chat-modes-and-configurations.md).
/// A phone lists them, shows which is the default and applies one to a chat (`mediaConfigurations:apply`, the computer
/// does the merge). It never saves, renames or deletes one: those are settings writes a phone does not make.
public struct MediaConfiguration: Equatable, Sendable, Identifiable {
    public enum Mode: String, CaseIterable, Sendable { case voice, photo, video }

    public let id: String
    public let name: String
    public let mode: Mode
    /// The settings it names, as the computer sent them (fractions kept).
    public let params: JSONValue

    public init(id: String, name: String, mode: Mode, params: JSONValue = .object([:])) {
        self.id = id; self.name = name; self.mode = mode; self.params = params
    }

    /// The most a mode keeps (`MAX_CONFIGURATIONS_PER_MODE`); a longer list from a computer is cut.
    public static let maxPerMode = 24

    public static func list(_ v: JSONValue?) -> [MediaConfiguration] {
        var counts: [Mode: Int] = [:]
        return (v?.array ?? []).compactMap { c in
            guard let id = c.str("id"), !id.isEmpty, id.utf16.count <= 128, let mode = c.str("mode").flatMap(Mode.init(rawValue:)),
                  let name = c.str("name")?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
            counts[mode, default: 0] += 1
            guard counts[mode]! <= maxPerMode else { return nil }
            return MediaConfiguration(id: id, name: String(name.prefix(40)), mode: mode, params: c["params"] ?? .object([:]))
        }
    }

    /// `{ voice?, photo?, video? }`: the configuration starred for each mode.
    public static func defaults(_ v: JSONValue?) -> [Mode: String] {
        var out: [Mode: String] = [:]
        for mode in Mode.allCases { if let id = v?.str(mode.rawValue), !id.isEmpty { out[mode] = id } }
        return out
    }

    /// The `mediaConfigurations:apply` argument: a chat and a configuration, by id. No settings travel from the phone.
    public static func applyArgs(chatId: String, configId: String) -> [JSONValue] { [.string(chatId), .string(configId)] }

    /// One quiet line about what it holds, for the list: the voice and task, or the model and shape.
    public func detail(voiceName: (String) -> String?, modelName: (String) -> String?) -> String {
        switch mode {
        case .voice:
            let task = VoiceTask.parse(params.str("task"))
            let voice = params.str("voiceId").flatMap(voiceName)
            return [voice, task.rawValue.prefix(1).uppercased() + task.rawValue.dropFirst()].compactMap { $0 }.joined(separator: " · ")
        case .photo, .video:
            let model = params.str("modelId").flatMap(modelName)
            let shape = ImageShape.of(width: Int(params.long("width") ?? 0), height: Int(params.long("height") ?? 0))?.ratio
            return [model, shape].compactMap { $0 }.joined(separator: " · ")
        }
    }
}

/// A mode's configurations, in the computer's order, with its default.
public struct MediaConfigurationList: Equatable, Sendable {
    public var all: [MediaConfiguration]
    public var defaults: [MediaConfiguration.Mode: String]

    public init(all: [MediaConfiguration] = [], defaults: [MediaConfiguration.Mode: String] = [:]) {
        self.all = all; self.defaults = defaults
    }

    public func of(_ mode: MediaConfiguration.Mode) -> [MediaConfiguration] { all.filter { $0.mode == mode } }

    /// The configuration starred for `mode`, while it is still in the list.
    public func starred(_ mode: MediaConfiguration.Mode) -> MediaConfiguration? {
        defaults[mode].flatMap { id in of(mode).first { $0.id == id } }
    }

    /// Photo and Video settings a configuration names, laid over `base` here for a chat that is not made yet
    /// (a made chat is changed by the computer). Only the keys that mode keeps.
    public static func overlay(_ c: MediaConfiguration, on base: ImageChatParams) -> ImageChatParams {
        var p = base
        if let m = c.params.str("modelId") { p.modelId = m }
        if let w = c.params.long("width") { p.width = Int(w) }
        if let h = c.params.long("height") { p.height = Int(h) }
        if c.mode == .photo {
            if let s = c.params.long("steps") { p.steps = Int(s) }
            if let g = c.params.dbl("cfgScale") { p.cfgScale = g }
            if let seed = c.params.long("seed") { p.seed = seed }
        }
        return p
    }
}
