import SwiftUI
import UIKit

struct AutomationOfficeWelcome: View {
    let pausedNote: String?
    let onDismiss: () -> Void

    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selected: Int?
    @State private var request: SetupRequest?

    private var example: AutomationOfficeExample? { selected.map { AutomationOfficeExample.all[$0] } }

    var body: some View {
        GeometryReader { viewport in
            ScrollView {
                VStack(spacing: 8) {
                    if let pausedNote {
                        Label(pausedNote, systemImage: "pause.circle")
                            .font(.footnote).foregroundStyle(palette.warning)
                    }
                    art(in: viewport.size)
                    dots
                    Text(example?.title ?? "Welcome to Automations")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(palette.ink)
                        .accessibilityAddTraits(.isHeader)
                    if let example {
                        AutomationOfficeFlow(example: example).id(selected)
                    } else {
                        Text("You say what you want. Nekko and the crew do it, and bring you what matters.")
                            .font(.subheadline).foregroundStyle(palette.inkSoft)
                    }
                    actions
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: 420)
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .sheet(item: $request) { AutomationOfficeRequest(initial: $0.text) }
    }

    private func art(in viewport: CGSize) -> some View {
        // Give the flow room on short phones without shrinking its type or touch targets.
        let height = selected == nil ? min(330, max(100, viewport.height * 0.49))
            : min(230, max(72, viewport.height - (pausedNote == nil ? 412 : 452)))
        let width = min(max(1, viewport.width - 40), height * 320 / 300)
        return AutomationOffice(selected: selected, onSelect: select)
            .frame(width: width, height: width * 300 / 320)
            .clipShape(.rect(cornerRadius: 12))
            .contentShape(Rectangle())
            .simultaneousGesture(DragGesture(minimumDistance: 18).onEnded { gesture in
                let distance = gesture.translation
                guard abs(distance.width) >= 40, abs(distance.width) > abs(distance.height) else { return }
                let page = (selected ?? AutomationOfficeExample.all.count) + (distance.width < 0 ? 1 : -1)
                let count = AutomationOfficeExample.all.count + 1
                let wrapped = (page + count) % count
                select(wrapped == count - 1 ? nil : wrapped)
            })
    }

    private var dots: some View {
        HStack(spacing: 0) {
            ForEach(0..<AutomationOfficeExample.all.count, id: \.self) { index in
                dot(index)
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func dot(_ index: Int) -> some View {
        let active = selected == index
        let size: CGFloat = active ? 10 : 6
        let name = AutomationOfficeExample.all[index].title
        let tint = AutomationOffice.roomTint(index)
        let background = active ? palette.accent.opacity(0.14) : Color.clear
        return Button { select(index) } label: {
            Circle().fill(tint)
                .frame(width: size, height: size)
                .frame(width: 20, height: 20)
                .background(background, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(name))
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("automations.example.\(index)")
    }

    private var actions: some View {
        VStack(spacing: 0) {
            Button {
                request = SetupRequest(text: example.map { String(localized: $0.request) } ?? "")
            } label: {
                Text(example == nil ? "Make my first one" : "Start with this one")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 20).frame(minHeight: 44)
                    .foregroundStyle(palette.onAccent)
                    .background(palette.accent, in: Capsule())
            }
            .buttonStyle(.plain)
            HStack(spacing: 8) {
                if selected != nil {
                    secondary("Start with my own") { request = SetupRequest(text: "") }
                }
                secondary("Not now", action: onDismiss)
            }
        }
    }

    private func secondary(_ title: LocalizedStringResource, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline).foregroundStyle(palette.inkSoft)
                .padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func select(_ index: Int?) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { selected = index }
    }

    private struct SetupRequest: Identifiable {
        let text: String
        var id: Int { 0 }
    }
}

private struct AutomationOfficeFlow: View {
    let example: AutomationOfficeExample
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var cursor = -1

    private var still: Bool { reduceMotion || scenePhase != .active }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<example.rows.count, id: \.self) { index in
                row(index)
            }
        }
        .frame(maxWidth: 300)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automations.flow")
        .task(id: still) {
            if still { cursor = example.run.count; return }
            cursor = -1
            do {
                try await Task.sleep(for: .milliseconds(650))
                for step in example.run.indices {
                    withAnimation(.easeOut(duration: 0.2)) { cursor = step }
                    try await Task.sleep(for: .milliseconds(example.run[step] == example.approval ? 1700 : 850))
                }
                withAnimation(.easeOut(duration: 0.2)) { cursor = example.run.count }
            } catch { /* A different example or scene is now on screen. */ }
        }
    }

    @ViewBuilder private func row(_ index: Int) -> some View {
        let labels = example.rows[index]
        let active = !still && example.run.indices.contains(cursor) && example.run[cursor] == index
        let finished = still || example.run.prefix(max(0, cursor)).contains(index)
        let tone = active ? (index == example.approval ? palette.warning : palette.accent)
            : finished ? palette.info : palette.line
        let fill = active ? palette.accent.opacity(0.14) : palette.surface2
        HStack(spacing: 4) {
            ForEach(0..<labels.count, id: \.self) { label in
                Text(labels[label]).font(.caption.weight(.medium)).foregroundStyle(palette.ink)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .frame(maxWidth: labels.count > 1 ? CGFloat.infinity : nil)
                    .background(fill, in: .rect(cornerRadius: 8))
            }
        }
        if index == example.retry {
            Text("If not healthy, retry up to 3 times").font(.caption2).foregroundStyle(palette.inkSoft)
                .padding(.vertical, 2)
        } else if index + 1 < example.rows.count {
            connector(from: labels.count, to: example.rows[index + 1].count, color: tone)
        }
    }

    private func connector(from: Int, to: Int, color: Color) -> some View {
        Canvas { context, size in
            let count = max(from, to)
            for branch in 0..<count {
                let x = size.width * (CGFloat(branch) + 0.5) / CGFloat(count)
                let center = size.width / 2
                let path = Path { path in
                    path.move(to: CGPoint(x: from == 1 ? center : x, y: 0))
                    path.addLine(to: CGPoint(x: to == 1 ? center : x, y: size.height))
                }
                context.stroke(path, with: .color(color), lineWidth: 1)
            }
        }
        .frame(height: max(from, to) > 1 ? 8 : 4)
        .accessibilityHidden(true)
    }

}

private struct AutomationOfficeRequest: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.palette) private var palette
    @State private var draft: String
    @State private var copied = false

    init(initial: String) { _draft = State(initialValue: initial) }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                Text("Automation setup request")
                    .font(.title3.weight(.semibold)).foregroundStyle(palette.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("Copy this request to use on your computer. Nothing is saved or turned on here.")
                    .font(.subheadline).foregroundStyle(palette.inkSoft)
                Text("Setup request").font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                TextEditor(text: $draft)
                    .scrollContentBackground(.hidden)
                    .foregroundStyle(palette.ink)
                    .padding(8)
                    .background(palette.surface2, in: .rect(cornerRadius: 8))
                    .accessibilityLabel("Setup request")
                    .accessibilityIdentifier("automations.request")
                    .onChange(of: draft) { copied = false }
            }
            .padding(20)
            .appBackground()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }.accessibilityIdentifier("automations.close")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(copied ? "Copied" : "Copy request") {
                        UIPasteboard.general.string = draft
                        copied = true
                    }
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("automations.copy")
                }
            }
        }
    }
}

// Same fictional examples and setup requests as Android. No step invokes a tool.
struct AutomationOfficeExample {
    let title: LocalizedStringResource
    let finding: LocalizedStringResource
    let request: LocalizedStringResource
    let rows: [[LocalizedStringResource]]
    var approval: Int? = nil
    var retry: Int? = nil
    var sequence: [Int]? = nil
    var run: [Int] { sequence ?? Array(rows.indices) }

    static let all = [
        Self(title: "Check my email", finding: "3 emails need a reply",
             request: "Every weekday at 8:00, read my new email since the last run and tell me which messages need a reply. Do not reply on my behalf.",
             rows: [["Weekdays, 8:00"], ["Read new email"], ["Pick what needs me"], ["Tell me here"]]),
        Self(title: "Watch a price", finding: "The camera is ¥29,400 now",
             request: "Every six hours, check the camera price on a product page I choose. Tell me the price and send me a link when it drops below ¥30,000. Otherwise stay quiet.",
             rows: [["Every 6 hours"], ["Look at the page"], ["Under ¥30,000?"], ["Tell my phone"]]),
        Self(title: "Review every pull request", finding: "#482 looks good. One question.",
             request: "When a pull request opens in a repository I choose, check it for bugs, safety, and design in parallel. Write one review. Ask for my OK before posting it on a big change.",
             rows: [["A pull request opens"], ["Read the change"], ["Bugs", "Safety", "Design"], ["Write one review"], ["Wait for my OK"], ["Post the review"]], approval: 4),
        Self(title: "Try the app like a new user", finding: "New users get stuck on step 3",
             request: "Every Friday at 16:00, try signing up, buying, and cancelling in a test environment on a phone and a laptop. List what confused new users. Add new findings to Linear and tell the design team the top three.",
             rows: [["Fridays, 16:00"], ["On a phone", "On a laptop"], ["List what confused it"], ["New since last week?"], ["Add to Linear"], ["Tell #design"]]),
        Self(title: "Keep the site up", finding: "Undo the last release?",
             request: "When monitoring sends an alert, read the recent logs and releases. Retry only approved safe fixes, at most three times. Ask for my OK before rolling back a release. Tell the on-call team what happened.",
             rows: [["An alert comes in"], ["Read logs and releases"], ["Restart what’s stuck"], ["Healthy again?"], ["Wait for my OK"], ["Go back a release"], ["Tell #on-call"]], approval: 4, retry: 3, sequence: [0, 1, 2, 3, 2, 3, 4, 5, 6])
    ]
}
