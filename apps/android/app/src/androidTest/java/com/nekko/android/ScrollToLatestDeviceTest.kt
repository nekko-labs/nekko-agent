package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Block
import com.nekko.protocol.Channels
import com.nekko.protocol.Events
import com.nekko.protocol.OfflineFiles
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Matched idle history captures: pass -e nekkoRevision before for the baseline. */
@RunWith(AndroidJUnit4::class)
class ScrollToLatestDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val computer = FakeComputer()
    private lateinit var vm: ChatViewModel
    private val args = InstrumentationRegistry.getArguments()
    private val revision = args.getString("nekkoRevision") ?: "after"
    private val device = args.getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')
    private val before get() = revision == "before"

    @After fun tearDown() { scope.cancel() }

    @Test fun historyAndFollow() {
        open()
        if (before) {
            // The base can open one item short when the composer grows. Establish the same
            // starting point explicitly on the base, without changing its application code.
            compose.waitUntil(15_000) { visibleText("Project update") }
            compose.onNode(hasScrollToIndexAction()).performScrollToIndex(28)
        } else {
            compose.waitUntil(15_000) { visibleText("Latest saved reply") && atBottom() }
            compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
        }
        settle()
        // The list starts behind the header, which takes its own touches: swipe from the visible chat.
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown(startY = height * 0.3f, durationMillis = 500) }
        settle()
        // Reset to the same idle history viewport after a real drag has unpinned the list.
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(12)
        settle()
        if (!before) compose.onNodeWithTag("chat.scrollToLatest").assertIsDisplayed()
        shot("history")
        // A line part way under the header: it blurs and fades there, with no straight edge (-e nekkoDark true for Dusk).
        compose.onNode(hasScrollToIndexAction()).performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 60f) }
        settle()
        shot("under-header")
        // Leave time for an externally started adb screenrecord to capture the idle state.
        if (args.getString("nekkoRecordMotion") == "true") Thread.sleep(1_500)
        if (before) return

        val position = scrollAxis()?.value?.invoke()
        computer.stream("First live update. ")
        compose.waitUntil(10_000) { vm.ui.value.blocks.any { it is Block.Assistant && "First live update" in it.text } }
        settle()
        assertEquals(position, scrollAxis()?.value?.invoke())
        compose.onNodeWithTag("chat.scrollToLatest").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { visibleText("First live update") && atBottom() && !hasPill() }
        compose.onNode(hasText("First live update", substring = true)).assertIsDisplayed()

        // A long live delta forces the end of the new reply beyond the old viewport.
        computer.stream((1..24).joinToString(" ") { "Streaming update $it with more details." } + " FOLLOWED_END")
        compose.waitUntil(10_000) { visibleText("FOLLOWED_END") && atBottom() }
        compose.onNode(hasText("FOLLOWED_END", substring = true)).assertIsDisplayed()
        compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()

        // Return to history, then come back by hand rather than using the pill.
        compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown(startY = height * 0.3f, durationMillis = 500) }
        settle()
        compose.onNodeWithTag("chat.scrollToLatest").assertIsDisplayed()
        for (attempt in 1..16) {
            if (!hasPill()) break
            compose.onNode(hasScrollToIndexAction()).performTouchInput {
                // Start above the floating control, with a short slow swipe so ending at the
                // bottom does not trigger the separate pull-up-to-refresh gesture.
                swipeUp(startY = height * 0.72f, endY = height * 0.62f, durationMillis = 400)
            }
            settle()
        }
        compose.waitUntil(10_000) { !hasPill() && atBottom() }
        compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
        compose.onNode(hasText("FOLLOWED_END", substring = true)).assertIsDisplayed()

        // A scroll action exposed to accessibility also detaches, without a touch drag.
        compose.onNode(hasScrollToIndexAction()).performSemanticsAction(SemanticsActions.ScrollBy) {
            it(0f, -450f)
        }
        compose.waitUntil(10_000) { hasPill() && !atBottom() }
        compose.onNodeWithTag("chat.scrollToLatest").assertIsDisplayed()
    }

    /** Long turns fold to a line, so a page can add almost nothing: scrolling alone still reaches the first prompt (#6223). */
    @Test fun scrollingBackThroughLongTurnsReachesTheFirstPrompt() {
        computer.longTurns = true
        open()
        compose.waitUntil(15_000) { visibleText("Result 5.12") }
        settle()
        var swipes = 0
        while (swipes < 40 && !visibleText("Request 1:")) {
            compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeDown(startY = height * 0.3f, durationMillis = 300) }
            settle()
            swipes += 1
            if (swipes == 3) shot("long-turns-scrolling")
        }
        shot("long-turns-first")
        if (before) return
        assertEquals("after $swipes swipes, with no button pressed", true, visibleText("Request 1:"))
    }

    @Test fun emptyChatHasNoPill() {
        computer.empty = true
        open()
        compose.waitUntil(10_000) { visibleText(compose.activity.getString(R.string.chats_chat_empty)) }
        settle()
        if (!before) compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
    }

    private fun open() {
        val repo = ComputersRepository(
            store = MemoryStore(),
            remotes = { config, _ -> computer.remote(config) },
            scope = scope,
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
            offlineFiles = object : OfflineFiles {
                private val map = ConcurrentHashMap<String, JsonElement>()
                override fun load(computerId: String, name: String) = map["$computerId/$name"]
                override fun save(computerId: String, name: String, value: JsonElement) { map["$computerId/$name"] = value }
                override fun remove(computerId: String) { map.keys.removeAll { it.startsWith("$computerId/") } }
            },
        )
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            repo.load()
        }
        vm = ChatViewModel("s1", repo, null, null)
        compose.setContent { NekkoTheme(dark = args.getString("nekkoDark") == "true") { ChatScreen(vm, onBack = {}) } }
    }

    private fun visibleText(text: String) = compose.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    private fun scrollAxis() = compose.onAllNodes(hasScrollToIndexAction()).fetchSemanticsNodes()
        .singleOrNull()?.config?.getOrNull(SemanticsProperties.VerticalScrollAxisRange)
    private fun atBottom() = scrollAxis()?.let { it.value() >= it.maxValue() - 0.01f } ?: false
    private fun hasPill() = compose.onAllNodes(hasTestTag("chat.scrollToLatest")).fetchSemanticsNodes().isNotEmpty()
    private fun settle() { compose.waitForIdle(); Thread.sleep(700); compose.waitForIdle() }

    private fun shot(name: String) {
        var bitmap: Bitmap? = null
        for (i in 0 until 10) {
            bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (bitmap != null) break
            Thread.sleep(300)
        }
        val image = bitmap ?: error("No screenshot for $name")
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "scroll-to-latest-$name-$revision-$device.png").outputStream().use {
            image.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        image.recycle()
    }

    private class MemoryStore : SecureStore {
        private val map = HashMap<String, String>()
        override suspend fun get(key: String) = map[key]
        override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
    }

    private class FakeComputer {
        var empty = false
        /** Five turns of 80 messages, nearly all tool steps: a page of them folds to one line. */
        var longTurns = false

        private fun page(before: Int, limit: Int) = buildJsonObject {
            val from = maxOf(0, before - limit)
            meta().forEach { (key, value) -> put(key, value) }
            put("omittedMessages", from)
            put("messages", buildJsonArray {
                for (i in from until before) add(buildJsonObject {
                    put("id", "m-$i")
                    val turn = i / 80 + 1
                    when {
                        i % 80 == 0 -> { put("role", "user"); put("content", "Request $turn: check the next part of the project.") }
                        i % 80 == 79 -> { put("role", "assistant"); put("content", (1..12).joinToString("\n\n") { "Result $turn.$it: this part of the project was checked and works as it should." }) }
                        i % 2 == 1 -> {
                            put("role", "assistant"); put("content", "")
                            put("toolCalls", buildJsonArray { add(buildJsonObject { put("id", "c-$i"); put("name", "read_file"); put("input", buildJsonObject { put("path", "notes.txt") }) }) })
                        }
                        else -> { put("role", "tool"); put("content", ""); put("toolResult", buildJsonObject { put("toolCallId", "c-${i - 1}"); put("output", "ok") }) }
                    }
                })
            })
        }
        private val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
        private fun meta() = buildJsonObject {
            put("id", "s1"); put("title", "Project notes"); put("providerId", "anthropic"); put("modelId", "claude-opus-4-7"); put("updatedAt", 1)
        }
        private fun answer(channel: String): JsonElement = when (channel) {
            Channels.SETTINGS_GET -> com.nekko.protocol.WireJson.parseToJsonElement("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","defaultChatMode":"guardrails"}""")
            Channels.SESSIONS_SUMMARIES -> buildJsonArray { add(meta()) }
            Channels.SESSION_GET -> buildJsonObject {
                put("id", "s1"); put("title", "Project notes"); put("providerId", "anthropic"); put("modelId", "claude-opus-4-7"); put("updatedAt", 30)
                put("queue", JsonArray(emptyList()))
                put("messages", buildJsonArray {
                    if (!empty) {
                        for (i in 1..28) add(buildJsonObject {
                            put("id", "m$i"); put("role", if (i % 2 == 0) "assistant" else "user")
                            put("content", if (i == 28) "Latest saved reply" else "Project update $i: reviewing the details and next steps for this work.")
                            put("createdAt", i)
                        })
                    }
                })
            }
            Channels.CHAT_PENDING -> buildJsonObject { }
            Channels.WORKSPACE_LIST -> JsonArray(emptyList())
            else -> JsonNull
        }
        fun stream(delta: String) {
            check(events.tryEmit(Events.AGENT_EVENT to buildJsonObject { put("type", "text"); put("sessionId", "s1"); put("delta", delta) }))
        }
        fun remote(config: RelayConfig): Remote = object : Remote {
            override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
            override val events = this@FakeComputer.events
            override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
            override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
            override fun close() { status.value = RelayStatus(RelayState.IDLE) }
            override fun nudge() {}
            override fun reconnect() {}
            override val sessionPages get() = longTurns
            override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
                if (channel != Channels.SESSION_PAGE) return answer(channel)
                val before = args.getOrNull(1)?.jsonPrimitive?.content ?: return page(400, 40)
                delay(400)
                return page(before.removePrefix("m-").toInt(), args[2].jsonPrimitive.int)
            }
            override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel)
        }
    }
}
