import Foundation

/// One of the computer's profiles (spec/platform/profiles.md, slice 4; #3680):
/// Personal, Work, a client. Made and deleted on a computer only.
public struct PhoneProfile: Equatable, Sendable, Identifiable {
    /// A chat-group colour: a preset index, or `#rrggbb`.
    public enum Color: Equatable, Sendable {
        case preset(Int)
        case hex(String)
    }

    public enum Icon: Equatable, Sendable {
        /// One of the bundled cat faces, by id.
        case cat(String)
        /// A picture the user uploaded, as a data URL.
        case image(dataUrl: String)
    }

    public let id: String
    public let name: String
    /// nil when the computer sent none the phone can read: draw the default.
    public let color: Color?
    public let icon: Icon?

    public init(id: String, name: String, color: Color? = nil, icon: Icon? = nil) {
        self.id = id
        self.name = name
        self.color = color
        self.icon = icon
    }

    static func from(_ v: JSONValue) -> PhoneProfile? {
        guard let id = v.str("id"), !id.isEmpty, let name = v.str("name") else { return nil }
        var color: Color?
        if let hex = v.str("color") {
            color = .hex(hex)
        } else if let preset = v.long("color") {
            color = .preset(Int(preset))
        }
        var icon: Icon?
        let kind = v["icon"]?.str("kind")
        if kind == "cat", let cat = v["icon"]?.str("id") {
            icon = .cat(cat)
        } else if kind == "image", let url = v["icon"]?.str("dataUrl") {
            icon = .image(dataUrl: url)
        }
        return PhoneProfile(id: id, name: name, color: color, icon: icon)
    }
}

/// The computer's profiles as `settings:get` carries them: `profiles` and
/// `activeProfileId`, sent only with Experimental profiles on and more than one
/// profile. Without them (an older computer, or profiles off) the phone shows
/// one list, as before. A chat names its profile in `profileId`; one with
/// none, or naming a profile that is gone, belongs to the first (the desktop's
/// `profileOfChat`). Held to `Fixtures/phone-profiles.json`, a copy of
/// `crates/nekko-remote/tests/golden/phone-profiles.json`.
public struct PhoneProfiles: Equatable, Sendable {
    public let list: [PhoneProfile]
    /// The computer's active profile: new chats go there unless the phone names another.
    public let activeId: String?

    /// What an older computer, or one with profiles off, sends: one list.
    public static let single = PhoneProfiles(list: [], activeId: nil)

    public init(list: [PhoneProfile], activeId: String?) {
        self.list = list
        self.activeId = list.isEmpty ? nil : (list.contains { $0.id == activeId } ? activeId : list.first?.id)
    }

    /// More than one profile: the chat list's title becomes the profile and opens the switcher.
    public var shown: Bool { list.count > 1 }

    public var active: PhoneProfile? { list.first { $0.id == activeId } }

    public static func from(_ settings: JSONValue?) -> PhoneProfiles {
        let list = (settings?["profiles"]?.array ?? []).compactMap(PhoneProfile.from)
        return PhoneProfiles(list: list, activeId: settings?.str("activeProfileId"))
    }

    /// The profile a chat belongs to, by its `profileId`; nil with no profiles.
    public func profileId(ofChat profileId: String?) -> String? {
        guard let first = list.first else { return nil }
        return list.first { $0.id == profileId }?.id ?? first.id
    }

    public func chats(in profileId: String, _ chats: [SessionSummary]) -> [SessionSummary] {
        chats.filter { self.profileId(ofChat: $0.profileId) == profileId }
    }

    /// `session:create`'s arguments: the folder, then the profile when the phone names one.
    /// An older computer ignores the profile and makes the chat in its active one.
    public static func createArgs(workspaceId: String?, profileId: String?) -> [JSONValue] {
        guard let profileId else { return workspaceId.map { [.string($0)] } ?? [] }
        return [workspaceId.map(JSONValue.string) ?? .null, .object(["profileId": .string(profileId)])]
    }
}
