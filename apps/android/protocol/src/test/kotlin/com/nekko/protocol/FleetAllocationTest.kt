package com.nekko.protocol

import com.nekko.protocol.FleetAllocation.Change
import com.nekko.protocol.FleetAllocation.Hours
import com.nekko.protocol.FleetAllocation.Next
import com.nekko.protocol.FleetAllocation.Preference
import com.nekko.protocol.FleetAllocation.Size
import com.nekko.protocol.FleetAllocation.When
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same made-up fleet as the iPhone's `FleetAllocationTests.swift`. */
class FleetAllocationTest {
    private val fleet = """{"preference":"Balanced",
        "sizes":[{"size":"Quick","first":["here"],"can":2},{"size":"Standard","first":["here","box"],"can":2},{"size":"Heavy","first":[],"can":1}],
        "computers":[{"id":"here","live":"free","tier":"Standard","when":"idle","model":"small","loaded":["small","large"]},
                     {"id":"box","name":"GPU tower","live":"hours","tier":"Heavy","when":"hours","model":"gone","loaded":["large"],"form":"server",
                      "hours":{"days":[1,9],"from":"22:30","to":"06:00"}}]}"""

    @Test fun `reads where work goes and each computer's part`() {
        val a = FleetAllocation.from(Json.parseToJsonElement(fleet))!!
        assertEquals(mapOf(Size.QUICK to Next.To("here"), Size.STANDARD to Next.Any(2), Size.HEAVY to Next.Waits), a.next)
        val box = a.computers[1]
        assertEquals(Hours(setOf(1), 22 * 60 + 30, 6 * 60), box.hours)
        assertTrue(box.hours!!.overnight)
        assertEquals("the chosen one stays on the menu when it is not loaded", listOf("large", "gone"), box.models)
        assertTrue(box.isServer)
        assertNull(a.computers[0].name)
        assertNull("Fleet is off there", FleetAllocation.from(JsonNull))
    }

    @Test fun `what is sent is only what changed`() {
        fun sends(json: String, c: Change) = assertEquals(Json.parseToJsonElement(json), c.json())
        sends("""{"preference":"Dedicated"}""", Change.Prefer(Preference.DEDICATED))
        sends("""{"hosts":{"box":{"model":""}}}""", Change.Model("box", null))
        sends("""{"hosts":{"box":{"tier":"Heavy"}}}""", Change.Largest("box", Size.HEAVY))
        sends("""{"hosts":{"box":{"when":"off"}}}""", Change.Takes("box", When.OFF))
        sends("""{"hosts":{"box":{"when":"hours","hours":{"days":[1,5],"from":"01:05","to":"00:00"}}}}""", Change.InHours("box", Hours(setOf(5, 1), 65, 0)))
    }
}
