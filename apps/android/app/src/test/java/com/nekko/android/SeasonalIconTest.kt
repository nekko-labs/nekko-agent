package com.nekko.android

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The seasonal icons, as on the iPhone: Spooky in October (#2118), Winter December to February (#2411). */
class SeasonalIconTest {
    @Test fun octoberOnTheSpookyThemeOnly() {
        assertEquals(SeasonalIcon.SPOOKY, SeasonalIcon.wanted("autumn", LocalDate.of(2026, 10, 1)))
        assertEquals(SeasonalIcon.SPOOKY, SeasonalIcon.wanted("autumn", LocalDate.of(2026, 10, 31)))
        assertNull(SeasonalIcon.wanted("autumn", LocalDate.of(2026, 11, 1)))
        assertNull(SeasonalIcon.wanted("autumn", LocalDate.of(2026, 9, 30)))
        assertNull(SeasonalIcon.wanted("nebula", LocalDate.of(2026, 10, 15)))
    }

    @Test fun decemberToFebruaryOnTheWinterThemeOnly() {
        assertEquals(SeasonalIcon.WINTER, SeasonalIcon.wanted("winter", LocalDate.of(2026, 12, 1)))
        assertEquals(SeasonalIcon.WINTER, SeasonalIcon.wanted("winter", LocalDate.of(2027, 1, 15)))
        assertEquals(SeasonalIcon.WINTER, SeasonalIcon.wanted("winter", LocalDate.of(2027, 2, 28)))
        assertNull(SeasonalIcon.wanted("winter", LocalDate.of(2026, 11, 30)))
        assertNull(SeasonalIcon.wanted("winter", LocalDate.of(2027, 3, 1)))
        assertNull(SeasonalIcon.wanted("nebula", LocalDate.of(2026, 12, 15)))
        assertNull(SeasonalIcon.wanted(null, LocalDate.of(2026, 12, 15)))
    }
}
