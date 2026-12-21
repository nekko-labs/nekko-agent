import Foundation

/// The computer's saved Voice, Photo and Video configurations (`settings.mediaConfigurations`, spec/chat/chat-modes-and-configurations.md).
/// A phone lists them, shows which is the default and applies one to a chat (`mediaConfigurations:apply`, the computer
/// does the merge). It also saves one (the chat's current settings under a typed name), stars one and deletes one,
/// each a signed Change call that touches only this list (`mediaConfigurations:save`, `:setDefault`, `:delete`).
/// It never renames one, and never sends the settings to keep: the computer reads the chat's own.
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

    /// The longest name the gate takes, in UTF-16 units (the desktop cuts a name to the same length).
    public static let nameChars = 40
    /// The longest id the gate takes.
    public static let idChars = 64

    /// A name the gate takes: something visible, at most `nameChars`, no control character or line break.
    public static func nameOk(_ name: String) -> Bool {
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, name.utf16.count <= nameChars else { return false }
        return !name.unicodeScalars.contains { $0.value <= 0x1F || $0.value == 0x7F || $0.value == 0x85 || $0.value == 0x2028 || $0.value == 0x2029 }
    }

    /// An id as the computer makes one: lowercase letters, digits and `-`, starting with a letter or digit.
    public static func idOk(_ id: String) -> Bool {
        guard !id.isEmpty, id.utf8.count <= idChars, let first = id.unicodeScalars.first else { return false }
        func lowerOrDigit(_ u: Unicode.Scalar) -> Bool { (u.value >= 0x61 && u.value <= 0x7A) || (u.value >= 0x30 && u.value <= 0x39) }
        return lowerOrDigit(first) && id.unicodeScalars.allSatisfy { lowerOrDigit($0) || $0 == "-" }
    }

    /// The `mediaConfigurations:save` arguments, or nil for a chat id or name the gate would refuse.
    public static func saveArgs(chatId: String, mode: Mode, name: String) -> [JSONValue]? {
        guard !chatId.isEmpty, chatId.utf8.count <= 128, nameOk(name) else { return nil }
        return [.string(chatId), .string(mode.rawValue), .string(name)]
    }

    /// The `mediaConfigurations:setDefault` arguments: a configuration to star for the mode, or nil to clear the star.
    public static func setDefaultArgs(mode: Mode, configId: String?) -> [JSONValue]? {
        guard let configId else { return [.string(mode.rawValue), .null] }
        return idOk(configId) ? [.string(mode.rawValue), .string(configId)] : nil
    }

    /// The `mediaConfigurations:delete` arguments.
    public static func deleteArgs(configId: String) -> [JSONValue]? { idOk(configId) ? [.string(configId)] : nil }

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
