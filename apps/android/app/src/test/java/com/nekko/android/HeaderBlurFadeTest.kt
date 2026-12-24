package com.nekko.android

import androidx.compose.ui.unit.dp
import com.nekko.android.ui.chat.HeaderFade
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HeaderBlurFadeTest {
    @Test fun eachCopyEndsWithoutAnEdge() {
        HeaderFade.COPIES.forEach { copy ->
            assertEquals("Nothing shows at the top of a copy", 0f, copy.stops.first().second)
            assertEquals(copy.stops.map { it.first }.sorted(), copy.stops.map { it.first })
            assertTrue(copy.stops.all { it.first <= HeaderFade.REACH })
        }
        val sharp = HeaderFade.COPIES.single { it.blur == 0.dp }
        assertEquals("The text is whole again where the fade ends", HeaderFade.REACH to 1f, sharp.stops.last())
        assertTrue("The first message rests below the fade", HeaderFade.TOP_ROOM >= HeaderFade.REACH)
    }

    @Test fun withoutBlurOnlyTheSharpTextFadesOut() {
        assertEquals(listOf(0.dp), HeaderFade.copies(canBlur = false).map { it.blur })
        assertEquals(3, HeaderFade.copies(canBlur = true).size)
    }
}
