package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.*
import com.nekko.android.monitors.EXPERT_MODE
import com.nekko.protocol.*
import com.nekko.android.lock.AppLock
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.AndroidMic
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * #5135: the 1a mode line and the Mode sheet with saved modes, in the real chat screen over a synthetic, memory-only
 * computer that keeps a saved list, the chat's settings and its `savedModeId` (no relay, credentials or microphone).
 * Runs on the base revision too (`-e nekkoRevision before`: the composer at rest and mid-reply, no saved modes there);
 * saves `evidence/modeline-<name>-<revision>.png`.
 */
class ModeLineDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val remote = ModeLineRemote()
    private val prefs = PhonePrefs(ModeLinePrefs())
    private val appLock = AppLock(true).apply { unlock() }
    private val stores = androidx.lifecycle.ViewModelStore()
    private val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"

    @After fun close() { stores.clear(); scope.cancel() }

    private fun open(advanced: Boolean = true, newChat: Boolean = false, dark: Boolean = false): ChatViewModel {
        prefs.set(EXPERT_MODE, advanced)
        val repo = ComputersRepository(ModeLineStore(), RemoteFactory { _, _ -> remote }, scope, { "Mode line fixture phone" },
            deriveKey = { _, _ -> ByteArray(32) }, changeSigner = SoftwareChangeSigner.generate(), offlineFiles = ModeLineFiles())
        runBlocking {
            repo.load()
            repo.pair(PairingLink("wss://relay.example.dev", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", pair = "ABC123",
                hostKey = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            remote.online()
        }
        compose.waitUntil(10_000) { repo.state.value.conn == RelayState.ONLINE && !repo.state.value.summariesLoading }
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("modeline", vm)
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.safeDrawingPadding()) {
                        if (newChat) NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = {})
                        else ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = false)
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { repo.state.value.workspaces.isNotEmpty() && (newChat || compose.onAllNodes(hasText("The settings page is tidy now.")).fetchSemanticsNodes().isNotEmpty()) }
        return vm
    }

    private fun tag(id: String) = compose.onNodeWithTag(id)
    private fun has(id: String) = compose.onAllNodesWithTag(id).fetchSemanticsNodes().isNotEmpty()
    private fun waitFor(id: String) = compose.waitUntil(8_000) { has(id) }
    private fun gone(id: String) = compose.waitUntil(8_000) { !has(id) }
    private fun lineText(): String = compose.onNodeWithTag("composer.modeLine.mode").fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription]

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(600)
        var bitmap: Bitmap? = null
        for (i in 0 until 10) {
            bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (bitmap != null) break
            Thread.sleep(300)
        }
        val revision = if (before) "before" else "after"
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "modeline-$name-$revision.png").outputStream().use { bitmap!!.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap!!.recycle()
    }

    private fun startReply() {
        remote.events.tryEmit(Events.AGENT_EVENT to buildJsonObject { put("type", "text"); put("sessionId", "composer-session"); put("delta", "Looking at the settings page.") })
        compose.waitUntil(8_000) { compose.onAllNodes(hasContentDescription("Stop")).fetchSemanticsNodes().isNotEmpty() }
    }

    /** The composer at rest and mid-reply: the pair with the base revision. */
    @Test fun restAndMidReply() {
        open()
        shot("rest")
        if (!before) {
            // The mode line is on the shelf under the panel, with the context count at its end; the folder is under the title.
            assertTrue(lineText().startsWith("Phil's"))
            val card = tag("composer.card").getBoundsInRoot()
            val line = tag("composer.modeLine").getBoundsInRoot()
            val mode = tag("composer.modeLine.mode").getBoundsInRoot()
            val model = tag("chat.modelEffort").getBoundsInRoot()
            val ring = tag("chat.context").getBoundsInRoot()
            assertTrue("on the shelf", line.top >= card.bottom - 1.dp)
            assertTrue("configuration, model, context count", mode.right <= model.left + 1.dp && model.left < ring.left)
            // The chip is drawn 32 dp tall inside its target.
            val target = with(compose.density) { 47.9.dp.toPx() }
            listOf("composer.modeLine.mode", "chat.modelEffort").forEach { assertTrue("48dp target: $it", compose.onNodeWithTag(it).fetchSemanticsNode().touchBoundsInRoot.height >= target) }
            tag("composer.folder").assertIsDisplayed()
            assertEquals(0, compose.onAllNodesWithTag("chat.asksFirst").fetchSemanticsNodes().size)
        }
        startReply()
        shot("mid-reply")
        if (before) return
        // Send is Stop, and the line stays enabled.
        tag("composer.modeLine.mode").performClick()
        waitFor("mode.sheet")
        tag("mode.runningNote").assertIsDisplayed()
        shot("mid-reply-sheet")
        // Picking a mode mid-reply saves to the chat at once; nothing stops the reply.
        tag("mode.pill.night").performClick()
        compose.waitUntil(8_000) { remote.session.getValue("savedModeId").jsonPrimitive.content == "night" }
        compose.waitUntil(8_000) { lineText().startsWith("Night shift") }
        assertFalse(remote.calls.contains(Channels.CHAT_ABORT))
        shot("mid-reply-picked")
        // Stop reply is the sheet's own action.
        tag("mode.stopReply").performClick()
        compose.waitUntil(8_000) { remote.calls.contains(Channels.CHAT_ABORT) }
    }

    /** The Mode sheet, the edited state, the touch-and-hold menu and Save as new. New states: no base revision. */
    @Test fun modeSheet() {
        if (before) return
        val vm = open()
        tag("composer.modeLine.mode").performClick()
        waitFor("mode.sheet")
        // One list, the star on the mode new chats start in, no Built-in group.
        listOf("phils", "night", "reviews", "everyday", "private").forEach { tag("mode.pill.$it").assertExists() }
        assertEquals(0, compose.onAllNodes(hasText("Built-in", ignoreCase = true)).fetchSemanticsNodes().size)
        tag("mode.new").assertExists()
        shot("sheet")

        // Moving a setting away: the line says edited, the sheet says what changed, Update and Save as new appear.
        runBlocking { vm.setOptions(effort = Effort.MAX) }
        waitFor("mode.changed")
        compose.onNode(hasText("Changed from “Phil's”: effort")).assertExists()
        tag("mode.update").assertExists()
        tag("mode.saveAsNew").assertExists()
        shot("sheet-edited")

        // Touch and hold: the same menu for any mode.
        tag("mode.pill.everyday").performTouchInput { longClick() }
        waitFor("mode.menu")
        listOf("star", "rename", "duplicate", "delete").forEach { tag("mode.menu.$it").assertExists() }
        shot("sheet-menu")
        tag("mode.menu.star").performClick()
        compose.waitUntil(8_000) { remote.defaultId == "everyday" }
        tag("mode.pill.everyday").performTouchInput { longClick() }
        waitFor("mode.menu")
        tag("mode.menu.delete").performClick()
        compose.onNodeWithTag("mode.delete.confirm").assertExists()
        shot("sheet-delete")
        compose.onNode(hasText("Cancel")).performClick()

        // Save as new: a name and the star as a switch.
        tag("mode.saveAsNew").performClick()
        waitFor("mode.save.sheet")
        tag("mode.save.name").performTextReplacement("Phil's, max effort")
        shot("sheet-save")
        tag("mode.save.confirm").performClick()
        compose.waitUntil(8_000) { remote.modes.any { it.name == "Phil's, max effort" } }
        compose.waitUntil(8_000) { has("mode.pill.phil-s-max-effort") }
        // The new mode names the chat and is not edited.
        assertTrue(!has("mode.changed"))
        shot("sheet-saved")
    }

    /** Simple: the slider at the top left, then Incognito, Folders, Approvals and Runs on, with no saved modes. */
    @Test fun simpleSheet() {
        open(advanced = false)
        tag("composer.modeLine.mode").performClick()
        waitFor("mode.sheet")
        if (before) return shot("sheet-simple")
        val sheet = tag("mode.sheet").getBoundsInRoot()
        val switch = tag("mode.view").getBoundsInRoot()
        assertTrue("top left", switch.left - sheet.left <= 24.dp && switch.right < sheet.right - 48.dp)
        val tops = listOf("mode.simple.incognito", "mode.simple.folders", "mode.simple.approvals.ask", "mode.simple.approvals.yolo", "mode.simple.runsOn").map { tag(it).getBoundsInRoot().top }
        assertEquals(tops.sorted(), tops)
        assertTrue(!has("mode.pill.phils") && !has("mode.new"))
        shot("sheet-simple")
        tag("mode.view.advanced").performClick()
        waitFor("mode.pill.phils")
        assertTrue(!has("mode.simple.incognito"))
        shot("sheet-advanced")
    }

    /** #5860: the chat's folders and repositories by name, and the sheet that opens on what is in the chat. */
    @Test fun chatFolders() {
        remote.manyFolders()
        open(advanced = false)
        tag("composer.modeLine.mode").performClick()
        waitFor("mode.sheet")
        shot("folders-chat-simple")
        if (before) {
            tag("mode.view.advanced").performClick()
            waitFor("mode.adv.folders")
            tag("mode.adv.folders").performScrollTo().performClick()
            waitFor("mode.adv.foldersSheet")
            return shot("folders-chat-sheet")
        }
        compose.onNode(hasText("nekko-labs/nekko-agent")).assertExists()
        assertFalse("a started chat keeps its main folder", has("connected.remove.app"))
        tag("mode.simple.folders").performClick()
        waitFor("folders.other.docs")
        assertFalse("a chat's worktree is not offered", has("folders.other.tree"))
        listOf("folders.remove.design", "folders.star.docs").map { tag(it).getBoundsInRoot() }.forEach {
            assertTrue("48dp targets", it.right - it.left >= 47.9.dp && it.bottom - it.top >= 47.9.dp)
        }
        shot("folders-chat-sheet")
        tag("folders.remove.design").performClick()
        waitFor("folders.other.design")
        tag("folders.other.docs").performScrollTo().performClick()
        waitFor("folders.remove.docs")
        assertEquals(listOf("billing", "docs"), remote.supporting())
        tag("folders.star.docs").performScrollTo().performClick()
        compose.waitUntil(8_000) { remote.starred == listOf("app", "design", "docs") }
        shot("folders-chat-changed")
    }

    /** #5852, #5860: New chat starts with every starred folder and repository, and what is picked there replaces them. */
    @Test fun newChatFolders() {
        remote.manyFolders()
        open(advanced = false, newChat = true, dark = true)
        waitFor("newChat.configurations")
        tag("newChat.configurations").performClick()
        waitFor("newChat.configurationsSheet")
        shot("folders-new-chat")
        if (before) return
        waitFor("connected.app")
        waitFor("connected.design")
        assertFalse("a starred folder that is gone is left out", has("connected.gone"))
        tag("mode.simple.folders").performClick()
        waitFor("newChat.folder")
        shot("folders-new-chat-sheet")
        tag("newChat.folder").performClick()
        waitFor("newChat.folder.design")
        tag("newChat.folder.design").performClick()
        compose.waitUntil(8_000) { tag("folders.design").getBoundsInRoot().top < tag("folders.app").getBoundsInRoot().top }
        tag("folders.remove.design").performClick()
        waitFor("folders.other.design")
        tag("folders.remove.app").performClick()
        waitFor("folders.none")
        shot("folders-new-chat-none")
    }

    /** Update "Phil's" writes the chat's settings into the mode. */
    @Test fun updateWritesTheChatIntoTheMode() {
        if (before) return
        val vm = open()
        runBlocking { vm.setOptions(effort = Effort.MAX) }
        tag("composer.modeLine.mode").performClick()
        waitFor("mode.update")
        tag("mode.update").performClick()
        compose.waitUntil(8_000) { remote.modes.first { it.id == "phils" }.effort == "max" }
        gone("mode.changed")
        assertTrue(remote.proofs.any { it })
    }
}

private class ModeLinePrefs : PrefStore {
    private val values = HashMap<String, String>()
    override fun getString(name: String) = values[name]
    override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
}

private class ModeLineFiles : OfflineFiles {
    private val values = java.util.concurrent.ConcurrentHashMap<Pair<String, String>, JsonElement>()
    override fun load(computerId: String, name: String) = values[computerId to name]
    override fun save(computerId: String, name: String, value: JsonElement) { values[computerId to name] = value }
    override fun remove(computerId: String) { values.keys.removeAll { it.first == computerId } }
}

private class ModeLineStore : SecureStore {
    private val values = java.util.concurrent.ConcurrentHashMap<String, String>()
    override suspend fun get(key: String) = values[key]
    override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
}

/** A saved mode on the fixture computer: the options the fixture keeps and applies. */
private data class FixtureMode(val id: String, val name: String, val icon: String, val mode: String, val effort: String?, val execution: String = "worktree", val models: String? = null, val incognito: Boolean = false)

/** A computer with a saved list, a star, and one chat whose settings and `savedModeId` it keeps. */
private class ModeLineRemote : Remote {
    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 32)
    override val dismissals = MutableSharedFlow<String>()
    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1)
    val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
    val proofs = java.util.concurrent.CopyOnWriteArrayList<Boolean>()
    fun online() { welcome.tryEmit(WelcomedDevice("test", "Mode line fixture phone", "android", PhoneProtocol.VERSION)); status.value = RelayStatus(RelayState.ONLINE) }
    override fun connect() { status.value = RelayStatus(RelayState.CONNECTING) }
    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
    override fun nudge() = Unit
    override fun reconnect() = Unit

    @Volatile var modes = listOf(
        FixtureMode("phils", "Phil's", "bolt", "yolo", "high"),
        FixtureMode("night", "Night shift", "cloud", "guardrails", "low", models = "cloud"),
        FixtureMode("reviews", "Reviews", "shield", "ask", "high"),
        FixtureMode("everyday", "Everyday", "bolt", "guardrails", null),
        FixtureMode("private", "Private", "incognito", "ask", null, incognito = true),
    )
    @Volatile var defaultId: String? = "phils"
    @Volatile var session: JsonObject = buildJsonObject {
        put("id", "composer-session"); put("title", "Settings page"); put("providerId", "engine"); put("modelId", "text"); put("workspaceId", "app")
        put("messages", buildJsonArray {
            add(buildJsonObject { put("id", "u1"); put("role", "user"); put("content", "Tidy up the settings page") })
            add(buildJsonObject { put("id", "r1"); put("role", "assistant"); put("content", "The settings page is tidy now.") })
        })
        put("mode", "yolo"); put("effort", "high"); put("savedModeId", "phils"); put("gitIsolation", true)
    }

    private fun patch(vararg kv: Pair<String, JsonElement>) {
        session = JsonObject(session.toMutableMap().apply { kv.forEach { (k, v) -> put(k, v) } })
    }

    private fun modeJson(m: FixtureMode) = buildJsonObject {
        put("id", m.id); put("name", m.name); put("icon", m.icon)
        put("options", buildJsonObject {
            put("executionMode", m.execution); put("mode", m.mode); put("offline", false); put("incognito", m.incognito)
            put("disabledTools", JsonArray(emptyList()))
            m.effort?.let { put("effort", it) }
            m.models?.let { put("models", it) }
        })
    }

    private fun list() = buildJsonObject {
        put("savedModes", JsonArray(modes.map(::modeJson)))
        put("defaultSavedModeId", defaultId?.let { JsonPrimitive(it) } ?: JsonNull)
    }

    private fun applyMode(m: FixtureMode) {
        patch("mode" to JsonPrimitive(m.mode), "savedModeId" to JsonPrimitive(m.id))
        m.effort?.let { patch("effort" to JsonPrimitive(it)) }
        patch("incognito" to JsonPrimitive(m.incognito))
    }

    @Volatile var workspaces = """[{"id":"app","name":"nekko-agent","path":"/code/nekko-agent"}]"""
    @Volatile var starred: List<String> = emptyList()

    /** A computer with folders and repositories saved, two starred (and one long gone), and a chat with three of them. */
    fun manyFolders() {
        workspaces = """[
            {"id":"app","name":"nekko-agent","path":"/Users/alex/code/nekko-agent","repo":{"provider":"github","fullName":"nekko-labs/nekko-agent"}},
            {"id":"design","name":"design-notes","path":"/Users/alex/Documents/design-notes"},
            {"id":"billing","name":"billing","path":"/Users/alex/code/billing","repo":{"provider":"gitlab","fullName":"acme/payments/billing"}},
            {"id":"docs","name":"docs","path":"/Users/alex/code/docs"},
            {"id":"infra","name":"infra","path":"/Users/alex/work/infra"},
            {"id":"site","name":"site","path":"/Users/alex/code/site","repo":{"provider":"github","fullName":"nekko-labs/site"}},
            {"id":"tree","name":"calm-teal","path":"/Users/alex/code/nekko-agent/.git/nekko-worktrees/calm-teal"}]"""
        starred = listOf("app", "gone", "design")
        patch("supportingWorkspaceIds" to strings(listOf("design", "billing")))
    }

    fun supporting() = (session["supportingWorkspaceIds"] as JsonArray).map(::str)
    private fun strings(list: List<String>) = JsonArray(list.map(::JsonPrimitive))
    private fun settings() = JsonObject(list().toMutableMap().apply {
        put("defaultProviderId", JsonPrimitive("engine")); put("defaultModelId", JsonPrimitive("text"))
        put("defaultWorkspaceIds", strings(starred))
    })

    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement {
        proofs += true
        return call(channel, *args.toTypedArray())
    }

    private fun json(s: String) = WireJson.parseToJsonElement(s)
    private fun str(e: JsonElement) = e.jsonPrimitive.content

    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
        calls += channel
        return when (channel) {
            "app:info" -> json("""{"version":"mode-line-fixture","hostname":"Studio PC","capabilities":{}}""")
            "settings:get" -> settings()
            "settings:update" -> {
                (args[0].jsonObject["defaultWorkspaceIds"] as? JsonArray)?.let { starred = it.map(::str) }
                settings()
            }
            "session:setSupportingWorkspaces" -> {
                patch("supportingWorkspaceIds" to args[1])
                session
            }
            "providers:list" -> json("""[{"id":"engine","kind":"engine","name":"Local","enabled":true}]""")
            "models:list" -> json("""[{"id":"text","name":"Opus 4.7","contextLength":200000,"effort":{"levels":[{"effort":"low"},{"effort":"medium"},{"effort":"high"},{"effort":"max"}],"default":"high"}}]""")
            "context:preview" -> json("""{"usedTokens":84000,"contextWindow":200000,"sources":{"conversation":62000,"system":14200,"memory":7800}}""")
            "sessions:summaries" -> json("""[{"id":"composer-session","title":"Settings page","workspaceId":"app"}]""")
            "session:get" -> session
            "session:setOptions" -> {
                args.getOrNull(1)?.jsonObject?.forEach { (k, v) -> patch(k to v) }
                session
            }
            "savedModes:apply" -> {
                modes.firstOrNull { it.id == str(args[1]) }?.let(::applyMode)
                session
            }
            "savedModes:edit" -> {
                val op = args[0].jsonObject
                val id = op["modeId"]?.takeIf { it !is JsonNull }?.let(::str)
                when (str(op.getValue("kind"))) {
                    "star" -> defaultId = id
                    "delete" -> { modes = modes.filter { it.id != id }; if (defaultId == id) defaultId = null }
                    "rename" -> modes = modes.map { if (it.id == id) it.copy(name = str(op.getValue("name"))) else it }
                    "duplicate" -> modes.firstOrNull { it.id == id }?.let { m ->
                        val at = modes.indexOf(m) + 1
                        modes = modes.toMutableList().apply { add(at, m.copy(id = m.id + "-2", name = m.name + " copy")) }
                    }
                    "updateFromChat" -> modes = modes.map { if (it.id == id) it.copy(mode = str(session.getValue("mode")), effort = session["effort"]?.let(::str)) else it }
                    "saveFromChat" -> {
                        val name = str(op.getValue("name"))
                        val fresh = FixtureMode(name.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-'), name, "bolt", str(session.getValue("mode")), session["effort"]?.let(::str))
                        modes = listOf(fresh) + modes
                        if (op["star"]?.jsonPrimitive?.content == "true") defaultId = fresh.id
                        patch("savedModeId" to JsonPrimitive(fresh.id))
                    }
                }
                list()
            }
            "workspace:list" -> json(workspaces)
            "skills:list", "skills:all", "skills:runnable", "prompts:list" -> JsonArray(emptyList())
            "engine:models" -> JsonArray(emptyList())
            "chat:pending" -> JsonObject(emptyMap())
            else -> JsonNull
        }
    }
}
