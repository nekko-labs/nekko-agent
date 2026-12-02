package com.nekko.android

import com.nekko.android.chat.ChatController
import com.nekko.android.chat.ChatEnv
import com.nekko.protocol.PrivacyChannels
import com.nekko.protocol.PrivacyMark
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RemoteDefaults
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

/** Privacy Shield's marks in the phone's draft (decision 0137, #2600) against a fake computer. */
@OptIn(ExperimentalCoroutinesApi::class)
class PrivacyMarksControllerTest {
    private val online = ChatEnv(RelayState.ONLINE, null, RemoteDefaults("openai", "gpt-x"), "Mac")
    private val email = PrivacyMark("jane@acme.com", "[PII_EMAIL_1]", "email")

    private fun TestScope.controller(caller: FakeCaller) =
        ChatController("s1", caller, backgroundScope, { online }, now = { 42L }, newId = { "m1" })

    private fun preview(shields: Boolean, withEmail: Boolean): JsonElement = buildJsonObject {
        put("enabled", shields)
        put("reach", "cloud")
        put("findings", buildJsonArray {
            if (withEmail) add(buildJsonObject { put("kind", "email"); put("value", "jane@acme.com"); put("token", "[PII_EMAIL_1]") })
        })
    }

    private fun FakeCaller.previews() = calls.filter { it.channel == PrivacyChannels.PREVIEW }.map { c -> c.args.map { (it as JsonPrimitive).content } }

    @Test
    fun `a draft leaves the phone only when the shield covers the chat`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == PrivacyChannels.PREVIEW) preview(shields = false, withEmail = false) else kotlinx.serialization.json.JsonNull }
        val chat = controller(caller)
        chat.previewPrivacy("mail jane@acme.com")
        chat.previewPrivacy("mail jane@acme.com again")
        assertEquals(listOf(listOf("s1", "")), caller.previews())
        assertEquals(emptyList<PrivacyMark>(), chat.state.value.privacyMarks)
    }

    @Test
    fun `the shield marks the draft's values`() = runTest {
        val caller = FakeCaller { c ->
            if (c.channel == PrivacyChannels.PREVIEW) preview(shields = true, withEmail = (c.args[1] as JsonPrimitive).content.isNotEmpty())
            else kotlinx.serialization.json.JsonNull
        }
        val chat = controller(caller)
        chat.previewPrivacy("mail jane@acme.com")
        assertEquals(listOf(listOf("s1", ""), listOf("s1", "mail jane@acme.com")), caller.previews())
        assertEquals(listOf(email), chat.state.value.privacyMarks)
        chat.previewPrivacy("   ")
        assertEquals(emptyList<PrivacyMark>(), chat.state.value.privacyMarks)
        assertEquals("a blank draft is not sent", 2, caller.previews().size)
    }

    @Test
    fun `an older computer shows no marks and never gets the draft`() = runTest {
        val caller = FakeCaller { c -> if (c.channel == PrivacyChannels.PREVIEW) throw RelayException("channel-denied") else kotlinx.serialization.json.JsonNull }
        val chat = controller(caller)
        chat.previewPrivacy("mail jane@acme.com")
        chat.previewPrivacy("mail jane@acme.com again")
        assertEquals(listOf(listOf("s1", "")), caller.previews())
        assertEquals(emptyList<PrivacyMark>(), chat.state.value.privacyMarks)
    }
}
