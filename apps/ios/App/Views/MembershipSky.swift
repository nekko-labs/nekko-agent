import SwiftUI
import NekkoKit
import NekkoProtocol

struct MembershipSky: View {
    let plan: String

    private var title: LocalizedStringKey {
        switch plan {
        case "pro": "Pro"
        case "trial": "Trial"
        case "team": "Enterprise"
        default: "Free"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("Nekko Cloud").font(.subheadline.weight(.medium))
            Text(title).font(.title.bold())
        }
        .foregroundStyle(.white)
        .padding(.leading, 16)
        .containerRelativeFrame(.horizontal, count: 2, spacing: 16)
        .frame(maxWidth: .infinity, minHeight: 110, alignment: .leading)
        .background { Image("membership_sky").interpolation(.none).resizable() }
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .accessibilityElement(children: .combine)
    }
}

struct HardwareArt: View {
    let computer: Computer
    let width: CGFloat

    private var asset: String? {
        switch computer.icon {
        case "desktop": "hardware_desktop"
        case "laptop": "hardware_laptop"
        case "tower": "hardware_tower"
        case "mini": "hardware_mini"
        case "server", "rack": "hardware_server"
        case nil: computer.platform == "darwin" ? "hardware_laptop" : "hardware_desktop"
        default: nil
        }
    }

    var body: some View {
        Group {
            if let asset { Image(asset).resizable().scaledToFit() }
            else { ComputerGlyph(icon: computer.icon, size: 32) }
        }
        .frame(width: width, height: width * 0.74)
        .accessibilityHidden(true)
    }
}

func connectionName(_ address: String) -> String {
    let host = URL(string: address)?.host?.lowercased()
    if host == "nekko-agent-relay.fly.dev" || host == "relay.nekkoagent.com" { return "Nekko Cloud Relay" }
    return routeName(RelayRoute.of(address))
}
