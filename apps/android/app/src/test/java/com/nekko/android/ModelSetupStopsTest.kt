package com.nekko.android

import com.nekko.android.ui.chat.setupStops
import org.junit.Assert.assertEquals
import org.junit.Test

class ModelSetupStopsTest {
    @Test fun contextKeepsTheExactLimitAndCustomPreset() {
        assertEquals(listOf(4096L, 10240L, 16384L, 20480L, 32768L),
            setupStops("contextTokens", 1L..32768L, 16384L))
        assertEquals(listOf(2048L), setupStops("contextTokens", 1L..2048L, null))
        assertEquals(listOf(1024L, 4096L, 8192L), setupStops("contextTokens", 1L..8192L, 1024L))
    }

    @Test fun discreteSettingsUseOnlyServerBounds() {
        assertEquals((1L..8L).toList(), setupStops("parallelSlots", 1L..8L, null))
        assertEquals(listOf(0L, 1L, 2L), setupStops("gpuLayers", 0L..2L, 4L))
        assertEquals(emptyList<Long>(), setupStops("seed", 0L..2147483647L, null))
    }
}
