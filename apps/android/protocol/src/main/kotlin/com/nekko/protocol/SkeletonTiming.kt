package com.nekko.protocol

import kotlin.math.pow

/**
 * Where a loading skeleton's piece is in its cycle, matching the desktop's CSS
 * (`.hairline-skeleton` in apps/desktop/src/renderer/styles.css): each piece
 * types in left to right, lights up in the accent as it starts, settles to the
 * hairline, holds, then clears and goes again. The iPhone mirrors this in SkeletonTiming.swift.
 */
object SkeletonTiming {
    /** One full cycle, in seconds. */
    const val CYCLE = 3.2
    /** How much later each piece starts than the one before it, in reading order. */
    const val STAGGER = 0.12

    /** [reveal]: how much of the outline is drawn, left to right; [opacity]: it fades at the end of a cycle; [light]: how far it has turned to the accent. */
    data class Frame(val reveal: Double, val opacity: Double, val light: Double) {
        companion object {
            /** The whole outline, standing still: reduced motion. */
            val STILL = Frame(1.0, 1.0, 0.0)
        }
    }

    /** The frame of piece [index], [elapsed] seconds after its skeleton appeared. */
    fun frame(elapsed: Double, index: Int): Frame {
        val local = elapsed - index * STAGGER
        // Before its turn a piece holds its first frame: not drawn yet.
        if (local < 0) return Frame(0.0, 1.0, 0.0)
        val p = (local % CYCLE) / CYCLE
        val reveal = if (p < 0.35) 1 - (1 - p / 0.35).pow(3) else 1.0
        val opacity = if (p <= 0.8) 1.0 else 1 - (p - 0.8) / 0.2
        val light = when {
            p < 0.12 -> smooth(p / 0.12)
            p < 0.3 -> 1 - smooth((p - 0.12) / 0.18)
            else -> 0.0
        }
        return Frame(reveal, opacity, light)
    }

    private fun smooth(x: Double) = x * x * (3 - 2 * x)
}
