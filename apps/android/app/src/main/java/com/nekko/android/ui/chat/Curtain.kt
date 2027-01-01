package com.nekko.android.ui.chat

import androidx.compose.ui.graphics.Color
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The chat glow's movement (phone-chat-northern-lights-glow-design-v2.html, B2): a curtain of light that melts
 * from one of five scenes into the next, in a new order every turn, and never loops.
 * The same maths as the iPhone's `Curtain.swift`; both are tested against the design's own values.
 */
internal object Curtain {
    /** The light is worked out on this coarse grid and stretched over the glow, so a frame costs about 900 points. */
    const val COLUMNS = 53
    const val ROWS = 17
    /** How long a scene lasts, and how much of that it spends melting into the next, in seconds. */
    const val LONG = 16.0
    const val MELT = 6.0
    /** How long the curtain takes to slow to a stop. */
    const val SLOWING = 3.0

    enum class Scene { DRIFT, RAYS, SWEEP, RIPPLE, ARC }

    /** How much of each part a moment has. Scenes differ only in these, so one melts into the next. */
    data class Mix(
        val fold: Double, val ray: Double, val sweep: Double, val warp: Double, val arc: Double, val tall: Double,
        /** Where the sweep's bright fold is, across the width. */
        val at: Double = 0.0,
    )

    private fun parts(scene: Scene) = when (scene) {
        Scene.DRIFT -> Mix(.85, .12, .0, .05, .0, .0)
        Scene.RAYS -> Mix(.45, .62, .0, .03, .0, .18)
        Scene.SWEEP -> Mix(.3, .15, 1.0, .06, .0, .08)
        Scene.RIPPLE -> Mix(.75, .25, .0, .17, .0, .05)
        Scene.ARC -> Mix(.2, .1, .0, .03, 1.0, -.08)
    }

    /** The scene in place [i]. Every five places hold all five scenes once, and no scene follows itself. */
    fun scene(i: Int, seed: Int): Scene {
        val n = i / 5
        val five = shuffled(n, seed)
        if (n > 0 && shuffled(n - 1, seed)[4] == five[0]) five[0] = five[1].also { five[1] = five[0] }
        return five[i % 5]
    }

    private fun shuffled(n: Int, seed: Int): Array<Scene> {
        val five = Scene.values()
        for (i in 4 downTo 1) {
            val j = (hash(n * 31 + i, seed * 17 + 5) * (i + 1)).toInt()
            five[i] = five[j].also { five[j] = five[i] }
        }
        return five
    }

    fun mix(t: Double, seed: Int): Mix {
        val i = (t / LONG).toInt()
        val x = t - i * LONG
        val m = ease((x - (LONG - MELT)) / MELT)
        val next = scene(i + 1, seed)
        val a = parts(scene(i, seed))
        val b = parts(next)
        // The bright fold waits off screen until its scene has come, then crosses once, from a side of its own.
        val waiting = next == Scene.SWEEP
        val y = -.25 + 1.5 * (if (waiting) .0 else x / LONG)
        return Mix(
            lerp(a.fold, b.fold, m), lerp(a.ray, b.ray, m), lerp(a.sweep, b.sweep, m),
            lerp(a.warp, b.warp, m), lerp(a.arc, b.arc, m), lerp(a.tall, b.tall, m),
            at = if (hash(if (waiting) i + 1 else i, seed + 9) < .5) y else 1 - y,
        )
    }

    /**
     * At [u] across the width and [d] in from the screen's edge (both 0 to 1): the share of the most colour the glow
     * may have goes in out[0], and how much of it is the second tone in out[1].
     */
    fun light(u: Double, d: Double, t: Double, seed: Int, q: Mix, out: DoubleArray) {
        val z = seed * 13.7
        val w = u + q.warp * (noise(d * 2.2 + z, t * .13) - .5) * 2 + q.warp * .6 * (noise(d * 4.5 + u * 1.5, t * .17 + z) - .5)
        val folds = wide(w * 2.3 + t * .035 + z, t * .075) * .65 + wide(w * 4.2 - t * .05 + z + 40, t * .1) * .35
        var f = lerp(.55, folds, min(1.0, q.fold + .15))
        if (q.arc > 0) {
            val off = u - .5 - .3 * (noise(t * .05, z) - .5)
            f = lerp(f, 1 - 3.4 * off * off, q.arc * .8)
        }
        val from = (w - q.at) / .2
        val bump = if (q.sweep > 0) exp(-from * from) else .0
        f = (f * (1 - .65 * q.sweep) + bump * q.sweep * .9).coerceIn(.0, 1.0)
        val reach = .52 + .55 * f + q.tall
        val beam = wide(w * 11 + t * .06 + z + 80, t * .2) * .6 + wide(w * 5.5 - t * .04 + z + 120, t * .14) * .4
        val share = (1 - ease((d / reach - .3) / .7)) * (.36 + .64 * f) * (1 - q.ray + q.ray * (.15 + .95 * beam))
        val hue = wide(w * 1.7 - t * .03 + z + 200, t * .06 + d * .5)
        out[0] = min(1.0, share * (1.22 + .35 * q.ray))
        out[1] = .5 * ease(hue * .8 + d * .4)
    }

    /** One moment as [COLUMNS] by [ROWS] colours, the first row at the top of the screen. [lead] is the turn's tone. */
    fun paint(into: IntArray, t: Double, seed: Int, top: Boolean, lead: Color, second: Color) {
        val q = mix(t, seed)
        val l = DoubleArray(2)
        for (y in 0 until ROWS) {
            val row = (if (top) y else ROWS - 1 - y) * COLUMNS
            for (x in 0 until COLUMNS) {
                light(x / (COLUMNS - 1.0), y / (ROWS - 1.0), t, seed, q, l)
                // The foot keeps more of its own tone: plum and blue together turn grey.
                val m = (if (top) l[1] else l[1] * .55).toFloat()
                into[row + x] = ((l[0] * 255).roundToInt() shl 24) or
                    (channel(lead.red, second.red, m) shl 16) or (channel(lead.green, second.green, m) shl 8) or channel(lead.blue, second.blue, m)
            }
        }
    }

    /** How far the curtain has moved [x] seconds after it began to slow: it eases to a stop, half of [SLOWING] on. */
    fun coasted(x: Double): Double = x.coerceIn(.0, SLOWING).let { it - it * it / (2 * SLOWING) }

    private fun channel(a: Float, b: Float, m: Float) = ((a + (b - a) * m) * 255).roundToInt().coerceIn(0, 255)
    private fun lerp(a: Double, b: Double, m: Double) = a + (b - a) * m
    private fun ease(x: Double): Double { val c = x.coerceIn(.0, 1.0); return c * c * (3 - 2 * c) }

    private fun hash(x: Int, y: Int): Double {
        var h = x * 374_761_393 + y * 668_265_263
        h = (h xor (h ushr 13)) * 1_274_126_177
        return ((h xor (h ushr 16)).toLong() and 0xffffffffL) / 4_294_967_296.0
    }

    /** Smooth noise: it wanders between 0 and 1 and never loops. */
    private fun noise(x: Double, y: Double): Double {
        val fx = floor(x)
        val fy = floor(y)
        val i = fx.toInt()
        val j = fy.toInt()
        val u = ease(x - fx)
        return lerp(lerp(hash(i, j), hash(i + 1, j), u), lerp(hash(i, j + 1), hash(i + 1, j + 1), u), ease(y - fy))
    }

    private fun wide(x: Double, y: Double) = ease((noise(x, y) - .18) / .64)
}
