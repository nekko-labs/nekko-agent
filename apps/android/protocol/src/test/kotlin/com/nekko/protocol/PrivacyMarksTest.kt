package com.nekko.protocol

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where Privacy Shield's marks sit in a draft, as the desktop's `privacyMarkRanges` (#2600). */
class PrivacyMarksTest {
    private val email = PrivacyMark("jane@acme.com", "[PII_EMAIL_1]", "email")
    private val user = PrivacyMark("jane", "[PII_USER_1]", "username")
    private fun parse(s: String) = PrivacyPreview.from(Json.parseToJsonElement(s))

    @Test
    fun marksShowOnlyForACloudModelWithTheShieldOn() {
        val finding = """{"kind":"email","value":"jane@acme.com","token":"[PII_EMAIL_1]"}"""
        assertEquals(listOf(email), parse("""{"enabled":true,"reach":"cloud","findings":[$finding]}""")?.marks)
        assertEquals(emptyList<PrivacyMark>(), parse("""{"enabled":false,"reach":"cloud","findings":[$finding]}""")?.marks)
        assertEquals(emptyList<PrivacyMark>(), parse("""{"enabled":true,"reach":"local","findings":[$finding]}""")?.marks)
        assertEquals(emptyList<PrivacyMark>(), parse("""{"enabled":true,"reach":"cloud","findings":[{"value":"","token":"x"}]}""")?.marks)
        assertNull(PrivacyPreview.from(null))
    }

    @Test
    fun aLongerValueWinsOverOneInsideItAndEveryPlaceIsFound() {
        val text = "jane@acme.com and jane@acme.com, signed jane 😀 jane@acme.com"
        val found = PrivacyPreview.ranges(text, listOf(user, email))
        assertEquals(listOf("jane@acme.com", "jane@acme.com", "jane", "jane@acme.com"), found.map { text.substring(it.start, it.end) })
        assertEquals(listOf("email", "email", "username", "email"), found.map { it.mark.kind })
        assertEquals(text.lastIndexOf("jane@acme.com"), found.last().start)
        assertTrue(PrivacyPreview.ranges("", listOf(email)).isEmpty())
        assertTrue(PrivacyPreview.ranges(text, emptyList()).isEmpty())
    }
}
