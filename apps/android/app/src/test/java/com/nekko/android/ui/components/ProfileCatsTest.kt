package com.nekko.android.ui.components

import com.nekko.protocol.ProfileLook
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileCatsTest {
    private val cats = ProfileCats.parse(File("src/main/res/raw/profile_cats.json").readText())

    @Test fun `every cat draws, wearing something in the profile's colour`() {
        assertEquals(12, cats.size)
        cats.forEach { cat ->
            assertTrue(cat.id, cat.layers.any { it.color == "tint" } && cat.layers.any { it.color == "line" })
            assertTrue(cat.id, cat.layers.all { l -> l.rects.isNotEmpty() && l.rects.all { it.size == 4 } })
        }
    }

    @Test fun `an older icon's id finds the cat it became, an unknown one the first`() {
        assertEquals("sumi", ProfileCats.named(cats, "sumi").id)
        cats.forEach { cat -> cat.was.forEach { assertEquals(cat.id, ProfileCats.named(cats, it).id) } }
        assertEquals((ProfileLook.FIRST.icon as ProfileLook.Icon.Cat).id, ProfileCats.named(cats, "from-a-newer-version").id)
    }
}
