package com.nekko.android.plugins

import com.nekko.protocol.Channels
import com.nekko.protocol.PluginInfo
import com.nekko.protocol.PluginTheme
import com.nekko.protocol.RelayException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * The computer's plugins from the phone (#4340, decision 0179): the list, the
 * switch, and the themes of the Style plugins that are on. The switch is a
 * Change action (signed: the fingerprint, face or screen lock). The computer
 * refuses turning a Full access plugin on from a phone; this says so first.
 */
class PluginsController(
    /** A plain read. */
    private val read: suspend (String) -> JsonElement,
    /** A signed Change. */
    private val change: suspend (String, List<JsonElement>) -> JsonElement,
) {
    suspend fun list(): List<PluginInfo> = PluginInfo.list(read(Channels.PLUGINS_LIST))

    suspend fun themes(): List<PluginTheme> = PluginTheme.list(read(Channels.PLUGINS_CONTRIBUTIONS))

    /** Turn [plugin] on or off; the plugin as the computer now has it. */
    suspend fun setEnabled(plugin: PluginInfo, on: Boolean): PluginInfo {
        if (plugin.blocked) throw RelayException("Nekko stopped ${plugin.name}.")
        if (on && plugin.level == PluginInfo.Level.FULL) throw RelayException("Turn on ${plugin.name} at the computer.")
        val reply = change(Channels.PLUGINS_SET_ENABLED, listOf(JsonPrimitive(plugin.id), JsonPrimitive(on)))
        return PluginInfo.one(reply) ?: plugin.copy(enabled = on)
    }
}
