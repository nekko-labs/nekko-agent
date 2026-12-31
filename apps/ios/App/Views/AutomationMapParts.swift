import NekkoKit
import NekkoProtocol
import SwiftUI

// The pieces of the Automations map: its words, an app's mark, the rail of apps, the stops of an open
// automation, and the lines that join a row to the apps it uses.

/// Every phrase the map says, in the person's language. The model and the protocol only name things.
enum MapText {
    static func clock(_ hour: Int, _ minute: Int) -> String {
        let d = Calendar.current.date(from: DateComponents(year: 2001, month: 1, day: 1, hour: hour, minute: minute)) ?? Date()
        return d.formatted(date: .omitted, time: .shortened)
    }

    static func when(_ ms: Int64, now: Date = Date()) -> String {
        let d = Date(timeIntervalSince1970: Double(ms) / 1000)
        if Calendar.current.isDate(d, inSameDayAs: now) { return d.formatted(date: .omitted, time: .shortened) }
        if abs(d.timeIntervalSince(now)) < 6 * 86_400 { return d.formatted(.dateTime.weekday(.abbreviated).hour().minute()) }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }

    static func ago(_ ms: Int64, now: Date = Date()) -> String {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f.localizedString(for: Date(timeIntervalSince1970: Double(ms) / 1000), relativeTo: now)
    }

    static func asOf(_ date: Date) -> String {
        let t = Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
        return String(localized: "As of \(t)")
    }

    static func day(_ d: Int) -> String {
        Calendar.current.weekdaySymbols[((d % 7) + 7) % 7]
    }

    static func words(_ w: FlowWords) -> String {
        switch w {
        case .whenYouStartIt: return String(localized: "When you start it")
        case .onSchedule: return String(localized: "On a schedule")
        case .fromTerminal: return String(localized: "From a terminal")
        case .messageArrives: return String(localized: "A message arrives")
        case .codeChanges: return String(localized: "Something changes in the code")
        case .appChanges: return String(localized: "Something changes in the app")
        case .anotherServiceCalls: return String(localized: "Another service calls")
        case .agentWorks: return String(localized: "An agent works on it")
        case .agentSkill: return String(localized: "An agent uses a skill")
        case .runsAutomation: return String(localized: "Runs another automation")
        case .runsCommand: return String(localized: "Runs a command")
        case .waitsForYes: return String(localized: "Waits for a yes")
        case .somethingNewIn(let app): return String(localized: "Something new in \(FlowApps.label(app))")
        case .doesSomethingIn(let app): return String(localized: "Does something in \(FlowApps.label(app))")
        case .daily(let h, let m): return String(localized: "Every day at \(clock(h, m))")
        case .weekdays(let h, let m): return String(localized: "Monday to Friday at \(clock(h, m))")
        case .onDays(let days, let h, let m):
            return String(localized: "\(days.map(day).formatted(.list(type: .and))) at \(clock(h, m))")
        case .dayRange(let first, let last, let h, let m): return String(localized: "\(day(first)) to \(day(last)) at \(clock(h, m))")
        case .monthDay(let d, let h, let m): return String(localized: "On day \(d) of every month at \(clock(h, m))")
        case .once(let at): return String(localized: "Once, \(at.formatted(.dateTime.weekday(.wide).month(.wide).day().hour().minute()))")
        case .everyMinutes(let n): return n == 1 ? String(localized: "Every minute") : String(localized: "Every \(n) minutes")
        case .everyHours(let n): return n == 1 ? String(localized: "Every hour") : String(localized: "Every \(n) hours")
        case .prOpens(let repo): return String(localized: "When a pull request opens in \(repo)")
        case .prChanges(let repo): return String(localized: "When a pull request changes in \(repo)")
        case .checksFail(let repo): return String(localized: "When checks fail in \(repo)")
        }
    }

    static func role(_ r: StopRole) -> String {
        switch r {
        case .start: return String(localized: "Starts it")
        case .agent: return String(localized: "Agent")
        case .app: return String(localized: "App")
        case .ask: return String(localized: "Asks you")
        case .command: return String(localized: "Command")
        case .automation: return String(localized: "Automation")
        }
    }

    static func name(_ n: FlowName) -> String {
        switch n {
        case .text(let t): return t
        case .words(let w): return words(w)
        case .role(let r): return role(r)
        case .hidden: return String(localized: "Kept on the computer")
        }
    }

    static func state(_ s: FlowState) -> String {
        switch s {
        case .needs: return String(localized: "Needs you")
        case .running: return String(localized: "Running")
        case .waiting: return String(localized: "Waiting")
        case .off: return String(localized: "Off")
        case .ready: return String(localized: "Ready")
        }
    }

    static func kind(_ k: FlowKind) -> String {
        switch k {
        case .scheduled: return String(localized: "Scheduled")
        case .event: return String(localized: "On an event")
        case .hand: return String(localized: "You start it")
        case .ci: return String(localized: "CI")
        case .builtin: return String(localized: "Built in")
        case .agent: return String(localized: "Agents")
        }
    }

    static func note(_ n: FlowNote) -> String {
        switch n {
        case .running(let since): return since.map { String(localized: "Started \(ago($0))") } ?? String(localized: "Running")
        case .waitsForYes: return String(localized: "Waits for your yes")
        case .stopped(let at): return at.map { String(localized: "Stopped \(ago($0))") } ?? String(localized: "Stopped")
        case .ran(let at): return String(localized: "Ran \(ago(at))")
        case .notRun: return String(localized: "Not run yet")
        case .off: return String(localized: "Off")
        case .waitsUntilFree: return String(localized: "Waits until you step away")
        case .pausedItself: return String(localized: "Paused itself")
        case .needs(let needs): return String(localized: "Needs \(needs.map(need).formatted(.list(type: .and)))")
        }
    }

    static func next(_ n: FlowNext) -> String {
        switch n {
        case .at(let ms): return String(localized: "Next \(when(ms))")
        case .starts(let name): return Self.name(name)
        }
    }

    static func notice(_ n: MapNotice, computer: String) -> String {
        switch n {
        case .offline: return String(localized: "Reconnect first. Nothing is sent later.")
        case .changedSince: return String(localized: "It was changed after this was proposed. Ask again to work from how it is now.")
        case .gone: return String(localized: "This automation no longer exists.")
        case .notSaved: return String(localized: "It was not saved. Try again.")
        case .maybeSaved: return String(localized: "The reply was lost, so it may have been saved. Read again to see how it is now.")
        case .refused(let why): return why
        case .needsModel: return String(localized: "Choose a model on \(computer) first, then I can change automations for you.")
        case .failed(let why): return why
        case .kept: return String(localized: "Saved. The next run uses it.")
        case .turnedOn: return String(localized: "It is on.")
        }
    }

    static let scope = ScopeWords(
        about: { String(localized: "About my automation \"\($0)\" (\($1)):") },
        aboutStep: { String(localized: "About my automation \"\($0)\" (\($1)), at \"\($2)\":") },
        looking: { String(localized: "Looking at \($0) on my automations map:") },
        kind: { kind($0) },
        state: { state($0) },
        plain: String(localized: "On my automations map:"),
        tookBack: String(localized: "I took back your last change, so leave it out."),
        noAnswer: String(localized: "No answer came back. The chat shows what happened."),
        agentApp: { String(localized: "\($0) cannot change automations from here yet. Add another model on the computer.") },
        stopped: String(localized: "Stopped."))
}

extension FlowState {
    var symbol: String {
        switch self {
        case .needs: "diamond.fill"
        case .running: "circle.fill"
        case .waiting: "circle"
        case .off: "pause.circle"
        case .ready: "checkmark.circle"
        }
    }
}

extension FlowKind {
    var symbol: String {
        switch self {
        case .scheduled: "clock"
        case .event: "bolt"
        case .hand: "hand.tap"
        case .ci: "chevron.left.forwardslash.chevron.right"
        case .builtin: "gearshape"
        case .agent: "sparkles"
        }
    }
}

extension StopRole {
    var symbol: String {
        switch self {
        case .start: "clock"
        case .agent: "sparkles"
        case .app: "square.grid.2x2"
        case .ask: "hand.raised"
        case .command: "terminal"
        case .automation: "arrow.triangle.branch"
        }
    }
}

// MARK: - Marks

/// An app's own mark, or a plain tile with its first letter when the app has none here.
struct AppMark: View {
    let app: String
    var size: CGFloat = 26
    @Environment(\.palette) private var palette
    @ScaledMetric private var scale: CGFloat = 1
    private static let monochrome: Set<String> = ["github", "linear", "tasksfile", "outlook", "outlookcal", "onedrive", "azure", "applenotes", "applereminders"]

    var body: some View {
        let side = size * min(scale, 1.6)
        Group {
            if UIImage(named: "connector-\(app)") != nil {
                Image("connector-\(app)").renderingMode(Self.monochrome.contains(app) ? .template : .original)
                    .resizable().scaledToFit().foregroundStyle(palette.ink).padding(side * 0.12)
            } else {
                Text(String(FlowApps.label(app).prefix(1)).uppercased()).font(.system(size: side * 0.5, weight: .bold, design: .rounded)).foregroundStyle(palette.inkSoft)
            }
        }
        .frame(width: side, height: side)
        .background(palette.surface2, in: RoundedRectangle(cornerRadius: side * 0.28))
        .accessibilityHidden(true)
    }
}

// MARK: - Lines

/// Where a row's line leaves it, and which apps it goes to.
struct LineAnchor: Equatable {
    var point: CGPoint
    var apps: [String]
    var running = false
    var new = false
    var removed = false
}

struct LineAnchors: PreferenceKey {
    static let defaultValue: [String: LineAnchor] = [:]
    static func reduce(value: inout [String: LineAnchor], nextValue: () -> [String: LineAnchor]) { value.merge(nextValue()) { _, new in new } }
}

struct RailFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) { value.merge(nextValue()) { _, new in new } }
}

extension View {
    /// The place in the map's own space a row's lines start from: the end of its name.
    func lineStart(_ key: String, apps: [String], running: Bool = false, new: Bool = false, removed: Bool = false, space: String) -> some View {
        background(GeometryReader { g in
            let f = g.frame(in: .named(space))
            Color.clear.preference(key: LineAnchors.self, value: apps.isEmpty ? [:] : [key: LineAnchor(point: CGPoint(x: f.maxX + 6, y: f.minY + min(f.height / 2, 14)), apps: apps, running: running, new: new, removed: removed)])
        })
    }
}

/// One canvas for every visible row's lines: a curve from the end of each name to each app it uses on the rail.
/// Dots travel only along lines of what is running, only while this is on screen and in the foreground.
struct LinesCanvas: View {
    let anchors: [String: LineAnchor]
    let rail: [String: CGRect]
    let lit: String?
    let animate: Bool
    @Environment(\.palette) private var palette

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: !animate)) { context in
            Canvas { gc, _ in
                let t = context.date.timeIntervalSinceReferenceDate
                for (key, a) in anchors.sorted(by: { $0.key < $1.key }) {
                    for app in a.apps {
                        guard let target = rail[app] else { continue }
                        let end = CGPoint(x: target.minX + 2, y: target.midY)
                        let dx = max(end.x - a.point.x, 20)
                        var path = Path()
                        path.move(to: a.point)
                        path.addCurve(to: end, control1: CGPoint(x: a.point.x + dx * 0.55, y: a.point.y), control2: CGPoint(x: end.x - dx * 0.55, y: end.y))
                        let on = lit == app, dim = lit != nil && !on
                        let color: Color = a.new || on ? palette.accent : palette.inkFaint
                        let width: CGFloat = a.new || on ? 2 : 1.3
                        var style = StrokeStyle(lineWidth: width, lineCap: .round)
                        if a.new { style.dash = [4, 5] }
                        gc.stroke(path, with: .color(color.opacity(a.removed ? 0.25 : dim ? 0.1 : on || a.new ? 1 : 0.45)), style: style)
                        if animate, a.running, !dim {
                            let phase = (t * 0.22 + Double(abs(key.hashValue % 97)) / 97).truncatingRemainder(dividingBy: 1)
                            let p = Self.point(on: a.point, c1: CGPoint(x: a.point.x + dx * 0.55, y: a.point.y), c2: CGPoint(x: end.x - dx * 0.55, y: end.y), end: end, t: phase)
                            gc.fill(Path(ellipseIn: CGRect(x: p.x - 3, y: p.y - 3, width: 6, height: 6)), with: .color(palette.success))
                        }
                    }
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    static func point(on p0: CGPoint, c1: CGPoint, c2: CGPoint, end p3: CGPoint, t: Double) -> CGPoint {
        let u = 1 - t
        let a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
        return CGPoint(x: a * p0.x + b * c1.x + c * c2.x + d * p3.x, y: a * p0.y + b * c1.y + c * c2.y + d * p3.y)
    }
}

// MARK: - The rail

/// The apps at the trailing edge. Sliding a thumb along it lights each app in turn with its label and a light tick;
/// letting go keeps that app as a tag. A tap does the same, and each is also a button for VoiceOver.
struct AppRail: View {
    let apps: [(app: String, uses: Int)]
    let dimmed: Set<String>
    let tagged: String?
    let lens: String?
    let space: String
    var onLens: (String?) -> Void
    var onKeep: (String) -> Void
    @Environment(\.palette) private var palette
    @ScaledMetric(relativeTo: .body) private var cell: CGFloat = 46

    static let width: CGFloat = 52

    var body: some View {
        let step = max(cell, 46)
        VStack(spacing: 2) {
            ForEach(apps, id: \.app) { entry in
                let on = tagged == entry.app || lens == entry.app
                AppMark(app: entry.app, size: 30)
                    .frame(width: 46, height: step)
                    .background(on ? palette.accent.opacity(0.22) : Color.clear, in: RoundedRectangle(cornerRadius: 14))
                    .opacity(dimmed.contains(entry.app) && !on ? 0.35 : 1)
                    .scaleEffect(on ? 1.1 : 1)
                    .background(GeometryReader { g in Color.clear.preference(key: RailFrames.self, value: [entry.app: g.frame(in: .named(space))]) })
                    .contentShape(Rectangle())
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(String(localized: "\(FlowApps.label(entry.app)), \(entry.uses) use it"))
                    .accessibilityAddTraits(tagged == entry.app ? [.isButton, .isSelected] : .isButton)
                    .accessibilityAction { onKeep(entry.app) }
                    .accessibilityIdentifier("map.rail.\(entry.app)")
            }
        }
        .frame(width: Self.width)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .local)
            .onChanged { v in
                let i = Int((v.location.y - 0) / (step + 2))
                let app = apps.indices.contains(i) ? apps[i].app : nil
                if app != lens { onLens(app); if app != nil { UISelectionFeedbackGenerator().selectionChanged() } }
            }
            .onEnded { v in
                let i = Int(v.location.y / (step + 2))
                onLens(nil)
                if apps.indices.contains(i), v.location.y >= 0 { onKeep(apps[i].app) }
            })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("map.rail")
    }
}

/// "Gmail, 3 use it", beside the rail while a thumb is on one of its apps.
struct RailLens: View {
    let app: String
    let uses: Int
    @Environment(\.palette) private var palette
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(FlowApps.label(app)).font(.headline).foregroundStyle(palette.ink)
            Text("\(uses) use it").font(.footnote).foregroundStyle(palette.inkSoft)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .shadow(color: .black.opacity(0.18), radius: 10, y: 3)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

// MARK: - Stops

/// One stop on an open automation's line: what it is, its name, how it went, and in full what it does and what it made.
struct StopRow: View {
    let stop: FlowStop
    let selected: Bool
    let last: Bool
    let older: Bool
    let space: String
    /// The automation it is a step of, when it was read: what the step does and made come from it.
    var detail: FlowDetail?
    /// Beside the list there is room for every step in full; in one column only the tapped one is.
    var full = false
    /// Its chat, from its last run.
    var chats = true
    var onTap: () -> Void
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var roleColor: Color {
        switch stop.role {
        case .start: palette.warning
        case .agent: palette.success
        case .app: palette.info
        case .ask: palette.attention
        case .command, .automation: palette.inkSoft
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: onTap) {
                HStack(alignment: .top, spacing: 12) {
                    glyph
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text(MapText.role(stop.role)).font(.caption.weight(.bold)).foregroundStyle(roleColor)
                            badge
                        }
                        Text(MapText.name(stop.name)).font(.body.weight(.medium))
                            .foregroundStyle(stop.change == nil || stop.change == .removed ? palette.ink : palette.accent)
                            .strikethrough(stop.change == .removed)
                            .multilineTextAlignment(.leading)
                            .lineStart(stop.key, apps: stop.app.map { [$0] } ?? [], new: stop.change == .new, removed: stop.change == .removed, space: space)
                        if let was = stop.was {
                            Text(MapText.name(was)).font(.footnote).strikethrough().foregroundStyle(palette.inkFaint)
                                .accessibilityLabel(String(localized: "It was \(MapText.name(was))"))
                        }
                        if let did = stop.did { didLine(did) }
                        if !waits.isEmpty {
                            Label(String(localized: "Waits for \(waits.map(MapText.need).formatted(.list(type: .and)))"), systemImage: "diamond.fill")
                                .font(.footnote.weight(.semibold)).foregroundStyle(palette.attention)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44, alignment: .topLeading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(selected ? [.isSelected] : [])
            .accessibilityHint(selected ? "" : String(localized: "Adds this stop to your message"))
            .accessibilityIdentifier("map.stop")
            if selected || full { inFull.padding(.leading, 40) }
        }
        .padding(.bottom, 14)
        .background(alignment: .topLeading) { connector }
    }

    private var waits: [FlowNeed] { stop.change == nil ? detail?.needs(ofStep: stop.stepId) ?? [] : [] }

    private var glyph: some View {
        Group {
            if let app = stop.app { AppMark(app: app, size: 26) } else { Image(systemName: stop.role.symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(roleColor) }
        }
        .frame(width: 28, height: 28)
        .background(palette.paper, in: Circle())
        .overlay(Circle().stroke(selected ? palette.accent : Color.clear, lineWidth: 2))
        .accessibilityHidden(true)
    }

    @ViewBuilder private var badge: some View {
        switch stop.change {
        case .new?: Text("New").font(.caption.weight(.bold)).foregroundStyle(palette.info)
        case .changed?: Text("Changed").font(.caption.weight(.bold)).foregroundStyle(palette.accent)
        case .removed?: Text("Removed").font(.caption.weight(.bold)).foregroundStyle(palette.danger)
        case nil: EmptyView()
        }
    }

    private func didLine(_ did: FlowStop.Did) -> some View {
        let (symbol, word, color): (String, String, Color) = switch did {
        case .failed: ("exclamationmark.triangle.fill", String(localized: "Stopped here"), palette.danger)
        case .asks: ("hand.raised.fill", String(localized: "Asks you here"), palette.attention)
        case .running: ("circle.fill", String(localized: "Running here"), palette.success)
        case .done: ("checkmark.circle", String(localized: "Done"), palette.inkSoft)
        }
        return Label(word, systemImage: symbol).font(.footnote.weight(.semibold)).foregroundStyle(color)
    }

    /// A stop a draft changes says what it will do; a saved one also says how it went.
    @ViewBuilder private var inFull: some View {
        let facts = stop.change == nil ? detail?.facts(ofStep: stop.stepId, shows: { String(localized: "[Shows what \"\($0)\" made]") }) ?? [] : []
        if facts.isEmpty { asWritten } else if let detail {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(facts.enumerated()), id: \.offset) { _, f in FactLine(fact: f) }
                Divider()
                LastRun(ran: detail.ran(step: stop.stepId), chats: chats)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("map.stop.full")
        }
    }

    @ViewBuilder private var asWritten: some View {
        let words: AnyView? = switch stop.detail {
        case .text(let t): AnyView(Text(verbatim: t).textSelection(.enabled))
        case .hidden(let host):
            AnyView(Label(host.map { String(localized: "Kept on the computer (\($0))") } ?? String(localized: "Kept on the computer"), systemImage: "eye.slash"))
        case .none: older ? AnyView(Text("Open on the computer")) : nil
        }
        if let words {
            words.font(.footnote).foregroundStyle(palette.inkSoft)
                .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                .accessibilityIdentifier("map.stop.detail")
        }
    }

    /// The line from this stop to the next: solid, or dashed where the stop is new.
    private var connector: some View {
        GeometryReader { g in
            if !last {
                Path { p in p.move(to: CGPoint(x: 14, y: 30)); p.addLine(to: CGPoint(x: 14, y: g.size.height)) }
                    .stroke(palette.accent.opacity(0.55), style: StrokeStyle(lineWidth: 1.5, dash: stop.change == .new ? [3, 4] : []))
            }
        }
    }
}

// MARK: - A step in full

/// One line of what a step does: its label, then all of it.
private struct FactLine: View {
    let fact: FlowFact
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(MapText.fact(fact.label)).font(.caption.weight(.semibold)).foregroundStyle(palette.inkSoft)
            switch fact.value {
            case .code(let t): Text(verbatim: t).font(.footnote.monospaced()).foregroundStyle(palette.ink).textSelection(.enabled)
            case .hidden(let host):
                Label(host.map { String(localized: "Kept on the computer (\($0))") } ?? String(localized: "Kept on the computer"), systemImage: "eye.slash")
                    .font(.footnote).foregroundStyle(palette.inkSoft)
            default: Text(verbatim: MapText.fact(fact.value)).font(.footnote).foregroundStyle(palette.ink).textSelection(.enabled)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// What the step came to the last time, with everything it made.
private struct LastRun: View {
    let ran: FlowStepRun?
    let chats: Bool
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Last run").font(.caption.weight(.semibold)).foregroundStyle(palette.inkSoft).accessibilityAddTraits(.isHeader)
            if let ran {
                Text(verbatim: MapText.ran(ran)).font(.footnote.weight(.semibold)).foregroundStyle(ran.status == .failure ? palette.danger : palette.ink)
                if let e = ran.error { Text(verbatim: e).font(.footnote).foregroundStyle(palette.danger).textSelection(.enabled).accessibilityIdentifier("map.stop.error") }
                if let made = ran.output { Text(verbatim: made).font(.footnote).foregroundStyle(palette.ink).textSelection(.enabled).accessibilityIdentifier("map.stop.output") }
                if chats, let id = ran.sessionId {
                    NavigationLink(value: Route.chat(id)) {
                        Text("Open chat").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("map.stop.chat")
                }
            } else {
                Text("Not run yet").font(.footnote).foregroundStyle(palette.inkSoft)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - What it needs

/// Why an open automation stopped and the one thing to do about it, above its steps. A missing account or key is
/// connected at the computer: a phone never sees one, so it says where and what.
struct ProblemView: View {
    let problems: [FlowProblem]
    let detail: FlowDetail
    let computer: String
    let working: Bool
    var turnBackOn: () -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(problems.enumerated()), id: \.offset) { _, p in one(p) }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .padding(.bottom, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("map.problem")
    }

    @ViewBuilder private func one(_ p: FlowProblem) -> some View {
        switch p {
        case .pausedItself(let n, let since, let worked):
            VStack(alignment: .leading, spacing: 4) {
                title(String(localized: "It paused itself after \(n) failed runs in a row"))
                if worked { note(String(localized: "It worked the last time you ran it. It stays paused until you turn it back on.")) }
                else if let since { note(String(localized: "It has failed every time since \(MapText.when(since)). It starts nothing by itself until you turn it back on.")) }
                Button(action: turnBackOn) {
                    Group { if working { ProgressView() } else { Text("Turn it back on") } }
                        .font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(working).accessibilityIdentifier("map.turnBackOn")
            }
        case .needs(let needs):
            VStack(alignment: .leading, spacing: 10) {
                title(needs.count == 1 ? String(localized: "One thing to connect") : String(localized: "\(needs.count) things to connect"))
                ForEach(Array(needs.enumerated()), id: \.offset) { _, n in
                    HStack(alignment: .top, spacing: 10) {
                        if let app = n.app { AppMark(app: app, size: 28) } else {
                            Image(systemName: n.kind == .model ? "cpu" : "key").font(.system(size: 15, weight: .semibold)).foregroundStyle(palette.inkSoft).frame(width: 28, height: 28).accessibilityHidden(true)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: MapText.needName(n)).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                            let steps = n.stepIds.compactMap { detail.name(ofStep: $0) }.map(MapText.name)
                            if !steps.isEmpty { note(String(localized: "For: \(steps.joined(separator: ", "))")) }
                            Text(verbatim: MapText.needAction(n, computer: computer)).font(.footnote.weight(.semibold)).foregroundStyle(palette.ink)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("map.need")
                }
                note(String(localized: "It starts by itself once this is done."))
            }
        case .stopped(let reason, let step, let need, let rest):
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: MapText.stopped(reason, step: step.map(MapText.name), need: need)).font(.headline)
                    .foregroundStyle(reason == nil ? palette.danger : palette.ink)
                if reason == .network { note(String(localized: "The internet, or the service it uses, didn't answer.")) }
                if reason == .interrupted { note(String(localized: "It may have done part of the work. Run it again if it still needs doing.")) }
                if rest { note(String(localized: "The steps after it didn't run.")) }
                if let need { Text(verbatim: reason == .signIn ? String(localized: "Sign in to \(MapText.needName(need)) on \(computer).") : MapText.needAction(need, computer: computer)).font(.footnote.weight(.semibold)).foregroundStyle(palette.ink) }
            }
        }
    }

    private func title(_ t: String) -> some View { Text(verbatim: t).font(.headline).foregroundStyle(palette.ink).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader) }
    private func note(_ t: String) -> some View { Text(verbatim: t).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }
}

extension MapText {
    /// A need inside a sentence: "Needs a model", "Needs Gmail". A list does not name a key or an account.
    static func need(_ n: FlowNeed) -> String {
        if n.kind == .model { return String(localized: "a model") }
        if let l = n.label { return l }
        if let a = n.app { return FlowApps.label(a) }
        return n.kind == .hypergate ? String(localized: "a key or a sign-in") : String(localized: "an app to be connected")
    }

    /// The same as a line of its own.
    static func needName(_ n: FlowNeed) -> String {
        n.kind == .model ? String(localized: "A model") : n.label ?? n.app.map(FlowApps.label) ?? need(n)
    }

    static func needAction(_ n: FlowNeed, computer: String) -> String {
        if n.kind == .model { return String(localized: "Choose one on \(computer).") }
        return n.access ? String(localized: "Allow it on \(computer).") : String(localized: "Connect it on \(computer).")
    }

    static func stopped(_ reason: FlowReason?, step: String?, need: FlowNeed?) -> String {
        switch reason {
        case .setup: if let step, let need { return String(localized: "\"\(step)\" needs \(Self.need(need))") }
        case .signIn: if let need { return String(localized: "\(needName(need)) needs you to sign in again") }
        case .network: if let step { return String(localized: "\"\(step)\" couldn't connect") }
        case .circles: return String(localized: "It went in circles, so it stopped")
        case .busy: return String(localized: "It didn't start: too much was already waiting for it")
        case .interrupted: return String(localized: "Nekko Agent closed before it was done")
        case nil: break
        }
        return step.map { String(localized: "It stopped at \"\($0)\"") } ?? String(localized: "It stopped before it was done")
    }

    static func fact(_ l: FlowFact.Label) -> String {
        switch l {
        case .instructions: return String(localized: "Instructions")
        case .skill: return String(localized: "Skill")
        case .command: return String(localized: "Command")
        case .folder: return String(localized: "Folder")
        case .action: return String(localized: "Action")
        case .automation: return String(localized: "Automation")
        case .showsYou: return String(localized: "Shows you")
        case .files: return String(localized: "Files")
        case .alsoTold: return String(localized: "Also told")
        case .model: return String(localized: "Model")
        case .mayDo: return String(localized: "May do")
        case .onlyWhen: return String(localized: "Runs only when")
        case .retries: return String(localized: "Retries")
        case .givesUpAfter: return String(localized: "Gives up after")
        case .ifItFails: return String(localized: "If it fails")
        case .ifYouSayNo: return String(localized: "If you say no")
        case .field(let key):
            // `dueDate` reads "Due date": the computer sends an action's fields by their names in the file.
            let words = key.reduce(into: "") { out, c in if c.isUppercase { out += " " + c.lowercased() } else { out.append(c == "_" ? " " : c) } }
            return words.prefix(1).uppercased() + words.dropFirst()
        }
    }

    static func fact(_ v: FlowFact.Value) -> String {
        switch v {
        case .text(let t), .code(let t): return t
        case .hidden: return String(localized: "Kept on the computer")
        case .count(let n): return n.formatted()
        case .seconds(let n): return took(n)
        case .tools(let t): return String(localized: "Only the tools its steps list: \(t.joined(separator: ", "))")
        case .access(.none): return String(localized: "Nothing but answer. It has no tools.")
        case .access(.read): return String(localized: "Read files in its folder. It changes nothing.")
        case .access(.allowlist): return String(localized: "Read files, web pages, git and GitHub. It changes nothing.")
        case .access(.workspace): return String(localized: "Read and change files, run commands and use your connected apps. Anything that would need your OK is refused.")
        case .access(.workspaceAsks): return String(localized: "Read and change files, run commands and use your connected apps. It waits for your yes only where a step asks; anything else that would need your OK is refused.")
        case .failure(.goOn): return String(localized: "Goes on anyway")
        case .failure(.end): return String(localized: "The run ends there without an error")
        case .failure(.stop): return String(localized: "It stops there")
        case .failure(.back(let step)): return String(localized: "Back to \(step)")
        }
    }

    static func took(_ seconds: Int) -> String {
        Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated, maximumUnitCount: 2))
    }

    /// "Done · 5 hr. ago · 12 sec · attempt 2".
    static func ran(_ r: FlowStepRun) -> String {
        let word = switch r.status {
        case .success: String(localized: "Done")
        case .failure: String(localized: "Stopped here")
        case .running: String(localized: "Running")
        case .skipped: String(localized: "Skipped")
        case .waiting: String(localized: "Waiting")
        }
        return [word, r.startedAt.map { ago($0) }, r.seconds.map(took), r.attempt > 1 ? String(localized: "attempt \(r.attempt)") : nil].compactMap { $0 }.joined(separator: " · ")
    }
}
