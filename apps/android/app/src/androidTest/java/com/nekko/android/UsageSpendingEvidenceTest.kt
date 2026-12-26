package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.material3.Surface
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollToNode
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.ui.screens.UsagePlacesList
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.ProviderLimits
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.UsagePlace
import com.nekko.protocol.UsageSummary
import java.io.File
import org.junit.Rule
import org.junit.Test

/**
 * #5854: a computer's monthly API spending, savings and limit on the real Usage list, from synthetic
 * amounts (no relay, provider or billing account). Same computer, models and plan as
 * [UsageByPlaceDeviceTest], which is the screen without the spending rows.
 */
class UsageSpendingEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val device = InstrumentationRegistry.getArguments().getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')

    private fun mac(spending: UsageSummary.Spending?) = UsagePlace.computer(
        "mac", "Studio Mac",
        UsageSummary(
            1_820_000, 240_000, 18.4,
            listOf(
                UsageSummary.Model("claude-opus-5-5", 1_200_000, 160_000, 0.0, true),
                UsageSummary.Model("gpt-5", 420_000, 60_000, 14.1, false),
                UsageSummary.Model("gemini-3-pro", 120_000, 15_000, 4.3, false),
            ),
            listOf(UsageSummary.Day("2026-11-09", 640_000, 6.1), UsageSummary.Day("2026-11-10", 910_000, 8.2)),
            spending,
        ),
        listOf(PublicProvider("claude", "anthropic", "Claude", true), PublicProvider("openai", "openai", "OpenAI", true)),
        mapOf("claude" to ProviderLimits("max", listOf(ProviderLimits.Window("5h", "5 hours", 62.0, null, "allowed"), ProviderLimits.Window("7d", "Week", 85.0, null, "warning")), null)),
        readAt = null,
    )

    private fun spending(limit: Double?, alert: Long?, peers: Double?) =
        UsageSummary.Spending("2026-12", 30.0, 12.0, 6.0, 4.0, null, limit, alert, null, peers)

    private fun show(place: UsagePlace) {
        compose.setContent {
            NekkoTheme(dark = false) {
                Surface(color = Nekko.palette.paper) {
                    UsagePlacesList(listOf(place), loaded = true, loading = false, iconOf = { "desktop" })
                }
            }
        }
    }

    /** The same single computer with no spending in its summary: what the screen showed before. */
    @Test fun withoutSpending() {
        show(mac(null))
        compose.onAllNodes(hasText("Claude · Max")).onFirst().assertExists()
        shot("before-no-spending")
    }

    @Test fun populated() {
        show(mac(spending(null, null, null)))
        compose.onAllNodes(hasText("2026-12 · UTC")).onFirst().assertExists()
        shot("populated-top")
        compose.onNodeWithTag("usage.view").performScrollToNode(hasText("Estimated savings", ignoreCase = true))
        shot("populated-savings")
    }

    @Test fun limitAt80() {
        show(mac(spending(50.0, 80, 0.0)))
        compose.onAllNodes(hasText("Monthly spending reached the 80% threshold.")).onFirst().assertExists()
        shot("limit-80")
    }

    @Test fun limitAt100() {
        show(mac(spending(50.0, 100, 8.0)))
        compose.onAllNodes(hasText("Monthly spending reached the 100% threshold.")).onFirst().assertExists()
        shot("limit-100")
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        var bitmap: Bitmap? = null
        for (i in 0 until 10) { bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot(); if (bitmap != null) break; Thread.sleep(300) }
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "usage-spending-$name-$device.png").outputStream().use { bitmap!!.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
