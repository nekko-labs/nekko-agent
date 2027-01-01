package com.nekko.android

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.ui.theme.NekkoTheme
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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A chat's first message ends at the top with its reply under it (#5186), and a long chat's newest line rests just
 * past the middle, where a question opens in the space under it (#5613). Pass -e nekkoRevision before for the
 * baseline, which only takes the screenshots.
 */
@RunWith(AndroidJUnit4::class)
class ChatStartDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val computer = FakeComputer()
    private val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"

    @After fun tearDown() { scope.cancel() }

    @Test fun theFirstMessageLandsAtTheTop() {
        val repo = repo()
        var opened by mutableStateOf<String?>(null)
        compose.runOnUiThread { compose.activity.enableEdgeToEdge() }
        compose.setContent {
            NekkoTheme(dark = false) {
                val id = opened
                if (id == null) NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = { opened = it }, onQueued = {})
                else ChatScreen(remember { ChatViewModel(id, repo, null, null) }, onBack = {})
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasSetTextAction()).performTextInput(TYPED)
        settle()
        shot("start-typed")
        // Step the clock by hand: with it running free, the test rule skips to the end of the motion.
        compose.mainClock.autoAdvance = false
        compose.onNode(hasContentDescription(compose.activity.getString(R.string.chat_send))).performClick()
        val path = mutableListOf<Float>()
        var frame = 0
        while (!before && path.size < 24 && frame++ < 400) {
            compose.mainClock.advanceTimeBy(32)
            Thread.sleep(16)
            if (opened == null) continue
            val moving = hasText(TYPED, substring = true) and hasAnyAncestor(hasTestTag("chat.start"))
            val y = compose.onAllNodes(moving, useUnmergedTree = true).fetchSemanticsNodes().firstOrNull()?.positionInRoot?.y ?: continue
            path += y
            if (path.size % 2 == 0) shot("start-flight-%02d".format(path.size))
        }
        compose.mainClock.autoAdvance = true
        compose.waitUntil(15_000) { opened != null && (before || top("Higashiyama") != null) }
        settle()
        settle()
        shot("start-landed")
        if (before) return
        if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
            assertTrue("it moves up in one motion: $path", path.zipWithNext().all { (a, b) -> b <= a + 1f } && path.first() - path.last() > height() * 0.1f)
            assertTrue("through places in between: $path", path.distinct().size >= 5)
        }
        val sent = compose.onAllNodes(hasText(TYPED, substring = true)).fetchSemanticsNodes()
        assertTrue("the stand-in is gone", sent.size == 1)
        assertTrue("the message is at the top", sent.single().boundsInRoot.bottom < height() * 0.35f)
        assertTrue("the reply is under it", top("Higashiyama")!! > sent.single().boundsInRoot.top)
    }

    @Test fun theNewestLineRestsPastTheMiddleAndAQuestionUsesTheSpace() {
        computer.long = true
        val repo = repo()
        compose.setContent { NekkoTheme(dark = false) { ChatScreen(remember { ChatViewModel("s1", repo, null, null) }, onBack = {}) } }
        compose.waitUntil(15_000) { top("Latest saved reply") != null }
        settle()
        shot("rest-long")
        val resting = top("Latest saved reply")!!
        computer.ask()
        compose.waitUntil(10_000) { top("Which city first?") != null }
        settle()
        shot("rest-question")
        if (before) return
        assertTrue("just past the middle: $resting of ${height()}", resting > height() * 0.5f && resting < height() * 0.68f)
        assertTrue("the question opens under it", top("Which city first?")!! > resting)
        // This card is taller than the empty space, so the line gives way, but only by the difference.
        val card = compose.onNode(hasText("Submit")).fetchSemanticsNode().boundsInRoot.bottom - top("Skip")!!
        assertTrue("and uses the space first", resting - top("Latest saved reply")!! < card * 0.8f)
    }

    private fun top(text: String) = compose.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().firstOrNull()?.boundsInRoot?.top
    private fun height() = compose.activity.window.decorView.height
    private fun settle() { compose.waitForIdle(); Thread.sleep(700); compose.waitForIdle() }

    private fun repo(): ComputersRepository {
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
        return repo
    }

    private fun shot(name: String) {
        var bitmap: Bitmap? = null
        for (i in 0 until 10) {
            bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (bitmap != null) break
            Thread.sleep(300)
        }
        val image = bitmap ?: error("No screenshot for $name")
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "android-$name-${if (before) "before" else "after"}.png").outputStream().use {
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
        var long = false
        @Volatile private var sent: String? = null
        @Volatile private var clientId: String? = null
        fun ask() {
            check(events.tryEmit(Events.AGENT_EVENT to com.nekko.protocol.WireJson.parseToJsonElement(
                """{"type":"question","sessionId":"s1","request":{"callId":"q","questions":[{"id":"q1","question":"Which city first?","options":[{"label":"Kyoto"},{"label":"Osaka"}]}]}}""")))
        }
        private val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
        private fun meta() = buildJsonObject {
            put("id", "s1"); put("title", "Project notes"); put("providerId", "anthropic"); put("modelId", "claude-opus-4-7"); put("updatedAt", 1)
        }
        private fun answer(channel: String, args: List<JsonElement>): JsonElement = when (channel) {
            Channels.SESSION_CREATE -> buildJsonObject { put("id", "s1"); put("messages", JsonArray(emptyList())) }
            Channels.CHAT_SEND -> {
                val send = args[0].jsonObject
                clientId = send["clientMessageId"]?.jsonPrimitive?.content
                sent = TYPED
                JsonNull
            }
            Channels.SETTINGS_GET -> com.nekko.protocol.WireJson.parseToJsonElement("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","defaultChatMode":"guardrails"}""")
            Channels.SESSIONS_SUMMARIES -> buildJsonArray { add(meta()) }
            Channels.SESSION_GET -> buildJsonObject {
                put("id", "s1"); put("title", "Project notes"); put("providerId", "anthropic"); put("modelId", "claude-opus-4-7"); put("updatedAt", 30)
                put("queue", JsonArray(emptyList()))
                put("clientMessageIds", buildJsonArray { clientId?.let { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
                put("messages", buildJsonArray {
                    if (long) for (i in 1..28) add(message("m$i", if (i % 2 == 0) "assistant" else "user", if (i == 28) "Latest saved reply" else "Project update $i: reviewing the details and next steps for this work."))
                    sent?.let {
                        add(message("first", "user", it))
                        add(message("reply", "assistant", "Start in Higashiyama before the crowds, then walk the Philosopher\u2019s Path to Ginkaku-ji."))
                    }
                })
            }
            Channels.PROVIDERS_LIST -> com.nekko.protocol.WireJson.parseToJsonElement("""[{"id":"anthropic","kind":"anthropic","label":"Claude API","enabled":true}]""")
            Channels.MODELS_LIST -> com.nekko.protocol.WireJson.parseToJsonElement("""[{"id":"claude-opus-4-7","name":"Claude Opus 4.7"}]""")
            Channels.CHAT_PENDING -> buildJsonObject { }
            Channels.WORKSPACE_LIST -> JsonArray(emptyList())
            else -> JsonNull
        }
        private fun message(id: String, role: String, text: String) = buildJsonObject { put("id", id); put("role", role); put("content", text); put("createdAt", 1) }
        fun remote(config: RelayConfig): Remote = object : Remote {
            override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
            override val events = this@FakeComputer.events
            override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
            override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
            override fun close() { status.value = RelayStatus(RelayState.IDLE) }
            override fun nudge() {}
            override fun reconnect() {}
            override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel, args.toList())
            override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel, args.toList())
        }
    }
}

private const val TYPED = "Plan a quiet weekend in Kyoto"
