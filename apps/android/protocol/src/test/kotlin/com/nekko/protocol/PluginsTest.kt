package com.nekko.protocol

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginsTest {
    private fun j(s: String) = Json.parseToJsonElement(s)

    @Test fun `reads the plugin list and drops broken rows`() {
        val list = PluginInfo.list(j("""[
            {"id":"a","name":"Aurora","version":"1.0.0","level":"style","enabled":true,"showsLevel":false,"verified":true},
            {"id":"b","name":"Bolt","version":"2","level":"full","enabled":false,"showsLevel":true,"verified":false,"blocked":{"reason":"It steals keys"}},
            {"id":"c","name":"No level","level":"root"},
            {"name":"No id","level":"mod"},
            7
        ]"""))
        assertEquals(listOf("a", "b"), list.map { it.id })
        assertEquals(PluginInfo.Level.STYLE, list[0].level)
        assertTrue(list[0].enabled)
        assertNull(list[0].blockedReason)
        assertEquals("It steals keys", list[1].blockedReason)
        assertTrue(PluginInfo.list(null).isEmpty())
    }

    @Test fun `a phone turns Full access plugins off but never on`() {
        fun p(level: PluginInfo.Level, enabled: Boolean, reason: String? = null) = PluginInfo("x", "X", "1", level, enabled, false, true, reason)
        assertTrue(p(PluginInfo.Level.STYLE, false).canSwitch)
        assertTrue(p(PluginInfo.Level.MOD, false).canSwitch)
        assertTrue(p(PluginInfo.Level.FULL, true).canSwitch)
        assertFalse(p(PluginInfo.Level.FULL, false).canSwitch)
        assertTrue(p(PluginInfo.Level.FULL, false).needsComputer)
        assertFalse(p(PluginInfo.Level.FULL, true).needsComputer)
        // Blocked by Nekko: no switch and no "turn it on at the computer" either.
        assertFalse(p(PluginInfo.Level.STYLE, true, "bad").canSwitch)
        assertFalse(p(PluginInfo.Level.FULL, false, "bad").needsComputer)
    }

    @Test fun `reads themes with colours as ARGB`() {
        val themes = PluginTheme.list(j("""[
            {"id":"a:dusk","plugin":"a","pluginName":"Aurora","label":"Dusk","mode":"dark","accent":"#112233","accent2":"#AABBCC","paper":"#000000","swatch":["#ffffff"]},
            {"id":"a:bad","plugin":"a","pluginName":"Aurora","label":"Bad","mode":"dark","accent":"red","accent2":"#AABBCC"},
            {"id":"a:odd","label":"Odd","mode":"sepia","accent":"#112233","accent2":"#112233"}
        ]"""))
        assertEquals(listOf("a:dusk"), themes.map { it.id })
        val t = themes[0]
        assertTrue(t.dark)
        assertEquals(0xFF112233L, t.accent)
        assertEquals(0xFFAABBCCL, t.accent2)
        assertEquals(0xFF000000L, t.paper)
        assertNull(t.ink)
        assertEquals("Aurora", t.pluginName)
    }

    @Test fun `a saved theme reads back the same`() {
        val t = PluginTheme("a:dusk", "a", "Aurora", "Dusk", true, 0xFF112233L, 0xFFAABBCCL, 0xFF000000L, null, null, 0xFFFFFFFFL, null, null, 0xFF101010L)
        assertEquals(t, PluginTheme.one(t.toJson()))
    }

    @Test fun `the plugin channels are known and the switch is signed`() {
        assertTrue(Channels.PLUGINS_SET_ENABLED in Channels.CHANGE)
        assertFalse(Channels.PLUGINS_LIST in Channels.CHANGE)
        assertFalse(Channels.PLUGINS_CONTRIBUTIONS in Channels.CHANGE)
        assertTrue(Channels.PLUGINS_LIST in Channels.ALL && Channels.PLUGINS_CONTRIBUTIONS in Channels.ALL && Channels.PLUGINS_SET_ENABLED in Channels.ALL)
    }
}
