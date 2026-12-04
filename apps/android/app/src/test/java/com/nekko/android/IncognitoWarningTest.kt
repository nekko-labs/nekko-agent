package com.nekko.android

import com.nekko.android.ui.chat.runOptionWarns
import com.nekko.protocol.RunOption
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/** Incognito on reads as a warning in a chat's run settings, as on the desktop (#2600). */
class IncognitoWarningTest {
    @Test
    fun onlyIncognitoSwitchedOnWarns() {
        val warning = RunOption.all.filter { runOptionWarns(it, JsonPrimitive(true)) }.map { it.key }
        assertEquals(listOf("incognito"), warning)
        val incognito = RunOption.all.first { it.key == "incognito" }
        assertEquals(false, runOptionWarns(incognito, JsonPrimitive(false)))
        assertEquals(false, runOptionWarns(incognito, null))
    }
}
