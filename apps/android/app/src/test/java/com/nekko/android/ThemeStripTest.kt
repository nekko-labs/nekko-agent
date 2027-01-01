package com.nekko.android

import com.nekko.android.ui.theme.ThemeChoice
import com.nekko.android.ui.theme.ThemeStrip
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemeStripTest {
    @Test fun theStripHasTheDesignsThemesInOrder() {
        assertEquals(listOf("Nekko", "Nebula", "Terminal", "Nord", "Ember", "Forest", "Blueberry", "Spooky", "Winter"), ThemeStrip.tiles.map { it.name })
        assertEquals(listOf("Nekko", "Forest", "Blueberry"), ThemeStrip.tiles.filter { it.hasBoth }.map { it.name })
    }

    @Test fun aFamilyOpensTheVersionForTheModeOnScreen() {
        val nekko = ThemeStrip.tiles.first()
        assertEquals("x-plum-dark", nekko.version(dark = true).id)
        assertEquals("x-plum-white", nekko.version(dark = false).id)
        assertTrue(ThemeChoice("x-plum-dark") in nekko && ThemeChoice("x-plum-white") in nekko)
    }

    @Test fun onlyAThemeWithBothModesHasTheSwitch() {
        assertEquals("x-raspberry-dark", ThemeStrip.pairOf(ThemeChoice("x-raspberry-white"))?.dark?.id)
        assertEquals("x-raspberry-white", ThemeStrip.pairOf(ThemeChoice("x-raspberry-colour"))?.light?.id)
        assertNull(ThemeStrip.pairOf(ThemeChoice("nord")))
        assertNull(ThemeStrip.pairOf(ThemeChoice.SYSTEM))
        // Neon has no dark version.
        assertNull(ThemeStrip.pairOf(ThemeChoice("x-neon-white")))
    }

    @Test fun allThemesNamesAThemeTheStripDoesNotHave() {
        assertFalse(ThemeStrip.isElsewhere(ThemeChoice.SYSTEM))
        assertFalse(ThemeStrip.isElsewhere(ThemeChoice("x-forest-dark")))
        assertTrue(ThemeStrip.isElsewhere(ThemeChoice("x-forest-colour")))
        assertTrue(ThemeStrip.isElsewhere(ThemeChoice.DARK))
    }
}
