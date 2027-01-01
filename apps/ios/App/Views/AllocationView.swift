import NekkoKit
import NekkoProtocol
import SwiftUI

/// Fleet's Allocation on the phone (spec/automation/flow-map.md#allocation-on-the-same-map): where the next task of each
/// size goes, each computer's part, opened in place, and who goes first. One column: a phone is too narrow for the
/// desktop's three.
struct AllocationView: View {
    let model: FleetAllocationModel
    let allocation: FleetAllocation

    @Environment(\.palette) private var palette
    @State private var open: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                section(String(localized: "Where the next task goes")) {
                    VStack(alignment: .leading, spacing: 12) { ForEach(FleetAllocation.Size.allCases, id: \.self, content: sizeRow) }
                        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                }
                section(String(localized: "Computers")) {
                    VStack(alignment: .leading, spacing: 4) { ForEach(allocation.computers, content: computer) }
                }
                section(String(localized: "Who goes first")) { routing }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 32)
            .frame(maxWidth: 640, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .pawRefreshable { await model.load() }
        .accessibilityIdentifier("alloc.screen")
        // Above what scrolls: a change low on the screen that was not taken must not go unseen.
        .safeAreaInset(edge: .top, spacing: 0) {
            if let n = model.notice {
                Label(AllocationText.notice(n), systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(palette.danger)
                    .padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: 640, alignment: .leading).frame(maxWidth: .infinity)
                    .background(palette.surface)
                    .accessibilityIdentifier("alloc.notice")
            }
        }
    }

    private func section(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: title).font(.headline).foregroundStyle(palette.ink).accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func name(_ c: FleetAllocation.Computer) -> String { c.name ?? model.activeName }

    // MARK: Where the next one goes

    private func sizeRow(_ size: FleetAllocation.Size) -> some View {
        let next = allocation.next[size] ?? .nobody
        let goes: Bool = switch next { case .to, .any: true; default: false }
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: goes ? "arrow.right.circle.fill" : next == .waits ? "clock" : "minus.circle")
                .foregroundStyle(goes ? palette.success : next == .waits ? palette.warning : palette.inkFaint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(AllocationText.tasks(size)).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                Text(AllocationText.next(next) { id in allocation.computers.first { $0.id == id }.map(name) ?? id }).font(.subheadline).foregroundStyle(palette.inkSoft)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("alloc.size.\(size.rawValue)")
    }

    // MARK: One computer

    private func computer(_ c: FleetAllocation.Computer) -> some View {
        let on = open == c.id
        return VStack(alignment: .leading, spacing: 0) {
            Button { withAnimation(.easeOut(duration: 0.18)) { open = on ? nil : c.id } } label: {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: c.isServer ? "server.rack" : "desktopcomputer").font(.system(size: 17)).foregroundStyle(palette.inkSoft).frame(width: 26, height: 24).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: name(c)).font(.body.weight(.semibold)).foregroundStyle(palette.ink)
                        Text(AllocationText.live(c.live)).font(.subheadline).foregroundStyle(color(c.live))
                        // Not set up is said once.
                        if let m = c.model { Text(AllocationText.part(c.size, m)).font(.subheadline).foregroundStyle(palette.inkSoft) }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(palette.inkFaint).rotationEffect(.degrees(on ? 180 : 0)).padding(.top, 4).accessibilityHidden(true)
                }
                .multilineTextAlignment(.leading).padding(.vertical, 10).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("alloc.computer.\(c.id)")
            if on { part(c).padding(.bottom, 14) }
        }
    }

    private func color(_ l: FleetAllocation.Live) -> Color {
        switch l {
        case .free, .working: palette.success
        case .strained: palette.warning
        default: palette.inkSoft
        }
    }

    private func part(_ c: FleetAllocation.Computer) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            field(String(localized: "Model")) {
                if c.models.isEmpty { note(c.live == .offline ? AllocationText.live(.offline) : c.loaded == nil ? AllocationText.live(.unknown) : String(localized: "No model is loaded on it.")) }
                else {
                    Menu {
                        Picker("Model", selection: Binding(get: { c.model ?? "" }, set: { model.change(.model(c.id, $0.isEmpty ? nil : $0)) })) {
                            Text("None").tag("")
                            ForEach(c.models, id: \.self) { m in Text(verbatim: modelName(m, c)).tag(m) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(verbatim: c.model.map { modelName($0, c) } ?? String(localized: "None")).multilineTextAlignment(.leading)
                            Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.semibold)).accessibilityHidden(true)
                        }
                        .font(.body).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("alloc.model")
                }
            }
            field(String(localized: "Largest task")) {
                choices(FleetAllocation.Size.allCases, chosen: c.size, id: "alloc.largest", word: AllocationText.size) { model.change(.size(c.id, $0)) }
            }
            field(String(localized: "Takes work")) {
                if c.model == nil { note(String(localized: "Choose a model for it first.")) }
                else {
                    choices(FleetAllocation.When.allCases, chosen: c.when, id: "alloc.when", word: AllocationText.when) { model.change(.when(c.id, $0)) }
                    if c.when == .hours, let h = c.hours { HoursChoice(hours: h) { model.change(.hours(c.id, $0)) } }
                    note(String(localized: "When someone uses it, it takes no new Fleet work."))
                }
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("alloc.part")
    }

    private func modelName(_ m: String, _ c: FleetAllocation.Computer) -> String {
        if let l = c.loaded, !l.contains(m) { return String(localized: "\(m) (not loaded)") }
        return m
    }

    private func field(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: title).font(.footnote.weight(.semibold)).foregroundStyle(palette.inkSoft)
            content()
        }
    }

    private func note(_ t: String) -> some View { Text(verbatim: t).font(.footnote).foregroundStyle(palette.inkSoft).fixedSize(horizontal: false, vertical: true) }

    /// Words side by side, on more lines when they do not fit: nothing is cut at a large text size or in a long language.
    private func choices<T: Hashable & RawRepresentable<String>>(_ all: [T], chosen: T, id: String, word: @escaping (T) -> String, pick: @escaping (T) -> Void) -> some View {
        WrapLayout(spacing: 6, lineSpacing: 6) {
            ForEach(all, id: \.self) { v in
                Button { if v != chosen { pick(v) } } label: {
                    Text(verbatim: word(v)).font(.subheadline.weight(v == chosen ? .semibold : .regular)).foregroundStyle(palette.ink)
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .background(v == chosen ? palette.accent.opacity(0.18) : palette.surface2, in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(v == chosen ? .isSelected : [])
                .accessibilityIdentifier("\(id).\(v.rawValue)")
            }
        }
    }

    // MARK: Who goes first

    private var routing: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(FleetAllocation.Preference.allCases, id: \.self) { p in
                let on = allocation.preference == p
                Button { if !on { model.change(.preference(p)) } } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: on ? "largecircle.fill.circle" : "circle").font(.system(size: 19)).foregroundStyle(on ? palette.accent : palette.inkFaint).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(AllocationText.preference(p).0).font(.body.weight(.medium)).foregroundStyle(palette.ink)
                            Text(AllocationText.preference(p).1).font(.subheadline).foregroundStyle(palette.inkSoft)
                        }
                        Spacer(minLength: 0)
                    }
                    .multilineTextAlignment(.leading).padding(.vertical, 8).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier("alloc.first.\(p.rawValue)")
            }
            if allocation.preference != .balanced {
                Text("Favoring one group can queue work on it while the others sit idle.").font(.footnote).foregroundStyle(palette.warning)
                Button { model.change(.preference(.balanced)) } label: {
                    Text("Use Balanced").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityIdentifier("alloc.balanced")
            }
        }
    }
}

/// The days and the start and end of a computer's hours, on the clock of the computer running Fleet.
private struct HoursChoice: View {
    let hours: FleetAllocation.Hours
    let change: (FleetAllocation.Hours) -> Void
    @Environment(\.palette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            WrapLayout(spacing: 4, lineSpacing: 4) {
                // The week from Monday, as `Calendar` numbers it less one.
                ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { d in
                    let on = hours.days.contains(d)
                    Button {
                        var h = hours
                        if on { h.days.remove(d) } else { h.days.insert(d) }
                        change(h)
                    } label: {
                        Text(verbatim: Calendar.current.veryShortStandaloneWeekdaySymbols[d]).font(.subheadline.weight(on ? .semibold : .regular)).foregroundStyle(palette.ink)
                            .padding(.horizontal, 6).frame(minWidth: 44, minHeight: 44).background(on ? palette.accent.opacity(0.18) : palette.surface2, in: RoundedRectangle(cornerRadius: 12))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: Calendar.current.standaloneWeekdaySymbols[d]))
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("alloc.day.\(d)")
                }
            }
            DatePicker("Starts", selection: time(\.from), displayedComponents: .hourAndMinute)
            DatePicker("Ends", selection: time(\.to), displayedComponents: .hourAndMinute)
            if hours.days.isEmpty { Text("Choose at least one day.").font(.footnote).foregroundStyle(palette.warning) }
            else if hours.overnight { Text("Overnight.").font(.footnote).foregroundStyle(palette.inkSoft) }
        }
        .font(.body).foregroundStyle(palette.ink).padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("alloc.hours")
    }

    /// Minutes into the day as a time on a day without a clock change.
    private func time(_ part: WritableKeyPath<FleetAllocation.Hours, Int>) -> Binding<Date> {
        let day = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_767_960_000))
        return Binding(get: { Calendar.current.date(byAdding: .minute, value: hours[keyPath: part], to: day) ?? day }, set: { d in
            let c = Calendar.current.dateComponents([.hour, .minute], from: d)
            var h = hours
            h[keyPath: part] = (c.hour ?? 0) * 60 + (c.minute ?? 0)
            if h != hours { change(h) }
        })
    }
}

enum AllocationText {
    static func tasks(_ s: FleetAllocation.Size) -> String {
        switch s {
        case .quick: String(localized: "Quick tasks")
        case .standard: String(localized: "Everyday tasks")
        case .heavy: String(localized: "Heavy tasks")
        }
    }

    static func part(_ s: FleetAllocation.Size, _ model: String) -> String {
        switch s {
        case .quick: String(localized: "Quick tasks, with \(model)")
        case .standard: String(localized: "Everyday tasks, with \(model)")
        case .heavy: String(localized: "Heavy tasks, with \(model)")
        }
    }

    static func size(_ s: FleetAllocation.Size) -> String {
        switch s {
        case .quick: String(localized: "Quick")
        case .standard: String(localized: "Everyday")
        case .heavy: String(localized: "Heavy")
        }
    }

    static func next(_ n: FleetAllocation.Next, name: (String) -> String) -> String {
        switch n {
        case .to(let id): String(localized: "Next to \(name(id))")
        case .any(let n): String(localized: "To any of \(n) computers")
        case .waits: String(localized: "Waits for a computer to be free")
        case .nobody: String(localized: "No computer takes these")
        }
    }

    static func live(_ l: FleetAllocation.Live) -> String {
        switch l {
        case .free: String(localized: "Free now")
        case .person: String(localized: "In use")
        case .working: String(localized: "Working")
        case .strained: String(localized: "Busy")
        case .hours: String(localized: "Outside its hours")
        case .unset: String(localized: "Not set up")
        case .paused: String(localized: "Paused")
        case .offline: String(localized: "Offline")
        case .unknown: String(localized: "Checking…")
        }
    }

    static func when(_ w: FleetAllocation.When) -> String {
        switch w {
        case .always: String(localized: "Always on")
        case .idle: String(localized: "When free")
        case .hours: String(localized: "Set hours")
        case .off: String(localized: "Never")
        }
    }

    static func preference(_ p: FleetAllocation.Preference) -> (String, String) {
        switch p {
        case .balanced: (String(localized: "Balanced"), String(localized: "Matches the size of the task and keeps big computers for big work. Recommended."))
        case .dedicated: (String(localized: "Favor dedicated"), String(localized: "Uses always-on computers first"))
        case .personal: (String(localized: "Favor personal"), String(localized: "Uses idle personal computers first"))
        }
    }

    static func notice(_ n: FleetAllocationModel.Notice) -> String {
        switch n {
        case .offline: String(localized: "Reconnect to change it. Nothing is sent later.")
        case .notSaved: String(localized: "It was not saved. Try again.")
        case .refused(let why): why
        }
    }
}
