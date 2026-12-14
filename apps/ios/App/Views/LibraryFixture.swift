#if DEBUG
import NekkoKit
import SwiftUI
import UIKit

/// The Library page over synthetic entries (`-uiTestLibrary`): a few files written to a temporary folder, with
/// generated thumbnails. No Nekko Cloud, keys or network. `-uiTestLibraryNeeds` shows the signed-out page and
/// `-uiTestLibraryPlan` an account whose plan does not sync, on a storefront outside the United States.
///
/// A share link (#4729): `-uiTestSharedLink` opens one over the list, against a stand-in Nekko Cloud that answers
/// the share-format vector (`scripts/fixtures/share-v1-vector.json`), each step held long enough to photograph.
/// `-uiTestSharedLinkSignIn` answers `sign-in` (a share for certain people, signed out), and
/// `-uiTestSharedLinkDamaged` a blob with one byte changed.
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
    @State private var shared: SharedWithYou?

    /// The share-format vector every app pins: `checkout-design.html`, sealed with a fixed key never used for a real share.
    static let vectorKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    static let vectorBlob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    static let shareId = "FixtureShare0000000001"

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
            LibraryScreen(page: page, entries: entries, shared: shared, storefront: "GBR",
                          thumbnail: { try? Data(contentsOf: folder.appendingPathComponent("\($0.id).thumb")) },
                          fileURL: { $0.thumbOnly ? nil : folder.appendingPathComponent($0.fileName) })
        }
        .task { await openSharedLink() }
    }

    /// Opens the fixture's share link, as `nekko-agent://library/shared?id=&k=` would, once the list is up.
    private func openSharedLink() async {
        let args = ProcessInfo.processInfo.arguments
        guard args.contains(where: { $0.hasPrefix("-uiTestSharedLink") }), shared == nil,
              let link = SharedLink(id: Self.shareId, key: Self.vectorKey) else { return }
        let files = LibraryFileStore(folder: "SharedWithYou-fixture")
        files.removeAll()
        // Each step stays up long enough for the UI test to see and photograph it; the last one (the file's name
        // on the card) longest, since a query on the simulator can take seconds.
        let steps = StepCount()
        let made = SharedWithYou(files: files, index: nil, pace: {
            try? await Task.sleep(nanoseconds: steps.next() >= 3 ? 10_000_000_000 : 2_000_000_000)
        })
        shared = made
        try? await Task.sleep(nanoseconds: 500_000_000)
        await made.open(link) { _ in
            if args.contains("-uiTestSharedLinkSignIn") { throw CloudError(status: 401, code: "sign-in", message: "") }
            var blob = Self.vectorBlob
            if args.contains("-uiTestSharedLinkDamaged") {
                // One byte of the sealed file changed (the 61st character, inside the ciphertext): the key no longer opens it.
                var chars = Array(blob)
                chars[60] = chars[60] == "A" ? "B" : "A"
                blob = String(chars)
            }
            return SharedFetch(blob: blob, revision: 1)
        }
    }

    /// Counts the card's steps from the pace callback, which may run off the main actor.
    private final class StepCount: @unchecked Sendable {
        private let lock = NSLock()
        private var n = 0
        func next() -> Int {
            lock.lock()
            defer { lock.unlock() }
            n += 1
            return n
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
