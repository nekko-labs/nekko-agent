package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.ChatsScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * What a chat is watching, above its message box and in the chat list's long-press, and
 * cancelling it (the iPhone's `WatchersTests`), against a fake computer that ends Nekko's own
 * watches at once and Claude Code's a moment later. Screenshots in `evidence/watchers-*.png`;
 * [chatAtRest] and [listMenu] also run on the code before this change.
 */
class WatchersDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val now = System.currentTimeMillis()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val watches = MutableStateFlow(
        linkedMapOf(
            "w-pr" to """{"id":"w-pr","kind":"pr","url":"https://github.com/example/project/pull/555","status":"active","deadlineAt":${now + 42 * 60_000 + 30_000},"auto":true,"checks":"pending"}""",
            "w-timer" to """{"id":"w-timer","kind":"timer","status":"active","deadlineAt":${now + 18 * 60_000 + 30_000}}""",
            "toolu_1" to """{"id":"toolu_1","kind":"background","name":"Wait for the deploy to finish","status":"active","startedAt":${now - 12 * 60_000},"deadlineAt":0}""",
        ) as Map<String, String>,
    )
    private var fails = false
    /** Claude Code says its task ended once this completes; by itself unless a test holds it. */
    private var ended = CompletableDeferred(Unit)

    private suspend fun answer(channel: String, args: List<JsonElement>): JsonElement = when (channel) {
        Channels.SESSION_GET -> json(
            """{"id":"ship","title":"Ship the release","providerId":"claude","modelId":"claude-opus-5-5","updatedAt":$now,"messages":[
                {"id":"q","role":"user","content":"Merge it when it's green and check the deploy"},
                {"id":"a","role":"assistant","content":"The PR is up and its checks are running. I'll merge it once they pass, then make sure the deploy goes through."}]}""",
        )
        Channels.SESSION_WATCHES -> json(watches.value.values.joinToString(",", "[", "]"))
        Channels.SESSIONS_SUMMARIES -> json(
            """[{"id":"ship","title":"Ship the release","modelId":"claude-opus-5-5","updatedAt":${now - 120_000},"exchangeCount":2,
                "activeWatchCount":${watches.value.keys.count { it.startsWith("w-") }},"backgroundWatchCount":${watches.value.keys.count { it == "toolu_1" }}},
                {"id":"week","title":"Plan the week","updatedAt":${now - 86_400_000},"exchangeCount":1}]""",
        )
        Channels.SESSION_CANCEL_WATCH -> {
            if (fails) error("The computer did not answer.")
            val id = args.last().jsonPrimitive.content
            delay(400)
            if (id == "toolu_1") scope.launch { ended.await(); watches.value -= id } else watches.value -= id
            JsonPrimitive(true)
        }
        else -> JsonNull
    }

    private fun json(s: String) = WireJson.parseToJsonElement(s)

    private fun remote(@Suppress("UNUSED_PARAMETER") config: RelayConfig): Remote = object : Remote {
        override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
        override val events = MutableSharedFlow<Pair<String, JsonElement>>()
        override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
        override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
        override fun close() { status.value = RelayStatus(RelayState.IDLE) }
        override fun nudge() {}
        override fun reconnect() {}
        override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel, args.toList())
        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel, args.toList())
    }

    private fun repo(): ComputersRepository {
        val repo = ComputersRepository(
            store = object : SecureStore {
                private val map = HashMap<String, String>()
                override suspend fun get(key: String) = map[key]
                override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
            },
            remotes = { config, _ -> remote(config) },
            scope = scope,
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
        )
        runBlocking { repo.rename(repo.pair(testPairing()), "Studio Mac"); repo.load() }
        return repo
    }

    private fun showChat(dark: Boolean) {
        val vm = ChatViewModel("ship", repo(), null)
        compose.setContent { NekkoTheme(dark = dark) { ChatScreen(vm, onBack = {}) } }
        compose.waitUntil(30_000) { compose.onAllNodesWithText("Merge it when", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        settle()
    }

    private fun showList(dark: Boolean = true): ComputersRepository {
        val repo = repo()
        compose.setContent { NekkoTheme(dark = dark) { ChatsScreen(repo, onOpenChat = {}, onNewChat = {}, onPair = {}, onComputers = {}, onSettings = {}) } }
        compose.waitUntil(30_000) { repo.state.value.summaries.isNotEmpty() }
        settle()
        return repo
    }

    @Test fun chatAtRest() { showChat(dark = true); shot("chat-dark") }
    @Test fun chatAtRestLight() { showChat(dark = false); shot("chat-light") }

    @Test fun openOneAndCancelIt() {
        showChat(dark = true)
        compose.onNodeWithTag("chat.watchers").assertTextContains("Watching 3 things").assertHeightIsAtLeast(48.dp).performClick()
        settle()
        shot("open-dark")
        assertEquals(3, count("chat.watcher"))
        compose.onAllNodesWithTag("chat.watcher")[0].performClick()
        settle()
        compose.onNodeWithText("example/project#555").assertExists()
        compose.onNodeWithTag("watcher.cancel").assertIsDisplayed()
        shot("pr-dark")
        compose.onNodeWithTag("watcher.cancel").performClick()
        compose.waitUntil(30_000) { count("watcher.cancel") == 0 && count("chat.watcher") == 2 }
        settle()
        // Claude Code's own: asked to stop, and gone only when it says so.
        ended = CompletableDeferred()
        compose.onAllNodesWithTag("chat.watcher")[1].performClick()
        settle()
        compose.onNodeWithText("Claude Code’s background watcher").assertExists()
        shot("background-dark")
        compose.onNodeWithTag("watcher.cancel").performClick()
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Cancelling…").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("still listed until Claude Code says it ended", 1, count("watcher.cancel"))
        ended.complete(Unit)
        compose.waitUntil(30_000) { count("watcher.cancel") == 0 && count("chat.watcher") == 1 }
        compose.onNodeWithTag("chat.watcher").assertTextContains("Watching Timer")
    }

    @Test fun aFailureSaysItIsStillWatching() {
        fails = true
        watches.value = watches.value.filterKeys { it == "w-pr" }
        showChat(dark = false)
        compose.onNodeWithTag("chat.watcher").assertTextContains("Watching PR #555").performClick()
        settle()
        compose.onNodeWithTag("watcher.cancel").performClick()
        compose.waitUntil(15_000) { count("watcher.failed") == 1 }
        compose.onNodeWithTag("watcher.failed").assertTextContains("The computer did not answer. It is still watching.", substring = true)
        compose.onNodeWithText("Try again").assertExists()
        settle()
        shot("failed-light")
    }

    @Test fun listMenu() {
        showList()
        press()
        shot("menu-dark")
    }

    @Test fun cancelFromTheList() {
        val repo = showList()
        press()
        assertEquals("Claude Code can still wake it", 0, count("chats.done"))
        compose.onNodeWithTag("chats.watchers").performClick()
        compose.waitUntil(15_000) { count("chats.watcher") == 3 }
        settle()
        shot("picker-dark")
        compose.onAllNodesWithTag("chats.watcher")[2].performClick()
        compose.waitUntil(30_000) { count("chats.watcher") == 2 }
        compose.onNodeWithText("Cancel", useUnmergedTree = true).performClick()
        // Only Nekko's own are left, so it can be marked done, which cancels both.
        compose.waitUntil(30_000) { repo.state.value.summaries.first { it.id == "ship" }.backgroundWatchCount == 0L }
        settle()
        press()
        shot("menu-done-dark")
        compose.onNodeWithTag("chats.done").performClick()
        compose.waitUntil(30_000) { repo.state.value.summaries.first { it.id == "ship" }.watching == 0L }
        assertTrue(watches.value.isEmpty())
        compose.onAllNodesWithText("Ship the release", useUnmergedTree = true).onFirst().assertExists()
    }

    private fun press() {
        compose.onAllNodesWithText("Ship the release", useUnmergedTree = true).onFirst().performTouchInput { longClick() }
        settle()
    }

    private fun count(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    private fun settle() {
        compose.waitForIdle()
        Thread.sleep(600)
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
        File(dir, "watchers-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
