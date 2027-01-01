package com.nekko.android

import androidx.activity.compose.setContent
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.FirstRun
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.ThemePrefs
import com.nekko.android.share.ShareInbox
import com.nekko.android.ui.NekkoNavHost
import com.nekko.android.ui.theme.NekkoTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Turning or unfolding the phone moves the app between one column and two panes. The composer open
 * over Agents must stay, with what is typed. The window is resized (`wm size`), in [MainActivity],
 * which is the activity that handles its own size changes.
 */
@RunWith(AndroidJUnit4::class)
class ComposerTurnTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @After fun restore() = window("reset")

    @Test fun openComposerStaysWhenThePhoneOpensToTwoPanes() {
        val computer = DraftsTest.FakeComputer()
        val repo = ComputersRepository(
            store = DraftsTest.MemoryStore(),
            remotes = { config, _ -> computer.remote(config) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking { repo.pair(testPairing()); repo.load() }
        val prefs = PhonePrefs(object : PrefStore {
            val map = HashMap<String, String>()
            override fun getString(name: String) = map[name]
            override fun putString(name: String, value: String?) { if (value == null) map.remove(name) else map[name] = value }
        }).apply { set(FirstRun.DONE, true) }
        val themePrefs = ThemePrefs(ApplicationProvider.getApplicationContext())
        compose.runOnUiThread {
            compose.activity.setContent {
                NekkoTheme(dark = false) {
                    NekkoNavHost(repo, themePrefs, prefs, ShareInbox(), incomingLink = MutableStateFlow(null), onLinkHandled = {})
                }
            }
        }
        compose.waitUntil(10_000) { shown("agents.compose") }
        compose.onNodeWithTag("agents.compose").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        val text = "Typed before turning"
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput(text)
        compose.waitForIdle()

        window("size 2000x1900")
        compose.waitUntil(10_000) { compose.activity.resources.configuration.run { screenWidthDp >= 600 && screenHeightDp >= 600 } }
        compose.waitForIdle()
        shot("composer-turn-two-panes")
        compose.onAllNodes(hasSetTextAction()).onFirst().assert(hasText(text))

        window("size reset")
        compose.waitUntil(10_000) { compose.activity.resources.configuration.screenWidthDp < 600 }
        compose.waitForIdle()
        compose.onAllNodes(hasSetTextAction()).onFirst().assert(hasText(text))
    }

    /** A whole-screen screenshot under the app's external files (`evidence/`). */
    private fun shot(name: String) {
        Thread.sleep(700)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: return
        val dir = java.io.File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        java.io.File(dir, "$name.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    private fun window(command: String) {
        val wm = if (command == "reset") "wm size reset" else "wm $command"
        InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(wm).use { java.io.FileInputStream(it.fileDescriptor).readBytes() }
    }
}
