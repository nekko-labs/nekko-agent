import Foundation
import NekkoProtocol

/// The profile's name, colour and icon, as its account keeps them
/// (spec/platform/profiles.md, "One profile everywhere"): the same on every
/// device. The phone shows it; it is chosen on a computer.
public struct ProfileLook: Equatable, Sendable {
    public enum Icon: Equatable, Sendable {
        /// A cat's id in `profile-cats.json`, an older icon's id included.
        case cat(String)
        /// A picture the person uploaded.
        case picture(Data)
    }

    public var name: String
    /// `0xRRGGBB`: what the cat wears.
    public var color: UInt32
    public var icon: Icon

    /// What every account starts with, until someone chooses.
    public static let first = ProfileLook(name: "Personal", color: tints[0], icon: .cat("mochi"))

    /// The desktop's group colours (`--zone-tint-0` to `-5`), which a look names by number.
    static let tints: [UInt32] = [0x2FAE86, 0xE0952A, 0xE2704A, 0x4B98E0, 0xD25F93, 0x79A83A]

    public init(name: String, color: UInt32, icon: Icon) {
        self.name = name
        self.color = color
        self.icon = icon
    }

    /// A look as Nekko Cloud sends it. What this version can't read falls back to the first look's part.
    public init?(_ v: JSONValue?) {
        guard let v, let name = v.str("name") else { return nil }
        self.name = name
        if let i = v.long("color"), Self.tints.indices.contains(Int(clamping: i)) {
            color = Self.tints[Int(i)]
        } else if let hex = v.str("color"), hex.count == 7, hex.hasPrefix("#"), let c = UInt32(hex.dropFirst(), radix: 16) {
            color = c
        } else {
            color = Self.first.color
        }
        let picture = v["icon"]?.str("dataUrl").flatMap { url -> Data? in
            guard url.hasPrefix("data:image/"), let comma = url.range(of: ";base64,") else { return nil }
            return Data(base64Encoded: String(url[comma.upperBound...]))
        }
        icon = picture.map(Icon.picture) ?? v["icon"]?.str("id").map(Icon.cat) ?? Self.first.icon
    }
}
