package com.nekko.android

import com.nekko.android.plugins.PluginsController
import com.nekko.android.ui.theme.PluginThemes
import com.nekko.android.ui.theme.ThemeChoice
import com.nekko.android.ui.theme.ThemePreset
import com.nekko.android.ui.theme.ThemeResolver
import com.nekko.protocol.Channels
import com.nekko.protocol.PluginInfo
import com.nekko.protocol.PluginTheme
import com.nekko.protocol.RelayException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** #4340: the computer's plugins from the phone, as the computer sees the calls. */
class PluginsControllerTest {
    private val sent = mutableListOf<Pair<String, String>>()
    private val reads = mutableListOf<String>()

    private fun plugin(id: String, level: PluginInfo.Level, enabled: Boolean, blocked: String? = null) =
        PluginInfo(id, id, "1.0.0", level, enabled, false, true, blocked)

    private val controller = PluginsController(
        read = { channel ->
            reads += channel
            Json.parseToJsonElement(
                if (channel == Channels.PLUGINS_LIST) """[{"id":"a","name":"A","version":"1","level":"style","enabled":true,"showsLevel":false,"verified":true}]"""
                else """[{"id":"a:dusk","plugin":"a","pluginName":"A","label":"Dusk","mode":"dark","accent":"#112233","accent2":"#445566"}]""",
            )
        },
        change = { channel, args ->
            sent += channel to JsonArray(args).toString()
            Json.parseToJsonElement("""{"id":"${(args[0] as kotlinx.serialization.json.JsonPrimitive).content}","name":"A","version":"1","level":"style","enabled":${args[1]},"showsLevel":false,"verified":true}""") as JsonElement
        },
    )

    @After fun clear() = PluginThemes.set(emptyList())

    @Test fun `reads the list and the themes`() = runTest {
        assertEquals(listOf("a"), controller.list().map { it.id })
        assertEquals(listOf("a:dusk"), controller.themes().map { it.id })
        assertEquals(listOf(Channels.PLUGINS_LIST, Channels.PLUGINS_CONTRIBUTIONS), reads)
    }

    @Test fun `switching sends a signed change with the id and the answer`() = runTest {
        val now = controller.setEnabled(plugin("a", PluginInfo.Level.STYLE, true), false)
        assertEquals(listOf(Channels.PLUGINS_SET_ENABLED to """["a",false]"""), sent)
        assertFalse(now.enabled)
        controller.setEnabled(plugin("m", PluginInfo.Level.MOD, false), true)
        assertEquals("""["m",true]""", sent.last().second)
    }

    @Test fun `a Full access plugin can be turned off here but not on`() = runTest {
        controller.setEnabled(plugin("f", PluginInfo.Level.FULL, true), false)
        assertEquals(1, sent.size)
        try {
            controller.setEnabled(plugin("f", PluginInfo.Level.FULL, false), true)
            fail("turning a Full access plugin on must stay at the computer")
        } catch (_: RelayException) {
        }
        assertEquals(1, sent.size)
    }

    @Test fun `a plugin Nekko stopped is never switched`() = runTest {
        try {
            controller.setEnabled(plugin("b", PluginInfo.Level.STYLE, true, "bad"), false)
            fail("blocked")
        } catch (_: RelayException) {
        }
        assertTrue(sent.isEmpty())
    }

    @Test fun `a chosen plugin theme draws, and falls back to the phone's when it goes`() {
        val dusk = PluginTheme("a:dusk", "a", "A", "Dusk", true, 0xFF112233L, 0xFF445566L, 0xFF000000L, null, null, null, null, null, null)
        assertNull(ThemePreset.find("a:dusk"))
        assertEquals(ThemeChoice.SYSTEM, ThemeChoice.from("a:dusk"))
        PluginThemes.set(listOf(dusk))
        assertEquals(ThemeChoice("a:dusk"), ThemeChoice.from("a:dusk"))
        val look = ThemeResolver.resolve(ThemeChoice("a:dusk"), systemDark = false)
        assertTrue(look.dark)
        assertEquals(0xFF112233L, look.preset?.accent)
        PluginThemes.set(emptyList())
        assertEquals(ThemeChoice.SYSTEM, ThemeChoice.from("a:dusk"))
        assertFalse(ThemeResolver.resolve(ThemeChoice.from("a:dusk"), systemDark = false).dark)
    }
}
