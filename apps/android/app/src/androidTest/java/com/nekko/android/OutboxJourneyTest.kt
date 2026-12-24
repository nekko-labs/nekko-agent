package com.nekko.android

import androidx.compose.ui.test.assert

import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.hasText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.ChatsScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.data.ModelPick
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.WelcomedDevice
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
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
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Offline mode's drafts: what the message box holds is kept when the chat is left and opened
 * again with a new view model. The fake computer is ChatActionsTest's.
 *
 * Was: the chat's ⋮ (Chat mode, Rename, Pin, Complete) and the chat list's long-press (Pin, Rename),
 * over a real [ComputersRepository] whose computer is a fake keeping the chat's title, pin and
 * mode as `session:setOptions` left them. Each step is a whole-screen screenshot under the
 * app's external files (`evidence/`), named by device.
 */
@RunWith(AndroidJUnit4::class)
class OutboxJourneyTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val computer = FakeComputer()
    private val device = InstrumentationRegistry.getArguments().getString("nekkoDevice") ?: Build.MODEL.replace(' ', '_')

    @Test fun sentOfflineThenDelivered() {
        // The chat is read first, then the computer goes away: a chat that never loaded refuses
        // to queue text, since it could be an image chat (#2212).
        val repo = repo()
        val vm = ChatViewModel("s1", repo, null, null)
        compose.setContent { NekkoTheme(dark = false) { ChatScreen(vm, onBack = {}) } }
        compose.waitUntil(10_000) { computer.calls.contains(Channels.SESSION_GET) }
        settle()
        computer.online = false
        computer.goOffline()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("composer.sendsLater")).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput("Run the tests when you're back")
        settle()
        shot("outbox-1-offline")
        compose.onNode(hasContentDescription("Send when online")).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("outbox.waiting")).fetchSemanticsNodes().isNotEmpty() }
        settle()
        shot("outbox-2-waiting")
        assertEquals(1, repo.outbox.state.value.waiting.size)

        computer.online = true
        computer.goOnline()
        compose.waitUntil(15_000) { repo.outbox.state.value.items.isEmpty() }
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("outbox.waiting")).fetchSemanticsNodes().isEmpty() }
        settle()
        shot("outbox-3-delivered")
        assertEquals(1, computer.sends)
    }

    @Test fun newChatStartedOffline() {
        computer.online = false
        val repo = repo()
        var screen by mutableStateOf("new")
        compose.setContent {
            NekkoTheme(dark = false) {
                if (screen == "new") {
                    NewChatScreen(repo, onBack = {}, phonePick = ModelPick("anthropic", "claude-opus-4-7"), onPair = {}, onCreated = {}, onQueued = { screen = "chats" })
                } else {
                    ChatsScreen(repo, onOpenChat = {}, onNewChat = {}, onPair = {}, onComputers = {}, onSettings = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("newChat.offlineNote")).fetchSemanticsNodes().isNotEmpty() }
        val name = repo.state.value.active!!.name
        val context = compose.activity
        val status = context.getString(R.string.chats_run_on_state, name, context.getString(R.string.settings_state_offline))
        compose.onNode(hasTestTag("newChat.offlineNote")).assert(androidx.compose.ui.test.hasText(status))
        compose.onNode(hasTestTag("reconnect.draft"), useUnmergedTree = true).assertDoesNotExist()
        compose.onNode(hasTestTag("newChat.firstMessage")).performTextInput("Draft the release notes for 0.9")
        settle()
        shot("outbox-4-new-chat-offline")
        compose.onNode(hasTestTag("newChat.startWhenOnline")).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("chats.pendingNew")).fetchSemanticsNodes().isNotEmpty() }
        settle()
        shot("outbox-5-list-waiting")
        assertEquals(1, repo.outbox.state.value.pendingNewChats.size)

        computer.online = true
        computer.goOnline()
        compose.waitUntil(15_000) { repo.outbox.state.value.items.isEmpty() }
        assertEquals(1, computer.creates)
        assertEquals(1, computer.sends)
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("chats.pendingNew")).fetchSemanticsNodes().isEmpty() }
    }

    /**
     * #5670: the picked configuration and its Approvals stay with the draft, and with the chat that waits for the computer.
     * With `-e nekkoRevision before`, over an older build of the app, it only takes its two pictures.
     */
    @Test fun aPickedConfigurationStaysWithTheDraftAndTheWaitingChat() {
        computer.savedModes = SAVED
        val repo = repo()
        var screen by mutableStateOf("new")
        compose.setContent {
            NekkoTheme(dark = false) {
                when (screen) {
                    "new" -> NewChatScreen(repo, onBack = {}, phonePick = ModelPick("anthropic", "claude-opus-4-7"), onPair = {}, onCreated = {}, onQueued = { screen = "sent" })
                    else -> androidx.compose.material3.Text("Away")
                }
            }
        }
        fun chipSays(name: String) = compose.waitUntil(10_000) {
            compose.onAllNodes(hasTestTag("newChat.configurations") and androidx.compose.ui.test.hasAnyDescendant(hasText(name)), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        chipSays("Everyday")
        compose.onNodeWithTag("newChat.configurations").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("newChat.configuration.reviews").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("newChat.configuration.reviews").performClick()
        settle()
        androidx.test.espresso.Espresso.pressBack()
        chipSays("Reviews")

        // Away and back: still Reviews, not the starred one.
        screen = "away"
        settle()
        val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"
        val revision = if (before) "before" else "after"
        screen = "new"
        chipSays(if (before) "Everyday" else "Reviews")
        settle()
        shot("draft-configuration-back-$revision")

        // The computer goes away: the same choice, and the chat waits with it.
        computer.online = false
        computer.goOffline()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.firstMessage").fetchSemanticsNodes().isNotEmpty() }
        if (!before) chipSays("Reviews")
        compose.onNodeWithTag("newChat.firstMessage").performTextInput("Review the release notes")
        settle()
        shot("draft-configuration-offline-$revision")
        if (before) return
        compose.onNodeWithTag("newChat.startWhenOnline").performClick()
        compose.waitUntil(5_000) { screen == "sent" }
        val waiting = repo.outbox.state.value.pendingNewChats.single().newChat!!
        assertEquals("reviews" to "ask", waiting.savedModeId to waiting.mode)

        computer.online = true
        computer.goOnline()
        compose.waitUntil(15_000) { repo.outbox.state.value.items.isEmpty() }
        assertEquals(listOf(listOf("s1", "reviews")), computer.applied.toList())
        assertEquals("ask", computer.modes.last())
        assertEquals(1, computer.sends)

        // Sent: the next new chat starts in the starred one again.
        screen = "new"
        chipSays("Everyday")
    }

    /**
     * #5724: New chat's Advanced has the rows an open chat has. What is changed there stays with the draft, waits with the
     * chat for the computer, and is what the computer is asked for. With `-e nekkoRevision before` it only takes its picture.
     */
    @Test fun advancedSettingsStayWithTheDraftAndReachTheStartedChat() {
        computer.savedModes = SAVED + LISTS
        computer.workspaces = """[{"id":"app","name":"nekko-agent","path":"/code/nekko-agent"},{"id":"site","name":"website","path":"/code/website"}]"""
        val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"
        val prefs = ApplicationProvider.getApplicationContext<NekkoApp>().phonePrefs
        prefs.set(com.nekko.android.monitors.EXPERT_MODE, true)
        val repo = repo()
        var screen by mutableStateOf("new")
        compose.setContent {
            NekkoTheme(dark = false) {
                androidx.compose.runtime.CompositionLocalProvider(com.nekko.android.ui.simple.LocalSimple provides com.nekko.android.ui.simple.rememberSimpleView(prefs)) {
                    if (screen == "new") NewChatScreen(repo, onBack = {}, phonePick = ModelPick("anthropic", "claude-opus-4-7"), onPair = {}, onCreated = {}, onQueued = { screen = "sent" })
                    else androidx.compose.material3.Text("Away")
                }
            }
        }
        fun shown(tag: String) = compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        fun gone(tag: String) = compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty() }
        fun switch(row: String) = compose.onNode(androidx.compose.ui.test.isToggleable() and androidx.compose.ui.test.hasAnyAncestor(hasTestTag(row)), useUnmergedTree = true)
        fun back() { androidx.test.espresso.Espresso.pressBack(); settle() }
        compose.waitUntil(10_000) { repo.state.value.pcSettings.savedModes != null && repo.state.value.workspaces.size == 2 }
        shown("newChat.configurations")
        compose.onNodeWithTag("newChat.configurations").performClick()
        shown("newChat.device")
        settle()
        shot("new-chat-advanced-1-${if (before) "before" else "after"}")
        if (before) return

        for (row in listOf("newChat.device", "mode.adv.worktree", "mode.adv.folders", "mode.adv.memory", "mode.adv.skills", "mode.adv.prompts", "mode.adv.incognito", "mode.adv.readOtherChats",
            "mode.adv.internet", "run.disabledTools", "mode.adv.mcp", "mode.adv.connectors", "mode.adv.orchestration", "mode.adv.codeMode")) compose.onNodeWithTag(row).assertExists(row)
        switch("mode.adv.worktree").performScrollTo().performClick()
        compose.onNodeWithTag("mode.adv.folders").performScrollTo().performClick()
        shown("mode.adv.foldersSheet")
        compose.onNodeWithTag("newChat.folder").performClick()
        shown("newChat.folder.app")
        compose.onNodeWithTag("newChat.folder.app").performClick()
        compose.onNodeWithTag("folders.add").performClick()
        shown("chat.folders.list")
        settle()
        compose.onNodeWithText("website").performClick()
        compose.onNodeWithTag("chat.folders.add").performClick()
        shown("folders.site")
        settle()
        shot("new-chat-advanced-2-folders")
        back()
        gone("mode.adv.foldersSheet")
        switch("mode.adv.readOtherChats").performScrollTo().performClick()
        settle()
        shot("new-chat-advanced-3-privacy")
        compose.onNodeWithTag("mode.adv.mcp").performScrollTo().performClick()
        shown("mode.adv.switches")
        switch("switch.browser").performClick()
        settle()
        shot("new-chat-advanced-4-mcp")
        back()
        compose.onNodeWithTag("mode.adv.codeMode").performScrollTo()
        settle()
        shot("new-chat-advanced-5-approach")
        prefs.set(com.nekko.android.monitors.EXPERT_MODE, false)
        shown("mode.simple.also")
        settle()
        shot("new-chat-advanced-6-simple")
        prefs.set(com.nekko.android.monitors.EXPERT_MODE, true)
        back()

        // Away and back: the same choices, and the chip says the configuration was changed.
        screen = "away"
        settle()
        screen = "new"
        val chosen = repo.drafts.draft(com.nekko.protocol.DraftStore.NEW_CHAT)
        assertEquals(setOf("gitIsolation", "readOtherChats", "disabledMcpServers"), chosen.options.keys)
        assertEquals("app" to listOf("site"), chosen.workspaceId to chosen.supportingWorkspaceIds)
        shown("newChat.configurations")
        settle()
        shot("new-chat-advanced-7-chip")

        // The computer goes away: they wait with the chat, and all of them reach it.
        computer.online = false
        computer.goOffline()
        shown("newChat.firstMessage")
        compose.onNodeWithTag("newChat.firstMessage").performTextInput("Review the release notes")
        settle()
        compose.onNodeWithTag("newChat.startWhenOnline").performClick()
        compose.waitUntil(5_000) { screen == "sent" }
        val waiting = repo.outbox.state.value.pendingNewChats.single().newChat!!
        assertEquals(chosen.options, waiting.options)
        repo.outbox.sign = { channel, args -> computer.answer(channel, args) }
        repo.outbox.canAsk = { true }
        computer.online = true
        computer.goOnline()
        compose.waitUntil(15_000) { repo.outbox.state.value.items.isEmpty() }
        val sent = computer.patches.last()
        assertEquals(chosen.options, sent.filterKeys { it in chosen.options })
        assertEquals(listOf("site"), computer.folders)
        assertEquals(1, computer.sends)
    }

    /** #5670: a configuration deleted on the computer while its draft waited: the starred one, and New chat says so. */
    @Test fun aDeletedConfigurationFallsBackAndSaysSo() {
        computer.savedModes = SAVED
        val repo = repo()
        compose.waitUntil(10_000) { repo.state.value.pcSettings.savedModes != null }
        compose.runOnUiThread { repo.drafts.set(com.nekko.protocol.DraftStore.NEW_CHAT, com.nekko.protocol.Draft("Later", savedModeId = "gone")) }
        compose.setContent { NekkoTheme(dark = false) { NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = {}) } }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.configurationGone").fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasTestTag("newChat.configurations") and androidx.compose.ui.test.hasAnyDescendant(hasText("Everyday")), useUnmergedTree = true).assertExists()
        settle()
        shot("draft-configuration-gone-after")
    }

    @Test fun readOfflineFromTheSavedCopy() {
        val repo = repo()
        var open by mutableStateOf(1)
        compose.setContent {
            NekkoTheme(dark = false) {
                key(open) { if (open > 0) ChatScreen(remember { ChatViewModel("s1", repo, null, null) }, onBack = {}) }
            }
        }
        compose.waitUntil(10_000) { "s1" in repo.transcripts.chatIds }
        open = 0
        settle()
        // The computer goes away; the chat opens again from the phone's copy, at once.
        computer.online = false
        computer.goOffline()
        open = 2
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("chat.savedCopy")).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("Done: 14 notes in 4 areas. I removed 3 duplicates.")).fetchSemanticsNodes().isNotEmpty() }
        settle()
        shot("offline-read-saved-copy")
    }

    private fun repo(): ComputersRepository {
        val repo = ComputersRepository(
            store = MemoryStore(),
            remotes = { config, _ -> computer.remote(config) },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main),
            deviceName = { "Pixel" },
            deriveKey = { _, _ -> ByteArray(32) },
            offlineFiles = object : com.nekko.protocol.OfflineFiles {
                val map = java.util.concurrent.ConcurrentHashMap<String, kotlinx.serialization.json.JsonElement>()
                override fun load(computerId: String, name: String) = map["$computerId/$name"]
                override fun save(computerId: String, name: String, value: kotlinx.serialization.json.JsonElement) { map["$computerId/$name"] = value }
                override fun remove(computerId: String) { map.keys.removeAll { it.startsWith("$computerId/") } }
                override fun removeFile(computerId: String, name: String) { map.remove("$computerId/$name") }
            },
        )
        // Keep recent chats to read offline (on by default in the app).
        repo.setKeepTranscripts(true)
        runBlocking {
            val id = repo.pair(testPairing())
            repo.rename(id, "Studio Mac")
            // The list draws once the repository has read its computers.
            repo.load()
        }
        return repo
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
        File(dir, "$name-$device.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        const val LISTS = """,
            "mcpServers":[{"id":"files","name":"Files","enabled":true},{"id":"browser","name":"Browser","enabled":true}],
            "connectors":[{"kind":"github","connected":true},{"kind":"linear","connected":true}],
            "prompts":[{"id":"tests","name":"Run the tests","body":"Run the full test suite before you finish."}]"""
        const val SAVED = """,
            "savedModes":[
              {"id":"everyday","name":"Everyday","icon":"bolt","options":{"executionMode":"worktree","mode":"guardrails","offline":false,"incognito":false,"disabledTools":[]}},
              {"id":"reviews","name":"Reviews","icon":"shield","options":{"executionMode":"worktree","mode":"ask","offline":false,"incognito":false,"disabledTools":[]}}
            ],"defaultSavedModeId":"everyday""""
    }

    private class MemoryStore : SecureStore {
        private val map = HashMap<String, String>()
        override suspend fun get(key: String) = map[key]
        override suspend fun set(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
    }

    /** One chat, whose title, pin and mode follow `session:setOptions`; the computer's default mode is Guardrails. */
    private class FakeComputer {
        val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
        @Volatile var title = "Tidy the release notes"
        @Volatile var pinned = false
        @Volatile var mode: String? = null
        @Volatile var online = true
        @Volatile var sends = 0
        @Volatile var creates = 0
        /** The computer's saved configurations, as they follow in `settings:get`; empty for an older computer. */
        @Volatile var savedModes = ""
        /** Every `session:setOptions` patch, and the other folders the chat was given (#5724). */
        val patches = java.util.concurrent.CopyOnWriteArrayList<Map<String, JsonElement>>()
        @Volatile var folders: List<String> = emptyList()
        @Volatile var workspaces = "[]"
        val applied = java.util.concurrent.CopyOnWriteArrayList<List<String>>()
        val modes = java.util.concurrent.CopyOnWriteArrayList<String>()
        val ids = java.util.concurrent.CopyOnWriteArrayList<String>()
        private var live: MutableStateFlow<RelayStatus>? = null
        fun goOnline() { live?.value = RelayStatus(RelayState.ONLINE) }
        fun goOffline() { live?.value = RelayStatus(RelayState.OFFLINE) }

        private fun json(s: String): JsonElement = com.nekko.protocol.WireJson.parseToJsonElement(s)

        private fun meta() = buildJsonObject {
            put("id", "s1")
            put("title", title)
            put("providerId", "anthropic")
            put("modelId", "claude-opus-4-7")
            put("updatedAt", 1)
            put("pinned", pinned)
            mode?.let { put("mode", it) }
            put("clientMessageIds", JsonArray(ids.map { kotlinx.serialization.json.JsonPrimitive(it) }))
        }

        private fun session() = buildJsonObject {
            meta().forEach { (k, v) -> put(k, v) }
            put("queue", JsonArray(emptyList()))
            put("messages", buildJsonArray {
                add(buildJsonObject { put("id", "u"); put("role", "user"); put("content", "Group the release notes by area and drop the duplicates.") })
                add(buildJsonObject { put("id", "a"); put("role", "assistant"); put("content", "Done: 14 notes in 4 areas. I removed 3 duplicates.") })
            })
        }

        fun answer(channel: String, args: List<JsonElement>): JsonElement {
            calls += channel
            return when (channel) {
                Channels.SETTINGS_GET -> json("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","defaultChatMode":"guardrails","chatPaneAction":"complete"$savedModes}""")
                Channels.SAVED_MODES_APPLY -> {
                    applied += args.map { it.jsonPrimitive.content }
                    session()
                }
                Channels.SESSIONS_SUMMARIES -> buildJsonArray { add(meta()) }
                Channels.SESSION_GET -> session()
                Channels.SESSION_SET_OPTIONS -> {
                    val patch = args[1].jsonObject
                    patches += patch
                    patch["title"]?.let { title = it.jsonPrimitive.content }
                    patch["pinned"]?.let { pinned = it.jsonPrimitive.content == "true" }
                    patch["mode"]?.let { mode = it.jsonPrimitive.content; modes += it.jsonPrimitive.content }
                    session()
                }
                Channels.SESSION_CREATE -> {
                    creates++
                    buildJsonObject { put("id", "s1"); put("messages", JsonArray(emptyList())) }
                }
                Channels.CHAT_SEND -> {
                    sends++
                    args[0].jsonObject["clientMessageId"]?.jsonPrimitive?.content?.let { ids += it }
                    JsonNull
                }
                Channels.SESSION_SET_SUPPORTING_WORKSPACES -> { folders = (args[1] as JsonArray).map { it.jsonPrimitive.content }; session() }
                Channels.WORKSPACE_LIST -> json(workspaces)
                else -> JsonNull
            }
        }

        fun remote(config: RelayConfig): Remote = object : Remote {
            override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
            override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
            override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
            override fun connect() {
                live = status
                status.value = RelayStatus(if (online) RelayState.ONLINE else RelayState.OFFLINE)
            }
            override fun close() { status.value = RelayStatus(RelayState.IDLE) }
            override fun nudge() {}
            override fun reconnect() {}
            override suspend fun call(channel: String, vararg args: JsonElement) = answer(channel, args.toList())
            override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = answer(channel, args.toList())
        }
    }
}
