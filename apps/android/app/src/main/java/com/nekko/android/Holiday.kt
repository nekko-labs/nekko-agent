package com.nekko.android

import androidx.annotation.StringRes
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.Locale

/**
 * Nekko's greeting on a holiday: one line for the day, first on New chat. The same days and words as the
 * desktop's `holidays.ts` and the iPhone's `Holiday.swift` (`holidays.test.ts` compares them). The phone's
 * own date and region; nothing is fetched.
 */
enum class Holiday(@StringRes val greeting: Int) {
    NEW_YEAR(R.string.holiday_new_year),
    LUNAR_NEW_YEAR(R.string.holiday_lunar_new_year),
    EID(R.string.holiday_eid),
    DIWALI(R.string.holiday_diwali),
    HANUKKAH(R.string.holiday_hanukkah),
    VALENTINES(R.string.holiday_valentines),
    CAT_DAY(R.string.holiday_cat_day),
    EASTER(R.string.holiday_easter),
    HALLOWEEN(R.string.holiday_halloween),
    THANKSGIVING(R.string.holiday_thanksgiving),
    CHRISTMAS(R.string.holiday_christmas),
    NEW_YEARS_EVE(R.string.holiday_new_years_eve),
    ;

    companion object {
        /** Days that follow another calendar, from published tables (see `holidays.ts` for why not the system's). */
        private val MOVING = listOf(
            LUNAR_NEW_YEAR to listOf("2027-02-06", "2028-01-26", "2029-02-13", "2030-02-03", "2031-01-23", "2032-02-11", "2033-01-31"),
            EID to listOf("2027-03-09", "2028-02-26", "2029-02-14", "2030-02-04", "2031-01-24", "2032-01-14", "2033-01-03", "2033-12-23"),
            DIWALI to listOf("2027-10-29", "2028-10-17", "2029-11-05", "2030-10-26", "2031-11-14", "2032-11-02", "2033-10-22"),
            HANUKKAH to listOf("2027-12-26", "2028-12-13", "2029-12-02", "2030-12-21", "2031-12-10", "2032-11-28", "2033-12-17"),
        )

        fun on(date: LocalDate = LocalDate.now(), region: String = Locale.getDefault().country): Holiday? {
            val month = date.monthValue
            val day = date.dayOfMonth
            val week = (day + 6) / 7
            // Oshogatsu lasts three days in Japan.
            if (month == 1 && day <= (if (region == "JP") 3 else 1)) return NEW_YEAR
            val iso = date.toString()
            MOVING.firstOrNull { iso in it.second }?.let { return it.first }
            return when {
                month == 2 && day == 14 -> VALENTINES
                (month == 8 && day == 8) || (region == "JP" && month == 2 && day == 22) -> CAT_DAY
                date == easter(date.year) -> EASTER
                month == 10 && day == 31 -> HALLOWEEN
                region == "US" && month == 11 && date.dayOfWeek == DayOfWeek.THURSDAY && week == 4 -> THANKSGIVING
                region == "CA" && month == 10 && date.dayOfWeek == DayOfWeek.MONDAY && week == 2 -> THANKSGIVING
                month == 12 && (day == 24 || day == 25) -> CHRISTMAS
                month == 12 && day == 31 -> NEW_YEARS_EVE
                else -> null
            }
        }

        /** Western Easter Sunday. */
        fun easter(year: Int): LocalDate {
            val a = year % 19
            val b = year / 100
            val c = year % 100
            val h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30
            val l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7
            val n = h + l - 7 * ((a + 11 * h + 22 * l) / 451) + 114
            return LocalDate.of(year, n / 31, n % 31 + 1)
        }
    }
}
