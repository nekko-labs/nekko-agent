package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class RunnerAlertsTest {
    @Test
    fun readsTheAlertAndTagsItAsTheComputerDoes() {
        val a = RunnerAlert.from(Json.parseToJsonElement("""{"id":"offline:o1/d2","title":"A Mac went offline mid-job","body":"Office mini went offline."}"""))
        assertEquals(RunnerAlert("offline:o1/d2", "A Mac went offline mid-job", "Office mini went offline."), a)
        // The same vector as runner_tag in crates/nekko-remote and E2E.runnerTag on the iPhone.
        assertEquals("2427d817a2aa3293201e92116978c72b", a?.tag)
        assertNull(RunnerAlert.from(Json.parseToJsonElement("""{"title":"no id"}""")))
        assertNull(RunnerAlert.from(JsonPrimitive("x")))
    }
}
