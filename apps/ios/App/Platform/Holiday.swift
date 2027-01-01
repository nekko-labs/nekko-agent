import Foundation

/// Nekko's greeting on a holiday: one line for the day, first on New chat. The same days and words as the
/// desktop's `holidays.ts` and Android's `Holiday.kt` (`holidays.test.ts` compares them). The phone's own
/// date and region; nothing is fetched.
enum Holiday: String, CaseIterable {
    case newYear, lunarNewYear, eid, diwali, hanukkah, valentines, catDay, easter, halloween, thanksgiving, christmas, newYearsEve

    var greeting: LocalizedStringResource {
        switch self {
        case .newYear: "Happy New Year! What’s first?"
        case .lunarNewYear: "Happy Lunar New Year!"
        case .eid: "Eid Mubarak!"
        case .diwali: "Happy Diwali! Let’s light up an idea."
        case .hanukkah: "Happy Hanukkah!"
        case .valentines: "Happy Valentine’s Day!"
        case .catDay: "It’s Cat Day! My favorite."
        case .easter: "Happy Easter! What shall we hatch?"
        case .halloween: "Happy Halloween! Trick or task?"
        case .thanksgiving: "Happy Thanksgiving! Glad you’re here."
        case .christmas: "Merry Christmas!"
        case .newYearsEve: "Last day of the year! One more idea?"
        }
    }

    /// Days that follow another calendar, from published tables (see `holidays.ts` for why not the system's).
    private static let moving: [(Holiday, [String])] = [
        (.lunarNewYear, ["2027-02-06", "2028-01-26", "2029-02-13", "2030-02-03", "2031-01-23", "2032-02-11", "2033-01-31"]),
        (.eid, ["2027-03-09", "2028-02-26", "2029-02-14", "2030-02-04", "2031-01-24", "2032-01-14", "2033-01-03", "2033-12-23"]),
        (.diwali, ["2027-10-29", "2028-10-17", "2029-11-05", "2030-10-26", "2031-11-14", "2032-11-02", "2033-10-22"]),
        (.hanukkah, ["2027-12-26", "2028-12-13", "2029-12-02", "2030-12-21", "2031-12-10", "2032-11-28", "2033-12-17"]),
    ]

    /// Today's, for New chat. A UI test names its own (`-uiTestHoliday halloween`) or gets none.
    static var today: Holiday? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-uiTestNewChat") {
            return UserDefaults.standard.string(forKey: "uiTestHoliday").flatMap(Holiday.init)
        }
        #endif
        return on(.now)
    }

    static func on(_ date: Date, region: String? = Locale.current.region?.identifier, timeZone: TimeZone = .current) -> Holiday? {
        // Gregorian whatever calendar the phone shows: the Japanese one counts years by era.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.year, .month, .day, .weekday], from: date)
        guard let year = c.year, let month = c.month, let day = c.day, let weekday = c.weekday else { return nil }
        // Oshogatsu lasts three days in Japan.
        if month == 1 && day <= (region == "JP" ? 3 : 1) { return .newYear }
        let two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        let iso = "\(year)-\(two(month))-\(two(day))"
        if let found = moving.first(where: { $0.1.contains(iso) }) { return found.0 }
        let week = (day + 6) / 7
        if easter(year) == (month, day) { return .easter }
        switch (month, day) {
        case (2, 14): return .valentines
        case (8, 8): return .catDay
        case (2, 22) where region == "JP": return .catDay
        case (10, 31): return .halloween
        case (11, _) where region == "US" && weekday == 5 && week == 4: return .thanksgiving
        case (10, _) where region == "CA" && weekday == 2 && week == 2: return .thanksgiving
        case (12, 24), (12, 25): return .christmas
        case (12, 31): return .newYearsEve
        default: return nil
        }
    }

    /// Western Easter Sunday as (month, day).
    static func easter(_ year: Int) -> (Int, Int) {
        let a = year % 19, b = year / 100, c = year % 100
        let h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30
        let l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7
        let n = h + l - 7 * ((a + 11 * h + 22 * l) / 451) + 114
        return (n / 31, n % 31 + 1)
    }
}
