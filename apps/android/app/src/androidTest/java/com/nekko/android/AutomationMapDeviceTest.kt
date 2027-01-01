package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.beyond.AutomationListCache
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.screens.AutomationsScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.Events
import com.nekko.protocol.PairingLink
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.SavedAutomations
import com.nekko.protocol.SoftwareChangeSigner
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.WelcomedDevice
import com.nekko.protocol.WireJson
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
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.CopyOnWriteArrayList

/** The Automations map over a made-up computer (a synthetic fixture: no real computer, account or key). */
class AutomationMapDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 64)
    private val dark = mutableStateOf(false)
    private val fontScale = mutableFloatStateOf(1f)
    private val signed = CopyOnWriteArrayList<String>()
    private val sent = CopyOnWriteArrayList<String>()
    private val options = CopyOnWriteArrayList<String>()
    @Volatile private var flowUpdatedAt = 5L
    @Volatile private var many = 0
    @Volatile private var silent = false
    @Volatile private var current = true
    @Volatile private var draftJson: String? = null
    private lateinit var repo: ComputersRepository

    @After fun stop() {
        InstrumentationRegistry.getInstrumentation().uiAutomation.setRotation(android.app.UiAutomation.ROTATION_UNFREEZE)
        scope.cancel()
    }

    private val tower = PairingLink("wss://relay.example.dev", "ffeeddccbbaa9988", "00112233445566778899aabbccddeeff", hostKey = TEST_HOST_KEY.replaceRange(4, 5, "h"))

    private class Cache : AutomationListCache {
        val lists = mutableMapOf<String, SavedAutomations>()
        override fun load(computerId: String) = lists[computerId]
        override fun save(computerId: String, list: SavedAutomations) { lists[computerId] = list }
        override fun remove(computerId: String) { lists.remove(computerId) }
    }

    /** Rows that need their person, each for another reason, in place of the usual ones. */
    @Volatile private var needing = false
    private val found = "Two numbers are missing.\\n" + (1..24).joinToString("\\n") { "$it. Line $it matches." } + "\\nThat is all of it."
    private fun needingRows() = """[
        {"id":"report","name":"Send the monthly invoice","enabled":true,"stepCount":2,"shape":["start:schedule","prompt","action:gmail"],"why":["needs:hypergate","needs:connector:gmail"]},
        {"id":"backup","name":"Nightly backup","enabled":${signed.isNotEmpty()},"lastStatus":"failure","lastRunAt":${System.currentTimeMillis() - 7 * 3_600_000},"stepCount":2,"shape":["start:schedule","shell"],"why":${if (signed.isEmpty()) """["paused"]""" else "[]"}},
        {"id":"news","name":"News digest","enabled":true,"lastStatus":"failure","lastRunAt":${System.currentTimeMillis() - 3_600_000},"stepCount":1,"shape":["start:schedule","prompt"],"why":["run:network"]}]"""
    private fun invoice() = """{"workflow":{"id":"report","name":"Send the monthly invoice","updatedAt":1,"enabled":true,"modelId":"qwen3-14b","triggers":[{"id":"t","kind":"schedule","cron":"0 9 1 * *"}],
        "needs":[{"kind":"hypergate","label":"gmail-app-password","stepIds":["send"]},{"kind":"connector","label":"Gmail","app":"gmail","access":true,"stepIds":["read","send"]}],
        "steps":[{"id":"read","kind":"prompt","name":"Add up the hours","run":"Read this month's hours and add them up."},{"id":"send","kind":"action","name":"Send it","run":"gmail.createDraft","params":{"to":"billing@example.com"}}]},
        "runs":[{"id":"r","status":"success","startedAt":1,"steps":[{"stepId":"read","status":"success","attempt":2,"startedAt":${System.currentTimeMillis() - 3_600_000},"endedAt":${System.currentTimeMillis() - 3_528_000},"output":"$found","sessionId":"s9"}]}]}"""
    private fun backup() = """{"workflow":{"id":"backup","name":"Nightly backup","updatedAt":1,"enabled":${signed.isNotEmpty()},"triggers":[{"id":"t","kind":"schedule","cron":"0 2 * * *"}],
        ${if (signed.isEmpty()) """"autoPaused":{"at":1,"failures":5,"since":${System.currentTimeMillis() - 5 * 86_400_000L}},""" else ""}
        "steps":[{"id":"copy","kind":"shell","name":"Copy the photos","run":"rsync -a ~/Pictures /Volumes/Backup","cwd":"~/Pictures","timeoutSec":600},{"id":"tell","kind":"prompt","name":"Say what was copied","run":"Say it."}]},
        "runs":[{"id":"r","status":"failure","startedAt":1,"steps":[{"stepId":"copy","status":"failure","attempt":1,"startedAt":1,"error":"rsync: /Volumes/Backup is not there"}]}]}"""

    // Fleet's Allocation: the iPhone fixture's made-up fleet of four.
    @Volatile private var withFleet = false
    @Volatile private var fleetRefused = false
    private var preference = "Balanced"
    private val parts = mutableMapOf(
        "here" to json("""{"tier":"Standard","when":"idle","model":"qwen3-14b"}"""),
        "tower" to json("""{"tier":"Heavy","when":"always","model":"gpt-oss-120b"}"""),
        "laptop" to json("""{"tier":"Quick","when":"hours","model":"gemma-4-e4b","hours":{"days":[1,2,3,4,5],"from":"18:00","to":"08:00"}}"""),
        "spare" to json("""{"tier":"Standard","when":"idle"}"""),
    )
    private fun json(s: String) = WireJson.parseToJsonElement(s) as JsonObject
    private fun JsonObject.word(k: String) = (this[k] as? JsonPrimitive)?.content.orEmpty()

    private fun apply(change: JsonObject) {
        change.word("preference").takeIf { it.isNotEmpty() }?.let { preference = it }
        (change["hosts"] as? JsonObject).orEmpty().forEach { (id, part) ->
            val now = JsonObject(parts.getValue(id) + (part as JsonObject))
            parts[id] = if (now.word("when") == "hours" && "hours" !in now) JsonObject(now + ("hours" to json("""{"days":[0,1,2,3,4,5,6],"from":"18:00","to":"08:00"}"""))) else now
        }
    }

    private fun fleet(): JsonElement {
        val rank = listOf("Quick", "Standard", "Heavy")
        val told = listOf(
            listOf("here", "", "person", """["qwen3-14b","gemma-4-e4b"]"""), listOf("tower", "GPU tower", "free", """["gpt-oss-120b","qwen3-coder-30b"]"""),
            listOf("laptop", "Travel laptop", "hours", """["gemma-4-e4b"]"""), listOf("spare", "Reception iMac", "free", """["gemma-4-e4b"]"""),
        )
        val computers = told.map { (id, name, live, loaded) ->
            val c = parts.getValue(id)
            val now = when { c.word("model").isEmpty() -> "unset"; c.word("when") == "off" -> "paused"; live == "hours" && c.word("when") != "hours" -> "free"; else -> live }
            JsonObject(c + json("""{"id":"$id","live":"$now","loaded":$loaded,"form":"${if (id == "tower") "server" else "laptop"}"}""") + (if (name.isEmpty()) emptyMap() else mapOf("name" to JsonPrimitive(name))))
        }
        val sizes = rank.mapIndexed { i, s ->
            val first = computers.filter { it.word("live") == "free" && rank.indexOf(it.word("tier")) >= i }.minByOrNull { rank.indexOf(it.word("tier")) }
            val can = computers.count { it.word("live") !in setOf("unset", "paused") && rank.indexOf(it.word("tier")) >= i }
            json("""{"size":"$s","first":[${first?.let { "\"${it.word("id")}\"" }.orEmpty()}],"can":$can}""")
        }
        return JsonObject(mapOf("preference" to JsonPrimitive(preference), "sizes" to JsonArray(sizes), "computers" to JsonArray(computers)))
    }

    private fun workflows(): String {
        if (needing) return needingRows()
        val base = listOf(
            """{"id":"report","name":"Monthly report","enabled":true,"lastStatus":"success","lastRunAt":${System.currentTimeMillis() - 3_600_000},"stepCount":4,"shape":["start:schedule","prompt","action:gmail","approve"]}""",
            """{"id":"watch","name":"Watch the board","enabled":true,"lastStatus":"running","stepCount":2,"shape":["start:connector:linear","action:slack"]}""",
            """{"id":"digest","name":"Morning digest","enabled":true,"lastStatus":"failure","stepCount":3,"shape":["start:schedule","action:gmail","action:slack"]}""",
            """{"id":"old","name":"From an older list","enabled":false,"stepCount":2}""",
        )
        val extra = (1..many).map { i ->
            val app = listOf("gmail", "slack", "linear", "github", "notion")[i % 5]
            """{"id":"x$i","name":"Generated $i","enabled":true,"lastStatus":"success","stepCount":3,"shape":["start:schedule","action:$app","prompt"]}"""
        }
        return (base + extra).joinToString(",", "[", "]")
    }

    private fun flow() = """{"workflow":{"id":"report","name":"Monthly report","updatedAt":$flowUpdatedAt,"enabled":true,
        "triggers":[{"id":"t","kind":"schedule","cron":"7 9 * * *"}],
        "steps":[{"id":"check","name":"Check the numbers","kind":"prompt","run":"Add them up"},
                 {"id":"mail","name":"Email the team","kind":"action","run":"gmail.sendEmail"},
                 {"id":"hid","name":{"hidden":true},"kind":"shell","run":{"hidden":true}}]},
        "runs":[]}"""

    private val change = """{"kind":"change","at":1,"workflowId":"report","name":"Monthly report","updatedAt":5,"patch":{"steps":[{"keep":"check","set":{"name":"Read the numbers"}},{"keep":"mail"},{"keep":"hid"},{"add":{"id":"n","name":"Tell the channel","kind":"action","run":"slack.postMessage"}}]}}"""
    private val fresh = """{"kind":"new","at":1,"draft":{"name":"Friday digest","steps":[{"id":"a","name":"Read the week","kind":"prompt","run":"Read"},{"id":"b","name":"Post it","kind":"action","run":"slack.postMessage"}],"triggers":[{"id":"t","kind":"schedule","cron":"0 8 * * 5"}]}}"""

    private inner class Computer(private val online: Boolean) : Remote {
        override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
        override val events = this@AutomationMapDeviceTest.events
        override val welcome = MutableSharedFlow<WelcomedDevice>()
        override fun connect() { if (online) status.value = RelayStatus(RelayState.ONLINE) }
        override fun close() { status.value = RelayStatus(RelayState.IDLE) }
        override fun nudge() = Unit
        override fun reconnect() = Unit
        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
        override suspend fun call(channel: String, vararg args: JsonElement): JsonElement = when (channel) {
            Channels.SETTINGS_GET -> WireJson.parseToJsonElement("""{"defaultProviderId":"anthropic","defaultModelId":"claude-opus-4-7","experimental":{"newAutomations":$current}}""")
            Channels.TASKS_LIST -> WireJson.parseToJsonElement("""[{"id":"day","title":"Daily wrap","status":"active","nextRunAt":${System.currentTimeMillis() + 86_400_000},"waitingSince":${System.currentTimeMillis() - 120_000}}]""")
            Channels.WORKFLOWS_LIST -> WireJson.parseToJsonElement(workflows())
            Channels.AUTOMATIONS_WAITING -> WireJson.parseToJsonElement("[]")
            Channels.AUTOMATIONS_FLOW -> WireJson.parseToJsonElement(if (!needing) flow() else if (args.first().toString().contains("backup")) backup() else invoice())
            Channels.SESSION_CREATE -> WireJson.parseToJsonElement("""{"id":"s1","messages":[]}""")
            Channels.SESSION_SET_OPTIONS -> { options += args.joinToString("|"); JsonNull }
            Channels.PROVIDERS_LIST -> WireJson.parseToJsonElement("""[{"id":"anthropic","kind":"anthropic","label":"Claude API","enabled":true}]""")
            Channels.MODELS_LIST -> WireJson.parseToJsonElement("""[{"id":"claude-opus-4-7","name":"Claude Opus 4.7"}]""")
            Channels.CHAT_SEND -> {
                sent += args.joinToString("|")
                if (!silent) events.emit(Events.AGENT_EVENT to WireJson.parseToJsonElement("""{"type":"text","sessionId":"s1","delta":"Here is what I would change."}"""))
                draftJson?.let {
                    events.emit(Events.AGENT_EVENT to WireJson.parseToJsonElement("""{"type":"tool_result","sessionId":"s1","result":{"toolCallId":"c1","output":"drafted","automation":$it}}"""))
                }
                JsonNull
            }
            Channels.FLEET_ALLOCATION -> if (withFleet) fleet() else JsonNull
            Channels.FLEET_SET_ALLOCATION -> {
                if (fleetRefused) throw RelayException("Not allowed from a paired phone (change-off): $channel", PhoneRefusal("change-off", channel))
                apply(args.first() as JsonObject)
                WireJson.parseToJsonElement("""{"saved":true}""")
            }
            else -> JsonNull
        }

        override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement {
            if (channel.startsWith("workflow:")) signed += "$channel ${args}"
            return WireJson.parseToJsonElement("""{"id":"report"}""")
        }
    }

    private fun signer(): SoftwareChangeSigner {
        val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        return SoftwareChangeSigner(keys.private, keys.public as ECPublicKey)
    }

    private fun open(landscape: Boolean = false, withTower: Boolean = false, rows: Boolean = true) {
        if (landscape) { InstrumentationRegistry.getInstrumentation().uiAutomation.setRotation(android.app.UiAutomation.ROTATION_FREEZE_90); compose.waitForIdle() }
        repo = ComputersRepository(
            store = object : SecureStore {
                private val values = mutableMapOf<String, String>()
                override suspend fun get(key: String) = values[key]
                override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
            },
            remotes = { config: RelayConfig, _ -> Computer(online = config.room != tower.room) },
            scope = scope, deviceName = { "Pixel" }, deriveKey = { _, _ -> ByteArray(32) }, changeSigner = signer(),
        )
        val cache = Cache()
        runBlocking {
            if (withTower) {
                val id = repo.pair(tower)
                repo.rename(id, "GPU tower")
                cache.save(id, SavedAutomations.of(System.currentTimeMillis() - 7_200_000, WireJson.parseToJsonElement("""[{"id":"p1","name":"Tower job","enabled":true,"shape":["start:schedule","action:slack"]}]"""), WireJson.parseToJsonElement("[]")))
            }
            repo.rename(repo.pair(testPairing()), "Studio Mac")
            repo.load()
        }
        val prefs = PhonePrefs(object : PrefStore {
            private val values = mutableMapOf<String, String>()
            override fun getString(name: String) = values[name]
            override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
        })
        compose.activityRule.scenario.onActivity { activity ->
            // As the app's own window: edge to edge, resized by the keyboard.
            activity.enableEdgeToEdge()
            activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            activity.setContent {
                val d = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(d.density, fontScale.floatValue)) {
                    NekkoTheme(dark = dark.value) {
                        AutomationsScreen(repo, prefs, onBack = {}, listCache = cache)
                    }
                }
            }
        }
        awaitTag("map.body")
        compose.onNodeWithTag("map.switch.automations").performClick()
        if (rows) awaitTag("map.row.report")
    }

    @Test fun theFleetAndTheListWithTheirApps() {
        open()
        compose.onNodeWithTag("map.row.report").assertExists()
        compose.onNodeWithTag("map.rail").assertExists()
        compose.onNodeWithTag("map.filters").assertExists()
        compose.onNodeWithTag("map.row.watch").assertContentDescriptionContains("Running", substring = true, ignoreCase = true)
        shots("map-list")
        compose.onNodeWithTag("map.switch.fleet").performClick()
        compose.waitForIdle()
        shots("map-fleet")
    }

    @Test fun anAppTracedAndKeptAsATag() {
        open()
        compose.onNodeWithTag("map.app.gmail").performClick()
        awaitTag("map.tag.app")
        compose.onNodeWithTag("map.row.watch").assertDoesNotExist()
        compose.onNodeWithTag("map.row.report").assertExists()
        shots("map-app-tag")
        compose.onNodeWithTag("map.tag.app.remove").performClick()
        awaitTag("map.row.watch")
    }

    @Test fun aMissingKeySaysWhatItIsAndWhereToConnectIt() {
        needing = true
        open()
        compose.onNodeWithTag("map.row.report").assertContentDescriptionContains("Needs a key or a sign-in", substring = true)
        shots("map-needs-list")
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.problem")
        compose.onNodeWithText("2 things to connect").assertExists()
        compose.onNodeWithText("Connect it on Studio Mac.", substring = true).assertExists()
        compose.onNodeWithText("Allow it on Studio Mac.", substring = true).assertExists()
        shots("map-needs-open")
        compose.onNodeWithTag("map.stop.s:read").performScrollTo().performClick()
        awaitTag("map.stop.output")
        compose.onNodeWithTag("map.stop.output").assertTextContains("That is all of it.", substring = true)
        compose.waitForIdle()
        compose.onNodeWithText("qwen3-14b").assertIsDisplayed()
        compose.onNodeWithText("qwen3-14b").assertExists()
        shots("map-step-in-full")
    }

    @Test fun onePausedByItselfIsTurnedBackOnByAPress() {
        needing = true
        open()
        compose.onNodeWithTag("map.row.backup").performClick()
        awaitTag("map.turn_back_on")
        compose.onNodeWithText("It paused itself after 5 failed runs in a row").assertExists()
        shots("map-paused-itself")
        assertTrue("only a press turns it on", signed.isEmpty())
        compose.onNodeWithTag("map.turn_back_on").performClick()
        compose.waitUntil(5_000) { signed.isNotEmpty() }
        assertEquals("""workflow:update ["backup",{"enabled":true}]""", signed.single())
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("map.turn_back_on").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun anAutomationOpenedAndAStopTagged() {
        open()
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        compose.onNodeWithText("Kept on the computer", substring = true).assertExists()
        shots("map-open")
        compose.onNodeWithTag("map.stop.s:check").performClick()
        awaitTag("map.tag.step")
        compose.onNodeWithText("at Check the numbers", substring = true).assertExists()
        shots("map-stop-tagged")
    }

    @Test fun aChangeIsDrawnOnTheLineAndKeptOnce() {
        draftJson = change
        open()
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        compose.onNodeWithTag("map.input").performTextInput("Tell the channel too")
        compose.onNodeWithTag("map.send").performClick()
        awaitTag("map.keep")
        compose.onNodeWithTag("map.undo").assertExists()
        awaitTag("map.open_chat")
        shots("map-draft")
        assertTrue(compose.onAllNodesWithText("New").fetchSemanticsNodes().isNotEmpty())
        assertTrue(sent.single().contains("Monthly report"))
        assertTrue(signed.isEmpty())
        compose.onNodeWithTag("map.keep").performClick()
        compose.waitUntil(20_000) { signed.isNotEmpty() }
        assertEquals(1, signed.size)
        assertTrue(signed[0], signed[0].startsWith("workflow:update"))
        compose.waitUntil(20_000) { options.any { it.contains("automationAnswers") } }
        compose.onNodeWithTag("map.keep").assertDoesNotExist()
        // The model's old words go; what stays is the notice and Open chat.
        compose.onNodeWithText("Here is what I would change.").assertDoesNotExist()
        awaitText("Saved. The next run uses it.")
        compose.onNodeWithTag("map.open_chat").assertExists()
        shots("map-kept")
    }

    @Test fun aNewAutomationIsARowAtTheTopAndTurnedOn() {
        draftJson = fresh
        open()
        compose.onNodeWithTag("map.input").performClick()
        compose.onNodeWithTag("map.input").performTextInput("Make a Friday digest")
        // Let the keyboard come up, and look at the gap above it.
        Thread.sleep(2_500)
        shots("map-keyboard")
        compose.onNodeWithTag("map.send").performClick()
        awaitTag("map.keep")
        compose.onNodeWithTag("map.row.draft").assertExists()
        // Not "Ready" with a check mark: it is not on yet.
        compose.onNodeWithText("Not turned on yet", substring = true).assertExists()
        compose.onNodeWithText("No answer came back", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Ready").assertDoesNotExist()
        shots("map-new")
        compose.onNodeWithTag("map.keep").performClick()
        compose.waitUntil(20_000) { signed.isNotEmpty() }
        assertTrue(signed[0], signed[0].startsWith("workflow:create"))
        assertTrue(signed[0], signed[0].contains("\"enabled\":true"))
    }

    @Test fun anOlderComputerStillShowsTheMapAndSaysToUpdate() {
        current = false
        open()
        compose.onNodeWithTag("map.note").assertTextContains("Update Nekko Agent on", substring = true)
        shots("map-older-computer")
    }

    /** The tour for the pull request, recorded: list, the rail, an open automation, a stop, a draft, Keep. */
    @Test fun theTourForTheRecording() {
        draftJson = change
        open()
        val shell = InstrumentationRegistry.getInstrumentation().uiAutomation
        shell.executeShellCommand("screenrecord --time-limit 19 /sdcard/Download/map-flow.mp4")
        Thread.sleep(2_000)
        compose.onNodeWithTag("map.rail").performTouchInput {
            down(androidx.compose.ui.geometry.Offset(centerX, height * 0.1f))
            repeat(8) { moveBy(androidx.compose.ui.geometry.Offset(0f, height * 0.09f)); advanceEventTime(260) }
            up()
        }
        Thread.sleep(1_500)
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        Thread.sleep(2_000)
        compose.onNodeWithTag("map.stop.s:check").performClick()
        Thread.sleep(2_000)
        compose.onNodeWithTag("map.input").performTextInput("Tell the channel too")
        compose.onNodeWithTag("map.send").performClick()
        awaitTag("map.keep")
        Thread.sleep(2_200)
        compose.onNodeWithTag("map.keep").performClick()
        awaitText("Saved. The next run uses it.")
        Thread.sleep(2_500)
        shell.executeShellCommand("pkill -SIGINT screenrecord").close()
        Thread.sleep(2_500)
    }

    @Test fun aTurnThatEndsWithNothingSaysSo() {
        silent = true
        open()
        compose.onNodeWithTag("map.input").performTextInput("Hello")
        compose.onNodeWithTag("map.send").performClick()
        awaitText("No answer came back. The chat shows what happened.")
        compose.onNodeWithText("Done.", substring = true).assertDoesNotExist()
        compose.onNodeWithTag("map.open_chat").assertExists()
        shots("map-no-answer")
    }

    @Test fun aChangeNotKeptWhenItWasChangedMeanwhile() {
        draftJson = change
        open()
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        compose.onNodeWithTag("map.input").performTextInput("Change it")
        compose.onNodeWithTag("map.send").performClick()
        awaitTag("map.keep")
        flowUpdatedAt = 9
        compose.onNodeWithTag("map.keep").performClick()
        awaitText("It was changed after this was proposed", substring = true)
        assertTrue(signed.isEmpty())
        shots("map-stale")
    }

    @Test fun anotherComputerIsShownAsLastReadWithNoKeep() {
        open(withTower = true)
        try { awaitText("As of", substring = true) } finally { shots("map-asleep") }
        compose.onNodeWithTag("map.keep").assertDoesNotExist()
        shots("map-asleep")
    }

    @Test fun theLargestTextWrapsAndTheRailIsReachable() {
        fontScale.floatValue = 2f
        open()
        compose.onNodeWithTag("map.app.gmail").assertExists().assertHasClickAction()
        shots("map-largest-text")
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        shots("map-largest-open")
    }

    @Test fun landscapeShowsTheMapBesideTheOpenAutomation() {
        open(landscape = true)
        compose.onNodeWithTag("map.row.report").performClick()
        awaitTag("map.stop.s:check")
        shots("map-landscape")
        compose.onNodeWithTag("map.row.report").assertExists()
        compose.onNodeWithTag("map.detail").assertExists()
        shots("map-landscape")
    }

    private fun openAllocation() {
        withFleet = true
        open()
        compose.onNodeWithTag("map.switch.fleet").performClick()
        awaitTag("map.filter.allocation")
        compose.onNodeWithTag("map.filter.allocation").performClick()
        awaitTag("alloc.screen")
    }

    /** Fleet's Allocation (#6197): where the next task goes, a computer opened in place, a change, and who goes first. */
    @Test fun allocationShowsWhereWorkGoesAndChangesAComputersPart() {
        openAllocation()
        compose.onNodeWithTag("alloc.size.Heavy").assertTextContains("Next to GPU tower")
        compose.onNodeWithTag("map.input").assertDoesNotExist()
        shots("alloc")
        compose.onNodeWithTag("alloc.computer.tower").performScrollTo().performClick()
        compose.onNodeWithTag("alloc.when.off").performScrollTo()
        shots("alloc-computer")
        compose.onNodeWithTag("alloc.when.off").performClick()
        awaitText("No computer takes these", substring = true)
        compose.onNodeWithTag("alloc.when.hours").performScrollTo().performClick()
        awaitTag("alloc.day.1")
        compose.onNodeWithTag("alloc.ends").performScrollTo()
        shots("alloc-hours")
        compose.onNodeWithTag("alloc.starts").performClick()
        awaitTag("alloc.time.ok")
        shots("alloc-time")
        compose.onNodeWithTag("alloc.time.ok").performClick()
        compose.onNodeWithTag("alloc.first.Dedicated").performScrollTo().performClick()
        awaitTag("alloc.balanced")
        compose.onNodeWithTag("alloc.balanced").performScrollTo()
        shots("alloc-first")
        compose.onNodeWithTag("map.filter.needs").performClick()
        awaitTag("map.pane")
        compose.onNodeWithTag("alloc.screen").assertDoesNotExist()
    }

    @Test fun refusalStaysWhenFleetIsTurnedOff() {
        fleetRefused = true
        openAllocation()
        compose.onNodeWithTag("alloc.computer.here").performScrollTo().performClick()
        withFleet = false
        compose.onNodeWithTag("alloc.largest.Heavy").performScrollTo().performClick()
        awaitTag("map.pane")
        shots("alloc-off")
        compose.onNodeWithTag("alloc.notice").assertIsDisplayed()
    }

    @Test fun aRefusedAllocationSaysWhyAndBackLeavesIt() {
        fleetRefused = true
        openAllocation()
        compose.onNodeWithTag("alloc.computer.here").performScrollTo().performClick()
        compose.onNodeWithTag("alloc.largest.Heavy").performScrollTo().performClick()
        awaitTag("alloc.notice")
        compose.onNodeWithTag("alloc.largest.Standard").assertIsSelected()
        compose.onNodeWithTag("alloc.notice").assertIsDisplayed()
        shots("alloc-refused")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        awaitTag("map.pane")
        compose.onNodeWithTag("alloc.screen").assertDoesNotExist()
    }

    @Test fun allocationAtTheLargestText() {
        fontScale.floatValue = 2f
        openAllocation()
        shots("alloc-largest")
        compose.onNodeWithTag("alloc.computer.laptop").performScrollTo().performClick()
        compose.onNodeWithTag("alloc.when.hours").performScrollTo()
        shots("alloc-largest-open")
    }

    /** With Fleet off on the computer, or an older one, there is nothing to open. */
    @Test fun noAllocationWhereThereIsNone() {
        open()
        compose.onNodeWithTag("map.switch.fleet").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("map.filter.allocation").assertDoesNotExist()
    }

    @Test fun aHundredRowsFoldIntoGroupsAndStaySmooth() {
        many = 100
        open(rows = false)
        awaitTag("map.rail")
        compose.onNodeWithTag("map.rail").assertExists()
        shots("map-hundred")
    }

    private fun awaitText(text: String, substring: Boolean = false) =
        compose.waitUntil(20_000) { compose.onAllNodes(hasText(text, substring)).fetchSemanticsNodes().isNotEmpty() }

    private fun awaitTag(tag: String) = compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }

    /** In light and in dark. */
    private fun shots(name: String) {
        for (night in listOf(false, true)) {
            compose.runOnIdle { dark.value = night }
            compose.waitForIdle()
            val i = InstrumentationRegistry.getInstrumentation()
            val dir = File(i.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
            val bitmap = checkNotNull(i.uiAutomation.takeScreenshot())
            assertTrue(File(dir, "$name-${if (night) "dark" else "light"}.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) })
            bitmap.recycle()
        }
        compose.runOnIdle { dark.value = false }
    }
}
