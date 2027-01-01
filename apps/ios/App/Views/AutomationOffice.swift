import SwiftUI

/// The office illustration from automations-welcome-options-design-v2.
/// Selection belongs to the host; tapping a room reports its zero-based example index.
struct AutomationOffice: View {
    let selected: Int?
    let onSelect: (Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.palette) private var palette
    @State private var started = Date.now
    @State private var selectionBegan: Date?
    @State private var heldTime: TimeInterval = 0

    static func roomTint(_ index: Int) -> Color { OfficeScene.jobs[index].shirt }

    private let aspect = OfficeScene.width / OfficeScene.height
    private var room: Int? { selected.flatMap { OfficeScene.jobs.indices.contains($0) ? $0 : nil } }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24, paused: reduceMotion || scenePhase != .active)) { frame in
            let time = reduceMotion ? 13.9 : room == nil ? elapsed(at: frame.date) : heldTime
            let returnProgress = room == nil ? 0 : reduceMotion ? 1 : selectionBegan.map {
                min(1, max(0, frame.date.timeIntervalSince($0) / 0.46))
            } ?? 1
            let clock = reduceMotion ? 0.3 : max(0, frame.date.timeIntervalSince(started))
            let delivery = room == nil ? OfficeScene.delivery(at: time) : nil
            Color.clear
                .aspectRatio(aspect, contentMode: .fit)
                .overlay {
                    GeometryReader { geometry in
                        office(size: geometry.size, time: time, clock: clock, returning: returnProgress)
                    }
                }
                .overlay(alignment: .bottom) {
                    if let delivery, delivery.age >= 0.22, delivery.age < 2.14 {
                        bubble(for: delivery.job)
                            .padding(.horizontal, 12)
                            .padding(.bottom, 12)
                            .allowsHitTesting(false)
                            .transition(.opacity)
                    }
                }
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.18), value: delivery?.bubbleJob)
                .clipped()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Little Nekkos work on five jobs in the office.")
        .accessibilityIdentifier("automations.art")
        .onChange(of: room) { oldRoom, newRoom in
            let now = Date.now
            if oldRoom == nil, newRoom != nil {
                heldTime = reduceMotion ? 13.9 : elapsed(at: now)
                selectionBegan = now
            } else if newRoom == nil {
                started = now.addingTimeInterval(-heldTime)
                selectionBegan = nil
            }
        }
    }

    private func elapsed(at date: Date) -> TimeInterval {
        max(0, date.timeIntervalSince(started))
    }

    private func office(size: CGSize, time: TimeInterval, clock: TimeInterval, returning: Double) -> some View {
        let focus = room.map { OfficeScene.jobs[$0].room }
        let sx = size.width / OfficeScene.width
        let sy = size.height / OfficeScene.height
        // Zoom around the room, keeping its tappable region in the same coordinate space as the art.
        let anchor = focus.map {
            UnitPoint(x: $0.midX / OfficeScene.width, y: $0.midY / OfficeScene.height)
        } ?? .center
        return ZStack(alignment: .topLeading) {
            Canvas { context, size in
                var pixels = OfficePixels(context: context, size: size)
                pixels.drawFloor()
                pixels.drawCrew(time: time, clock: clock, returning: returning, selected: room)
                if colorScheme == .dark { pixels.drawNight() }
                if let focus { pixels.spotlight(focus) }
            }
            .accessibilityHidden(true)
            .allowsHitTesting(false)

            ForEach(OfficeScene.jobs.indices, id: \.self) { index in
                let job = OfficeScene.jobs[index]
                Button { onSelect(index) } label: {
                    Color.clear
                        .frame(width: job.room.width * sx, height: job.room.height * sy)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(AutomationOfficeExample.all[index].title))
                .accessibilityIdentifier("automations.room.\(index)")
                .accessibilityAddTraits(index == room ? .isSelected : [])
                .position(x: job.room.midX * sx, y: job.room.midY * sy)
            }
        }
        .scaleEffect(focus == nil ? 1 : 1.24, anchor: anchor)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.28), value: room)
    }

    private func bubble(for index: Int) -> some View {
        let finding = String(localized: AutomationOfficeExample.all[index].finding)
        return HStack(spacing: 8) {
            Text(AutomationOfficeExample.all[index].finding)
                .foregroundStyle(palette.ink)
                .multilineTextAlignment(.center)
            if index == 4 {
                Text("OK")
                    .fontWeight(.semibold)
                    .foregroundStyle(palette.onAccent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(palette.accent, in: .rect(cornerRadius: 6))
                    .accessibilityHidden(true)
            }
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.surface, in: .rect(cornerRadius: 12))
        .shadow(color: palette.chipContact, radius: 8, y: 4)
        .accessibilityLabel(Text("Nekko: \(finding)"))
    }
}

private enum OfficeScene {
    static let width: CGFloat = 320
    static let height: CGFloat = 300
    static let period = 12.0
    static let gap = 2.4
    static let firstDelivery = 3.0

    struct Job {
        let room: CGRect
        let shirt: Color
        let coat: Color
        let route: Route

        init(_ bounds: CGRect, _ shirt: UInt32, _ coat: UInt32,
             _ points: [(CGFloat, CGFloat)]) {
            room = bounds
            self.shirt = officeColor(shirt)
            self.coat = officeColor(coat)
            route = Route(points: points)
        }
    }

    static let jobs: [Job] = [
        Job(CGRect(x: 5, y: 5, width: 90, height: 92),
            0xf2b134, 0xa8690f, [(44, 70), (70, 84), (70, 140), (153, 142), (153, 226)]),
        Job(CGRect(x: 97, y: 5, width: 76, height: 92),
            0x3fae78, 0x2a7450, [(138, 68), (148, 84), (148, 140), (154, 142), (154, 226)]),
        Job(CGRect(x: 175, y: 5, width: 140, height: 92),
            0x9a6cf5, 0x6d35d6, [(222, 76), (204, 88), (204, 142), (154, 143), (154, 226)]),
        Job(CGRect(x: 5, y: 167, width: 106, height: 128),
            0x58b4dc, 0x1f6680, [(66, 222), (88, 206), (88, 146), (153, 144), (153, 226)]),
        Job(CGRect(x: 209, y: 167, width: 106, height: 128),
            0xef6a55, 0xb23a2d, [(256, 222), (232, 206), (232, 146), (156, 144), (156, 226)])
    ]

    struct Delivery {
        let job: Int
        let age: TimeInterval
        var bubbleJob: Int? { age >= 0.22 && age < 2.14 ? job : nil }
    }

    static func delivery(at time: TimeInterval) -> Delivery? {
        guard time >= firstDelivery else { return nil }
        let phase = (time - firstDelivery).truncatingRemainder(dividingBy: period)
        let index = min(jobs.count - 1, Int(phase / gap))
        return Delivery(job: index, age: phase - Double(index) * gap)
    }

    struct Route {
        struct Segment {
            let start: CGPoint
            let delta: CGVector
            var length: CGFloat { hypot(delta.dx, delta.dy) }
        }
        let segments: [Segment]
        let end: CGPoint
        let length: CGFloat

        init(points: [(CGFloat, CGFloat)]) {
            segments = zip(points, points.dropFirst()).map { a, b in
                Segment(start: CGPoint(x: a.0, y: a.1), delta: CGVector(dx: b.0 - a.0, dy: b.1 - a.1))
            }
            end = CGPoint(x: points.last?.0 ?? 0, y: points.last?.1 ?? 0)
            length = segments.reduce(0) { $0 + $1.length }
        }

        func at(_ distance: CGFloat) -> (CGPoint, CGVector) {
            var left = distance
            for segment in segments {
                if left <= segment.length {
                    let fraction = left / segment.length
                    let point = CGPoint(x: segment.start.x + segment.delta.dx * fraction,
                                        y: segment.start.y + segment.delta.dy * fraction)
                    return (point, segment.delta)
                }
                left -= segment.length
            }
            return (end, CGVector(dx: 0, dy: 1))
        }
    }
}

// These are illustration pigments from the approved pixel art, not interface palette overrides.
private func officeColor(_ rgb: UInt32) -> Color {
    Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255,
          blue: Double(rgb & 255) / 255)
}

private struct OfficePixels {
    private var context: GraphicsContext
    private let scale: CGSize
    private let bounds = CGRect(x: 0, y: 0, width: OfficeScene.width, height: OfficeScene.height)
    private static let paper = officeColor(0xf6ecf1)
    private static let ink = officeColor(0x26242e)

    init(context: GraphicsContext, size: CGSize) {
        self.context = context
        scale = CGSize(width: size.width / OfficeScene.width, height: size.height / OfficeScene.height)
    }

    // Snap both sides of each rectangle in scene coordinates so sprite runs meet cleanly.
    private func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ color: Color) {
        guard w > 0, h > 0 else { return }
        let left = x.rounded(), top = y.rounded()
        let frame = CGRect(x: left * scale.width, y: top * scale.height,
                           width: ((x + w).rounded() - left) * scale.width,
                           height: ((y + h).rounded() - top) * scale.height)
        context.fill(Path(frame), with: .color(color), style: FillStyle(antialiased: false))
    }

    private func r(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ color: UInt32) {
        rect(x, y, w, h, officeColor(color))
    }

    private func room(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat,
                      _ floor: UInt32, _ seam: UInt32, tile: CGFloat? = nil) {
        r(x - 3, y - 3, w + 6, h + 6, 0x5c4468)
        r(x, y, w, h, floor)
        if let tile {
            for (row, dy) in stride(from: CGFloat.zero, to: h, by: tile).enumerated() {
                for (column, dx) in stride(from: CGFloat.zero, to: w, by: tile).enumerated()
                    where (row + column).isMultiple(of: 2) {
                    r(x + dx, y + dy, min(tile, w - dx), min(tile, h - dy), seam)
                }
            }
        } else {
            for dy in stride(from: CGFloat(7), to: h, by: 8) { r(x, y + dy, w, 1, seam) }
        }
        r(x, y, w, 8, 0x8a6a94)
        r(x, y + 8, w, 1, 0x5c4468)
    }

    private func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ top: UInt32, _ edge: UInt32) {
        r(x, y, w, h, edge)
        r(x, y, w, h - 4, top)
        rect(x, y, w, 1, Self.paper.opacity(0.28))
    }

    private func shadow(_ x: CGFloat, _ y: CGFloat, width: CGFloat = 12) {
        rect(x - width / 2, y - 1, width, 2, Self.ink.opacity(0.20))
        rect(x - width / 2 + 2, y - 2, width - 4, 4, Self.ink.opacity(0.13))
    }

    private func plant(_ x: CGFloat, _ y: CGFloat) {
        shadow(x + 6, y + 1, width: 14)
        r(x + 2, y - 8, 8, 8, 0xb8694a); r(x + 1, y - 9, 10, 3, 0xd18560)
        r(x + 4, y - 20, 4, 12, 0x3f8a66); r(x, y - 16, 4, 6, 0x4f9c77)
        r(x + 8, y - 17, 4, 7, 0x3f8a66); r(x + 2, y - 22, 3, 5, 0x4f9c77)
        r(x + 7, y - 21, 3, 4, 0x3f8a66)
    }

    func drawFloor() {
        r(0, 0, bounds.width, bounds.height, 0x3a2a44)
        room(8, 8, 84, 86, 0xd6ab74, 0xbd9160)
        room(100, 8, 70, 86, 0xe9eef2, 0xd5dfe6, tile: 8)
        room(178, 8, 134, 86, 0x8a78b8, 0x8371b1, tile: 10)
        room(8, 170, 100, 122, 0xa9d0e0, 0x9cc6d8, tile: 10)
        room(212, 170, 100, 122, 0x4c4a68, 0x464462, tile: 10)
        room(116, 190, 88, 102, 0xa8704f, 0x8f5c3f)
        r(5, 100, 310, 60, 0xcdbfd0)
        for x in stride(from: CGFloat(5), to: 315, by: 20) { r(x, 100, 1, 60, 0xc1b1c5) }
        r(5, 129, 310, 1, 0xc1b1c5)
        rect(5, 100, 310, 3, Self.ink.opacity(0.13))
        r(62, 93, 18, 11, 0xd6ab74); r(140, 93, 18, 11, 0xdfe6ec); r(196, 93, 18, 11, 0x8674b4)
        r(80, 159, 18, 11, 0xa2cbdc); r(224, 159, 18, 11, 0x494765)
        r(148, 160, 24, 30, 0xcdbfd0); r(148, 186, 24, 14, 0xa8704f)

        // Home mail desk and camera shop.
        box(18, 42, 54, 18, 0xa8704f, 0x7a4a34)
        r(23, 44, 10, 7, 0xffffff); r(24, 45, 8, 1, 0xd5cbe0)
        r(38, 46, 10, 7, 0xffffff); r(39, 47, 8, 1, 0xd5cbe0); r(54, 44, 12, 7, 0xf2b134)
        r(12, 19, 18, 13, 0x8fc3dd); r(20, 19, 1, 13, 0xffffff)
        box(70, 18, 20, 18, 0xe0574a, 0xa8372b); r(73, 22, 14, 6, 0xffd9b8)
        plant(76, 92); r(38, 12, 16, 2, 0xc08f4a); r(40, 7, 4, 5, 0x3fae78); r(47, 8, 5, 4, 0xfbbf24)
        for i in 0..<7 { r(100 + CGFloat(i) * 10, 14, 10, 9, i.isMultiple(of: 2) ? 0xe0574a : 0xffffff) }
        box(112, 34, 46, 20, 0xfff6df, 0xd8c7a0)
        r(126, 37, 18, 12, 0x26242e); r(130, 34, 8, 3, 0x26242e)
        r(131, 39, 8, 8, 0x6bb8d4); r(133, 41, 3, 3, 0x12303c); r(150, 40, 6, 5, 0x3fae78)

        // Review bench and phone lab.
        box(196, 52, 98, 8, 0xc08f4a, 0x966a2d); plant(182, 92); plant(298, 92)
        box(16, 190, 84, 16, 0xf1f3f7, 0xb6bdca)
        for (index, color) in ([0x9a6cf5, 0x58b4dc, 0x3fae78] as [UInt32]).enumerated() {
            let x = 22 + CGFloat(index) * 28
            r(x, 185, 12, 18, 0x26242e); r(x + 1, 186, 10, 15, 0xfdfbf8)
            r(x + 3, 188, 6, 4, color); r(x + 3, 196, 6, 3, 0x5a2352)
        }
        box(18, 262, 30, 16, 0x58b4dc, 0x3a86a8); plant(90, 288)
        rect(62, 256, 24, 24, Self.paper.opacity(0.2)); r(64, 258, 20, 20, 0x8dbfd2)

        // Machine room and the user's desk.
        box(226, 256, 62, 18, 0x6d6a86, 0x38364f)
        r(232, 254, 18, 12, 0x1c1a2a); r(234, 256, 14, 8, 0x4ec98a)
        r(256, 254, 18, 12, 0x1c1a2a); r(258, 256, 14, 8, 0x58b4dc)
        r(296, 268, 9, 18, 0xef6a55); r(298, 265, 5, 3, 0x26242e); plant(214, 288)
        r(128, 214, 64, 50, 0xc65a86); r(130, 216, 60, 46, 0xd87ba0)
        box(130, 238, 60, 24, 0x7a4a34, 0x55301f)
        r(172, 241, 12, 8, 0x26242e); r(173, 242, 10, 6, 0x58b4dc)
        r(136, 242, 7, 7, 0xf6ecf1); r(138, 244, 3, 3, 0x5b3420)
        r(150, 266, 20, 12, 0x3a3046); r(152, 264, 16, 10, 0x5a4a6c)
        plant(188, 216); plant(120, 216)
        r(160, 115, 34, 19, 0x14b8a6); r(162, 117, 30, 15, 0x5fd3c4)
    }

    func drawCrew(time: TimeInterval, clock: TimeInterval, returning: Double, selected: Int?) {
        let delivery = selected == nil ? OfficeScene.delivery(at: time) : nil
        screen(clock: clock)
        for slot in 0..<4 { rack(slot: slot, clock: clock, alert: delivery?.job == 4) }
        var actors: [(CGFloat, () -> Void)] = []
        for (job, x, y) in [(2, 244, 76), (2, 266, 76), (3, 36, 222), (4, 280, 232)] {
            let point = CGPoint(x: x, y: y)
            actors.append((point.y, {
                cat(at: point, job: job, face: .back, pose: .typing, stride: step(clock, offset: x))
            }))
        }
        for (index, job) in OfficeScene.jobs.enumerated() {
            let due = OfficeScene.firstDelivery + Double(index) * OfficeScene.gap
            let elapsed = time - due
            let phase = elapsed < 0 ? elapsed : (elapsed + 6.6).truncatingRemainder(dividingBy: OfficeScene.period) - 6.6
            let speed: CGFloat = 52
            let stay = 1.25
            let distance: CGFloat
            let headingHome = selected != nil || phase >= stay
            if phase < 0 {
                distance = max(0, job.route.length + phase * speed)
            } else {
                distance = max(0, job.route.length - max(0, phase - stay) * speed)
            }
            let traveled = distance * (1 - returning)
            let (position, direction) = job.route.at(traveled)
            let walking = traveled > 0 && (traveled < job.route.length || selected != nil)
            let arriving = selected == nil && phase >= 0 && phase < stay
            let carrying = selected == nil && phase < 0 && walking
            let stride = step(clock, offset: index, interval: walking ? 0.13 : 0.21)
            let horizontal = abs(direction.dx) > abs(direction.dy)
            let reverse: CGFloat = headingHome ? -1 : 1
            let face: Face = walking ? (horizontal ? .side : direction.dy * reverse < 0 ? .back : .front)
                : arriving ? .glad : selected == index ? .front : .back
            // Returning runners share the hallway, so keep a narrow lane next to outbound traffic.
            let x = position.x + (walking && headingHome ? 7 * min(1, traveled / 12) : 0)
            let point = CGPoint(x: x, y: position.y)
            let pose: Pose = arriving || carrying ? .carry : walking ? .walk : .typing
            actors.append((point.y, {
                cat(at: point, job: index, face: face, pose: pose, stride: stride,
                    walking: walking, flipped: walking && horizontal && direction.dx * reverse < 0)
                if carrying { parcel(x, point.y - 17 - (stride ? 1 : 0), index) }
                if arriving, phase < 0.26 {
                    parcel(x, point.y - 17 + 37 * CGFloat(phase / 0.26), index)
                }
            }))
            if !walking && !arriving {
                let progress = selected == index ? 1 : min(1, max(0, 1 + (phase + Double(job.route.length / speed)) / 2.6))
                let anchors = [CGPoint(x: 44, y: 76), CGPoint(x: 138, y: 74), CGPoint(x: 244, y: 84),
                               CGPoint(x: 56, y: 230), CGPoint(x: 266, y: 240)]
                steps(at: anchors[index], count: index + 2, progress: progress, color: job.shirt)
            }
        }
        actors.append((129, { nekko(clock: clock, delivery: delivery) }))
        for actor in actors.sorted(by: { $0.0 < $1.0 }) { actor.1() }
        if let delivery, delivery.age > 0.24, delivery.age < 2.28 { parcel(158, 254, delivery.job) }
    }

    private func step(_ clock: TimeInterval, offset: Int, interval: Double = 0.21) -> Bool {
        (Int(clock / interval) + offset).isMultiple(of: 2)
    }

    private func steps(at point: CGPoint, count: Int, progress: Double, color: Color) {
        let left = point.x - CGFloat(count * 7 - 3) / 2
        r(left, point.y + 1, CGFloat(count * 7 - 3), 1, 0x5a5168)
        for index in 0..<count {
            let x = left + CGFloat(index * 7)
            let light = progress * Double(count) - Double(index)
            r(x - 1, point.y - 1, 6, 5, 0x241c30)
            rect(x, point.y, 4, 3, light >= 1 ? color : light > 0 ? Self.paper : officeColor(0x5a5168))
        }
    }

    private func screen(clock: TimeInterval) {
        r(204, 20, 82, 28, 0x1c1a2a); r(205, 21, 80, 26, 0x2b2844)
        let bars: [(CGFloat, CGFloat, UInt32)] = [(2, 29, 0x8c88ad), (5, 40, 0xffb3ad), (5, 32, 0xa6f0c8),
                                                 (5, 50, 0xa6f0c8), (2, 25, 0x8c88ad), (5, 43, 0xa6f0c8)]
        for line in 0..<bars.count {
            let (indent, width, color) = bars[(line + Int(clock / 2.6)) % bars.count]
            r(206 + indent, 23 + CGFloat(line * 4), width, 2, color)
        }
    }

    private func rack(slot: Int, clock: TimeInterval, alert: Bool) {
        let x = CGFloat(222 + slot * 20), y: CGFloat = 180
        rect(x - 1, y + 34, 20, 3, Self.ink.opacity(0.2))
        r(x, y, 18, 36, 0x26242e); r(x + 1, y + 1, 16, 3, 0x454159)
        for row in 0..<4 {
            let dy = CGFloat(row * 7)
            let active = (Int(clock / 0.38) + row * 3 + slot) % 4 != 0
            let led: UInt32 = alert && slot == 1 && row == 1 ? (active ? 0xff6b5e : 0x5b2530)
                : active ? 0x4ec98a : 0x2c7a57
            r(x + 2, y + 6 + dy, 14, 5, 0x3a3750)
            r(x + 4, y + 8 + dy, 2, 2, led); r(x + 8, y + 8 + dy, 6, 1, 0x6c687d)
        }
    }

    private enum Face { case front, back, side, glad }
    private enum Pose { case typing, walk, carry }
    private static let ears = [".O..........O.", "OCO........OCO", "OCCOOOOOOOOCCO", "OCCCCCCCCCCCCO", "OCCCCCCCCCCCCO"]
    private static let chin = [".OCCCCCCCCCCO.", "..OOOOOOOOOO.."]
    private static let idleFeet = ["...OCCOOCCO...", "....OO..OO...."]

    private func cat(at point: CGPoint, job: Int, face: Face, pose: Pose, stride: Bool,
                     walking: Bool = false, flipped: Bool = false) {
        let expression: [String]
        switch face {
        case .front: expression = ["OCCEECCCCEECCO", "OCCEECCCCEECCO", "OCCCCCNNCCCCCO"]
        case .back: expression = Array(repeating: "OCCCCCCCCCCCCO", count: 3)
        case .side: expression = ["OCCCCEECCCEECO", "OCCCCEECCCEECO", "OCCCCCCCNNCCCO"]
        case .glad: expression = ["OCCCECCCCECCCO", "OCCECECCECECCO", "OCCCCCNNCCCCCO"]
        }
        let body: [String]
        switch pose {
        case .carry: body = ["OCOOSSSSSSOOCO", ".OCCSSSSSSCCO.", "..OOSSSSSSOO..", "...OSSSSSSO..."]
        case .walk: body = ["...OSSSSSSO...", "..OCSSSSSSCO..", "...OSSSSSSCO..", "...OSSSSSSO..."]
        case .typing:
            body = ["...OSSSSSSO...", "..OCSSSSSSCO.."] + (stride
                ? ["..OOSCCSSSCO..", "...OSCCSSSO..."] : ["..OCSSSCCSOO..", "...OSSSCCSO..."])
        }
        let feet = walking ? (stride ? ["...OCCOOOO....", "....OO........"] : ["....OOOOCCO...", "........OO...."])
            : Self.idleFeet
        let colors: [Character: Color] = ["O": Self.paper, "C": OfficeScene.jobs[job].coat, "S": OfficeScene.jobs[job].shirt,
                                          "E": .white, "N": officeColor(0xd98aa9)]
        shadow(point.x, point.y)
        sprite(Self.ears + expression + Self.chin + body + feet, at: CGPoint(x: point.x - 7,
               y: point.y - 16 - (walking && stride ? 1 : 0)), colors: colors, mirror: flipped, width: 14)
    }

    private func sprite(_ rows: [String], at point: CGPoint, colors: [Character: Color], mirror: Bool, width: Int) {
        for (y, row) in rows.enumerated() {
            let pixels = Array(row)
            var x = 0
            while x < pixels.count {
                let pigment = pixels[x]
                var end = x + 1
                while end < pixels.count, pixels[end] == pigment { end += 1 }
                if let color = colors[pigment] {
                    rect(point.x + CGFloat(mirror ? width - end : x), point.y + CGFloat(y), CGFloat(end - x), 1, color)
                }
                x = end
            }
        }
    }

    private func nekko(clock: TimeInterval, delivery: OfficeScene.Delivery?) {
        let speaking = delivery.map { $0.bubbleJob != nil } ?? false
        let age = delivery?.age ?? 0
        let hop: CGFloat = speaking ? (3 * sin(min(1, max(0, (age - 0.12) / 0.26)) * .pi)).rounded() : 0
        let x: CGFloat = 161, y: CGFloat = 92 - hop
        shadow(177, 129, width: 20)
        func outline(_ dx: CGFloat, _ dy: CGFloat, _ w: CGFloat, _ h: CGFloat, _ pigment: UInt32) {
            rect(x + dx - 1, y + dy, w + 2, h, Self.paper)
            rect(x + dx, y + dy - 1, w, h + 2, Self.paper)
            r(x + dx, y + dy, w, h, pigment)
        }
        outline(11, 34, 4, 3, 0x16161c); outline(17, 34, 4, 3, 0x16161c)
        outline(10, 25, 12, 10, 0xc65a86); outline(7, 27, 3, 6, 0x16161c)
        outline(22, 27, 3, 6, 0x16161c); r(x + 10, y + 25, 12, 10, 0xc65a86)
        // The brand head's stepped silhouette, with a light one-pixel keyline.
        let head: [(CGFloat, CGFloat, CGFloat)] = [(4, 5, 2), (26, 5, 2), (4, 7, 4), (24, 7, 4),
            (4, 9, 7), (21, 9, 7), (4, 10, 24), (5, 19, 22), (7, 22, 18), (10, 24, 12)]
        let heights: [CGFloat] = [2, 2, 2, 2, 1, 1, 9, 3, 2, 2]
        for (index, (dx, dy, width)) in head.enumerated() {
            rect(x + dx - 1, y + dy, width + 2, heights[index], Self.paper)
            rect(x + dx, y + dy - 1, width, heights[index] + 2, Self.paper)
        }
        for (index, (dx, dy, width)) in head.enumerated() { r(x + dx, y + dy, width, heights[index], 0x16161c) }
        let glance: CGFloat = speaking ? 2 : 0
        for eye: CGFloat in [11, 20] {
            if clock.truncatingRemainder(dividingBy: 3.3) < 0.12 {
                r(x + eye - 1, y + 17, 4, 1, 0xffffff)
            } else if speaking, delivery?.job != 4 {
                r(x + eye - 1, y + 15, 1, 2, 0xffffff); r(x + eye + 2, y + 15, 1, 2, 0xffffff)
                r(x + eye, y + 14, 2, 1, 0xffffff)
            } else {
                r(x + eye + glance, y + 15, 2, 3, 0xffffff)
            }
        }
        r(x + 15, y + 20, 2, 1, 0xc97b9c)
        r(x + 8, y + 5, 2, 5, 0x0d9488); r(x + 22, y + 5, 2, 5, 0x0d9488)
        r(x + 9, y + 4, 14, 2, 0x0d9488); r(x + 2, y + 13, 4, 7, 0x14b8a6)
        r(x + 26, y + 13, 4, 7, 0x14b8a6); r(x + 4, y + 20, 1, 3, 0x0d9488)
        r(x + 5, y + 22, 5, 1, 0x0d9488)
        r(184, 114 - hop, 9, 11, 0xc08f4a); r(185, 116 - hop, 7, 8, 0xffffff)
        r(186, 118 - hop, 5, 1, 0x8c88ad); r(186, 120 - hop, 4, 1, 0x8c88ad)
    }

    private static let parcelArt = [
        ["WWWWWWWWWW", "WGWWWWWWGW", "WWGWWWWGWW", "WWWGWWGWWW", "WWWWGGWWWW", "WWWWWWWWWW", "WWWWWWWWWW"],
        ["...KKK....", "KKKKKKKKKK", "KKKBBBBKKK", "KKBBWBBBKK", "KKBBBBBBKK", "KKKBBBBKKK", "KKKKKKKKKK"],
        ["KKKKKKKKKK", "KPPPKKKKKK", "KKKRRRRRKK", "KKKGGGGKKK", "KKKGGGGGGK", "KPPPPKKKKK", "KKKKKKKKKK"],
        [".KKKKKK...", ".KWWWWK...", ".KWBBWK...", ".KWWWWK...", ".KWBBWK...", ".KWPPWK...", ".KKKKKK..."],
        ["KKKKKKKKKK", "KGKPPPPPPK", "KKKKKKKKKK", "KRKPPPPPPK", "KKKKKKKKKK", "KGKPPPPPPK", "KKKKKKKKKK"]
    ]

    private func parcel(_ x: CGFloat, _ y: CGFloat, _ job: Int) {
        r(x - 7, y - 10, 14, 11, 0xfffaf3)
        rect(x - 7, y - 10, 14, 2, OfficeScene.jobs[job].shirt)
        let colors: [Character: Color] = ["W": .white, "G": officeColor(job == 0 ? 0xb0a8bd : 0x5fd39a),
            "K": Self.ink, "B": officeColor(0x6bb8d4), "P": officeColor(0x8c88ad), "R": officeColor(0xff8d80)]
        sprite(Self.parcelArt[job], at: CGPoint(x: x - 5, y: y - 7), colors: colors, mirror: false, width: 10)
    }

    mutating func drawNight() {
        context.blendMode = .multiply
        context.drawLayer { light in
            let size = CGSize(width: bounds.width * scale.width, height: bounds.height * scale.height)
            var pixels = OfficePixels(context: light, size: size)
            pixels.r(0, 0, bounds.width, bounds.height, 0x6a62a4)
            pixels.context.blendMode = .lighten
            let lamps: [(CGFloat, CGFloat, CGFloat)] = [(48, 54, 48), (134, 54, 42), (238, 54, 62),
                (56, 226, 52), (264, 226, 52), (160, 130, 60), (160, 250, 52)]
            let bands: [(CGFloat, UInt32)] = [(1, 0x8076a8), (0.78, 0xa08cab), (0.56, 0xc6abae), (0.32, 0xead2c2)]
            for (x, y, radius) in lamps {
                for (fraction, color) in bands {
                    let ring = radius * fraction
                    for dy in stride(from: -ring, through: ring, by: 4) {
                        let half = sqrt(max(0, ring * ring - dy * dy))
                        pixels.r(x - half, y + dy, half * 2, 4, color)
                    }
                }
            }
        }
        context.blendMode = .normal
    }

    func spotlight(_ room: CGRect) {
        let outer = CGRect(x: 0, y: 0, width: bounds.width * scale.width, height: bounds.height * scale.height)
        let hole = CGRect(x: room.minX * scale.width, y: room.minY * scale.height,
                          width: room.width * scale.width, height: room.height * scale.height)
        var path = Path(outer)
        path.addRoundedRect(in: hole, cornerSize: CGSize(width: 2 * scale.width, height: 2 * scale.height))
        context.fill(path, with: .color(officeColor(0x140a1e).opacity(0.60)), style: FillStyle(eoFill: true))
    }
}
