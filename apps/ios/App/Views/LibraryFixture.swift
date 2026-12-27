#if DEBUG
import NekkoKit
import SwiftUI
import UIKit

/// The Library page over synthetic entries (`-uiTestLibrary`): a few files written to a temporary folder, with
/// generated thumbnails. No Nekko Cloud, keys or network. `-uiTestLibraryNeeds` shows the signed-out page and
/// `-uiTestLibraryPlan` an account whose plan does not sync, on a storefront outside the United States.
///
/// Library v2: the welcome and tour are marked seen unless `-uiTestLibraryWelcome` asks for the first visit, and
/// `-uiTestLibraryMany` adds enough files of each kind for Show more (each kind's cards share the samples' pictures).
/// `-uiTestLibraryNoThumbs` lists files whose computer sent no thumbnail, as most real ones arrive: each card draws
/// its picture from the file.
///
/// A share link (#4729): `-uiTestSharedLink` opens one over the list, against a stand-in Nekko Cloud that answers
/// the share-format vector (`scripts/fixtures/share-v1-vector.json`), each step held long enough to photograph.
/// `-uiTestSharedLinkSignIn` asks who they are (a share for certain people, signed out),
/// `-uiTestSharedLinkDenied` refuses the account signed in, and `-uiTestSharedLinkDamaged` answers a blob with one
/// byte changed. Sharing and joining answer from `LibraryShareFixture`.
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
               body: LibraryShareFixture.notes, thumbOnly: false, color: .systemIndigo),
        Sample(id: "fx-data", name: "numbers.csv", title: "Quarter numbers", kind: "data", chat: "",
               body: "month,total\njan,10\nfeb,12\n", thumbOnly: false, color: .systemGreen),
        Sample(id: "fx-flow", name: "flow.mmd", title: "Sign-in flow", kind: "diagram", chat: "Auth",
               body: "graph TD\n  A[Open app] --> B[Sign in]\n", thumbOnly: false, color: .systemOrange),
        Sample(id: "fx-deck", name: "pitch.pptx", title: "Pitch deck", kind: "office", chat: "Investors",
               body: "", thumbOnly: true, color: .systemPink),
    ]

    /// Files with no thumbnail, one of each way a card's picture is made (`LibraryPictureSource`).
    private static let bare: [Sample] = [
        Sample(id: "fx-bare-design", name: "checkout-design.html", title: "Checkout design", kind: "design", chat: "", body: """
            <!doctype html><style>body{margin:0;font:28px system-ui;background:#f4f1fb;color:#221d33}main{display:flex;gap:40px;padding:60px}
            section{flex:1;background:#fff;border-radius:28px;padding:40px;opacity:0;animation:in .4s forwards}@keyframes in{to{opacity:1}}
            h1{font-size:64px;margin:0 0 24px}b{display:block;height:36px;border-radius:12px;background:#7c5cff;margin:22px 0}</style>
            <main></main><script>for(const t of ["Bag","Address","Pay"])document.querySelector("main").innerHTML+=`<section><h1>${t}</h1><b></b><b style="width:60%"></b><b style="width:80%"></b></section>`</script>
            """, thumbOnly: false, color: .clear),
        Sample(id: "fx-bare-icons", name: "icons-design.html", title: "Icon options", kind: "design", chat: "", body: """
            <!doctype html><style>body{margin:0;background:#12131c;display:grid;grid-template-columns:repeat(4,1fr);gap:48px;padding:64px}i{aspect-ratio:1;border-radius:28%;background:#14b8a6}i:nth-child(3n){background:#fbbf24;border-radius:50%}</style>
            <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            """, thumbOnly: false, color: .clear),
        Sample(id: "fx-bare-notes", name: "launch-notes.md", title: "Launch notes", kind: "doc", chat: "", body: """
            # Launch notes

            Ship on **Tuesday**, after the last check.

            ## What is left
            - Write the [release post](https://example.com)
            - Ask Ada about the price
            """, thumbOnly: false, color: .clear),
        Sample(id: "fx-bare-map", name: "map.svg", title: "Site map", kind: "diagram", chat: "", body: """
            <svg xmlns="http://www.w3.org/2000/svg" width="640" height="440"><g fill="none" stroke="#5a2352" stroke-width="10"><rect x="220" y="30" width="200" height="110" rx="20"/><rect x="40" y="290" width="200" height="110" rx="20"/><rect x="400" y="290" width="200" height="110" rx="20"/><path d="M320 140v70M140 290v-80h360v80"/></g></svg>
            """, thumbOnly: false, color: .clear),
        Sample(id: "fx-bare-flow", name: "flow.mmd", title: "Sign-in flow", kind: "diagram", chat: "", body: "graph TD\n  A[Open app] --> B[Sign in]\n  B --> C[Library]\n", thumbOnly: false, color: .clear),
        Sample(id: "fx-bare-data", name: "numbers.csv", title: "Quarter numbers", kind: "data", chat: "", body: "month,total,new\njan,10,4\nfeb,12,6\nmar,19,9\napr,23,8\nmay,31,14\n", thumbOnly: false, color: .clear),
    ]

    private let entries: [LibraryEntry]
    private let folder: URL
    private let page: LibraryGate.Page
    @State private var path: [Route] = []
    @State private var shared: SharedWithYou?
    @State private var cloud: CloudSync
    @State private var edits: SharedEdits?

    /// The share-format vector every app pins: `checkout-design.html`, sealed with a fixed key never used for a real share.
    nonisolated static let vectorKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    nonisolated static let vectorBlob = "AcjJysvMzc7P0NHS0xF4Yff97pUCTh581ntlgHuV88HMYRjBQ4OHU5W3_YnF7vgInLBrT9JG0CzT3XsjneOQf9fneY5gfjgu4cw-eQCuzpoHTShBquOUJ1TI94DpDnODCkSiRq-6gyxGATSnJoA"
    static let shareId = "FixtureShare0000000001"

    /// Emptied once per launch. SwiftUI makes this view more than once, and cards read these files meanwhile.
    private static let emptied: URL = {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("library-fixture", isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }()

    init() {
        let args = ProcessInfo.processInfo.arguments
        _cloud = State(initialValue: LibraryShareFixture.cloud(args))
        let folder = Self.emptied
        self.folder = folder
        var made: [LibraryEntry] = []
        let bare = args.contains("-uiTestLibraryNoThumbs")
        for (i, s) in (bare ? Self.bare : Self.samples).enumerated() {
            if !s.thumbOnly { try? Data(s.body.utf8).write(to: folder.appendingPathComponent(s.name), options: .atomic) }
            if !bare { try? Self.thumbnail(s.color, kind: s.kind).write(to: folder.appendingPathComponent("\(s.id).thumb")) }
            made.append(LibraryEntry(id: s.id, deviceId: "dev-studio", device: "Studio Mac", path: "/Users/ada/\(s.name)", title: s.title,
                                     kind: s.kind, chat: s.chat, modifiedAt: 1_795_000_000_000 - Double(i) * 86_400_000,
                                     size: Int64(s.body.utf8.count), thumbOnly: s.thumbOnly, hasThumb: !bare, fileName: s.name))
        }
        // Many versions of two local designs, with no desktop thumbnails. Only the visible cards need pictures.
        if bare, args.contains("-uiTestLibraryMany") {
            for i in 2..<5691 {
                let sample = Self.bare[i % 2]
                made.append(LibraryEntry(id: "fx-version-\(i)", deviceId: "dev-studio", device: "Studio Mac",
                                         path: "/Users/ada/v\(i)/\(sample.name)", title: "\(sample.title) v\(i)", kind: "design", chat: "",
                                         modifiedAt: 1_794_000_000_000 - Double(i) * 60_000, size: Int64(sample.body.utf8.count),
                                         thumbOnly: false, hasThumb: false, fileName: sample.name))
            }
        } else if args.contains("-uiTestLibraryMany") {
            let titles: [(String, String, Int)] = [("design", "Pricing page", 40), ("doc", "Interview notes", 26), ("web", "Launch page", 8),
                                                   ("diagram", "Data model", 5), ("data", "Signups by week", 4), ("image", "Harbour", 15)]
            for (kind, title, count) in titles {
                for i in 0..<count {
                    made.append(LibraryEntry(id: "fx-\(kind)-\(i)", deviceId: "dev-studio", device: i % 5 == 2 ? "Tower PC" : "Studio Mac",
                                             path: "/Users/ada/\(kind)-\(i)", title: "\(title) \(i + 2)", kind: kind, chat: "",
                                             modifiedAt: 1_794_000_000_000 - Double(i) * 3_600_000, size: 10, thumbOnly: true,
                                             hasThumb: true, fileName: "\(kind)-\(i).bin"))
                }
            }
            for kind in ["design", "doc", "web", "diagram", "data", "image"] {
                try? Self.thumbnail(Self.color(kind), kind: kind).write(to: folder.appendingPathComponent("kind-\(kind).thumb"))
            }
        }
        entries = made
        // The first visit only when a test asks for it; every other test opens straight onto the list.
        UserDefaults.standard.set(!args.contains("-uiTestLibraryWelcome"), forKey: "library.toured")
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
                          thumbnailURL: { e in
                              guard e.hasThumb else { return nil }
                              let own = folder.appendingPathComponent("\(e.id).thumb")
                              return FileManager.default.fileExists(atPath: own.path) ? own : folder.appendingPathComponent("kind-\(e.kind).thumb")
                          },
                          fileURL: { $0.thumbOnly ? nil : folder.appendingPathComponent($0.fileName) })
        }
        .environment(cloud)
        .environment(edits)
        .task {
            if ProcessInfo.processInfo.arguments.contains(where: { $0.hasPrefix("-uiTestCanEdit") || $0.hasPrefix("-uiTestLive") }), edits == nil {
                let made = await LibraryShareFixture.edits(cloud)
                edits = made
                shared = made.copies
            }
            await openSharedLink()
        }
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
        // Joining asks first, so its card's steps run at the app's own pace.
        let asks = args.contains("-uiTestSharedLinkSignIn") || args.contains("-uiTestSharedLinkDenied")
        let steps = StepCount()
        let made = SharedWithYou(files: files, index: nil, pace: {
            if asks { try? await Task.sleep(nanoseconds: SharedWithYou.stageNanos); return }
            try? await Task.sleep(nanoseconds: steps.next() >= 3 ? 10_000_000_000 : 2_000_000_000)
        })
        shared = made
        try? await Task.sleep(nanoseconds: 500_000_000)
        let cloud = self.cloud
        await made.open(link) { id in
            if asks { return try await cloud.fetchShare(id) }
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

    private static func color(_ kind: String) -> UIColor {
        samples.first { $0.kind == kind }?.color ?? .systemPurple
    }

    /// A 640 x 480 stand-in for a computer's thumbnail: the colour, a page and a few lines, so a card's picture
    /// is decoded down to the card's size as a real one is.
    private static func thumbnail(_ color: UIColor, kind: String) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: 640, height: 480), format: format).pngData { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 640, height: 480))
            UIColor.white.withAlphaComponent(0.92).setFill()
            UIBezierPath(roundedRect: CGRect(x: 96, y: 72, width: 448, height: 336), cornerRadius: 24).fill()
            color.withAlphaComponent(0.7).setFill()
            for (i, w) in [300.0, 380, 220, 340].enumerated() {
                UIBezierPath(roundedRect: CGRect(x: 136, y: 120 + Double(i) * 56, width: w, height: 22), cornerRadius: 11).fill()
            }
        }
    }
}
#endif
