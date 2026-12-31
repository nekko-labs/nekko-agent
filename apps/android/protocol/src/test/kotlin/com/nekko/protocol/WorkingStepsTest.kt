package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's WorkingStepsTests, case for case. */
class WorkingStepsTest {
    @Test fun `smart uses what the user asked for`() {
        for (request in listOf("Hello", "Research flights to Osaka", "How much disk space am I using?", "What is a discount code?", "Write a welcome email; code is attached", "Investigate why this chat shows as a code folder icon in the chat when I never actually used the code folder", "Summarize this article: https://example.com/guide.ts", "Write a note with the attached repository as background", "", null)) {
            assertTrue("$request", WorkingSteps.SMART.folded(WorkingSteps.isCodingRequest(request)))
        }
        for (request in listOf("How does this Python function work?", "Refactor the parser", "Why does the build cache miss on every run?", "What does this mean?\n```js\ncall();\n```", "Please review `main.swift`", "Fix both so the chat icon and Smart detail mode follow the user’s query", "The code folder is attached, but please fix the login bug")) {
            assertFalse(request, WorkingSteps.SMART.folded(WorkingSteps.isCodingRequest(request)))
        }
    }

    @Test fun `defaults and explicit overrides`() {
        assertEquals(WorkingSteps.SMART, WorkingSteps.parse(null))
        assertEquals(WorkingSteps.SMART, WorkingSteps.parse("nonsense"))
        assertEquals(WorkingSteps.FOLD, WorkingSteps.parse("fold"))
        assertFalse(WorkingSteps.SHOW.folded(coding = false))
        assertTrue(WorkingSteps.FOLD.folded(coding = true))
    }
}
