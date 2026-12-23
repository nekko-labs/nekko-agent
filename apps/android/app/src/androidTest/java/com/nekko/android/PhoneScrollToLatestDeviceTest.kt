package com.nekko.android

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.data.SecureStore
import com.nekko.android.phone.PhoneChats
import com.nekko.android.phone.PhoneHTTP
import com.nekko.android.phone.PhoneScreen
import com.nekko.android.ui.theme.NekkoTheme
import com.nekko.protocol.PhoneChat
import com.nekko.protocol.PhoneMessage
import com.nekko.protocol.PhoneRequest
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PhoneScrollToLatestDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    @After fun tearDown() { scope.cancel() }

    @Test fun idleHistoryPillReturnsToLatest() {
        open((1..40).map { i ->
            PhoneMessage("m$i", if (i % 2 == 0) "assistant" else "user",
                if (i == 40) "Latest saved reply" else "Project update $i with details and next steps.", i.toLong())
        })
        val revision = InstrumentationRegistry.getArguments().getString("nekkoRevision")
        val transcript = compose.onNodeWithTag("phone.transcript")
        if (revision == "before") {
            transcript.performScrollToIndex(39)
        } else {
            compose.waitUntil(10_000) { visibleText("Latest saved reply") && atBottom() }
            compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
        }
        transcript.performTouchInput { swipeDown(durationMillis = 500) }
        if (revision != "before") compose.waitUntil(10_000) { hasPill() }
        if (revision != null) {
            transcript.performScrollToIndex(24)
            compose.waitForIdle()
            // Allow the emulator compositor to present the completed fade before UiAutomation reads it.
            Thread.sleep(500)
            compose.waitForIdle()
            captureHistory(revision)
        }
        if (revision == "before") return
        compose.onNodeWithTag("chat.scrollToLatest").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { visibleText("Latest saved reply") && atBottom() && !hasPill() }
        compose.onNode(hasText("Latest saved reply", substring = true)).assertIsDisplayed()
        compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
    }

    @Test fun emptyChatHasNoPill() {
        open(emptyList())
        compose.onNodeWithTag("phone.transcript").assertIsDisplayed()
        compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
    }

    @Test fun shortChatHasNoPill() {
        open(listOf(PhoneMessage("m1", "assistant", "A short reply", 1)))
        compose.onNode(hasText("A short reply", substring = true)).assertIsDisplayed()
        compose.onNodeWithTag("chat.scrollToLatest").assertDoesNotExist()
    }

    private fun captureHistory(revision: String) {
        val image = checkNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        val dir = File(compose.activity.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        File(dir, "phone-scroll-to-latest-$revision.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    private fun open(messages: List<PhoneMessage>) {
        val chat = PhoneChat("phone:test", "Synthetic chat", "provider", "model", 1, 1, messages)
        val store = MemoryStore(Json.encodeToString(ListSerializer(PhoneChat.serializer()), listOf(chat)))
        val http = object : PhoneHTTP {
            override suspend fun send(request: PhoneRequest, line: ((String) -> Boolean)?): String =
                error("Unexpected HTTP request in phone scroll test")
        }
        val phone = PhoneChats(store, http, scope)
        runBlocking { phone.load() }
        compose.setContent { NekkoTheme(dark = false) { PhoneScreen(phone, startChat = chat.id) {} } }
    }

    private fun visibleText(text: String) = compose.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty()
    private fun hasPill() = compose.onAllNodes(hasTestTag("chat.scrollToLatest")).fetchSemanticsNodes().isNotEmpty()
    private fun atBottom(): Boolean {
        val node = compose.onAllNodes(hasTestTag("phone.transcript")).fetchSemanticsNodes().singleOrNull() ?: return false
        val axis = node.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) ?: return false
        return axis.value() >= axis.maxValue() - 0.01f
    }

    private class MemoryStore(chats: String) : SecureStore {
        private val values = mutableMapOf("phone.chats.v1" to chats)
        override suspend fun get(key: String) = values[key]
        override suspend fun set(key: String, value: String?) {
            if (value == null) values.remove(key) else values[key] = value
        }
    }
}
