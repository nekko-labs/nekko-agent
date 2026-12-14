import Foundation

/// A plugin on the computer as a phone sees it (`PHONE_PLUGIN_VIEW`, decision 0179):
/// no hashes, permissions or paths.
public struct PhonePlugin: Equatable, Sendable, Identifiable {
    /// How much a plugin may do: Style (looks only), Mod (the app's own parts), Full access (runs code).
    public enum Level: String, Sendable { case style, mod, full }

    public let id: String
    public let name: String
    public let version: String
    public let level: Level
    public let enabled: Bool
    /// Whether the level word is worth showing next to the name (Style plugins are plain).
    public let showsLevel: Bool
    public let verified: Bool
    /// Why Nekko's safety list stopped it; nil when it is not stopped.
    public let blockedReason: String?

    public init(id: String, name: String, version: String = "", level: Level, enabled: Bool, showsLevel: Bool = true, verified: Bool = false, blockedReason: String? = nil) {
        self.id = id
        self.name = name
        self.version = version
        self.level = level
        self.enabled = enabled
        self.showsLevel = showsLevel
        self.verified = verified
        self.blockedReason = blockedReason
    }

    public var blocked: Bool { blockedReason != nil }

    /// The switch the phone offers: a blocked plugin has none, and a Full access plugin
    /// can only be turned off here (the computer refuses turning it on, decision 0179).
    public enum Control: Equatable, Sendable { case toggle, offOnly, atComputer, blocked }
    public var control: Control {
        if blocked { return .blocked }
        if level == .full { return enabled ? .offOnly : .atComputer }
        return .toggle
    }

    public static func one(_ v: JSONValue?) -> PhonePlugin? {
        guard let v, let id = v.str("id"), !id.isEmpty, let name = v.str("name") else { return nil }
        // An unknown level reads as the strongest, so the phone never offers to turn it on.
        let level = v.str("level").flatMap(Level.init(rawValue:)) ?? .full
        let blocked = v["blocked"]
        let reason = blocked.flatMap { $0.isNull ? nil : ($0.str("reason") ?? "") }
        return PhonePlugin(id: id, name: name, version: v.str("version") ?? "", level: level, enabled: v.flag("enabled"),
                           showsLevel: v["showsLevel"]?.bool ?? true, verified: v.flag("verified"), blockedReason: reason)
    }

    public static func list(_ v: JSONValue?) -> [PhonePlugin] {
        (v?.array ?? []).compactMap(one)
    }
}

/// One theme from a Style plugin that is on (`PHONE_PLUGIN_THEME_VIEW`). Colours are `0xRRGGBB`.
public struct PluginTheme: Equatable, Sendable, Identifiable {
    public enum Mode: String, Sendable { case light, dark }

    /// `<plugin id>:<theme id>`: what `themePreset` carries.
    public let id: String
    public let plugin: String
    public let pluginName: String
    public let label: String
    public let mode: Mode
    public let accent, accent2: UInt32
    public let paper, surface, surface2, ink, inkSoft, inkFaint, line: UInt32?

    public init(id: String, plugin: String, pluginName: String, label: String, mode: Mode, accent: UInt32, accent2: UInt32,
                paper: UInt32? = nil, surface: UInt32? = nil, surface2: UInt32? = nil, ink: UInt32? = nil,
                inkSoft: UInt32? = nil, inkFaint: UInt32? = nil, line: UInt32? = nil) {
        self.id = id
        self.plugin = plugin
        self.pluginName = pluginName
        self.label = label
        self.mode = mode
        self.accent = accent
        self.accent2 = accent2
        self.paper = paper
        self.surface = surface
        self.surface2 = surface2
        self.ink = ink
        self.inkSoft = inkSoft
        self.inkFaint = inkFaint
        self.line = line
    }

    public static func one(_ v: JSONValue?) -> PluginTheme? {
        guard let v, let id = v.str("id"), Appearance.isPluginThemeId(id), let label = v.str("label"),
              let mode = v.str("mode").flatMap(Mode.init(rawValue:)),
              let accent = Appearance.hex(v.str("accent")) else { return nil }
        let plugin = v.str("plugin") ?? String(id.prefix { $0 != ":" })
        return PluginTheme(id: id, plugin: plugin, pluginName: v.str("pluginName") ?? plugin, label: label, mode: mode,
                           accent: accent, accent2: Appearance.hex(v.str("accent2")) ?? accent,
                           paper: Appearance.hex(v.str("paper")), surface: Appearance.hex(v.str("surface")),
                           surface2: Appearance.hex(v.str("surface2")), ink: Appearance.hex(v.str("ink")),
                           inkSoft: Appearance.hex(v.str("inkSoft")), inkFaint: Appearance.hex(v.str("inkFaint")),
                           line: Appearance.hex(v.str("line")))
    }

    public static func list(_ v: JSONValue?) -> [PluginTheme] {
        (v?.array ?? []).compactMap(one)
    }

    /// Cached as JSON on the phone so a chosen theme still draws offline.
    public func json() -> JSONValue {
        var o: [String: JSONValue] = ["id": .string(id), "plugin": .string(plugin), "pluginName": .string(pluginName),
                                      "label": .string(label), "mode": .string(mode.rawValue),
                                      "accent": .string(Self.hex(accent)), "accent2": .string(Self.hex(accent2))]
        for (k, c) in [("paper", paper), ("surface", surface), ("surface2", surface2), ("ink", ink), ("inkSoft", inkSoft), ("inkFaint", inkFaint), ("line", line)] {
            if let c { o[k] = .string(Self.hex(c)) }
        }
        return .object(o)
    }

    static func hex(_ c: UInt32) -> String { "#" + String(format: "%06x", c) }
}
