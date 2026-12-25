package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.remember
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performImeAction
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.components.NextUpPanelHost
import com.nekko.android.ui.screens.ChatScreen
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
 * The glass side panel (#4274) over a fake computer's chat list: the pill opens it with every
 * destination, Extras and the account open in place, Back and a tap beside it close it, and Chats
 * lists 10 then Show more. Screenshots in `evidence/side-panel-*.png`.
 */
class SidePanelDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val routes = CopyOnWriteArrayList<String>()
    private val notebookWrites = CopyOnWriteArrayList<String>()
    private val pins = CopyOnWriteArrayList<String>()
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
            Channels.SESSION_GET -> WireJson.parseToJsonElement("""{"id":"c1","title":"Chat number 1","messages":[{"id":"u","role":"user","content":"Review the release notes."}]}""")
            Channels.NOTEBOOK_GET, Channels.NOTEBOOK_UPDATE -> WireJson.parseToJsonElement("""{"todos":[{"id":"t1","text":"Review release notes","done":false,"createdAt":1793923200000,"updatedAt":1793923200000}],"notes":[]}""")
            Channels.WORKSPACE_LIST -> WireJson.parseToJsonElement("[]")
            Channels.SETTINGS_GET -> WireJson.parseToJsonElement("""{"chatPaneAction":"complete"}""")
            else -> JsonNull
        }
        override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
            if (channel == Channels.SESSION_SET_OPTIONS) pins += args.last().toString()
            if (channel == Channels.NOTEBOOK_UPDATE) notebookWrites += args.last().toString()
            return answer(channel)
        }
        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel)
    }

    private fun show(chats: Int, dark: Boolean, conversation: Boolean = false) {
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
                NextUpPanelHost(repo) {
                    if (conversation) {
                        ChatScreen(remember { ChatViewModel("c1", repo, null, prefs) }, initialDraft = "Keep this unsent draft", onBack = {})
                    } else {
                        ChatsScreen(repo, onOpenChat = {}, onNewChat = {}, onPair = {}, onComputers = {}, onSettings = {}, phonePrefs = prefs, onRoute = { routes += it })
                    }
                }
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

    @Test fun reachesEveryDestinationAndClosesWithBack() {
        show(chats = 3, dark = true)
        open()
        for (tag in listOf("chats.menu.search", "panel.new", "panel.automations", "panel.library", "panel.code", "panel.more", "chats.menu.account", "chats.menu.settings")) {
            assertTrue("$tag in the panel", has(tag))
        }
        assertTrue("Next up is not in the left sidebar", !has("panel.nextUp"))
        assertEquals("three chats", 3, count("panel.recent"))
        for (tag in listOf("chats.menu.pullRequests", "computer.logs", "computer.files")) assertTrue("$tag stays inside Code until it opens", !has(tag))
        val tops = listOf("panel.chats", "panel.automations", "panel.library", "panel.code").map { compose.onAllNodesWithTag(it).onFirst().fetchSemanticsNode().boundsInRoot.top }
        assertEquals("Chats, Automations, Library, Code", tops.sorted(), tops)
        shot("dark-open")

        compose.onAllNodesWithTag("panel.code").onFirst().performClick()
        settle()
        for (tag in listOf("chats.menu.pullRequests", "computer.logs", "computer.files")) assertTrue("$tag in Code", has(tag))
        assertEquals("Code is remembered", "true", store["side_panel_code"])
        assertEquals("Automations is not also under Code", 1, count("panel.automations"))
        assertTrue("Extras stays closed on its own", !has("panel.connectors"))
        compose.onAllNodesWithTag("computer.files").onFirst().performClick()
        settle()
        assertEquals("Files opens the file browser", listOf("settings/files"), routes.toList())
        routes.clear()
        open()
        assertTrue("Code stays open", has("computer.files"))
        compose.onAllNodesWithTag("panel.code").onFirst().performClick()
        settle()
        assertTrue("Code folds back", !has("computer.files"))

        compose.onAllNodesWithTag("panel.more").onFirst().performClick()
        settle()
        assertTrue("Extras opens in place", has("panel.connectors"))
        assertEquals("Extras is remembered", "true", store["side_panel_more"])
        compose.onAllNodesWithTag("chats.menu.account").onFirst().performClick()
        settle()
        assertTrue("the account's rows", has("chats.menu.account.usage"))
        shot("dark-more-account")

        compose.onAllNodesWithTag("panel.connectors").onFirst().performClick()
        settle()
        assertEquals("Connectors opens its route", listOf("settings/connectors"), routes.toList())
        assertTrue("Logs is not in Extras", !has("computer.logs"))
        assertTrue("the panel closed", !has("panel.chats"))

        open()
        Espresso.pressBack()
        settle()
        assertTrue("Back closes it", !has("panel.chats"))
    }

    @Test fun chatsShowTenThenShowMoreAndATapBesideCloses() {
        show(chats = 14, dark = false)
        open()
        assertEquals("ten chats", 10, count("panel.recent"))
        assertTrue("Show more", has("panel.showMore"))
        shot("light-open")
        compose.onAllNodesWithTag("panel.showMore").onFirst().performScrollTo().performClick()
        settle()
        assertEquals("all fourteen", 14, count("panel.recent"))
        assertTrue("no more to show", !has("panel.showMore"))
        compose.onAllNodesWithTag("panel.close").onFirst().performClick()
        settle()
        assertTrue("a tap beside it closes it", !has("panel.chats"))
    }

    /** Swiping a chat right (#4684): a short swipe opens the panel and pins nothing, a long one pins; beside the chats it opens too. */
    @Test fun swipingAChatRightOpensThePanelThenPins() {
        show(chats = 14, dark = true)
        if (compose.onAllNodes(hasText("Chat number 2")).fetchSemanticsNodes().isEmpty()) {
            // Every chat is done, and Done starts folded; Show more lists the older ones.
            compose.onAllNodesWithTag("chats.group").onFirst().performClick()
            settle()
            if (compose.onAllNodes(hasText("Chat number 2")).fetchSemanticsNodes().isEmpty()) compose.onAllNodes(hasText("Show", substring = true)).onFirst().performClick()
            settle()
        }
        val row = compose.onAllNodes(hasText("Chat number 2")).onFirst()
        fun hold(dp: Float) = row.performTouchInput {
            down(Offset(width * 0.2f, centerY))
            repeat(20) { moveBy(Offset(dp * density / 20, 0f)); advanceEventTime(16) }
            advanceEventTime(200)
        }
        // The touch slop takes the first few dp.
        hold(100f)
        shot("swipe-menu")
        row.performTouchInput { moveBy(Offset.Zero); up() }
        settle()
        assertTrue("the first stage opens the panel", has("panel.chats"))
        assertEquals("and pins nothing", 0, pins.size)
        Espresso.pressBack()
        settle()

        hold(190f)
        shot("swipe-pin")
        row.performTouchInput { moveBy(Offset.Zero); up() }
        compose.waitUntil(5_000) { pins.isNotEmpty() }
        settle()
        assertTrue("the second stage leaves the panel closed", !has("panel.chats"))
        assertEquals(1, pins.size)

        compose.onAllNodesWithTag("chats.group").onFirst().performTouchInput { swipeRight(startX = width * 0.2f, endX = width * 0.9f) }
        settle()
        assertTrue("a swipe beside the chats opens it", has("panel.chats"))
    }

    @Test fun nextUpFromTheListKeepsTheRouteAndCanEdit() {
        show(chats = 14, dark = false)
        val list = compose.onNodeWithTag("chats.list")
        list.performTouchInput { swipe(Offset(width * 0.55f, centerY), Offset(width * 0.2f, centerY)) }
        assertTrue("a center swipe doesn't take the right gutter", !has("nextUp.panel"))
        openFromRight("chats.list")
        compose.onNodeWithContentDescription("Close Next up").assertIsDisplayed()
        compose.waitUntil(5_000) { has("nextUp.todo.t1") }
        shot("next-up-over-list")

        compose.onNodeWithText("Review release notes").performClick()
        compose.onNodeWithTag("nextUp.todo.field").performTextReplacement("Review the release notes today")
        compose.onNodeWithTag("nextUp.todo.field").performImeAction()
        compose.waitUntil(5_000) { notebookWrites.isNotEmpty() }
        assertTrue(notebookWrites.single().contains("Review the release notes today"))
        compose.onNodeWithTag("nextUp.close").performClick()
        list.assertIsDisplayed()
        assertTrue(routes.isEmpty())
        assertTrue(pins.isEmpty())
    }

    @Test fun nextUpOverAConversationKeepsTheDraftAcrossDismissals() {
        show(chats = 3, dark = false, conversation = true)
        compose.onNodeWithText("Keep this unsent draft").assertIsDisplayed()
        openFromRight("chat.transcript")
        compose.waitUntil(5_000) { has("nextUp.todo.t1") }
        shot("next-up-over-conversation")
        compose.onNodeWithTag("nextUp.list").performTouchInput {
            swipe(Offset(width * 0.2f, height * 0.75f), Offset(width * 0.8f, height * 0.75f))
        }
        compose.onNodeWithText("Keep this unsent draft").assertIsDisplayed()

        compose.onNodeWithContentDescription("Open Next up").performClick()
        compose.onNodeWithTag("nextUp.panel").assertIsDisplayed()
        compose.onRoot().performTouchInput { click(Offset(8 * density, centerY)) }
        compose.onNodeWithText("Keep this unsent draft").assertIsDisplayed()

        compose.onNodeWithContentDescription("Open Next up").performClick()
        Espresso.pressBack()
        compose.onNodeWithText("Keep this unsent draft").assertIsDisplayed()
    }

    private fun openFromRight(tag: String) {
        compose.onNodeWithTag(tag).performTouchInput {
            swipe(Offset(width - 36 * density, height * 0.65f), Offset(width * 0.45f, height * 0.65f))
        }
        compose.onNodeWithTag("nextUp.panel").assertIsDisplayed()
    }

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(500)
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
        File(dir, "side-panel-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
