package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasText
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.data.*
import com.nekko.protocol.*
import com.nekko.android.lock.AppLock
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.ui.screens.ChatScreen
import com.nekko.android.ui.screens.NewChatScreen
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.rememberSimpleView
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.android.voice.AndroidMic
import com.nekko.android.voice.Dictation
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * #2448: the composer's bottom row as the desktop's (+, folder, asks-first, mic beside Send) and
 * New chat's icon-only Chat / Image toggle. The real ChatScreen and NewChatScreen over a synthetic,
 * memory-only computer (no relay, credentials or microphone). Runs unchanged on the base revision
 * (`-e nekkoRevision before`) for the before shots; saves `evidence/composer-<name>-<revision>.png`.
 */
class ComposerEvidenceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val remote = ComposerEvidenceRemote()
    private val prefs = PhonePrefs(ComposerEvidencePrefs())
    private val appLock = AppLock(true).apply { unlock() }
    private val stores = androidx.lifecycle.ViewModelStore()
    private val before = InstrumentationRegistry.getArguments().getString("nekkoRevision") == "before"

    private fun repo(second: ComposerEvidenceRemote? = null): ComputersRepository {
        val repo = ComputersRepository(ComposerEvidenceStore(), RemoteFactory { config, _ -> if (config.room == "a1b2c3d4e5f60719" && second != null) second else remote }, scope, { "Composer fixture phone" },
            deriveKey = { _, _ -> ByteArray(32) }, changeSigner = SoftwareChangeSigner.generate(), offlineFiles = ComposerEvidenceFiles())
        runBlocking {
            repo.load() // ChatsScreen waits for the repository's initial load before showing the list.
            repo.pair(PairingLink("wss://relay.example.dev", "a1b2c3d4e5f60718", "00112233445566778899aabbccddeeff", pair = "ABC123",
                hostKey = "BJ7go4GGB9flqEQfjn77eO+WT5J+xi8WJkMUlZycp+JNohdWg8JmKM5w1b22gUGNVRucsADtge0BdgHP9q8HUaE="))
            remote.online()
        }
        compose.waitUntil(10_000) { repo.state.value.conn == RelayState.ONLINE && !repo.state.value.summariesLoading }
        return repo
    }

    @After fun close() { stores.clear(); scope.cancel() }

    @Test fun chatComposerBottomRow() {
        prefs.set(Dictation.ENABLED, true)
        val repo = repo()
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("composer", vm)
        // As MainActivity and NekkoNavHost host it: edge to edge, resized for the keyboard, inside the safe area.
        // Without this the bare test activity leaves the box behind the keyboard.
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.safeDrawingPadding()) {
                        ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = true)
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { repo.state.value.workspaces.isNotEmpty() }
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput("Tidy up the settings page")
        if (!before) {
            // The mode line (#5135): the shelf under the panel; the folder is under the title.
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer.folder").fetchSemanticsNodes().isNotEmpty() }
            // #5175: while typing, the formatting keys take the mode line's place on the shelf, as on the iPhone.
            keysThenModeLine("chat-keyboard-keys")
            val voice = compose.onNodeWithTag("composer.send").getBoundsInRoot()
            val card = compose.onNodeWithTag("composer.card").getBoundsInRoot()
            val line = compose.onNodeWithTag("composer.modeLine").getBoundsInRoot()
            val mode = compose.onNodeWithTag("composer.modeLine.mode").getBoundsInRoot()
            val model = compose.onNodeWithTag(com.nekko.android.ui.chat.ModeTags.MODEL_EFFORT).getBoundsInRoot()
            val ring = compose.onNodeWithTag(com.nekko.android.ui.chat.ModeTags.CONTEXT).getBoundsInRoot()
            assertTrue("The mode line sits on the shelf, under the panel", line.top >= card.bottom - 1.dp)
            assertTrue("Configuration, then model and effort, then the context count", mode.right <= model.left + 1.dp && model.left < ring.left)
            // The chip is drawn 32 dp tall inside its target.
            val target = with(compose.density) { 47.9.dp.toPx() }
            listOf("composer.modeLine.mode", "chat.modelEffort").forEach { assertTrue("48dp target: $it", compose.onNodeWithTag(it).fetchSemanticsNode().touchBoundsInRoot.height >= target) }
            compose.onNodeWithTag("chat.asksFirst").assertDoesNotExist()
            // #4028: with the keyboard up, the box sits above it with the hide-keyboard button; tapping it hides the keyboard.
            if (compose.onAllNodesWithTag("composer.hideKeyboard").fetchSemanticsNodes().isNotEmpty()) {
                shot("chat-keyboard")
                compose.onNodeWithTag("composer.hideKeyboard").performClick()
                compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer.hideKeyboard").fetchSemanticsNodes().isEmpty() }
            }
        }
        shot("chat")
        if (!before) {
            compose.onNodeWithTag("composer.folder").performClick()
            compose.waitUntil(5_000) { vm.filesOpen.value != null }
        }
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE })
    }

    /** The desktop's details row and its context breakdown, in a chat and in New chat (phone-chat-like-desktop-design.html). */
    @Test fun contextRingLikeTheDesktop() {
        if (before) return
        prefs.set(com.nekko.android.monitors.EXPERT_MODE, true)
        val repo = repo()
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("context", vm)
        val newChat = androidx.compose.runtime.mutableStateOf(false)
        // As MainActivity hosts it: edge to edge and resized for the keyboard, so the box sits on the keyboard.
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = true) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    if (newChat.value) NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = {})
                    else ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = false)
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("127k / 200k", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        shot("context-chat")
        compose.onNodeWithTag(com.nekko.android.ui.chat.ModeTags.CONTEXT).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("Total in use")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(androidx.compose.ui.test.hasText("Window reported by the model catalog. Usage is estimated.")).assertExists()
        compose.onNode(androidx.compose.ui.test.hasText("Free space")).assertExists()
        shot("context-chat-breakdown")
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(5_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("Total in use")).fetchSemanticsNodes().isEmpty() }

        newChat.value = true
        compose.waitUntil(10_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("8.4k / 200k", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("newChat.greeting").assertExists()
        shot("context-new-chat")
        compose.onNode(hasSetTextAction()).performTextInput("Fix the failing login test")
        compose.waitForIdle()
        compose.onNodeWithTag(com.nekko.android.ui.chat.ModeTags.CONTEXT).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("Your message")).fetchSemanticsNodes().isNotEmpty() }
        shot("context-new-chat-breakdown")
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE || it == Channels.SESSION_CREATE })
    }

    @Test fun newChatKindFromPlusMenu() {
        val repo = repo()
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = {})
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.composer").fetchSemanticsNodes().isNotEmpty() }
        shot("new-chat")
        if (!before) {
            // The chosen model is inside the action row.
            compose.onNodeWithTag("newChat.composer").assertExists()
            compose.waitUntil(10_000) { compose.onAllNodes(androidx.compose.ui.test.hasText("Text model", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
            // The kind is chosen in the mode chip after +, which stays in picture mode.
            compose.onNodeWithTag("newChat.mode").performClick()
            compose.onNodeWithTag("newChat.kind.agent").assertExists()
            compose.onNodeWithTag("newChat.kind.video").assertExists()
            compose.onNodeWithTag("newChat.kind.photo").performClick()
            compose.waitForIdle()
            Thread.sleep(400)
            shot("new-chat-image")
            compose.onNodeWithTag("newChat.mode").performClick()
            compose.onNodeWithTag("newChat.kind.agent").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("newChat.composer").fetchSemanticsNodes().isNotEmpty() }
        }
    }

    @Test fun compactEntryRestoresDraftAndOpensPhotoPicker() {
        val repo = repo()
        val editor = androidx.compose.runtime.mutableStateOf(false)
        var attach = false
        var launches = 0
        val picker = object : androidx.activity.result.ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: androidx.activity.result.contract.ActivityResultContract<I, O>,
                                         input: I, options: androidx.core.app.ActivityOptionsCompat?) {
                assertTrue(contract is androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia)
                launches++
                dispatchResult(requestCode, android.app.Activity.RESULT_CANCELED, null)
            }
        }
        val owner = object : androidx.activity.result.ActivityResultRegistryOwner { override val activityResultRegistry = picker }
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs),
                    androidx.activity.compose.LocalActivityResultRegistryOwner provides owner) {
                    if (editor.value) NewChatScreen(repo, onBack = { editor.value = false }, onPair = {}, onCreated = {}, openAttach = attach)
                    else com.nekko.android.ui.screens.ChatsScreen(repo, onOpenChat = {}, onNewChat = { attach = false; editor.value = true },
                        onAttachNewChat = { attach = true; editor.value = true }, onComputers = {}, onPair = {}, onSettings = {})
                }
            }
        }
        compose.onNodeWithTag("chats.list").assertExists()
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(0)
        shot("agents-compact")
        compose.onNodeWithTag("agents.compose").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused().performTextInput("Resume this draft")
        compose.onNode(hasContentDescription("Back")).performClick()
        compose.onNodeWithTag("agents.attach").performClick()
        compose.waitUntil(5000) { launches == 1 }
        compose.onNode(hasSetTextAction()).assertIsFocused()
        compose.onNode(androidx.compose.ui.test.hasText("Resume this draft")).assertExists()
        shot("agents-expanded")
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.SESSION_CREATE })
    }

    @Test fun morphOpensInPlaceAndMinimizesKeepingTheDraft() {
        if (before) return
        val repo = repo()
        var created = false
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    val morph = com.nekko.android.ui.chat.rememberComposerMorph()
                    com.nekko.android.ui.chat.ComposerMorphHost(
                        morph = morph,
                        agents = { barHidden ->
                            com.nekko.android.ui.screens.ChatsScreen(repo, barHidden = barHidden, onOpenChat = {}, onNewChat = { morph.open() },
                                onAttachNewChat = { morph.open(withAttach = true) }, onComputers = {}, onPair = {}, onSettings = {})
                        },
                        composer = {
                            NewChatScreen(repo, minimize = true, onBack = { morph.minimize() }, onPair = {}, onCreated = { created = true })
                        },
                    )
                }
            }
        }
        compose.waitUntil(30_000) { compose.onAllNodesWithTag("chats.list").fetchSemanticsNodes().isNotEmpty() }
        shot("agents-compact")
        compose.onNodeWithTag("agents.compose").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused().performTextInput("Resume this draft")
        shot("agents-expanded")
        // Nekko over the panel laughs at a tap, for 1.2 s, and the message keeps the keyboard.
        val hello = compose.activity.getString(R.string.mascot_hello)
        fun laughing() = compose.onNodeWithTag("newChat.mascot").fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.StateDescription] == hello
        assertFalse(laughing())
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("newChat.mascot").performClick()
        compose.mainClock.advanceTimeBy(100)
        assertTrue(laughing())
        shot("agents-laugh")
        compose.mainClock.autoAdvance = true
        compose.waitUntil(30_000) { !laughing() }
        compose.onNode(hasSetTextAction()).assertIsFocused()
        compose.onNodeWithTag("newChat.minimize").performClick()
        compose.waitUntil(30_000) { compose.onAllNodesWithTag("agents.compose").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("agents.compose").assert(androidx.compose.ui.test.hasText("Resume this draft"))
        shot("agents-minimized")
        assertFalse(created)
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.SESSION_CREATE })
    }

    /** The model, folder and Asks first as lifted chips, in light and dark: a chat, the model sheet open, New chat. Runs on the base revision too. */
    @Test fun liftedChipsLight() = liftedChips(dark = false)
    @Test fun liftedChipsDark() = liftedChips(dark = true)

    private fun liftedChips(dark: Boolean) {
        val tone = if (dark) "dark" else "light"
        val repo = repo()
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("chips-$tone", vm)
        val newChat = androidx.compose.runtime.mutableStateOf(false)
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.safeDrawingPadding()) {
                        if (newChat.value) NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = {})
                        else ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = false)
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { repo.state.value.workspaces.isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer.modeLine").fetchSemanticsNodes().isNotEmpty() }
        shot("chip-chat-$tone")
        compose.onNodeWithTag(com.nekko.android.ui.chat.ModeTags.MODEL_EFFORT).performClick()
        compose.waitForIdle()
        shot("chip-chat-model-open-$tone")
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitForIdle()
        newChat.value = true
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.composer").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.configurations").fetchSemanticsNodes().isNotEmpty() }
        shot("chip-new-chat-$tone")
        if (before) return
        // The computer and the folder are inside Configurations (#5567).
        compose.onAllNodesWithTag("newChat.device").assertCountEquals(0)
        compose.onNodeWithTag("newChat.configurations").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("newChat.device").fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(androidx.compose.ui.test.hasTestTag("mode.adv.folders") or androidx.compose.ui.test.hasTestTag("mode.simple.folders")).assertExists()
        shot("chip-new-chat-configurations-$tone")
    }

    @Test fun newChatStartsWithItsFirstPrompt() {
        if (before) return
        val repo = repo()
        var created: String? = null
        prefs.set(com.nekko.android.monitors.EXPERT_MODE, true)
        // Enable all optional row controls without invoking the microphone.
        prefs.set(com.nekko.android.voice.Dictation.ENABLED, true)
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs), com.nekko.android.ui.security.LocalPhonePrefs provides prefs) {
                    NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = { created = it })
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("newChat.model").fetchSemanticsNodes().isNotEmpty() && repo.state.value.workspaces.isNotEmpty() }
        fun tag(id: String) = compose.onNodeWithTag(id).getBoundsInRoot()
        fun button(label: String) = compose.onNode(hasContentDescription(label)).getBoundsInRoot()
        val input = compose.onNode(hasSetTextAction()).assertIsFocused().getBoundsInRoot()
        // The round button is the mic while the box is empty (tap dictates, double tap talks).
        val actions = listOf(button("Add"), button("Dictate"))
        val card = tag("composer.card")
        assertTrue("Prompt and actions stay inside the panel", (actions + input).all { it.right > it.left && it.left >= card.left && it.right <= card.right })
        assertTrue("The message sits above its action row, as on the iPhone", actions.all { input.bottom <= it.top + 1.dp })
        assertTrue("Add and the round button share the action row", actions.zipWithNext().all { (a, b) -> a.right <= b.left && a.top < b.bottom && b.top < a.bottom })
        val mode = tag("newChat.mode")
        assertTrue("The mode follows + in the action row", mode.left >= actions[0].right - 1.dp && mode.right <= actions[1].left)
        // One row on the shelf under the panel; its chips stay reachable on narrow screens.
        for (id in listOf("newChat.configurations", "newChat.model")) {
            val option = compose.onNodeWithTag(id).performScrollTo().getBoundsInRoot()
            // Read again: scrolling to a chip can move the panel too.
            assertTrue("$id is on the shelf", option.right > option.left && option.top >= tag("composer.card").bottom - 1.dp)
        }
        assertTrue("and the context count at its end", tag(com.nekko.android.ui.chat.ModeTags.CONTEXT).top >= tag("composer.card").bottom - 1.dp)
        compose.onNode(hasContentDescription("Add")).performClick()
        compose.onNodeWithTag("composer.pickPhotos").assertExists()
        compose.onNode(androidx.compose.ui.test.hasText("Dictate")).assertDoesNotExist()
        shot("new-chat-plus")
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer.pickPhotos").fetchSemanticsNodes().isEmpty() }
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).performTextInput("Tidy the settings page")
        compose.onNodeWithTag("newChat.configurations").performScrollTo().performClick()
        compose.onNodeWithTag("mode.adv.folders").performScrollTo().performClick()
        compose.onNodeWithTag("folders.other.app").performClick()
        shot("new-chat-configurations")
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("mode.adv.foldersSheet").fetchSemanticsNodes().isEmpty() }
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("newChat.configurationsSheet").fetchSemanticsNodes().isEmpty() }
        shot("new-chat-typed")
        compose.onNode(androidx.compose.ui.test.hasContentDescription("Send")).performClick()
        compose.waitUntil(10_000) { created == "new-chat" }
        // Made in the folder, then the prompt goes (through the outbox) to that chat.
        compose.waitUntil(10_000) { remote.calls.any { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE } }
        assertTrue(remote.calls.indexOf(Channels.SESSION_CREATE) < remote.calls.indexOfFirst { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE })
    }

    @Test fun parityNewChatLight() = parityNewChat(false)
    @Test fun parityNewChatDark() = parityNewChat(true)
    @Test fun parityChatLight() = parityChat(false)
    @Test fun parityChatDark() = parityChat(true)

    /** The iPhone parity pass: Agents with the slim bar, the open New chat, three typed lines and the model menu. */
    private fun parityNewChat(dark: Boolean) {
        if (before) return
        val t = if (dark) "dark" else "light"
        prefs.set(Dictation.ENABLED, true)
        val repo = repo()
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs), com.nekko.android.ui.security.LocalPhonePrefs provides prefs) {
                    val morph = com.nekko.android.ui.chat.rememberComposerMorph()
                    com.nekko.android.ui.chat.ComposerMorphHost(
                        morph = morph,
                        agents = { barHidden ->
                            com.nekko.android.ui.screens.ChatsScreen(repo, barHidden = barHidden, onOpenChat = {}, onNewChat = { morph.open() },
                                onAttachNewChat = { morph.open(withAttach = true) }, onComputers = {}, onPair = {}, onSettings = {})
                        },
                        composer = {
                            NewChatScreen(repo, minimize = true, onBack = { morph.minimize() }, onPair = {}, onCreated = {})
                        },
                    )
                }
            }
        }
        compose.onNodeWithTag("chats.list").assertExists()
        shot("$t-1-agents-slim")
        compose.onNodeWithTag("agents.compose").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused()
        // The emulator's keyboard reports its final height late: a keystroke and its undo make the layout read it.
        Thread.sleep(1500)
        compose.onNode(hasSetTextAction()).performTextInput(" ")
        compose.onNode(hasSetTextAction()).performTextReplacement("")
        Thread.sleep(1500)
        shot("$t-2-new-chat-open")
        compose.onNode(hasSetTextAction()).performTextInput("Tidy up the settings page\nand fix the spacing between rows\nthen run the tests")
        shot("$t-3-new-chat-three-lines")
        compose.onNodeWithTag("newChat.model").performClick()
        shot("$t-4-model-menu")
    }

    /**
     * #5175: with the keyboard up, the formatting keys take the mode line's row on the shelf; with it
     * down, the mode line is back. Leaves the keyboard down.
     */
    private fun keysThenModeLine(name: String) {
        if (compose.onAllNodesWithTag("composer.keyboardBar").fetchSemanticsNodes().isNotEmpty()) {
            val keys = compose.onNodeWithTag("composer.keyboardBar").getBoundsInRoot()
            val card = compose.onNodeWithTag("composer.card").getBoundsInRoot()
            assertTrue("The formatting keys take the shelf's row", keys.top >= card.bottom - 1.dp)
            compose.onNodeWithTag("composer.modeLine").assertDoesNotExist()
            shot(name)
        }
        compose.runOnUiThread {
            val w = compose.activity.window
            androidx.core.view.WindowCompat.getInsetsController(w, w.decorView).hide(androidx.core.view.WindowInsetsCompat.Type.ime())
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer.modeLine").fetchSemanticsNodes().isNotEmpty() }
    }

    /** The iPhone parity pass: a chat's composer with one typed line. */
    private fun parityChat(dark: Boolean) {
        if (before) return
        val t = if (dark) "dark" else "light"
        val repo = repo()
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("parity", vm)
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = dark) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs)) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.safeDrawingPadding()) {
                        ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = true)
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { repo.state.value.workspaces.isNotEmpty() }
        compose.onAllNodes(hasSetTextAction()).onFirst().performTextInput("Tidy up the settings page")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer.folder").fetchSemanticsNodes().isNotEmpty() }
        keysThenModeLine("$t-5-chat-composer-keys")
        android.util.Log.i("parity", "card=" + compose.onNodeWithTag("composer.card").getBoundsInRoot() +
            " modeLine=" + compose.onNodeWithTag("composer.modeLine").getBoundsInRoot())
        shot("$t-5-chat-composer")
    }

    @Test fun reusableNewChatEvidence() {
        val repo = repo()
        var created: String? = null
        val name = androidx.compose.runtime.mutableStateOf<String?>(null)
        reusableFixture { NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = { created = it }, greetingFirstName = name.value) }
        val message = compose.onNode(hasSetTextAction())
        // On a holiday his wish takes the first question's place.
        compose.onNode(hasText(compose.activity.getString(Holiday.on()?.greeting ?: R.string.newchat_q_work_on))).assertExists()
        shot("reusable-new-chat-generic")

        compose.onNode(hasContentDescription("Add")).performClick()
        compose.onNodeWithTag("composer.savedPrompts").assertExists()
        compose.onNodeWithTag("composer.skills").assertExists()
        shot("reusable-new-chat-add")
        compose.onNodeWithTag("composer.savedPrompts").performClick()
        compose.onNode(hasText("/outline")).performClick()
        message.assert(hasText("Outline the next release."))
        assertTrue(repo.drafts.draft(DraftStore.NEW_CHAT).text == "Outline the next release.")

        message.performClick()
        message.performTextReplacement("/")
        compose.onNode(hasText("/review")).assertExists()
        compose.onNode(hasText("/outline")).assertExists()
        shot("reusable-new-chat-slash")
        compose.onNode(hasText("/review")).performClick()
        compose.onNode(hasContentDescription("Remove skill /review")).assertExists()
        assertTrue(repo.drafts.draft(DraftStore.NEW_CHAT).skill?.name == "review")
        // Nothing happened just by choosing a reusable item.
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE || it == Channels.SESSION_CREATE })

        compose.runOnIdle { name.value = "Philip" }
        compose.onNode(hasText("What’s next, Philip?")).assertExists()
        shot("reusable-new-chat-named")
        compose.onNode(hasContentDescription("Send")).performClick()
        compose.waitUntil(10_000) { created == "new-chat" && remote.sent.isNotEmpty() }
        val payload = remote.sent.first().toString()
        assertTrue(payload, payload.contains("\"skill\":{\"name\":\"review\""))
        assertFalse(payload, payload.contains("Philip"))
    }

    @Test fun reusableExistingChatEvidence() {
        val repo = repo()
        val vm = ChatViewModel("composer-session", repo, AndroidMic(compose.activity), prefs)
        stores.put("reusable", vm)
        reusableFixture { ChatScreen(vm, onBack = {}, onSettings = {}, onNewChat = {}, dictationOn = false) }
        compose.waitUntil(10_000) {
            compose.onAllNodes(hasText("The settings page is tidy now.", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        shot("reusable-existing-chat")
        compose.onNode(hasContentDescription("Add")).performClick()
        compose.onNodeWithTag("composer.skills").assertExists()
        compose.onNodeWithTag("composer.savedPrompts").assertExists()
        shot("reusable-existing-chat-add")
        compose.onNodeWithTag("composer.skills").performClick()
        compose.onNode(hasText("/review")).performClick()
        compose.onNode(hasContentDescription("Remove skill /review")).performClick()
        compose.onNode(hasSetTextAction()).performClick()
        compose.onNode(hasSetTextAction()).performTextInput("/")
        compose.onNode(hasText("/review")).assertExists()
        compose.onNode(hasText("/outline")).assertExists()
        shot("reusable-existing-chat-slash")
        compose.onNode(hasText("/outline")).performClick()
        compose.onNode(hasSetTextAction()).assert(hasText("Outline the next release."))
        assertFalse(remote.calls.any { it == Channels.CHAT_SEND || it == Channels.CHAT_QUEUE || it == Channels.SESSION_CREATE })
    }

    @Test fun reusableDraftStaysOnItsComputerDuringCreate() {
        val second = ComposerEvidenceRemote()
        val repo = repo(second)
        val original = checkNotNull(repo.state.value.activeId)
        val creating = kotlinx.coroutines.CompletableDeferred<Unit>()
        val finishCreate = kotlinx.coroutines.CompletableDeferred<Unit>()
        remote.beforeCreate = { creating.complete(Unit); finishCreate.await() }
        var created: String? = null
        reusableFixture { NewChatScreen(repo, onBack = {}, onPair = {}, onCreated = { created = it }) }
        val message = compose.onNode(hasSetTextAction())
        message.performClick()
        message.performTextInput("Review this /rev")
        compose.onNode(hasText("/review")).performClick()
        compose.onNode(hasContentDescription("Send")).performClick()
        compose.waitUntil(5_000) { creating.isCompleted }
        runBlocking {
            repo.pair(PairingLink("wss://second.example.dev", "a1b2c3d4e5f60719", "00112233445566778899aabbccddeeff", pair = "ABC124",
                hostKey = java.util.Base64.getEncoder().encodeToString(SyncCrypto.SoftwareKey.generate().publicKeyX963)))
            second.online()
            finishCreate.complete(Unit)
        }
        compose.waitUntil(10_000) { repo.state.value.activeId != original && repo.state.value.conn == RelayState.ONLINE }
        compose.onNodeWithTag("newChat.composer").assertExists()
        compose.onNode(hasContentDescription("Remove skill /review")).assertDoesNotExist()
        assertTrue(repo.drafts.draft(DraftStore.NEW_CHAT).isEmpty)
        assertTrue(created == null && remote.sent.isEmpty() && second.sent.isEmpty())
        assertFalse(second.calls.contains(Channels.SESSION_CREATE))
        runBlocking { repo.connect(original); remote.online() }
        compose.waitUntil(10_000) { repo.state.value.activeId == original && repo.state.value.conn == RelayState.ONLINE }
        compose.onNode(hasContentDescription("Remove skill /review")).assertExists()
        message.assert(hasText("Review this "))
    }

    private fun reusableFixture(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.runOnUiThread {
            compose.activity.enableEdgeToEdge()
            @Suppress("DEPRECATION")
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            NekkoTheme(dark = false) {
                CompositionLocalProvider(LocalAppLock provides appLock, LocalSimple provides rememberSimpleView(prefs), com.nekko.android.ui.security.LocalPhonePrefs provides prefs) {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.safeDrawingPadding()) { content() }
                }
            }
        }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        var bitmap: Bitmap? = null
        for (i in 0 until 10) {
            bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
            if (bitmap != null) break
            Thread.sleep(300)
        }
        val revision = if (before) "before" else "after"
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "composer-$name-$revision.png").outputStream().use { bitmap!!.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap!!.recycle()
    }
}

private class ComposerEvidencePrefs : PrefStore {
    private val values = HashMap<String, String>()
    override fun getString(name: String) = values[name]
    override fun putString(name: String, value: String?) { if (value == null) values.remove(name) else values[name] = value }
}

private class ComposerEvidenceFiles : OfflineFiles {
    private val values = java.util.concurrent.ConcurrentHashMap<Pair<String, String>, JsonElement>()
    override fun load(computerId: String, name: String) = values[computerId to name]
    override fun save(computerId: String, name: String, value: JsonElement) { values[computerId to name] = value }
    override fun remove(computerId: String) { values.keys.removeAll { it.first == computerId } }
}

private class ComposerEvidenceStore : SecureStore {
    private val values = java.util.concurrent.ConcurrentHashMap<String, String>()
    override suspend fun get(key: String) = values[key]
    override suspend fun set(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
}

private class ComposerEvidenceRemote : Remote {
    override val status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    override val events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 32)
    override val dismissals = MutableSharedFlow<String>()
    override val welcome = MutableSharedFlow<WelcomedDevice>(replay = 1)
    val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
    val sent = java.util.concurrent.CopyOnWriteArrayList<JsonElement>()
    var beforeCreate: suspend () -> Unit = {}
    fun online() { welcome.tryEmit(WelcomedDevice("test", "Composer fixture phone", "android", PhoneProtocol.VERSION)); status.value = RelayStatus(RelayState.ONLINE) }
    override fun connect() { status.value = RelayStatus(RelayState.CONNECTING) }
    override fun close() { status.value = RelayStatus(RelayState.IDLE) }
    override fun nudge() = Unit
    override fun reconnect() = Unit
    override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement) = call(channel, *args)
    override suspend fun callSigned(channel: String, args: JsonArray, proof: JsonObject, stepUp: StepUpProof?, timeoutMs: Long?) = call(channel, *args.toTypedArray())
    private fun json(s: String) = WireJson.parseToJsonElement(s)
    override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
        calls += channel
        if (channel == Channels.CHAT_SEND || channel == Channels.CHAT_QUEUE) sent += args.last()
        return when (channel) {
            "app:info" -> json("""{"version":"composer-fixture","hostname":"Synthetic computer","capabilities":{"imageGeneration":true}}""")
            "settings:get" -> json("""{"defaultProviderId":"engine","defaultModelId":"text","prompts":[{"id":"outline","name":"outline","body":"Outline the next release."}]}""")
            "providers:list" -> json("""[{"id":"engine","kind":"engine","name":"Local","enabled":true}]""")
            "models:list" -> json("""[{"id":"text","name":"Text model","contextLength":200000,"effort":{"levels":[{"effort":"low"},{"effort":"high"}],"default":"high"}}]""")
            // The phone's view of `context:preview`: totals by source. A chat id the computer doesn't hold is a fresh chat.
            "context:preview" -> if ((args.firstOrNull() as? kotlinx.serialization.json.JsonPrimitive)?.content == "composer-session") {
                json("""{"usedTokens":127100,"contextWindow":200000,"sources":{"conversation":82100,"attached-file":18300,"system":14200,"guideline":8600,"memory":3900}}""")
            } else json("""{"usedTokens":8400,"contextWindow":128000,"sources":{"system":7200,"memory":1200}}""")
            "sessions:summaries" -> json("""[{"id":"composer-session","title":"Settings page","workspaceId":"app"}]""")
            "session:get" -> json("""{"id":"composer-session","title":"Settings page","providerId":"engine","modelId":"text","workspaceId":"app","messages":[{"id":"r1","role":"assistant","content":"The settings page is tidy now."}]}""")
            "session:create" -> { beforeCreate(); json("""{"id":"new-chat","messages":[]}""") }
            "workspace:list" -> json("""[{"id":"app","name":"nekko-agent","path":"/code/nekko-agent"}]""")
            "skills:list", "skills:all", "skills:runnable" -> json("""[{"name":"review","description":"Review the changes","category":"Code quality","source":"builtin"}]""")
            "prompts:list" -> json("""[{"id":"outline","name":"outline","body":"Outline the next release."}]""")
            "engine:models" -> JsonArray(emptyList())
            "chat:pending" -> JsonObject(emptyMap())
            else -> JsonNull
        }
    }
}
