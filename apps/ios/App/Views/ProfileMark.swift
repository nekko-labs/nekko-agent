import NekkoKit
import SwiftUI
import UIKit

/// The cats a profile can wear, the same drawings as the desktop
/// (`scripts/build-profile-cats.mjs` writes both files).
struct ProfileCat: Decodable {
    struct Layer: Decodable {
        /// `line` follows the theme, `tint` is the profile's colour, anything else is the coat.
        let color: String
        let rects: [[Int]]
    }

    let id: String
    let name: String
    /// The ids of the icons this cat took over from.
    let was: [String]
    let layers: [Layer]

    static let all: [ProfileCat] = Bundle.main.url(forResource: "profile-cats", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }
        .flatMap { try? JSONDecoder().decode([ProfileCat].self, from: $0) } ?? []

    /// The cat for a saved id; the first cat for one this version doesn't know.
    static func named(_ id: String) -> ProfileCat? {
        all.first { $0.id == id || $0.was.contains(id) } ?? all.first
    }
}

/// The profile's mark, the same as on the person's computers: its cat on nothing,
/// wearing something in the profile's colour, or the picture they uploaded.
struct ProfileMark: View {
    let look: ProfileLook
    var size: CGFloat = 40
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric private var scale: CGFloat = 1

    var body: some View {
        Group {
            if case .picture(let data) = look.icon, let picture = UIImage(data: data) {
                Image(uiImage: picture).resizable().scaledToFill()
                    .clipShape(RoundedRectangle(cornerRadius: size * scale * 0.3, style: .continuous))
            } else {
                cat
            }
        }
        .frame(width: size * scale, height: size * scale)
        .accessibilityHidden(true)
    }

    private var cat: some View {
        Canvas { context, canvas in
            var id = ""
            if case .cat(let chosen) = look.icon { id = chosen }
            // The drawing's 32 cells, less an empty one at each edge.
            let cell = canvas.width / 30
            for layer in ProfileCat.named(id)?.layers ?? [] {
                var path = Path()
                for r in layer.rects where r.count == 4 {
                    path.addRect(CGRect(x: CGFloat(r[0] - 1) * cell, y: CGFloat(r[1] - 1) * cell,
                                        width: CGFloat(r[2]) * cell, height: CGFloat(r[3]) * cell))
                }
                context.fill(path, with: .color(color(layer.color)), style: FillStyle(antialiased: false))
            }
        }
    }

    private func color(_ name: String) -> Color {
        switch name {
        case "line": Color(hex: scheme == .dark ? 0xF3E8EE : 0x2A201B)
        case "tint": Color(hex: Int(look.color))
        default: Color(hex: Int(name.dropFirst(), radix: 16) ?? 0)
        }
    }
}
