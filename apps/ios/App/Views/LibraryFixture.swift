#if DEBUG
import NekkoKit
import SwiftUI
import UIKit

/// The Library page over synthetic entries (`-uiTestLibrary`): a few files written to a temporary folder, with
/// generated thumbnails. No Nekko Cloud, keys or network. `-uiTestLibraryNeeds` shows the signed-out page and
/// `-uiTestLibraryPlan` an account whose plan does not sync, on a storefront outside the United States.
struct LibraryFixture: View {
    private struct Sample {
        let id: String
        let name: String
        let title: String
        let kind: String
        let chat: String
        let body: String
        let thumbOnly: Bool
        let color: UIColor
    }

    private static let samples: [Sample] = [
        Sample(id: "fx-design", name: "checkout.html", title: "Checkout design", kind: "design", chat: "Shop redesign",
               body: "<html><body><h1>Checkout</h1><p>A page an agent made.</p></body></html>", thumbOnly: false, color: .systemTeal),
        Sample(id: "fx-notes", name: "launch-notes.md", title: "Launch notes", kind: "doc", chat: "Release",
               body: "# Launch notes\n\nShip on Tuesday.\n\n- Write the post\n- Tell the team\n", thumbOnly: false, color: .systemIndigo),
        Sample(id: "fx-data", name: "numbers.csv", title: "Quarter numbers", kind: "data", chat: "",
               body: "month,total\njan,10\nfeb,12\n", thumbOnly: false, color: .systemGreen),
        Sample(id: "fx-flow", name: "flow.mmd", title: "Sign-in flow", kind: "diagram", chat: "Auth",
               body: "graph TD\n  A[Open app] --> B[Sign in]\n", thumbOnly: false, color: .systemOrange),
        Sample(id: "fx-deck", name: "pitch.pptx", title: "Pitch deck", kind: "office", chat: "Investors",
               body: "", thumbOnly: true, color: .systemPink),
    ]

    private let entries: [LibraryEntry]
    private let folder: URL
    private let page: LibraryGate.Page
    @State private var path: [Route] = []

    init() {
        let args = ProcessInfo.processInfo.arguments
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("library-fixture", isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        self.folder = folder
        var made: [LibraryEntry] = []
        for (i, s) in Self.samples.enumerated() {
            if !s.thumbOnly { try? Data(s.body.utf8).write(to: folder.appendingPathComponent(s.name)) }
            try? Self.thumbnail(s.color).write(to: folder.appendingPathComponent("\(s.id).thumb"))
            made.append(LibraryEntry(id: s.id, deviceId: "dev-studio", device: "Studio Mac", path: "/Users/ada/\(s.name)", title: s.title,
                                     kind: s.kind, chat: s.chat, modifiedAt: 1_795_000_000_000 - Double(i) * 86_400_000,
                                     size: Int64(s.body.utf8.count), thumbOnly: s.thumbOnly, hasThumb: true, fileName: s.name))
        }
        entries = made
        if args.contains("-uiTestLibraryNeeds") {
            page = LibraryGate.page(signedIn: false, phase: .signedOut, canSync: false, featureOn: false, storefront: "GBR",
                                    trialDays: nil, entries: 0)
        } else if args.contains("-uiTestLibraryPlan") {
            page = LibraryGate.page(signedIn: true, phase: .needsPlan, canSync: false, featureOn: false, storefront: "GBR",
                                    trialDays: 14, entries: 0)
        } else {
            page = LibraryGate.page(signedIn: true, phase: .idle, canSync: true, featureOn: true, storefront: "GBR",
                                    trialDays: nil, entries: made.count)
        }
    }

    var body: some View {
        NavigationStack {
            LibraryScreen(page: page, entries: entries, storefront: "GBR",
                          thumbnail: { try? Data(contentsOf: folder.appendingPathComponent("\($0.id).thumb")) },
                          fileURL: { $0.thumbOnly ? nil : folder.appendingPathComponent($0.fileName) })
        }
    }

    private static func thumbnail(_ color: UIColor) -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 112, height: 112)).pngData { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 112, height: 112))
        }
    }
}
#endif
