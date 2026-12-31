package com.nekko.protocol

import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ToneScopeTest {
    private fun settings(json: String) = PcSettings.from(WireJson.parseToJsonElement(json))
    private val current = settings("""{"agentTone":"Concise"}""")
    private val old = settings("""{"theme":"dark"}""")

    @Test fun `a computer that says its tone takes one, by name only`() {
        assertEquals(PhoneTone.CONCISE, current.agentTone)
        assertNull(old.agentTone)
        assertNull(PcSettings.from(JsonNull).agentTone)
        assertEquals("""{"agentTone":"Friendly"}""", PcSettings.patch(tone = PhoneTone.FRIENDLY).toString())
    }

    @Test fun `who a pick is for`() {
        fun of(computer: Boolean, online: Boolean, settings: PcSettings?, phone: Boolean) = ToneScope.of(computer, online, settings, phone)
        assertEquals(ToneScope.COMPUTER_AND_PHONE, of(true, true, current, true))
        assertEquals(ToneScope.COMPUTER, of(true, true, current, false))
        assertEquals(ToneScope.OLD_COMPUTER_PHONE, of(true, true, old, true))
        assertEquals(ToneScope.OLD_COMPUTER, of(true, true, old, false))
        for (away in listOf(of(true, false, current, true), of(true, true, PcSettings(), true), of(true, true, null, true))) assertEquals(ToneScope.AWAY_PHONE, away)
        assertEquals(ToneScope.AWAY, of(true, false, current, false))
        assertEquals(ToneScope.PHONE, of(false, false, null, true))
        assertEquals(ToneScope.NONE, of(false, false, null, false))
    }

    @Test fun `nothing is offered where a pick would change nothing`() {
        assertEquals(setOf(ToneScope.OLD_COMPUTER, ToneScope.AWAY, ToneScope.NONE), ToneScope.entries.filterNot { it.canPick }.toSet())
        assertEquals(setOf(ToneScope.COMPUTER_AND_PHONE, ToneScope.COMPUTER), ToneScope.entries.filter { it.computer }.toSet())
    }
}
