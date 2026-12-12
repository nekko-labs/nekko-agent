import SwiftUI

/// Settings → Accessibility: Reduce motion. Match iPhone follows the iPhone's own
/// Reduce Motion; Always keeps Nekko still even when that is off. There is no
/// choice that undoes an iPhone asking for less motion.
struct AccessibilitySettingsView: View {
    @Environment(Prefs.self) private var prefs
    @Environment(\.palette) private var palette
    @Environment(\.accessibilityReduceMotion) private var iPhoneReduceMotion

    var body: some View {
        @Bindable var prefs = prefs
        Form {
            Section {
                Picker("Reduce motion", selection: $prefs.reduceMotion) {
                    ForEach(ReduceMotionChoice.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.inline)
                .labelsHidden()
                .accessibilityIdentifier("accessibility.reduceMotion")
            } header: { SectionHeader("Reduce motion") } footer: {
                Text(footer).foregroundStyle(palette.inkSoft)
            }
        }
        .navigationTitle("Accessibility")
        .appBackground()
    }

    private var footer: String {
        switch prefs.reduceMotion {
        case .system:
            iPhoneReduceMotion
                ? String(localized: "Your iPhone asks for less motion, so Nekko keeps still: no animated reply text, fades or moving decorations.")
                : String(localized: "Follows your iPhone. Always stops animated reply text, fades and moving decorations in Nekko only.")
        case .always:
            String(localized: "Nekko keeps still: no animated reply text, fades or moving decorations. Text and changes still appear straight away.")
        }
    }
}
