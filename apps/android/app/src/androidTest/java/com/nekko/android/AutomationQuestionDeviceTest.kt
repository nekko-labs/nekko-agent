package com.nekko.android

import android.Manifest
import android.app.NotificationManager
import android.graphics.Bitmap
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.connection.Notices
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.PrefStore
import com.nekko.android.data.Remote
import com.nekko.android.data.SecureStore
import com.nekko.android.ui.Routes
import com.nekko.android.ui.screens.AutomationQuestionScreen
import com.nekko.android.ui.screens.AutomationsScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.Channels
import com.nekko.protocol.Events
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RelayStatus
import com.nekko.protocol.SoftwareChangeSigner
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.WaitingAutomation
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
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.CopyOnWriteArrayList

/** Answering a waiting automation (#5806) over an in-memory computer; the iPhone's AutomationQuestionTests. */
class AutomationQuestionDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val answers = CopyOnWriteArrayList<String>()
    private val events = MutableSharedFlow<Pair<String, JsonElement>>()
    @Volatile private var oldComputer = false
    @Volatile private var asksAgain = false
    @Volatile private var answered = setOf<String>()
    private lateinit var repo: ComputersRepository
    private val dark = mutableStateOf(false)

    @After fun stop() = scope.cancel()

    private fun questions(): JsonElement {
        val now = System.currentTimeMillis()
        fun run(id: String, name: String, step: String, text: String, hash: String = "h-$id", files: String = "[]", more: String = "") =
            """{"runId":"$id","workflowId":"w-$id","name":"$name","step":"$step","hash":"$hash","text":"$text","askedAt":${now - 60_000},"expiresAt":${now + 86_400_000},"files":$files$more}"""
        val all = mapOf(
            "invoice" to run("invoice", "Send the monthly invoice", "Send the invoice to Mori Design?",
                "To: accounts@mori.example\\nSubject: Invoice 2026-12\\n\\nHello Mori Design,\\n\\nHere is the invoice for December: ¥330,000, due on January 31.\\n\\nThank you.",
                files = """[{"name":"invoice-2026-12.txt","size":74},{"name":"hours.csv","size":40}]"""),
            "post" to if (asksAgain) run("post", "Weekly update", "Post this new update?", "Version 2 is out today.", hash = "h-post-2", more = ""","editable":true,"changed":true""")
            else run("post", "Weekly update", "Post this update?", "Version 2 is out.", more = ""","editable":true"""),
            "deploy" to run("deploy", "Renew the server", "Run this on the server?", "Sign in with [hidden]\\nthen renew the certificate", more = ""","blocked":"hidden""""),
        )
        return WireJson.parseToJsonElement(all.filterKeys { it !in answered }.values.joinToString(",", "[", "]"))
    }

    private inner class Computer : Remote {
        override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
        override val events = this@AutomationQuestionDeviceTest.events
        override val welcome = MutableSharedFlow<WelcomedDevice>()
        override fun connect() { status.value = RelayStatus(RelayState.ONLINE) }
        override fun close() { status.value = RelayStatus(RelayState.IDLE) }
        override fun nudge() = Unit
        override fun reconnect() = Unit
        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
        override suspend fun call(channel: String, vararg args: JsonElement): JsonElement = when (channel) {
            Channels.AUTOMATIONS_WAITING -> if (oldComputer) throw RelayException("no", PhoneRefusal("channel-denied", channel)) else questions()
            Channels.AUTOMATIONS_FILE -> WireJson.parseToJsonElement(
                """{"path":"invoice-2026-12.txt","name":"invoice-2026-12.txt","size":74,"kind":"text","content":"Invoice 2026-12\nMori Design\nDesign work, December   ¥330,000\nDue January 31"}""",
            )
            Channels.TASKS_LIST -> WireJson.parseToJsonElement("[]")
            Channels.WORKFLOWS_LIST -> WireJson.parseToJsonElement(
                """[{"id":"w-invoice","name":"Send the monthly invoice","enabled":true,"stepCount":4,"lastStatus":"waiting"},{"id":"w-review","name":"Review pull requests","enabled":true,"stepCount":3,"lastStatus":"success"}]""",
            )
            else -> JsonNull
        }

        override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?): JsonElement {
            if (channel != Channels.WORKFLOW_ANSWER) return WireJson.parseToJsonElement("""{"registered":true}""")
            val a = args[0] as JsonObject
            answers += a.toString()
            if ("\"post\"" == a["runId"].toString() && !asksAgain) {
                asksAgain = true
                return WireJson.parseToJsonElement("""{"ok":false,"why":"changed"}""")
            }
            answered = answered + a["runId"].toString().trim('"')
            return WireJson.parseToJsonElement("""{"ok":true}""")
        }
    }

    private fun signer(): SoftwareChangeSigner {
        val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        return SoftwareChangeSigner(keys.private, keys.public as ECPublicKey)
    }

    private fun open() {
        repo = ComputersRepository(
            store = object : SecureStore {
                private val values = mutableMapOf<String, String>()
                override suspend fun get(key: String) = values[key]
                override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
            },
            remotes = { _, _ -> Computer() },
            scope = scope, deviceName = { "Pixel" }, deriveKey = { _, _ -> ByteArray(32) }, changeSigner = signer(),
        )
        runBlocking {
            repo.rename(repo.pair(testPairing()), "Studio Mac")
            repo.load()
        }
        val prefs = PhonePrefs(object : PrefStore {
            private val values = mutableMapOf<String, String>()
            override fun getString(name: String) = values[name]
            override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
        })
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                NekkoTheme(dark = dark.value) {
                    val nav = rememberNavController()
                    NavHost(nav, startDestination = Routes.AUTOMATIONS) {
                        composable(Routes.AUTOMATIONS) {
                            AutomationsScreen(repo, prefs, onBack = {}, onQuestion = { computer, run -> nav.navigate(Routes.automationQuestion(computer, run)) })
                        }
                        composable(Routes.AUTOMATION_QUESTION, listOf("computer", "run").map { navArgument(it) { type = NavType.StringType } }) { e ->
                            AutomationQuestionScreen(repo, e.arguments?.getString("computer").orEmpty(), e.arguments?.getString("run").orEmpty(), onBack = { nav.popBackStack() })
                        }
                    }
                }
            }
        }
    }

    @Test fun aQuestionIsShownWholeAndAnswered() {
        open()
        awaitText("Send the invoice to Mori Design?")
        shots("waiting-list")
        compose.onNodeWithText("Send the invoice to Mori Design?").performClick()
        awaitTag("question.yes")
        compose.onNodeWithTag("question.text").assertTextContains("¥330,000, due on January 31.", substring = true)
        shots("waiting-question")
        compose.onAllNodesWithTag("question.file")[0].performClick()
        awaitText("Design work, December", substring = true)
        shots("waiting-file")
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        awaitTag("question.yes")
        compose.onNodeWithTag("question.yes").performClick()
        awaitText("Post this update?")
        compose.onNodeWithText("Send the invoice to Mori Design?").assertDoesNotExist()
        assertEquals(listOf("""{"runId":"invoice","hash":"h-invoice","yes":true}"""), answers.toList())
    }

    @Test fun aChangedQuestionIsLookedAtAgainBeforeAnAnswer() {
        open()
        awaitText("Post this update?")
        compose.onNodeWithText("Post this update?").performClick()
        awaitTag("question.edit")
        shots("waiting-edit")
        compose.onNodeWithTag("question.edit").performTextReplacement("Version 2 is here.")
        compose.onNodeWithTag("question.yes").performClick()
        awaitTag("question.look")
        compose.onNodeWithTag("question.yes").assertDoesNotExist()
        shots("waiting-changed")
        compose.onNodeWithTag("question.look").performClick()
        awaitText("Post this new update?")
        compose.onNodeWithTag("question.edit").assertTextContains("Version 2 is out today.")
        compose.onNodeWithTag("question.yes").assertIsEnabled()
        assertEquals(listOf("""{"runId":"post","hash":"h-post","yes":true,"text":"Version 2 is here."}"""), answers.toList())
    }

    @Test fun whatCannotBeShownOffersNoYes() {
        open()
        awaitText("Run this on the server?")
        compose.onNodeWithText("Run this on the server?").performClick()
        awaitTag("question.blocked")
        compose.onNodeWithTag("question.yes").assertDoesNotExist()
        compose.onNodeWithTag("question.no").assertIsEnabled()
        shots("waiting-blocked")
    }

    @Test fun anAnswerGivenElsewhereEndsTheQuestionHere() {
        open()
        awaitText("Run this on the server?")
        compose.onNodeWithText("Run this on the server?").performClick()
        awaitTag("question.no")
        answered = setOf("deploy")
        runBlocking { events.emit(Events.WORKFLOWS_UPDATED to WireJson.parseToJsonElement("""{"workflows":[],"runs":[]}""")) }
        awaitTag("question.note")
        compose.onNodeWithTag("question.no").assertDoesNotExist()
        assertTrue(answers.isEmpty())
    }

    @Test fun anOlderComputerSaysWhereToAnswer() {
        oldComputer = true
        open()
        awaitText("Waiting for your yes. Answer it on Studio Mac.")
        compose.onNodeWithTag("automations.waiting").assertDoesNotExist()
        shots("waiting-old-computer")
    }

    @Test fun theNotificationSaysNothingOfTheQuestion() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        val manager = app.getSystemService(NotificationManager::class.java)
        val run = checkNotNull(WaitingAutomation.list(questions()).firstOrNull { it.runId == "invoice" })
        val notices = Notices(app)
        notices.postAutomation("mac", run)
        compose.waitUntil(5_000) { manager.activeNotifications.any { it.tag == "automation:invoice" } }
        val n = manager.activeNotifications.first { it.tag == "automation:invoice" }.notification
        val words = listOf("android.title", "android.text").joinToString { n.extras.getCharSequence(it).toString() }
        assertTrue(words, words.startsWith("An automation needs your yes"))
        for (private in listOf("invoice", "Mori", "330")) assertFalse(words.contains(private))
        assertNull("no answer from the lock screen", n.actions)
        notices.clearAutomation("invoice")
        compose.waitUntil(5_000) { manager.activeNotifications.none { it.tag == "automation:invoice" } }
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
