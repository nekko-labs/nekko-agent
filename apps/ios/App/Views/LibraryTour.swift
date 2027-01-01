import NekkoKit
import SwiftUI
import UIKit

// Library v2's first visit (design: nekko-designs/phone-library-tour-and-cards-design-v2.html, "The welcome" and
// "The tour"): the welcome, then a tour Nekko runs one step at a time on a smaller copy of the Library. Each step
// he does the thing, then waits: a tap anywhere or Next goes on, Back goes back, Skip leaves. The example joins
// Designs for the tour and leaves with it; nothing real is opened, shared or sent. The steps that
// show writing together, cursors and following (7 to 9) are in it only while Nekko Cloud has that on for this account
// (#5721, `LibraryTour.steps`).

/// The welcome, then the tour, full screen over Library. `close(skipped)` ends it either way.
struct LibraryFirstVisit: View {
    let entries: [LibraryEntry]
    let thumbnailURL: (LibraryEntry) -> URL?
    let fileURL: (LibraryEntry) -> URL?
    var writingTogether = false
    var close: (_ skipped: Bool) -> Void
    @Environment(\.reduceMotion) private var reduceMotion
    @State private var touring = false

    var body: some View {
        ZStack {
            if touring {
                LibraryTourView(entries: entries, thumbnailURL: thumbnailURL, fileURL: fileURL, writingTogether: writingTogether, finish: { close(false) }, skip: { close(true) })
                    .transition(.opacity)
            } else {
                LibraryWelcome(start: {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.4)) { touring = true }
                }, skip: { close(true) })
                .transition(.opacity)
            }
        }
    }
}

/// The tour's stage: a copy of the Library, drawn smaller, that Nekko's paw works on.
enum LibraryTourStage {
    static let space = "library.tour.stage"
}

struct LibraryTourView: View {
    let entries: [LibraryEntry]
    let thumbnailURL: (LibraryEntry) -> URL?
    let fileURL: (LibraryEntry) -> URL?
    var finish: () -> Void
    var skip: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.reduceMotion) private var reduceMotion

    @State private var position: LibraryTour.Position
    @State private var built: [String: Int] = [:]
    @State private var docOpen = false
    @State private var sheet: ExampleShare?
    @State private var toast: String?
    @State private var menuOpen = false
    @State private var staged = false
    @State private var resting = false
    @State private var paw: CGPoint?
    @State private var pressed = false
    @State private var ripple: CGPoint?
    @State private var rippleTick = 0
    @State private var did = -1
    @State private var run: Task<Void, Never>?
    @State private var targets = LibraryTourTargets()
    @State private var scroller = Scroller()
    /// The stage's place on screen, for turning a target's frame on the stage into a point for the paw.
    @State private var stageOrigin = CGPoint.zero
    @State private var stageScale: CGFloat = 1
    @State private var page = ExamplePage()
    @State private var pageScroller = Scroller()

    init(entries: [LibraryEntry], thumbnailURL: @escaping (LibraryEntry) -> URL?, fileURL: @escaping (LibraryEntry) -> URL?, writingTogether: Bool, finish: @escaping () -> Void, skip: @escaping () -> Void) {
        self.entries = entries
        self.thumbnailURL = thumbnailURL
        self.fileURL = fileURL
        self.finish = finish
        self.skip = skip
        _position = State(initialValue: LibraryTour.Position(steps: LibraryTour.steps(writingTogether: writingTogether)))
    }

    /// The example's page once Kitt is in it: what each has written, and where Kitt is.
    struct ExamplePage: Equatable {
        enum At { case tea, food }
        var kittHere = false
        var kittAt: At?
        var tea = ""
        var umbrella: String?
        var food = "¥15,000"
        var total = "¥79,000"
        var following = false
    }

    private static let kittColor = Color(hex: 0xE39A5C)
    private static let youColor = Color(hex: 0xD49CC8)
    private static var teaWords: String { String(localized: "Tea at three, booked") }
    private static var umbrellaWords: String { String(localized: "Umbrella, just in case") }

    /// The share sheet as the example shows it: Kitt plays the person you add. Nothing is sent.
    struct ExampleShare: Equatable {
        var field = ""
        var kitt: Role?
        var rolesOpen = false
        var sending = false
    }

    enum Role { case view, edit }

    /// The scroll view's proxy, kept for the steps that scroll.
    @MainActor
    final class Scroller {
        var proxy: ScrollViewProxy?
    }

    private var groups: [LibraryShelf.Group] {
        LibraryShelf.groups(entries, sharedWords: LibraryScreen.sharedWords, built: built,
                            example: LibraryShelf.example(title: String(localized: "Kyoto weekend")))
    }

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            let scale = min(0.78, max(0.5, (h - 56 - 132) / h))
            let origin = CGPoint(x: (w - w * scale) / 2, y: 56)
            ZStack(alignment: .topLeading) {
                palette.paper.overlay(palette.accent.opacity(0.08)).ignoresSafeArea()
                stage(width: w, height: h)
                    .frame(width: w, height: h)
                    .clipShape(RoundedRectangle(cornerRadius: staged ? 32 / scale : 0, style: .continuous))
                    .shadow(color: .black.opacity(staged ? 0.25 : 0), radius: 16, y: 10)
                    .scaleEffect(staged ? scale : 1, anchor: .topLeading)
                    .offset(x: staged ? origin.x : 0, y: staged ? origin.y : 0)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                // A tap anywhere goes on (design: the guard over the stage).
                Color.clear.contentShape(Rectangle())
                    .onTapGesture { next() }
                    .accessibilityHidden(true)
                pawLayer
                topBar.frame(width: w).padding(.top, 4)
                talkBar.frame(width: w).frame(maxHeight: .infinity, alignment: .bottom)
            }
            .onAppear {
                stageOrigin = origin
                stageScale = scale
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.5)) { staged = true }
                go(0)
            }
            .onChange(of: geo.size) { _, _ in
                stageOrigin = origin
                stageScale = scale
            }
        }
        .onDisappear { run?.cancel() }
        // A container, or its identifier replaces the ones on its buttons.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("library.tour")
    }

    // MARK: The stage

    private func stage(width: CGFloat, height: CGFloat) -> some View {
        ZStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 0) {
                stageHeader
                LibraryShelfView(groups: groups, built: $built, thumbnailURL: thumbnailURL, fileURL: fileURL, open: { _ in },
                                 onProxy: { scroller.proxy = $0 }) { EmptyView() }
            }
            .background(palette.paper)
            if docOpen {
                exampleDoc
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale(scale: 0.5, anchor: docAnchor(width: width, height: height)).combined(with: .opacity))
                    .zIndex(1)
            }
            if let sheet {
                Color.black.opacity(0.45).ignoresSafeArea().transition(.opacity).zIndex(2)
                shareSheet(sheet)
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.move(edge: .bottom))
                    .zIndex(3)
            }
            if menuOpen {
                exampleMenu
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.trailing, 12).padding(.top, 100)
                    .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .topTrailing)))
                    .zIndex(4)
            }
            if let toast {
                Text(toast).font(.subheadline).foregroundStyle(palette.ink)
                    .padding(.horizontal, 16).padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.surface2, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .shadow(color: .black.opacity(0.2), radius: 12, y: 6)
                    .padding(.horizontal, 20).padding(.bottom, 40)
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .transition(.opacity.combined(with: .offset(y: 8)))
                    .zIndex(5)
            }
        }
        .coordinateSpace(.named(LibraryTourStage.space))
        .environment(\.libraryTourTargets, targets)
    }

    /// The Library's own top, drawn on the stage: the title, its search and More.
    private var stageHeader: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: "chevron.left").font(.body.weight(.semibold)).foregroundStyle(palette.accent).frame(width: 44, height: 44)
                Spacer()
                Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(palette.accent).frame(width: 44, height: 44)
                    .background(menuOpen ? palette.accent.opacity(0.22) : .clear, in: Circle())
                    .libraryTourTarget("dots")
            }
            .padding(.horizontal, 8)
            Text("Library").font(.largeTitle.weight(.bold)).foregroundStyle(palette.ink).padding(.horizontal, 20)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                Text("Search Library")
                Spacer(minLength: 0)
            }
            .font(.body).foregroundStyle(palette.inkFaint)
            .padding(.horizontal, 10).frame(height: 38)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .padding(.horizontal, 20)
        }
        .padding(.top, 52)
        .padding(.bottom, 4)
    }

    private func docAnchor(width: CGFloat, height: CGFloat) -> UnitPoint {
        guard let card = targets.frames["example"], width > 0, height > 0 else { return .center }
        return UnitPoint(x: card.midX / width, y: card.midY / height)
    }

    // MARK: The example file

    /// "Kyoto weekend", the example: a page with its picture, a plan and a budget. Only words, never a real file.
    private var exampleDoc: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Image(systemName: "chevron.left").font(.body.weight(.semibold)).foregroundStyle(palette.accent).frame(width: 44, height: 44)
                Spacer()
                if page.kittHere {
                    avatar(kitt: true).padding(4)
                        .overlay { if page.following { Circle().strokeBorder(Self.kittColor, lineWidth: 2) } }
                        .frame(width: 44, height: 44)
                        .libraryTourTarget("kitt")
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale(scale: 0.6).combined(with: .opacity))
                }
                Image(systemName: "square.and.arrow.up").font(.title3).foregroundStyle(palette.accent).frame(width: 44, height: 44)
                    .libraryTourTarget("share")
            }
            .padding(.horizontal, 8)
            .padding(.top, 52)
            ScrollViewReader { proxy in
              ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    KyotoPicture().frame(height: 168).clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous)).id("doc.top")
                    Text("Kyoto weekend").font(.title.weight(.bold)).foregroundStyle(palette.ink).padding(.top, 20)
                    Text("Two nights. Nothing before nine.").font(.body).foregroundStyle(palette.inkSoft).padding(.top, 4)
                    section("Saturday", ["Fushimi Inari before the crowds", "Lunch by Nishiki Market"])
                    if page.kittAt == .tea || !page.tea.isEmpty {
                        checkRow(Text(verbatim: page.tea.isEmpty ? " " : page.tea), by: page.kittAt == .tea ? ("Kitt", Self.kittColor) : nil)
                    }
                    section("Pack", ["Walking shoes"])
                    checkRow(page.umbrella.map { Text(verbatim: $0.isEmpty ? " " : $0) } ?? Text("Add something"), faint: page.umbrella == nil,
                             by: page.umbrella == nil ? nil : (String(localized: "You"), Self.youColor))
                        .libraryTourTarget("umbrella").id("doc.umbrella")
                    section("Sunday", ["Bus to Arashiyama", "Coffee on the river", "Kinkaku-ji, then the 17:20 home"])
                    Text("Budget").font(.title3.weight(.semibold)).foregroundStyle(palette.ink).padding(.top, 28).padding(.bottom, 8)
                    budget("Trains", "¥28,000")
                    budget("Two nights", "¥36,000")
                    budget("Food", page.food, by: page.kittAt == .food ? ("Kitt", Self.kittColor) : nil).id("doc.food")
                    budget("Total", page.total, bold: true)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
              }
              .scrollDisabled(true)
              .onAppear { pageScroller.proxy = proxy }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.paper)
        .overlay(alignment: .bottom) {
            if page.following {
                ZStack(alignment: .bottom) {
                    RoundedRectangle(cornerRadius: 32, style: .continuous).strokeBorder(Self.kittColor, lineWidth: 4)
                    LiveFollowPill(text: Text("Following \("Kitt")"), color: Self.kittColor, target: "stop") {}.padding(32)
                }
                .transition(.opacity)
            }
        }
    }

    private func section(_ title: LocalizedStringKey, _ items: [LocalizedStringKey]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.title3.weight(.semibold)).foregroundStyle(palette.ink).padding(.top, 28).padding(.bottom, 8)
            ForEach(items.indices, id: \.self) { i in checkRow(Text(items[i])) }
        }
    }

    /// `by` is whoever is writing it, with their caret after the words.
    private func checkRow(_ text: Text, faint: Bool = false, by: (String, Color)? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(palette.inkFaint, lineWidth: 1.6).frame(width: 20, height: 20)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 4 }
            text.font(.body).foregroundStyle(faint ? palette.inkFaint : palette.ink)
                .overlay(alignment: .trailing) { if let by { LiveCaretMark(name: by.0, color: by.1).offset(x: 2) } }
        }
        .frame(minHeight: 36, alignment: .leading)
    }

    private func budget(_ label: LocalizedStringKey, _ amount: String, bold: Bool = false, by: (String, Color)? = nil) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(verbatim: amount.isEmpty ? " " : amount).monospacedDigit()
                .overlay(alignment: .trailing) { if let by { LiveCaretMark(name: by.0, color: by.1, last: true).offset(x: 2) } }
        }
        .font(bold ? .body.weight(.semibold) : .body).foregroundStyle(palette.ink)
        .frame(minHeight: 40)
    }

    // MARK: The example's share sheet

    private func shareSheet(_ s: ExampleShare) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Share “\(String(localized: "Kyoto weekend"))”").font(.title3.weight(.semibold)).foregroundStyle(palette.ink).lineLimit(1)
                Spacer()
                Image(systemName: "xmark").font(.body.weight(.semibold)).foregroundStyle(palette.inkSoft).frame(width: 44, height: 44)
            }
            HStack {
                Text(s.field.isEmpty ? String(localized: "Name or email") : s.field)
                    .foregroundStyle(s.field.isEmpty ? palette.inkFaint : palette.ink)
                Spacer()
            }
            .font(.body).padding(.horizontal, 14).frame(height: 48)
            .background(palette.surface2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                if !s.field.isEmpty && s.kitt == nil {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(palette.accent, lineWidth: 2)
                }
            }
            .libraryTourTarget("field")
            if s.kitt == nil && s.field.count >= 1 {
                person(kitt: true, title: "Kitt", detail: "kitt@example.com").libraryTourTarget("suggestion")
            }
            person(kitt: false, title: String(localized: "You"), detail: nil, trailing: String(localized: "Owner"))
            if let role = s.kitt {
                ZStack(alignment: .bottomTrailing) {
                    HStack(spacing: 12) {
                        avatar(kitt: true)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(verbatim: "Kitt").font(.body)
                            Text("Example").font(.footnote).foregroundStyle(palette.inkFaint)
                        }
                        Spacer()
                        HStack(spacing: 4) {
                            role == .edit ? Text("Can edit") : Text("Can view")
                            Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                        }
                        .font(.subheadline).foregroundStyle(palette.accent).frame(height: 44)
                        .libraryTourTarget("role")
                    }
                    .frame(minHeight: 56)
                    if s.rolesOpen { roles(role).offset(y: -48).zIndex(1) }
                }
                .zIndex(1)
            }
            HStack(spacing: 12) {
                Image(systemName: "lock").font(.title3).foregroundStyle(palette.inkSoft).frame(width: 30)
                VStack(alignment: .leading, spacing: 0) {
                    Text("Only people you add").font(.body).foregroundStyle(palette.ink)
                    Text("They sign in with the email you invited").font(.footnote).foregroundStyle(palette.inkFaint)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint)
            }
            .frame(minHeight: 56)
            ZStack {
                Capsule().fill(palette.accent)
                    .frame(width: s.sending ? 50 : nil)
                if s.sending {
                    ProgressView().tint(palette.onAccent)
                } else {
                    (s.kitt == nil ? Text("Copy link") : Text("Send invite")).font(.body.weight(.semibold)).foregroundStyle(palette.onAccent)
                }
            }
            .frame(maxWidth: .infinity).frame(height: 50)
            .padding(.top, 12)
            .libraryTourTarget("send")
            if s.kitt != nil {
                Text("Copy link").font(.body).foregroundStyle(palette.accent).frame(maxWidth: .infinity, minHeight: 48)
            }
            HStack(spacing: 6) {
                Image(systemName: "lock")
                Text("Sealed on this phone. The key is only in the link.")
            }
            .font(.footnote).foregroundStyle(palette.inkFaint).frame(maxWidth: .infinity).padding(.top, 4)
        }
        .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 36)
        .background(palette.surface, in: UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28, style: .continuous))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: s)
    }

    private func person(kitt: Bool, title: String, detail: String?, trailing: String? = nil) -> some View {
        HStack(spacing: 12) {
            avatar(kitt: kitt)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: title).font(.body).foregroundStyle(palette.ink)
                if let detail { Text(verbatim: detail).font(.footnote).foregroundStyle(palette.inkFaint) }
            }
            Spacer()
            if let trailing { Text(verbatim: trailing).font(.subheadline).foregroundStyle(palette.inkFaint) }
        }
        .frame(minHeight: 56)
    }

    /// Kitt's face on his colour, or you.
    private func avatar(kitt: Bool) -> some View {
        ZStack {
            Circle().fill(kitt ? Self.kittColor : Self.youColor)
            if kitt {
                Canvas { ctx, size in
                    ctx.translateBy(x: size.width * 0.11, y: size.height * 0.11)
                    ctx.scaleBy(x: size.width * 0.78 / 28, y: size.height * 0.78 / 25)
                    ctx.translateBy(x: -2, y: -3)
                    WelcomeArt.kittFace(ctx, eyes: .look, line: Color(hex: 0x2A201B))
                }
            } else {
                Image(systemName: "person.fill").font(.footnote).foregroundStyle(Color(hex: 0x17171D))
            }
        }
        .frame(width: 30, height: 30)
    }

    private func roles(_ role: Role) -> some View {
        VStack(spacing: 0) {
            roleRow("Can view", on: role == .view).libraryTourTarget("role.view")
            roleRow("Can edit", on: role == .edit).libraryTourTarget("role.edit")
            HStack { Text("Remove").foregroundStyle(palette.danger); Spacer() }.frame(height: 44).padding(.horizontal, 12)
        }
        .font(.body)
        .padding(6)
        .frame(width: 172)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .shadow(color: .black.opacity(0.2), radius: 12, y: 6)
    }

    private func roleRow(_ title: LocalizedStringKey, on: Bool) -> some View {
        HStack {
            Text(title).foregroundStyle(palette.ink)
            Spacer()
            if on { Image(systemName: "checkmark").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent) }
        }
        .frame(height: 44).padding(.horizontal, 12)
    }

    /// Library's More menu, open on the last step: Watch the tour is where the tour lives.
    private var exampleMenu: some View {
        VStack(spacing: 0) {
            menuRow("arrow.counterclockwise", "Watch the tour")
            menuRow("cloud", "Nekko Cloud sync")
        }
        .padding(6)
        .frame(width: 236)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .shadow(color: .black.opacity(0.2), radius: 16, y: 8)
    }

    private func menuRow(_ symbol: String, _ title: LocalizedStringKey) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(palette.inkSoft).frame(width: 22)
            Text(title).foregroundStyle(palette.ink)
            Spacer()
        }
        .font(.body).frame(height: 44).padding(.horizontal, 12)
    }

    // MARK: Nekko's paw

    private var pawLayer: some View {
        ZStack(alignment: .topLeading) {
            if let ripple {
                RippleRing(color: palette.accent, tick: rippleTick, reduceMotion: reduceMotion)
                    .frame(width: 56, height: 56)
                    .position(ripple)
            }
            if let paw {
                TourPaw()
                    .frame(width: 56, height: 123)
                    .scaleEffect(pressed ? 0.88 : 1, anchor: .top)
                    .shadow(color: .black.opacity(0.45), radius: 4, y: 4)
                    .position(x: paw.x, y: paw.y + 6 + 123 / 2)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    // MARK: The bars

    private var topBar: some View {
        HStack(spacing: 12) {
            HStack(spacing: 4) {
                ForEach(position.steps.indices, id: \.self) { i in
                    Capsule().fill(i <= position.index ? palette.accent : palette.ink.opacity(0.18)).frame(height: 4)
                }
            }
            .accessibilityHidden(true)
            Button { position.isLast ? finish() : skip() } label: { position.isLast ? Text("Done") : Text("Skip") }
                .font(.body).foregroundStyle(palette.inkSoft)
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityIdentifier("library.tour.skip")
        }
        .padding(.leading, 20).padding(.trailing, 12)
    }

    private var talkBar: some View {
        let words = Self.words(position.step)
        return HStack(spacing: 0) {
            Button { go(position.index - 1) } label: {
                Image(systemName: "chevron.left").font(.title2.weight(.semibold)).foregroundStyle(palette.ink).frame(width: 48, height: 88)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!position.canGoBack)
            .opacity(position.canGoBack ? 1 : 0.25)
            .accessibilityLabel(Text("Back"))
            .accessibilityIdentifier("library.tour.back")
            HStack(spacing: 12) {
                PixelCat(happy: position.isLast).frame(width: 46, height: 46)
                VStack(alignment: .leading, spacing: 2) {
                    Text(words.0).font(.headline).foregroundStyle(palette.ink)
                    if let more = words.1 { Text(more).font(.subheadline).foregroundStyle(palette.inkSoft) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .id(position.index)
            .transition(AnyTransition.opacity.combined(with: .offset(y: reduceMotion ? 0 : 8)))
            .accessibilityHidden(true)
            Button { next() } label: {
                Image(systemName: position.isLast ? "checkmark" : "chevron.right").font(.title2.weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .modifier(Nudge(on: resting && !reduceMotion))
                    .frame(width: 48, height: 88)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(position.isLast ? Text("Done") : Text("Next"))
            .accessibilityValue(Text("\(position.index + 1) of \(position.steps.count)"))
            .accessibilityHint(Text(Self.spoken(position.step)))
            .accessibilityIdentifier("library.tour.next")
        }
        .padding(.horizontal, 6).padding(.bottom, 14)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.26), value: position.index)
    }

    /// Each step's one instruction, and the line under it.
    static func words(_ step: LibraryTour.Step) -> (LocalizedStringKey, LocalizedStringKey?) {
        switch step {
        case .look: return ("Your files, grouped by kind.", "Tap anywhere to go on.")
        case .more: return ("Each kind starts with twelve.", "One tap brings 100 more.")
        case .open: return ("Tap a card to open it.", "This one’s an example. Your own files stay shut.")
        case .share: return ("Share it from the top corner.", nil)
        case .add: return ("Add someone, and choose what they can do.", "Kitt is playing the other person.")
        case .send: return ("Send it. The invite goes to their email.", "Not this time, though. It’s only an example.")
        case .here: return ("When they open it, you see them here.", nil)
        case .write: return ("You can both write at once.", nil)
        case .follow: return ("Tap someone to follow along.", "Your screen goes where theirs goes.")
        case .again: return ("That’s your Library.", "Watch this again any time, from here.")
        }
    }

    /// What VoiceOver reads for a step.
    static func spoken(_ step: LibraryTour.Step) -> String {
        switch step {
        case .look: return String(localized: "Your files, grouped by kind.")
        case .more: return "\(String(localized: "Each kind starts with twelve.")) \(String(localized: "One tap brings 100 more."))"
        case .open: return "\(String(localized: "Tap a card to open it.")) \(String(localized: "This one’s an example. Your own files stay shut."))"
        case .share: return String(localized: "Share it from the top corner.")
        case .add: return "\(String(localized: "Add someone, and choose what they can do.")) \(String(localized: "Kitt is playing the other person."))"
        case .send: return "\(String(localized: "Send it. The invite goes to their email.")) \(String(localized: "Not this time, though. It’s only an example."))"
        case .here: return String(localized: "When they open it, you see them here.")
        case .write: return String(localized: "You can both write at once.")
        case .follow: return "\(String(localized: "Tap someone to follow along.")) \(String(localized: "Your screen goes where theirs goes."))"
        case .again: return "\(String(localized: "That’s your Library.")) \(String(localized: "Watch this again any time, from here."))"
        }
    }

    // MARK: Moving through it

    private func next() {
        if let n = position.next() { go(n.index) } else { finish() }
    }

    /// Puts the stage where step `i` begins, unless the step before has just finished there, then plays it.
    private func go(_ i: Int) {
        guard position.steps.indices.contains(i) else { return }
        run?.cancel()
        let clean = did == i - 1 && i > 0
        position = LibraryTour.Position(steps: position.steps, index: i)
        resting = false
        if !clean { reset(position.step) }
        did = -1
        UIAccessibility.post(notification: .announcement, argument: Self.spoken(position.step))
        let step = position.step
        run = Task { @MainActor in
            do {
                try await pause(clean ? 120 : 420)
                try await play(step)
                did = i
                resting = true
            } catch {}
        }
    }

    /// The state a step starts from, whatever was happening.
    private func reset(_ step: LibraryTour.Step) {
        withAnimation(nil) {
            menuOpen = false
            toast = nil
            paw = nil
            pressed = false
            if step == .look || step == .more { built = [:] }
            if step != .open { scroller.proxy?.scrollTo(LibraryShelfView<EmptyView>.top, anchor: .top) }
            docOpen = [.share, .add, .send, .here, .write, .follow].contains(step)
            pageScroller.proxy?.scrollTo("doc.top", anchor: .top)
            page = ExamplePage()
            if step == .write || step == .follow {
                page.kittHere = true
                page.tea = Self.teaWords
                page.kittAt = .tea
            }
            if step == .follow {
                page.kittAt = .food
                page.umbrella = Self.umbrellaWords
                (page.food, page.total) = ("¥18,000", "¥82,000")
            }
            switch step {
            case .add: sheet = ExampleShare()
            case .send: sheet = ExampleShare(field: "", kitt: .edit)
            default: sheet = nil
            }
        }
    }

    private func play(_ step: LibraryTour.Step) async throws {
        switch step {
        case .look:
            try await pause(700)
            try await scroll(to: groups.dropFirst().first?.id ?? LibraryShelfView<EmptyView>.top, duration: 1.3)
            try await pause(250)
            try await scroll(to: LibraryShelfView<EmptyView>.top, duration: 0.9)
        case .more:
            guard let g = groups.first(where: { $0.more != nil }) else { try await pause(400); return }
            try await scroll(to: "more.\(g.id)", anchor: .center, duration: 0.9)
            try await tap("more.\(g.id)") { built[g.id] = LibraryShelf.showMore(g) }
            try await pause(350)
            away()
        case .open:
            try await scroll(to: LibraryShelfView<EmptyView>.top, duration: 0.7)
            try await tap("example") { docOpen = true }
            try await pause(420)
            away()
        case .share:
            try await pause(300)
            try await tap("share") { sheet = ExampleShare() }
            try await pause(420)
            away()
        case .add:
            try await tap("field") {}
            for typed in ["k", "ki", "kit", "kitt"] {
                sheet?.field = typed
                try await pause(90)
            }
            try await pause(200)
            try await tap("suggestion") {
                sheet?.kitt = .view
                sheet?.field = ""
            }
            try await pause(250)
            try await tap("role") { sheet?.rolesOpen = true }
            try await pause(250)
            try await tap("role.edit") {
                sheet?.kitt = .edit
                sheet?.rolesOpen = false
            }
            away()
        case .send:
            try await tap("send") { sheet?.sending = true }
            away()
            try await pause(700)
            animate { sheet = nil }
            animate { toast = String(localized: "Invite sent to \("Kitt")") }
            try await pause(900)
        case .here:
            animate { toast = nil }
            try await pause(400)
            animate { page.kittHere = true }
            try await pause(700)
            page.kittAt = .tea
            try await write(Self.teaWords, 85) { page.tea = $0 }
        case .write:
            try await scroll(to: "doc.umbrella", in: pageScroller, anchor: UnitPoint(x: 0.5, y: 0.3), duration: 0.7)
            try await tap("umbrella") { page.umbrella = "" }
            away()
            page.kittAt = .food
            // Both at once: Kitt changes what food costs while you write.
            let yours = Self.umbrellaWords, food = "¥18,000"
            if !reduceMotion {
                for n in 1..<max(yours.count, 3 + food.count * 2) {
                    page.umbrella = String(yours.prefix(n))
                    if n > 3 { page.food = String(food.prefix((n - 2) / 2)) }
                    try await pause(90)
                }
            }
            (page.umbrella, page.food, page.total) = (yours, food, "¥82,000")
        case .follow:
            try await scroll(to: "doc.top", in: pageScroller, duration: 0.5)
            try await pause(200)
            try await tap("kitt") { page.following = true }
            try await pause(200)
            away()
            try await scroll(to: "doc.food", in: pageScroller, anchor: UnitPoint(x: 0.5, y: 0.45), duration: 1.3)
        case .again:
            try await pause(300)
            animate { toast = nil }
            if page.following {
                try await tap("stop") { page.following = false }
                try await pause(200)
            }
            away()
            animate { docOpen = false }
            try await scroll(to: LibraryShelfView<EmptyView>.top, duration: 0.3)
            try await pause(200)
            animate { menuOpen = true }
        }
    }

    // MARK: Pieces of a step

    private func pause(_ ms: Int) async throws { try await Task.sleep(for: .milliseconds(ms)) }

    private func animate(_ body: () -> Void) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3), body)
    }

    /// Types `text` a letter at a time; Reduce Motion writes it at once.
    private func write(_ text: String, _ ms: Int, _ put: @escaping @MainActor (String) -> Void) async throws {
        if !reduceMotion {
            for n in 1..<max(1, text.count) {
                put(String(text.prefix(n)))
                try await pause(ms)
            }
        }
        put(text)
    }

    /// Scrolls the stage's Library, or its example page; Reduce Motion cuts straight there.
    private func scroll(to id: String, in scroller: Scroller? = nil, anchor: UnitPoint = .top, duration: Double) async throws {
        guard let proxy = (scroller ?? self.scroller).proxy else { return }
        if reduceMotion {
            proxy.scrollTo(id, anchor: anchor)
            try await pause(120)
        } else {
            withAnimation(.easeInOut(duration: duration)) { proxy.scrollTo(id, anchor: anchor) }
            try await pause(Int(duration * 1000) + 60)
        }
    }

    /// Nekko's paw goes to a target on the stage, presses it, and the target does its thing.
    private func tap(_ target: String, _ action: @escaping () -> Void) async throws {
        try await pause(60) // the target's frame follows the last change
        guard let frame = targets.frames[target] else {
            animate(action)
            return
        }
        let point = CGPoint(x: stageOrigin.x + (frame.minX + frame.width * (frame.width > 240 ? 0.62 : 0.5)) * stageScale,
                            y: stageOrigin.y + (frame.minY + frame.height * (frame.height > 120 ? 0.6 : 0.5)) * stageScale)
        if reduceMotion || paw == nil {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { paw = point }
            if paw == nil { paw = point }
            try await pause(reduceMotion ? 200 : 260)
        } else {
            withAnimation(.easeInOut(duration: 0.56)) { paw = point }
            try await pause(560)
        }
        try await pause(140)
        withAnimation(.easeOut(duration: 0.11)) { pressed = true }
        try await pause(110)
        ripple = point
        rippleTick += 1
        animate(action)
        try await pause(90)
        withAnimation(.easeOut(duration: 0.14)) { pressed = false }
        try await pause(140)
    }

    private func away() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { paw = nil }
    }
}

/// Nekko's paw, from the pull-up refresh's pixel paws: a pad and his arm, fading out down the arm.
private struct TourPaw: View {
    var body: some View {
        Canvas { ctx, size in
            ctx.scaleBy(x: size.width / 9, y: size.height / 19.8)
            ctx.translateBy(x: 1, y: 1)
            let ink = GraphicsContext.Shading.color(BrandColor.nekkoLine), fur = GraphicsContext.Shading.color(BrandColor.nekkoFace)
            ctx.fill(WelcomeArt.pixelPath("M1 4H6V20H1Z"), with: ink)
            ctx.fill(WelcomeArt.pixelPath("M2 4H5V20H2Z"), with: fur)
            ctx.fill(WelcomeArt.pixelPath("M1 0H6V1H7V5H6V6H1V5H0V1H1Z"), with: ink)
            ctx.fill(WelcomeArt.pixelPath("M1 1H6V5H1Z"), with: fur)
            var toes = ctx
            toes.opacity = 0.6
            toes.fill(Path(CGRect(x: 2.5, y: 1, width: 0.5, height: 1.5)), with: ink)
            toes.fill(Path(CGRect(x: 4, y: 1, width: 0.5, height: 1.5)), with: ink)
        }
        .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.6), .init(color: .clear, location: 1)],
                             startPoint: .top, endPoint: .bottom))
    }
}

/// The ring a press leaves, once per `tick`.
private struct RippleRing: View {
    let color: Color
    let tick: Int
    let reduceMotion: Bool
    @State private var grown = false

    var body: some View {
        Circle().stroke(color, lineWidth: 3)
            .scaleEffect(grown ? 1.15 : 0.4)
            .opacity(grown ? 0 : 0.9)
            .onChange(of: tick, initial: true) { _, _ in
                grown = false
                guard !reduceMotion else { grown = true; return }
                withAnimation(.easeOut(duration: 0.42)) { grown = true }
            }
    }
}

/// Next nudges right twice once a step has finished, to say it is waiting.
private struct Nudge: ViewModifier {
    let on: Bool
    @State private var shift: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .offset(x: shift)
            .onChange(of: on) { _, on in
                guard on else { shift = 0; return }
                withAnimation(.easeInOut(duration: 0.25).repeatCount(4, autoreverses: true)) { shift = 5 }
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(1000))
                    shift = 0
                }
            }
    }
}
