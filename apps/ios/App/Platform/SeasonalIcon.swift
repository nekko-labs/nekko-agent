import UIKit

/// The seasonal themes' limited app icons. Spooky: a fall night behind the cat, from
/// October 1 through Halloween. Winter (#2411): a snowy night under the aurora, from
/// December 1 through the end of February. Outside its season, or on any other theme,
/// the app keeps its usual icon.
enum SeasonalIcon {
    static let spooky = "AppIcon-Spooky"
    static let winter = "AppIcon-Winter"

    /// The icon for a theme preset id on a day; nil is the usual one.
    static func wanted(preset: String?, on date: Date = .now, calendar: Calendar = .current) -> String? {
        let month = calendar.component(.month, from: date)
        switch preset {
        case "autumn": return month == 10 ? spooky : nil
        case "winter": return [12, 1, 2].contains(month) ? winter : nil
        default: return nil
        }
    }

    /// Switch only when it changes: iOS tells the user each time it does.
    @MainActor
    static func sync(preset: String?) {
        let app = UIApplication.shared
        let want = wanted(preset: preset)
        guard app.supportsAlternateIcons, app.applicationState == .active, app.alternateIconName != want else { return }
        app.setAlternateIconName(want)
    }
}
