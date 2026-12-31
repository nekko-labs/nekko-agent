package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.data.ThemePrefs
import com.nekko.android.monitors.EXPERT_MODE
import com.nekko.android.monitors.WORKING_STEPS
import com.nekko.android.phone.PhoneChats
import com.nekko.android.phone.PhoneHTTP
import com.nekko.android.ui.screens.CustomizeScreen
import com.nekko.android.ui.settings.SettingsDeps
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.ui.theme.ThemeChoice
import com.nekko.android.ui.theme.ThemeResolver
import com.nekko.protocol.Channels
import com.nekko.protocol.PhoneRequest
import com.nekko.protocol.PhoneTone
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import com.nekko.protocol.WorkingSteps
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * #2426, #6212: the Customize page, as on the iPhone. The theme strip and its light and dark
 * switch, a tone saved on the computer and for this phone's models, the view, Working steps over
 * its sample chats, and the connected computer's skills. Screenshots in `evidence/customize-*.png`.
 */
class CustomizeDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val store = HashMap<String, String>()
    private val prefs = PhonePrefs(object : PrefStore {
        override fun getString(name: String) = store[name]
        override fun putString(name: String, value: String?) { if (value == null) store.remove(name) else store[name] = value }
    })
    private val opened = mutableListOf<String>()
    private var online = true
    /** What the computer saves for `agentTone`; null is a computer from before it took one. */
    private var pcTone: String? = "Default"
    private var refusal: String? = null
    private val updates = mutableListOf<JsonObject>()
    private lateinit var themes: ThemePrefs

    private val skills = """[{"name":"review-pr","description":"Read a pull request and list what to fix before it merges.","category":"code","source":"builtin"},
        {"name":"release-notes","description":"Write the release notes from the merged pull requests.","category":"writing","source":"marketplace"},
        {"name":"triage","description":"Sort new issues by area and urgency.","category":"code","source":"claude"}]"""

    private fun remote(@Suppress("UNUSED_PARAMETER") config: RelayConfig): Remote = object : Remote {
        override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
        override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
        override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
        override fun connect() { status.value = RelayStatus(if (online) RelayState.ONLINE else RelayState.OFFLINE) }
        override fun close() { status.value = RelayStatus(RelayState.IDLE) }
        override fun nudge() {}
        override fun reconnect() {}
        override suspend fun call(channel: String, vararg args: JsonElement): JsonElement =
            when (channel) {
                Channels.SKILLS_RUNNABLE -> WireJson.parseToJsonElement(skills)
                Channels.SETTINGS_GET -> settings()
                Channels.SETTINGS_UPDATE -> {
                    refusal?.let { throw RelayException(it) }
                    val patch = args.first() as JsonObject
                    updates += patch
                    pcTone = (patch["agentTone"] as JsonPrimitive).content
                    settings()
                }
                else -> JsonNull
            }

        private fun settings() = buildJsonObject {
            put("defaultPermissionMode", "ask")
            pcTone?.let { put("agentTone", it) }
        }

        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    }

    private fun memory() = object : SecureStore {
        private val map = HashMap<String, String>()
        override suspend fun get(key: String) = map[key]
        override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
    }

    private fun show(theme: String = "x-plum-dark", phoneChats: Boolean = true): PhoneChats {
        val repo = ComputersRepository(
            store = memory(),
            remotes = { config, _ -> remote(config) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        val phone = PhoneChats(memory(), object : PhoneHTTP { override suspend fun send(request: PhoneRequest, line: ((String) -> Boolean)?) = error("offline") }, CoroutineScope(SupervisorJob()))
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            repo.load()
            phone.load()
            phone.setAvailable(phoneChats)
        }
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        themes = ThemePrefs(context)
        themes.set(ThemeChoice(theme))
        val deps = SettingsDeps(repo, themes, prefs, open = { opened += it })
        compose.setContent {
            val choice by themes.choice.collectAsState()
            val look = ThemeResolver.resolve(choice, isSystemInDarkTheme())
            NekkoTheme(dark = look.dark, accent = look.accent, preset = look.preset) {
                CompositionLocalProvider(LocalSimple provides rememberSimpleView(prefs)) {
                    CustomizeScreen(deps, phone, onBack = {})
                }
            }
        }
        compose.waitForIdle()
        return phone
    }

    @After fun restoreTheme() { if (::themes.isInitialized) themes.set(ThemeChoice.SYSTEM) }

    private fun texts(text: String) = compose.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes()
    private fun scrollTo(tag: String) { compose.onNodeWithTag("customize.experience").performScrollToNode(hasTestTag(tag)); compose.waitForIdle() }
    private fun await(text: String) = compose.waitUntil(5_000) { texts(text).isNotEmpty() }

    @Test fun aToneIsSavedOnTheComputerAndForThisPhonesChats() {
        val phone = show()
        await("Used by Studio Mac and chats that run on this phone.")
        shot("1-top")
        scrollTo("customize.tone.scope")
        shot("2-tone-default")
        compose.onNodeWithTag("customize.tones").performTouchInput { swipeLeft(startX = centerX, endX = centerX - 220.dp.toPx(), durationMillis = 300) }
        compose.waitUntil(5_000) { phone.state.value.tone == PhoneTone.FRIENDLY }
        assertEquals(listOf(PhoneTone.FRIENDLY.wire), updates.map { (it["agentTone"] as JsonPrimitive).content })
        compose.onNodeWithTag("customize.tone.Friendly").assertIsSelected()
        shot("3-tone-friendly")
        // Tapping a tone beside it works too.
        compose.onNodeWithTag("customize.tone.Professional").performClick()
        compose.waitUntil(5_000) { phone.state.value.tone == PhoneTone.PROFESSIONAL }
        assertEquals("Professional", pcTone)
        shot("4-tone-professional")
        compose.onNodeWithTag("customize.tone.Concise").performClick()
        compose.waitUntil(5_000) { pcTone == "Concise" }
        shot("5-tone-concise")
        compose.onNodeWithTag("customize.tone.Explanatory").performClick()
        compose.waitUntil(5_000) { pcTone == "Explanatory" }
        shot("6-tone-explanatory")
    }

    @Test fun aRefusedToneGoesBackAndSaysWhy() {
        refusal = "This phone may not change settings."
        val phone = show()
        await("Used by Studio Mac and chats that run on this phone.")
        scrollTo("customize.tone.scope")
        compose.onNodeWithTag("customize.tone.Friendly").performClick()
        await("Studio Mac didn’t take the tone. This phone may not change settings.")
        compose.waitUntil(5_000) { runCatching { compose.onNodeWithTag("customize.tone.Default").assertIsSelected() }.isSuccess }
        assertEquals(PhoneTone.STANDARD, phone.state.value.tone)
        shot("7-tone-refused")
        // Right under the drawing, above the sample reply, so it is on screen where the person is looking.
        val refused = compose.onNodeWithTag("customize.tone.failed").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        assertTrue(refused.bottom <= compose.onNodeWithTag("customize.tone.reply").fetchSemanticsNode().boundsInRoot.top)
    }

    @Test fun offlineATonePickedIsForThisPhoneOnlyAndSaysSo() {
        online = false
        val phone = show()
        await("Studio Mac isn’t connected, so this changes only chats that run on this phone.")
        scrollTo("customize.tone.scope")
        compose.onNodeWithTag("customize.tone.Friendly").performClick()
        compose.waitUntil(5_000) { phone.state.value.tone == PhoneTone.FRIENDLY }
        assertTrue(updates.isEmpty())
        shot("8-tone-offline")
    }

    @Test fun aComputerFromBeforeThisSaysItNeedsAnUpdate() {
        pcTone = null
        show(phoneChats = false)
        await("Studio Mac needs an update to take its tone from here.")
        compose.onNodeWithTag("customize.tone.Friendly").assertIsNotEnabled()
    }

    @Test fun theStripPicksAThemeAndTheSwitchItsLightOrDark() {
        show()
        compose.onNodeWithTag("customize.dark").performClick()
        compose.waitForIdle()
        assertEquals("x-plum-white", themes.choice.value.id)
        shot("9-light")
        compose.onNodeWithTag("customize.theme.Nebula").performClick()
        compose.waitForIdle()
        assertEquals("nebula", themes.choice.value.id)
        compose.onNodeWithTag("customize.dark").assertDoesNotExist()
        // A family opens the version for the mode on screen, which Nebula made dark.
        compose.onNodeWithTag("customize.themes").performScrollToNode(hasTestTag("customize.theme.Forest"))
        compose.onNodeWithTag("customize.theme.Forest").performClick()
        compose.waitForIdle()
        assertEquals("x-forest-dark", themes.choice.value.id)
        shot("10-forest")
        compose.onNodeWithText("All themes").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("theme.x-raspberry-dark").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Raspberry · Dark").assertExists()
        compose.onNodeWithTag("customize.dark").assertExists()
    }

    @Test fun theViewAndWorkingStepsAreKeptOnThisPhone() {
        show()
        scrollTo("mode.switch.detailed")
        compose.onNodeWithTag("mode.switch.detailed").performClick()
        compose.waitForIdle()
        assertEquals(true, prefs.get(EXPERT_MODE))
        compose.onNodeWithText("Visible controls and monitors").performScrollTo().performClick()
        assertEquals("settings/simple", opened.last())

        // Smart: the chat about code is open, the other folded.
        scrollTo("customize.steps.again")
        compose.onNodeWithTag("customize.steps.chat.coding.open").assertExists()
        compose.onNodeWithTag("customize.steps.chat.other.folded").assertExists()
        shot("11-steps-smart")
        compose.onNodeWithTag("customize.steps.show").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(WorkingSteps.SHOW, prefs.get(WORKING_STEPS))
        compose.onNodeWithTag("customize.steps.chat.other.open").assertExists()
        scrollTo("customize.steps.again")
        shot("12-steps-show")
        compose.onNodeWithTag("customize.steps.fold").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(WorkingSteps.FOLD, prefs.get(WORKING_STEPS))
        compose.onNodeWithTag("customize.steps.chat.coding.folded").assertExists()
        scrollTo("customize.steps.again")
        shot("13-steps-fold")
        compose.onNodeWithTag("customize.steps.again").performClick()
        compose.waitForIdle()
    }

    @Test fun skillsListTheComputers() {
        show()
        compose.onNodeWithTag("customize.Skills").performClick()
        compose.waitUntil(5_000) { texts("review-pr").isNotEmpty() }
        compose.onNodeWithText("Use /name in a chat to run a skill.", substring = true).assertExists()
        compose.onNodeWithText("release-notes").assertExists()
        shot("14-skills")
    }

    @Test fun skillsSayWhenTheComputerIsNotConnected() {
        online = false
        show()
        compose.onNodeWithTag("customize.Skills").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Connect your computer to see its skills."), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        shot("15-skills-offline")
    }

    private fun shot(name: String) {
        // The test's clock stands still while nothing is asked of it: let what is playing finish.
        compose.mainClock.advanceTimeBy(5_000)
        compose.waitForIdle()
        Thread.sleep(400)
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("No screenshot for $name")
        val dir = File(ApplicationProvider.getApplicationContext<NekkoApp>().getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "customize-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
