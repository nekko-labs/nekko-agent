#if DEBUG
import NekkoProtocol
import SwiftUI

/// UI-test fixture (`-uiTestFolderPicker`, Debug builds only): the real `FolderPicker` an agent's
/// "Choose the folder…" opens (#2415), over a synthetic computer whose chat already has
/// `billing-app` and `docs`, so they and a managed checkout are not offered. Adding does nothing.
struct FolderPickerFixture: View {
    @Environment(\.palette) private var palette
    private static let saved = [
        WorkspaceFolder(id: "w1", name: "billing-app", path: "/Users/alex/code/billing-app"),
        WorkspaceFolder(id: "w2", name: "docs", path: "/Users/alex/code/docs"),
        WorkspaceFolder(id: "w3", name: "design-system", path: "/Users/alex/code/design-system"),
        WorkspaceFolder(id: "w4", name: "api-gateway", path: "/Users/alex/work/api-gateway"),
        WorkspaceFolder(id: "w5", name: "calm-teal", path: "/Users/alex/code/billing-app/.git/nekko-worktrees/calm-teal"),
        WorkspaceFolder(id: "w6", name: "infra", path: "/Users/alex/work/infra"),
    ]

    var body: some View {
        palette.paper.ignoresSafeArea()
            .sheet(isPresented: .constant(true)) {
                FolderPicker(
                    load: { ChatEnvironment.pickable(Self.saved, primary: "w1", supporting: ["w2"]) },
                    addSaved: { _ in "" },
                    addTyped: { _ in "" },
                    done: { _ in }
                )
                .interactiveDismissDisabled()
            }
    }
}
#endif
