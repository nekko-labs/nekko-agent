package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.PlanDisplay
import com.nekko.android.ui.chat.PlanLine
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.AgentPlan
import com.nekko.protocol.PlanStep
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The plan's active line breathes while a turn runs and rests otherwise. On the real clock, without
 * the Compose test rule: that rule cancels infinite animations.
 */
@RunWith(AndroidJUnit4::class)
class PlanPulseDeviceTest {
    @get:Rule val activity = ActivityScenarioRule(ComponentActivity::class.java)

    private val steps = listOf(
        PlanStep("1", "Read the importer", PlanStep.Status.DONE),
        PlanStep("2", "Check the totals", PlanStep.Status.ACTIVE),
        PlanStep("3", "Publish the totals", PlanStep.Status.PENDING),
    )

    @Test fun theActiveLineMovesOnlyWhileATurnRuns() {
        val moment = mutableStateOf(AgentPlan.Moment.WORKING)
        activity.scenario.onActivity {
            it.setContent {
                NekkoTheme(dark = true) {
                    Box(Modifier.fillMaxSize().background(Nekko.palette.surface).padding(horizontal = 16.dp, vertical = 200.dp)) {
                        PlanLine(steps, PlanDisplay.BALANCED, moment = moment.value)
                    }
                }
            }
        }
        Thread.sleep(1_200)
        assertTrue("the active line moves", pictures().distinct().size > 2)
        moment.value = AgentPlan.Moment.HELD
        Thread.sleep(600)
        assertEquals("waiting on the person, it rests", 1, pictures().distinct().size)
        moment.value = AgentPlan.Moment.DONE
        Thread.sleep(600)
        assertEquals("a finished turn is still", 1, pictures().distinct().size)
    }

    /** The row as drawn at seven moments across one breath, without the status bar and its clock. */
    private fun pictures(): List<Int> = (0 until 7).map {
        Thread.sleep(170)
        val all = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false)
        val top = all.height / 8
        val h = all.height / 3
        IntArray(all.width * h).also { p -> all.getPixels(p, 0, all.width, 0, top, all.width, h) }.contentHashCode()
    }
}
