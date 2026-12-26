import NekkoKit
import SwiftUI
import UIKit

/// Writing in a shared text file together (#5721), seen only while Nekko Cloud has it on for the file's owner:
/// `LiveEditing` (NekkoKit) holds the rules; this draws who is here, their carets, and following one of them.

/// The colours people have in a room, the same order on every screen.
enum LiveColor {
    static let onFace = Color(hex: 0x17171D)
    static func face(_ n: Int) -> Color { Color(hex: ShareFace.colors[n % ShareFace.colors.count]) }

    /// Dark enough to read as a line on a light page.
    static func line(_ n: Int) -> UIColor {
        let face = UIColor(face(n))
        return UIColor { $0.userInterfaceStyle == .dark ? face : face.darker }
    }
}

private extension UIColor {
    var darker: UIColor {
        var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
        getRed(&r, green: &g, blue: &b, alpha: &a)
        return UIColor(red: r * 0.65, green: g * 0.65, blue: b * 0.65, alpha: a)
    }
}

/// "Owner" is what Nekko Cloud calls whoever shared the file.
func liveName(_ name: String) -> String { name == "Owner" ? String(localized: "Owner") : name }

/// The line under the file's name while it is live.
@MainActor
func liveLine(_ live: LiveEditing) -> String {
    switch live.status {
    case .offline, .ended: return live.target.writes ? String(localized: "Reconnecting. Your changes are kept here") : String(localized: "Reconnecting…")
    case .connecting: return String(localized: "Connecting…")
    case .live, .waiting:
        let names = live.people.map { liveName($0.name) }
        return names.isEmpty ? String(localized: "Live") : String(localized: "Live with \(names.joined(separator: ", "))")
    }
}

/// Everyone else here. Tapping someone who can edit follows them.
struct LiveFaces: View {
    let live: LiveEditing
    var follow: (String?) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        if !live.people.isEmpty {
            HStack(spacing: 4) {
                ForEach(live.people.prefix(5)) { who in face(who) }
                if live.people.count > 5 {
                    Text(verbatim: "+\(live.people.count - 5)").font(.subheadline).foregroundStyle(palette.inkSoft).padding(.leading, 4)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .background(palette.paper)
            .transition(.opacity)
        }
    }

    @ViewBuilder private func face(_ who: LiveEditing.Person) -> some View {
        let name = liveName(who.name)
        let followed = live.following == who.id
        let drawn = Text(verbatim: String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased())
            .font(.system(size: 14, weight: .semibold)).foregroundStyle(LiveColor.onFace)
            .frame(width: 30, height: 30).background(LiveColor.face(who.color), in: Circle())
            .opacity(who.editor ? 1 : 0.6)
            .padding(4)
            .overlay { if followed { Circle().strokeBorder(Color(LiveColor.line(who.color)), lineWidth: 2) } }
            .frame(width: 44, height: 44).contentShape(Circle())
        if who.editor {
            Button { follow(followed ? nil : who.id) } label: { drawn }
                .buttonStyle(.plain)
                .accessibilityLabel(followed ? Text("Following \(name)") : Text("Follow \(name)"))
                .accessibilityAddTraits(followed ? .isSelected : [])
                .accessibilityIdentifier("library.live.face")
        } else {
            drawn.accessibilityElement().accessibilityLabel(Text("\(name), viewing")).accessibilityIdentifier("library.live.viewer")
        }
    }
}

/// The followed person's colour around the page, and the way out of it.
struct LiveFollowBar: View {
    let live: LiveEditing

    var body: some View {
        ZStack(alignment: .bottom) {
            if let who = live.people.first(where: { $0.id == live.following }) {
                Rectangle().strokeBorder(LiveColor.face(who.color), lineWidth: 4).allowsHitTesting(false).accessibilityHidden(true)
                LiveFollowPill(text: Text("Following \(liveName(who.name))"), color: LiveColor.face(who.color)) { live.follow(nil) }
                    .padding(24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .animation(.easeOut(duration: 0.2), value: live.following)
    }
}

struct LiveFollowPill: View {
    let text: Text
    let color: Color
    /// The tour's paw presses Stop.
    var target: String?
    var stop: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            text.font(.subheadline.weight(.semibold)).foregroundStyle(LiveColor.onFace).lineLimit(1)
                .accessibilityIdentifier("library.live.following")
            Button(action: stop) {
                Text("Stop").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    .padding(.horizontal, 16).frame(minHeight: 36).background(LiveColor.onFace, in: Capsule())
                    .frame(minHeight: 44).contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("library.live.stop")
            .libraryTourTarget(target)
        }
        .padding(.leading, 20).padding(.trailing, 6).frame(minHeight: 48)
        .background(color, in: Capsule())
        .shadow(color: .black.opacity(0.25), radius: 8, y: 4)
    }
}

/// Someone's caret in the tour's example: a line and their name over it.
struct LiveCaretMark: View {
    let name: String
    let color: Color
    /// At the end of a row the name stays inside it.
    var last = false
    @Environment(\.palette) private var palette

    var body: some View {
        Capsule().fill(color).frame(width: 2)
            .overlay(alignment: last ? .topTrailing : .topLeading) {
                Text(verbatim: name).font(.caption.weight(.semibold)).foregroundStyle(LiveColor.onFace)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .fixedSize().offset(y: -20)
            }
    }
}

/// The file's text, with the others' carets and selections in it. Their names show while they move, then leave the
/// caret alone.
final class LiveTextView: UITextView {
    @MainActor private final class Mark {
        let line = UIView()
        let name = UILabel()
        var selection: [UIView] = []
        var at: TimeInterval = -1
    }

    /// Takes the keyboard once it is on screen.
    var focuses = false
    var still = false
    /// Set while the text is a live room's: the system's own undo would take back other people's words.
    var together = false
    private var marks: [String: Mark] = [:]
    private var carets: [LiveEditing.Caret] = []
    private var following: String?
    private var laidOut = CGFloat(0)

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, focuses { _ = becomeFirstResponder() }
    }

    override var undoManager: UndoManager? { together ? nil : super.undoManager }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.width != laidOut {
            laidOut = bounds.width
            place()
        }
    }

    func show(_ carets: [LiveEditing.Caret], following: String?) {
        let started = following != nil && following != self.following
        let moved = carets.first { $0.person == following }?.at != self.carets.first { $0.person == following }?.at
        self.carets = carets
        self.following = following
        // Following someone is reading: this iPhone's own caret must not pull the page back.
        if started { resignFirstResponder() }
        place()
        if started || moved { go() }
    }

    /// Puts every caret where it is now, after the text or its layout changed.
    func place() {
        for (id, m) in marks where !carets.contains(where: { $0.id == id }) {
            (m.selection + [m.line, m.name]).forEach { $0.removeFromSuperview() }
            marks[id] = nil
        }
        guard !carets.isEmpty, bounds.width > 0 else { return }
        let end = textStorage.length
        for c in carets {
            let m = marks[c.id] ?? make(c)
            guard let head = position(from: beginningOfDocument, offset: min(c.head, end)) else { continue }
            let r = caretRect(for: head)
            guard r.minY.isFinite, r.height.isFinite else { continue }
            m.line.frame = CGRect(x: r.minX - 1, y: r.minY, width: 2, height: r.height)
            m.name.text = " \(liveName(c.name)) "
            let size = m.name.intrinsicContentSize
            let w = min(160, size.width + 6), h = size.height + 4
            // Above its line, or under it on the first one, and never past the page's edge.
            m.name.frame = CGRect(x: max(0, min(r.minX - 1, bounds.width - w)), y: r.minY - h >= 0 ? r.minY - h : r.maxY, width: w, height: h)
            select(c, m, end)
            if m.at != c.at {
                m.at = c.at
                m.name.layer.removeAllAnimations()
                m.name.alpha = 1
                UIView.animate(withDuration: still ? 0 : 0.3, delay: 2.6, options: .allowUserInteraction) { m.name.alpha = 0 }
            }
        }
    }

    private func make(_ c: LiveEditing.Caret) -> Mark {
        let m = Mark()
        m.line.backgroundColor = LiveColor.line(c.color)
        m.name.backgroundColor = UIColor(LiveColor.face(c.color))
        m.name.textColor = UIColor(LiveColor.onFace)
        m.name.font = .preferredFont(forTextStyle: .caption1)
        m.name.textAlignment = .center
        m.name.layer.cornerRadius = 6
        m.name.clipsToBounds = true
        for v in [m.line, m.name] {
            v.isUserInteractionEnabled = false
            v.isAccessibilityElement = false
            addSubview(v)
        }
        marks[c.id] = m
        return m
    }

    private func select(_ c: LiveEditing.Caret, _ m: Mark, _ end: Int) {
        m.selection.forEach { $0.removeFromSuperview() }
        m.selection = []
        let from = min(c.anchor, c.head, end), to = min(max(c.anchor, c.head), end)
        guard to > from, let a = position(from: beginningOfDocument, offset: from), let b = position(from: a, offset: to - from),
              let range = textRange(from: a, to: b) else { return }
        for r in selectionRects(for: range) where r.rect.width > 0 && r.rect.height > 0 {
            let v = UIView(frame: r.rect)
            v.backgroundColor = UIColor(LiveColor.face(c.color)).withAlphaComponent(0.32)
            v.isUserInteractionEnabled = false
            insertSubview(v, at: 0)
            m.selection.append(v)
        }
    }

    /// The page goes where the followed person is, unless they are in the middle of it already.
    private func go() {
        guard let c = carets.filter({ $0.person == following }).max(by: { $0.at < $1.at }), let m = marks[c.id] else { return }
        layoutIfNeeded()
        let page = bounds.height - adjustedContentInset.bottom
        let seen = m.line.frame.midY - contentOffset.y
        if seen > page * 0.15, seen < page * 0.7 { return }
        let most = max(0, contentSize.height + adjustedContentInset.bottom - bounds.height)
        setContentOffset(CGPoint(x: contentOffset.x, y: min(most, max(0, m.line.frame.midY - page * 0.35))), animated: !still)
    }
}
