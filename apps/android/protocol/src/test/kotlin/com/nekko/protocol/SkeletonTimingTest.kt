package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The loading skeleton's cycle, with the iPhone's SkeletonTimingTests cases. */
class SkeletonTimingTest {
    private val c = SkeletonTiming.CYCLE

    @Test fun aPieceWaitsForItsTurnUndrawn() {
        assertEquals(0.0, SkeletonTiming.frame(0.2, 3).reveal, 0.0)
    }

    @Test fun typesInThenHoldsWholeThenFadesOut() {
        assertEquals(0.0, SkeletonTiming.frame(0.0, 0).reveal, 0.0)
        assertEquals(SkeletonTiming.Frame(1.0, 1.0, 0.0), SkeletonTiming.frame(c * 0.5, 0))
        assertEquals(0.5, SkeletonTiming.frame(c * 0.9, 0).opacity, 1e-9)
        val half = SkeletonTiming.frame(c * 0.175, 0).reveal
        assertTrue(half > 0.5 && half < 1)
    }

    @Test fun lightsUpInTheAccentAsItStarts() {
        assertEquals(1.0, SkeletonTiming.frame(c * 0.12, 0).light, 1e-9)
        assertEquals(0.0, SkeletonTiming.frame(c * 0.3, 0).light, 1e-9)
    }

    @Test fun repeatsEveryCycleAndStaggersInReadingOrder() {
        assertEquals(SkeletonTiming.frame(0.5, 0), SkeletonTiming.frame(0.5 + c, 0))
        assertEquals(SkeletonTiming.frame(0.5, 0), SkeletonTiming.frame(0.5 + 2 * SkeletonTiming.STAGGER, 2))
    }
}
