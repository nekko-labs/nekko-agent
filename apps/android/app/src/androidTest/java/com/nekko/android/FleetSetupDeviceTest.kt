package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ComputersScreen
import com.nekko.android.ui.screens.FleetSetupScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.Rule
import org.junit.Test
import java.io.File

/** *Set up now on my computer* (#5794), from Computers to the computer's answer. Screenshots in `evidence/fleet-setup-*.png`. */
class FleetSetupDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun repo(inUse: Boolean = false, paired: Boolean = true): ComputersRepository {
        fun answer(channel: String): JsonElement = when (channel) {
            Channels.SETTINGS_GET -> WireJson.parseToJsonElement("""{"experimental":{"fleet":true}}""")
            Channels.ACTIVITY_STATE -> WireJson.parseToJsonElement("""{"userActive":$inUse,"chatActive":false,"headless":false,"strain":[]}""")
            Channels.FLEET_OPEN_SETUP -> WireJson.parseToJsonElement("""{"shown":"${if (inUse) "notice" else "window"}"}""")
            Channels.SESSIONS_SUMMARIES, Channels.PROVIDERS_LIST, Channels.WORKSPACE_LIST -> JsonArray(emptyList())
            else -> JsonNull
        }
        val repo = ComputersRepository(
            store = object : SecureStore {
                private val map = HashMap<String, String>()
                override suspend fun get(key: String) = map[key]
                override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
            },
            remotes = { _, _ ->
                object : Remote {
                    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
                    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
                    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
                    override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
                    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
                    override fun nudge() {}
                    override fun reconnect() {}
                    override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel)
                    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel)
                    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement = JsonNull
                }
            },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        if (paired) runBlocking {
            repo.rename(repo.pair(testPairing()), "Spare PC")
            repo.load()
        }
        return repo
    }

    private fun waitFor(tag: String) = compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }
    private fun waitForText(text: String) = compose.waitUntil(10_000) { compose.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }

    @Test fun computersOffersIt() {
        var opened = 0
        val repo = repo()
        compose.setContent { NekkoTheme(dark = true) { ComputersScreen(repo, onBack = {}, onPair = {}, onFleetSetup = { opened++ }) } }
        waitFor("fleetSetup.card")
        shot("1-computers")
        compose.onNodeWithTag("fleetSetup.now").performClick()
        compose.runOnIdle { check(opened == 1) }
    }

    @Test fun opensOnAFreeComputer() = pick(inUse = false, dark = true, "Nobody is using it", "It’s open on Spare PC", "opened")

    @Test fun asksOnAComputerInUse() = pick(inUse = true, dark = false, "In use. It gets a notification", "Spare PC got a notification", "notified")

    private fun pick(inUse: Boolean, dark: Boolean, row: String, title: String, name: String) {
        val repo = repo(inUse)
        compose.setContent { NekkoTheme(dark = dark) { FleetSetupScreen(repo, onBack = {}, onPair = {}) } }
        waitForText(row)
        shot("2-pick-$name")
        compose.onNodeWithTag("fleetSetup.computer").performClick()
        waitForText(title)
        shot("3-$name")
        compose.onNode(hasText("Pick another computer")).performClick()
        waitFor("fleetSetup.other")
        compose.onNodeWithTag("fleetSetup.other").performScrollTo().performClick()
        waitFor("fleetSetup.none")
    }

    @Test fun saysHowToGetAComputer() {
        val repo = repo(paired = false)
        compose.setContent { NekkoTheme(dark = true) { FleetSetupScreen(repo, onBack = {}, onPair = {}) } }
        waitFor("fleetSetup.none")
        compose.mainClock.autoAdvance = false
        shot("4-no-computers")
    }

    private fun shot(name: String) {
        Thread.sleep(500)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("No screenshot for $name")
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "fleet-setup-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
