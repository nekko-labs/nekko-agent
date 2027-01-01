package com.nekko.android

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HolidayTest {
    private fun on(date: String, region: String = "FR") = Holiday.on(LocalDate.parse(date), region)

    @Test fun eachHolidayOnItsDay() {
        assertEquals(Holiday.NEW_YEAR, on("2027-01-01"))
        assertEquals(Holiday.LUNAR_NEW_YEAR, on("2027-02-06"))
        assertEquals(Holiday.VALENTINES, on("2027-02-14"))
        assertEquals(Holiday.EID, on("2029-02-14"))
        assertEquals(Holiday.EASTER, on("2027-03-28"))
        assertEquals(Holiday.CAT_DAY, on("2027-08-08"))
        assertEquals(Holiday.DIWALI, on("2027-10-29"))
        assertEquals(Holiday.HALLOWEEN, on("2027-10-31"))
        assertEquals(Holiday.CHRISTMAS, on("2027-12-25"))
        assertEquals(Holiday.HANUKKAH, on("2027-12-26"))
        assertEquals(Holiday.NEW_YEARS_EVE, on("2027-12-31"))
        assertNull(on("2027-06-15"))
    }

    @Test fun regionalDaysStayInTheirRegion() {
        assertEquals(Holiday.NEW_YEAR, on("2027-01-03", "JP"))
        assertNull(on("2027-01-03"))
        assertEquals(Holiday.CAT_DAY, on("2027-02-22", "JP"))
        assertNull(on("2027-02-22"))
        assertEquals(Holiday.THANKSGIVING, on("2027-11-25", "US"))
        assertEquals(Holiday.THANKSGIVING, on("2027-10-11", "CA"))
        assertNull(on("2027-11-25"))
    }
}
