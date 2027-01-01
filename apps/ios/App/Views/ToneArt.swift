import NekkoKit
import SwiftUI

/// Nekko in each tone, for Customize > Tone: the desktop's drawings (ToneArt.tsx) on the same
/// 72x46 pixel grid. The moving parts play once, each time `plays` changes.
struct ToneArt: View {
    let tone: PhoneTone
    /// Counts up when this drawing is picked. Never changed when motion is reduced.
    let plays: Int
    @Environment(\.palette) private var palette

    static let grid = CGSize(width: 72, height: 46)
    // Nekko's own colours, on every theme (PixelHead in Mascot.tsx).
    private static let fur = Color(hex: 0x16161C), edge = Color(hex: 0xF3E8EE), nose = Color(hex: 0x854F6C)

    var body: some View {
        ZStack { drawing }
            .aspectRatio(Self.grid.width / Self.grid.height, contentMode: .fit)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var drawing: some View {
        switch tone {
        case .standard:
            nekko(6, 12)
            step(0, "M42 8H65V9H66V10H67V20H66V21H65V22H46L43 25V22H42V21H41V20H40V10H41V9H42Z", palette.surface2)
            step(1, "M45 12H62V14H45Z", palette.inkSoft)
            step(2, "M45 16H56V18H45Z", palette.inkSoft)
        case .friendly:
            nekko(14, 12, happy: true, arm: true)
            step(1, heart(53, 14), palette.accent)
            step(2, heart(60, 5), palette.accent)
            step(3, heart(7, 8), palette.accent)
        case .professional:
            nekko(6, 12, glasses: true)
            still("M20 39H24V41H25V45H24V46H20V45H19V41H20Z", palette.accent)
            step(0, "M44 8H62V13H67V42H44Z", palette.surface2)
            step(1, "M48 14H57V16H48Z", palette.accent)
            step(2, "M48 20H63V22H48ZM48 24H63V26H48ZM48 28H63V30H48ZM48 32H57V34H48Z", palette.inkSoft)
            step(3, "M48 37H50V38H52V37H54V36H57V37H59V38H56V37H54V38H52V39H48Z", palette.accent)
        case .concise:
            nekko(8, 12)
            step(0, "M44 10H62V11H63V12H64V27H63V28H62V29H48L45 32V29H44V28H43V27H42V12H43V11H44Z", palette.surface2)
            step(1, "M47 18H49V20H51V22H53V20H55V18H57V16H59V14H61V17H59V19H57V21H55V23H53V25H51V23H49V21H47Z", palette.accent)
        case .explanatory:
            nekko(0, 13, arm: true, waves: false)
            still("M41 3H71V30H41Z", palette.surface2)
            step(1, "M44 7H51V13H44Z", palette.accent)
            step(2, "M60 7H67V13H60ZM52 9H59V10H52ZM63 14H64V19H63Z", palette.inkSoft)
            step(3, "M60 20H67V26H60Z", palette.inkSoft)
            step(3, "M44 17H55V19H44ZM44 21H52V23H44Z", palette.inkFaint)
            still("M35 28H37V26H39V24H41V22H43V20H45V18H47V20H45V22H43V24H41V26H39V28H37V30H35Z", palette.accent).modifier(PixelMove(plays: plays, path: [CGPoint(x: 0, y: 1)]))
        }
    }

    @ViewBuilder private func nekko(_ x: CGFloat, _ y: CGFloat, happy: Bool = false, glasses: Bool = false, arm: Bool = false, waves: Bool = true) -> some View {
        let at = CGPoint(x: x, y: y)
        if arm {
            ZStack {
                outlined("M23 28H31V17H36V33H23Z", at)
                still("M33 19H34V22H33Z", Self.nose, at)
            }
            .modifier(PixelMove(plays: waves ? plays : 0, path: [CGPoint(x: 1, y: -2), CGPoint(x: -1, y: 0), CGPoint(x: 1, y: -2), CGPoint(x: -1, y: 0)]))
        }
        outlined("M9 25H23V29H25V33H7V29H9Z", at)
        ZStack {
            outlined("M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z", at)
            still(happy ? "M9 17H10V15H11V14H12V15H13V17H12V16H10V17Z M19 17H20V15H21V14H22V15H23V17H22V16H20V17Z" : "M11 15H13V18H11Z M20 15H22V18H20Z", .white, at)
            still("M15 20H17V21H15Z", Self.nose, at)
            if glasses {
                PixelShape(d: "M9 13H15V20H9ZM17 13H24V20H17ZM15 15H17", at: at, line: 1).fill(palette.accent, style: FillStyle(antialiased: false))
            }
        }
        .modifier(PixelMove(plays: plays, path: [CGPoint(x: 0, y: 1)]))
    }

    private func outlined(_ d: String, _ at: CGPoint) -> some View {
        ZStack {
            PixelShape(d: d, at: at, line: 2).fill(Self.edge, style: FillStyle(antialiased: false))
            PixelShape(d: d, at: at, inset: 1).fill(Self.fur, style: FillStyle(antialiased: false))
        }
    }

    private func still(_ d: String, _ color: Color, _ at: CGPoint = .zero) -> some View {
        PixelShape(d: d, at: at).fill(color, style: FillStyle(antialiased: false))
    }

    /// A part that arrives after the ones before it.
    private func step(_ n: Int, _ d: String, _ color: Color) -> some View {
        still(d, color).modifier(StepIn(plays: plays, delay: Double(n) * 0.18))
    }

    private func heart(_ x: Int, _ y: Int) -> String { "M\(x + 1) \(y)h2v1h1v-1h2v1h1v2h-1v1h-1v1h-1v1h-1v-1h-1v-1h-1v-1h-1v-2h1z" }
}

/// Fades in, rising 4 points, `delay` after the drawing starts.
private struct StepIn: ViewModifier {
    let plays: Int
    let delay: Double

    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: 1.0, trigger: plays) { view, shown in
            view.opacity(shown).offset(y: (1 - shown) * 4)
        } keyframes: { _ in
            MoveKeyframe(0)
            LinearKeyframe(0, duration: delay + 0.05)
            CubicKeyframe(1, duration: 0.2)
        }
    }
}

/// Steps through `path`, a pixel at a time as a sprite moves, then rests.
private struct PixelMove: ViewModifier {
    let plays: Int
    let path: [CGPoint]

    func body(content: Content) -> some View {
        GeometryReader { g in
            let pixel = g.size.width / ToneArt.grid.width
            content.keyframeAnimator(initialValue: Double(path.count), trigger: plays) { view, t in
                let at = t < Double(path.count) ? path[max(0, Int(t))] : .zero
                view.offset(x: at.x * pixel, y: at.y * pixel)
            } keyframes: { _ in
                MoveKeyframe(0)
                LinearKeyframe(Double(path.count), duration: 0.18 * Double(path.count))
            }
        }
    }
}

/// An SVG path (M, H, V, L and Z, either case) on the drawing's grid, moved by `at`.
/// `line` gives its outline that wide; `inset` shrinks it by that much of the outline.
struct PixelShape: Shape {
    let d: String
    var at: CGPoint = .zero
    var line: CGFloat = 0
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let scale = rect.width / ToneArt.grid.width
        let place = CGAffineTransform(scaleX: scale, y: scale).translatedBy(x: at.x, y: at.y)
        let shape = Self.parse(d)
        if line > 0 { return shape.strokedPath(StrokeStyle(lineWidth: line, lineJoin: .miter)).applying(place) }
        if inset > 0 { return shape.subtracting(shape.strokedPath(StrokeStyle(lineWidth: inset * 2, lineJoin: .miter))).applying(place) }
        return shape.applying(place)
    }

    static func parse(_ d: String) -> Path {
        var path = Path(), at = CGPoint.zero, start = CGPoint.zero
        var command: Character = "M", number = "", numbers: [CGFloat] = []
        func flushNumber() { if let v = Double(number) { numbers.append(v) }; number = "" }
        func run() {
            let relative = command.isLowercase
            switch command.uppercased() {
            case "M" where numbers.count >= 2, "L" where numbers.count >= 2:
                let p = CGPoint(x: numbers[0] + (relative ? at.x : 0), y: numbers[1] + (relative ? at.y : 0))
                if command.uppercased() == "M" { path.move(to: p); start = p } else { path.addLine(to: p) }
                at = p
            case "H" where numbers.count >= 1:
                at.x = numbers[0] + (relative ? at.x : 0); path.addLine(to: at)
            case "V" where numbers.count >= 1:
                at.y = numbers[0] + (relative ? at.y : 0); path.addLine(to: at)
            case "Z": path.closeSubpath(); at = start
            default: break
            }
            numbers = []
        }
        var begun = false
        for c in d {
            if c.isLetter {
                flushNumber()
                if begun { run() }
                command = c; begun = true
            } else if c == " " {
                flushNumber()
            } else {
                if c == "-", !number.isEmpty { flushNumber() }
                number.append(c)
            }
        }
        flushNumber()
        if begun { run() }
        return path
    }
}
