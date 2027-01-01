package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatsScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Evidence for the side panel follow-ups (#4387): the chat list's top bar and the open panel in
 * both themes, and a slow open and close of Code and More for a screen recording. It asserts
 * nothing that differs between the base and the change, so the same test makes the before and
 * the after. Screenshots in `evidence/side-panel-evidence-*.png`.
 */
class SidePanelEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val routes = CopyOnWriteArrayList<String>()
    private val store = HashMap<String, String>()
    private val prefs = PhonePrefs(object : PrefStore {
        override fun getString(name: String) = store[name]
        override fun putString(name: String, value: String?) { if (value == null) store.remove(name) else store[name] = value }
    })

    private fun summaries(n: Int) = (1..n).joinToString(",", "[", "]") { i ->
        """{"id":"c$i","title":"Chat number $i","updatedAt":${1793923200000L - i * 60_000L},"firstUserText":"Hello $i"}"""
    }

    private fun remote(n: Int): Remote = object : Remote {
        override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
        override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
        override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
        override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
        override fun close() { status.value = RelayStatus(RelayState.IDLE) }
        override fun nudge() {}
        override fun reconnect() {}
        private fun answer(channel: String): JsonElement = when (channel) {
            Channels.SESSIONS_SUMMARIES -> WireJson.parseToJsonElement(summaries(n))
            Channels.WORKSPACE_LIST -> WireJson.parseToJsonElement("[]")
            Channels.SETTINGS_GET -> WireJson.parseToJsonElement("""{"chatPaneAction":"complete"}""")
            else -> JsonNull
        }
        override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel)
        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel)
    }

    private fun show(chats: Int, dark: Boolean) {
        val repo = ComputersRepository(
            store = object : SecureStore {
                private val map = HashMap<String, String>()
                override suspend fun get(key: String) = map[key]
                override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
            },
            remotes = { _: RelayConfig, _ -> remote(chats) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            repo.load()
        }
        compose.setContent {
            NekkoTheme(dark = dark) {
                ChatsScreen(repo, onOpenChat = {}, onNewChat = {}, onPair = {}, onComputers = {}, onSettings = {}, phonePrefs = prefs, onRoute = { routes += it })
            }
        }
        compose.waitUntil(10_000) { repo.state.value.summaries.isNotEmpty() }
        settle()
    }

    private fun open() {
        compose.onAllNodesWithTag("chats.menu").onFirst().performClick()
        settle()
        assertTrue("the panel opens", has("panel.chats"))
    }

    private fun has(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun count(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test fun topBarAndPanelDark() { capture(dark = true, label = "dark") }
    @Test fun topBarAndPanelLight() { capture(dark = false, label = "light") }

    private fun capture(dark: Boolean, label: String) {
        show(chats = 3, dark = dark)
        shot("$label-list")
        open()
        shot("$label-panel")
        if (has("panel.code")) {
            compose.onAllNodesWithTag("panel.code").onFirst().performClick()
            settle()
            shot("$label-panel-code")
            compose.onAllNodesWithTag("panel.code").onFirst().performClick()
            settle()
        }
        compose.onAllNodesWithTag("panel.more").onFirst().performClick()
        settle()
        shot("$label-panel-more")
    }

    /** Opens and closes the groups slowly, for `adb shell screenrecord` running beside it. */
    @Test fun groupsOpenAndClose() {
        if (InstrumentationRegistry.getArguments().getString("record") != "1") return
        show(chats = 3, dark = true)
        open()
        Thread.sleep(1500)
        for (tag in listOf("panel.code", "panel.more")) {
            if (!has(tag)) continue
            repeat(2) {
                // The test clock would fast-forward the animation: step it in real time instead.
                compose.mainClock.autoAdvance = false
                compose.onAllNodesWithTag(tag).onFirst().performClick()
                repeat(110) { compose.mainClock.advanceTimeBy(16); Thread.sleep(16) }
                compose.mainClock.autoAdvance = true
                compose.waitForIdle()
                Thread.sleep(600)
            }
        }
        Thread.sleep(1000)
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(700)
        compose.waitForIdle()
    }

    private fun shot(name: String) {
        var shot: Bitmap? = null
        for (i in 0 until 10) {
            shot = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (shot != null) break
            Thread.sleep(300)
        }
        val bitmap = shot ?: error("No screenshot for $name")
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "side-panel-evidence-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
