package com.nekko.android

import android.content.ClipboardManager
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.AutomationsScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

class AutomationOfficeDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val calls = CopyOnWriteArrayList<String>()
    @Volatile private var result = "empty"
    private val prefsStore = object : PrefStore {
        private val values = mutableMapOf<String, String>()
        override fun getString(name: String) = values[name]
        override fun putString(name: String, value: String?) {
            if (value == null) values.remove(name) else values[name] = value
        }
    }
    private val prefs = mutableStateOf(PhonePrefs(prefsStore))
    private val dark = mutableStateOf(false)

    @After fun stop() = scope.cancel()

    private fun open() {
        val repo = ComputersRepository(
            store = object : SecureStore {
                private val values = mutableMapOf<String, String>()
                override suspend fun get(key: String) = values[key]
                override suspend fun set(key: String, value: String?) {
                    if (value == null) values.remove(key) else values[key] = value
                }
            },
            remotes = { _, _ ->
                object : Remote {
                    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
                    override val events = MutableSharedFlow<Pair<String, JsonElement>>()
                    override val welcome = MutableSharedFlow<WelcomedDevice>()
                    override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
                    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
                    override fun nudge() = Unit
                    override fun reconnect() = Unit
                    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
                        calls += channel
                        return when (channel) {
                            Channels.TASKS_LIST -> when (result) {
                                "error" -> throw RelayException("Fixture could not load automations")
                                "populated" -> WireJson.parseToJsonElement("""[{"id":"t1","title":"Nightly tests","kind":"recurring","intervalMs":86400000,"status":"active"}]""")
                                else -> WireJson.parseToJsonElement("[]")
                            }
                            Channels.WORKFLOWS_LIST -> WireJson.parseToJsonElement("[]")
                            else -> JsonNull
                        }
                    }
                    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
                }
            },
            scope = scope, deviceName = { "Pixel" }, deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            repo.load()
        }
        compose.setContent { NekkoTheme(dark = dark.value) { AutomationsScreen(repo, prefs.value, onBack = {}) } }
    }

    @Test fun visitExamplesAndCopyWithoutSending() {
        open()
        if (InstrumentationRegistry.getArguments().getString("baseline") == "1") {
            awaitText("Studio Mac", substring = true)
            shot("before-light")
            return
        }
        awaitText("Welcome to Automations")
        shot("after-light")
        val titles = listOf("Check my email", "Watch a price", "Review every pull request", "Try the app like a new user", "Keep the site up")
        titles.forEach { compose.onNodeWithContentDescription(it).assertHasClickAction() }
        compose.onNodeWithTag("automations.art").performTouchInput { click(androidx.compose.ui.geometry.Offset(width * .15f, height * .20f)) }
        compose.onNodeWithText(titles[0]).assertIsDisplayed()
        compose.onNodeWithTag("automations.art").performTouchInput { swipeLeft() }
        compose.onNodeWithText(titles[1]).assertIsDisplayed()
        compose.onNodeWithContentDescription(titles[2]).performClick()
        for (step in listOf("Bugs", "Safety", "Design", "Wait for my OK")) compose.onNodeWithText(step).assertIsDisplayed()
        compose.onNodeWithContentDescription(titles[3]).performClick()
        compose.onNodeWithText("On a phone").assertIsDisplayed()
        compose.onNodeWithText("On a laptop").assertIsDisplayed()
        compose.onNodeWithContentDescription(titles[4]).performClick()
        compose.onNodeWithText("If not healthy, retry up to 3 times").assertIsDisplayed()
        compose.onNodeWithText("Start with this one").assertIsDisplayed()
        compose.onNodeWithText("Not now").assertIsDisplayed()
        compose.runOnIdle { dark.value = true }
        shot("after-dusk-open")
        val before = calls.toList()
        compose.onNodeWithText("Start with this one").performClick()
        compose.onNodeWithText("When monitoring sends an alert", substring = true).assertExists()
        val edit = "Check the status page on weekdays."
        compose.onNodeWithTag("automations.request").performTextReplacement(edit)
        compose.onNodeWithText("Copy request").performClick()
        compose.runOnIdle {
            assertEquals(edit, compose.activity.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text.toString())
        }
        assertEquals(before, calls.toList())
        shot("after-setup")
        compose.onNodeWithText("Close").performClick()
        compose.onNodeWithText("Not now").performScrollTo().performClick()
        compose.runOnIdle { prefs.value = PhonePrefs(prefsStore) }
        compose.onNodeWithTag("automations.office").assertDoesNotExist()
        compose.onNodeWithText("Show examples").performClick()
        awaitText("Welcome to Automations")
    }

    @Test fun populatedAndErrorKeepTheOriginalList() {
        result = "populated"
        open()
        awaitText("Nightly tests")
        compose.onNodeWithTag("automations.run").assertExists()
        compose.onNodeWithTag("automations.office").assertDoesNotExist()
        result = "error"
        compose.onNodeWithContentDescription("Refresh").performClick()
        awaitText("Fixture could not load automations")
        compose.onNodeWithTag("automations.office").assertDoesNotExist()
        compose.onNodeWithText("Show examples").assertDoesNotExist()
        compose.onNodeWithText("Nightly tests").assertExists()
    }

    private fun awaitText(text: String, substring: Boolean = false) {
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(text, substring)).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun shot(name: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        val bitmap = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
        assertTrue(File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) })
        bitmap.recycle()
    }
}
