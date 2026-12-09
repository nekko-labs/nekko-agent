import NekkoKit
import SwiftUI

/// Account > Download my data: calls GET /v1/account/export and offers the
/// JSON file via ShareLink (the system share sheet). The temp file lives until
/// the user navigates away; it is cleaned up in .onDisappear.
struct AccountDataExportView: View {
    @Environment(CloudSync.self) private var cloud
    @Environment(\.palette) private var palette
    @State private var busy = false
    @State private var error: String?
    @State private var shareURL: URL?

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Your Nekko account data includes your profile, email consent history, signed-in devices, synced data record counts, and any cloud machine history.")
                        .font(.body)
                        .foregroundStyle(palette.ink)
                    Text("Your chat contents are end-to-end encrypted on your devices. The export does not include chat text or attachments.")
                        .font(.footnote)
                        .foregroundStyle(palette.inkSoft)
                }
                .listRowBackground(Color.clear)
            }

            if let shareURL {
                Section {
                    ShareLink(item: shareURL, subject: Text("Nekko account data export"), message: Text("Your Nekko account data export.")) {
                        Label("Share my data", systemImage: "square.and.arrow.up")
                            .labelStyle(.quietRow)
                    }
                    .accessibilityIdentifier("account.downloadData.share")
                }
            }

            Section {
                Button {
                    Task { await download() }
                } label: {
                    HStack {
                        Label("Download my data", systemImage: "arrow.down.circle")
                        Spacer()
                        if busy { ProgressView() }
                    }
                }
                .disabled(busy)
                .accessibilityIdentifier("account.downloadData.download")
            } footer: {
                Text("You can request your data at most 3 times per hour.")
                    .foregroundStyle(palette.inkSoft)
            }

            if let error {
                Section {
                    Text(error).font(.footnote).foregroundStyle(palette.danger)
                }
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .listSectionSeparator(.hidden)
        .listSectionSpacing(20)
        .appBackground()
        .navigationTitle("Download my data")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { cleanUp() }
    }

    private func download() async {
        busy = true
        error = nil
        defer { busy = false }
        // Remove a previous download before creating a new one.
        cleanUp()
        do {
            let data = try await cloud.exportData()
            let tmpDir = FileManager.default.temporaryDirectory
            let stamp = Date().formatted(.iso8601).replacingOccurrences(of: ":", with: "-")
            let url = tmpDir.appendingPathComponent("nekko-account-export-\(stamp).json")
            try data.write(to: url)
            shareURL = url
        } catch {
            self.error = (error as? CloudError)?.message ?? error.localizedDescription
        }
    }

    private func cleanUp() {
        guard let url = shareURL else { return }
        shareURL = nil
        try? FileManager.default.removeItem(at: url)
    }
}
