package com.nekko.android.ui.library

import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.DrawTransform
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.sp
import com.nekko.android.ui.components.NEKKO_FACE
import com.nekko.android.ui.components.NEKKO_LINE
import com.nekko.android.ui.components.drawPixelCat
import com.nekko.android.ui.theme.Palette
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

// Library v2's pictures (nekko-designs/phone-library-tour-and-cards-design-v2.html, "The welcome"), the iPhone's
// LibraryWelcome.swift in Compose: Nekko puts your files away on a bookcase, Kitt turns up and picks one, it opens on a
// table, and they finish it together. The picture is a pure function of time, so reduced motion draws its last frame.

/** A [DrawScope] in the picture's own units, at an opacity. */
internal class Pen(val scope: DrawScope, private val text: TextMeasurer?, val alpha: Float = 1f) {
    /** This pen, fainter by [k]. */
    fun fade(k: Float) = Pen(scope, text, alpha * k.coerceIn(0f, 1f))

    fun move(transform: DrawTransform.() -> Unit, draw: Pen.() -> Unit) = scope.withTransform(transform) { draw() }

    fun box(x: Float, y: Float, w: Float, h: Float, color: Color, r: Float = 0f) =
        scope.drawRoundRect(color, Offset(x, y), Size(w, h), CornerRadius(r), alpha = alpha)

    fun oval(x: Float, y: Float, w: Float, h: Float, color: Color) = scope.drawOval(color, Offset(x, y), Size(w, h), alpha)

    fun fill(path: Path, color: Color) = scope.drawPath(path, color, alpha)

    fun line(path: Path, color: Color, width: Float, join: StrokeJoin = StrokeJoin.Miter) = scope.drawPath(path, color, alpha, Stroke(width, join = join))

    fun outline(x: Float, y: Float, w: Float, h: Float, color: Color, width: Float, r: Float, dash: PathEffect? = null) =
        scope.drawRoundRect(color, Offset(x, y), Size(w, h), CornerRadius(r), Stroke(width, pathEffect = dash), alpha)

    /** [size] in the picture's units, whatever the phone's text size: it is part of the drawing. [y] is its middle, or its bottom. */
    fun words(words: String, x: Float, y: Float, size: Float, weight: FontWeight, color: Color, bottom: Boolean = false) {
        val laid = text?.measure(words, TextStyle(fontSize = size.sp, fontWeight = weight), density = Density(1f), softWrap = false) ?: return
        scope.drawText(laid, color, Offset(x, y - if (bottom) laid.size.height.toFloat() else laid.size.height / 2f), alpha)
    }
}

private fun mix(a: Float, b: Float, k: Float) = a + (b - a) * k
private fun out(x: Float) = 1 - (1 - x.coerceIn(0f, 1f)).pow(3)
private fun both(x: Float): Float {
    val k = x.coerceIn(0f, 1f)
    return if (k < 0.5f) 4 * k * k * k else 1 - (-2 * k + 2).pow(3) / 2
}

/** A path from absolute `M`, `H`, `V` and `Z` commands, the pixel art's only ones. */
private fun pixels(d: String) = Path().apply {
    var x = 0f
    var y = 0f
    Regex("([MHVZ])([^MHVZ]*)").findAll(d).forEach { m ->
        val n = m.groupValues[2].trim().split(' ', ',').mapNotNull { it.toFloatOrNull() }
        when (m.groupValues[1]) {
            "M" -> { x = n[0]; y = n[1]; moveTo(x, y) }
            "H" -> { x = n[0]; lineTo(x, y) }
            "V" -> { y = n[0]; lineTo(x, y) }
            else -> close()
        }
    }
}

private fun shape(vararg points: Float) = Path().apply {
    moveTo(points[0], points[1])
    for (i in 2 until points.size step 2) lineTo(points[i], points[i + 1])
    close()
}

private val INK = Color(0xFF17171D)
private val PAGE = Color(0xFFFDFBF8)
private val WORDS = Color(0xFF2B2433)
private val GREY = Color(0xFFCFC9D6)
private val GINGER = Color(0xFFD9843A)

/** The room's colours, from the design's light and dark sets. Illustration only: furniture, Kitt and the pictures keep their own colours, as the mascot does. */
internal class WelcomeColors(p: Palette, dark: Boolean) {
    val glow = p.accent.copy(alpha = if (dark) 0.4f else 0.15f)
    val case = Color(if (dark) 0xFF5A3254 else 0xFFB98FAE)
    val caseHi = Color(if (dark) 0xFF77466F else 0xFFCBA6C1)
    val bay = Color(if (dark) 0xFF241526 else 0xFFF1E2EC)
    val ladder = Color(if (dark) 0xFFC39A5E else 0xFFC08F4A)
    val ladderLo = Color(if (dark) 0xFF8D6A3C else 0xFF966A2D)
    val table = Color(if (dark) 0xFF3A223A else 0xFFECD9E6)
    val tableHi = Color(if (dark) 0xFF4B2C4B else 0xFFF4E6EF)
    val kittLine = Color(if (dark) 0xFFF3E8EE else 0xFF2A201B)
    val leaf = Color(if (dark) 0xFF4F9C77 else 0xFF3F8A66)
}

/** Kitt's outline on his own colour in the share sheet, whatever the theme. */
internal val KITT_LINE = Color(0xFF2A201B)

internal enum class Eyes { LOOK, BLINK, SMILE }

private val HEAD = pixels("M4 5H6V7H8V9H11V10H21V9H24V7H26V5H28V19H27V22H25V24H22V26H10V24H7V22H5V19H4Z")
private val GINGER_PATCH = pixels("M3 4H7V7H9V9H12V11H14V13H12V14H9V15H7V14H3Z M22 19H26V22H24V23H21V21H22Z")
private val BLACK_PATCH = pixels("M20 8H25V6H29V13H27V14H24V12H22V11H20Z M7 18H9V20H7Z")

private fun Pen.eyes(e: Eyes, look: Offset, color: Color) = when (e) {
    Eyes.LOOK -> for (x in listOf(11f, 20f)) box(x + look.x, 15 + look.y, 2f, 3f, color)
    Eyes.BLINK -> for (x in listOf(10f, 19f)) box(x, 17f, 4f, 1f, color)
    Eyes.SMILE -> for (x in listOf(9f, 19f)) {
        box(x, 15f, 1f, 2f, color)
        box(x + 1, 14f, 2f, 1f, color)
        box(x + 3, 15f, 1f, 2f, color)
    }
}

/** Kitt, the ginger-and-black patched cat who plays the other person, on Nekko's head shape (32 units). */
internal fun Pen.kitt(e: Eyes, line: Color, look: Offset = Offset.Zero) {
    fill(HEAD, Color(0xFFF6EEE3))
    scope.clipPath(HEAD) {
        fill(GINGER_PATCH, GINGER)
        fill(BLACK_PATCH, Color(0xFF1A1A20))
    }
    line(HEAD, line, 2f)
    eyes(e, look, Color(0xFF1A1A20))
    box(15f, 20f, 2f, 1f, Color(0xFFD27A8C))
}

private fun Pen.nekko(e: Eyes, look: Offset) = scope.drawPixelCat(1f, happy = e == Eyes.SMILE, blink = e == Eyes.BLINK, look = look, alpha = alpha)

private fun Pen.toes(x: Float, inner: Color = NEKKO_FACE, line: Color = NEKKO_LINE) {
    box(x, 22f, 7f, 4f, line)
    box(x + 1, 26f, 5f, 1f, line)
    box(x + 1, 22f, 5f, 4f, inner)
}

/** Nekko's paw for the tour, from the pull-up refresh's pixel paws: a pad and his arm. 9 x 19.8 units, the pad at the top. */
internal fun Pen.paw() = move({ translate(1f, 1f) }) {
    box(1f, 4f, 5f, 16f, NEKKO_LINE)
    box(2f, 4f, 3f, 16f, NEKKO_FACE)
    box(1f, 0f, 5f, 6f, NEKKO_LINE)
    box(0f, 1f, 7f, 4f, NEKKO_LINE)
    box(1f, 1f, 5f, 4f, NEKKO_FACE)
    for (x in listOf(2.5f, 4f)) fade(0.6f).box(x, 1f, 0.5f, 1.5f, NEKKO_LINE)
}

// ---- The example's picture ----

private val HILLS = shape(0f, 84f, 34f, 60f, 64f, 80f, 104f, 52f, 160f, 88f, 160f, 120f, 0f, 120f)
private val GROUND = Path().apply {
    moveTo(0f, 104f); quadraticTo(60f, 82f, 160f, 100f); lineTo(160f, 120f); lineTo(0f, 120f); close()
}
private val GATE = Path().apply {
    moveTo(34f, 34f); quadraticTo(72f, 42f, 110f, 34f); lineTo(113f, 43f); quadraticTo(72f, 50f, 31f, 43f); close()
    addRect(Rect(42f, 54f, 102f, 60f))
    addPath(shape(50f, 43f, 57f, 43f, 59f, 109f, 50f, 109f))
    addPath(shape(88f, 43f, 95f, 43f, 95f, 109f, 86f, 109f))
}

/** A torii at sunset, for "Kyoto weekend": drawn, not a file, so nothing real is opened. Its middle band fills the box. */
internal fun Pen.kyoto(x: Float, y: Float, w: Float, h: Float) {
    val k = max(w / 160, h / 81)
    move({
        clipRect(x, y, x + w, y + h)
        translate(x + w / 2 - 80 * k, y + h / 2 - 58.5f * k)
        scale(k, k, Offset.Zero)
    }) {
        box(0f, 0f, 160f, 120f, Color(0xFFF7C99B))
        oval(92f, 30f, 40f, 40f, Color(0xFFFFF1D6))
        fill(HILLS, Color(0xFFC77A6D))
        fill(GROUND, Color(0xFF5A2352))
        fill(GATE, Color(0xFFB3322A))
        box(69f, 43f, 6f, 11f, Color(0xFF7C1F1A))
    }
}

// ---- The welcome ----

/** The welcome's picture at a time in milliseconds, on a 390 x 430 canvas. The numbers are the design's. */
internal class WelcomeArt(private val colors: WelcomeColors) {
    private class Mini(val kind: String, val seed: Int, val x: Float, val y: Float, val w: Float, val h: Float, val rot: Float)

    companion object {
        const val WIDTH = 390f
        const val HEIGHT = 430f
        private const val ROLL = 390f
        private const val PUT = 230f
        private const val REST = 70f
        private const val FROM = 800f
        private const val BEAT = ROLL + PUT + REST
        private const val SHELVED = FROM + BEAT * 3
        private const val KITT_AT = SHELVED + 60
        private const val PICK = SHELVED + 620
        private const val OPEN = SHELVED + 980
        private const val WRITE = OPEN + 620 + 180
        private const val DRAG = WRITE + 760
        private const val TICK = DRAG + 950
        private const val DONE = TICK + 820
        const val TOTAL = DONE + 400

        private val BAYS = listOf(78f, 162f, 246f)
        private const val BAY = 70f
        private val SHELF: List<List<Mini>> = run {
            val rows = listOf(
                listOf("design" to 12, "design" to 7, "page" to 0, "design" to 33),
                listOf("doc" to 4, "doc" to 17, "doc" to 9, "doc" to 26, "doc" to 14),
                listOf("image" to 3, "image" to 21, "image" to 8, "image" to 11),
            )
            val widths = listOf(52f, 40f, 50f)
            val tall = listOf(44f, 54f, 46f)
            val tilt = listOf(0f, 3f, 0f, -3f, 0f)
            rows.mapIndexed { r, row ->
                row.mapIndexed { i, (kind, seed) ->
                    Mini(kind, seed, 66 + i * ((258 - widths[r]) / (row.size - 1)), BAYS[r] + BAY - tall[r] - 1.5f, widths[r], tall[r], tilt[(i + r) % 5])
                }
            }
        }
        /** Where he puts files away, in order: the last one is the page Kitt picks. */
        private val PUTS = listOf(1 to 1, 2 to 2, 0 to 2)
        private val LOOSE = listOf(
            Mini("design", 12, 14f, 132f, 72f, 54f, -11f), Mini("image", 3, 300f, 120f, 70f, 62f, 10f),
            Mini("data", 4, 12f, 262f, 76f, 56f, 8f), Mini("web", 15, 304f, 248f, 76f, 56f, -9f),
            Mini("image", 21, 52f, 360f, 68f, 56f, -7f), Mini("diagram", 9, 262f, 356f, 76f, 56f, 8f),
        )
        private const val PAGE_X = 98f
        private const val PAGE_Y = 104f
        private const val PAGE_W = 194f
        private const val PAGE_H = 250f
        private val LINES = listOf(126f, 146f, 92f)

        private val POT = shape(72f, 38f, 100f, 38f, 96f, 60f, 76f, 60f)
        private val LEAVES = Path().apply {
            moveTo(86f, 38f); cubicTo(70f, 30f, 66f, 14f, 72f, 4f); cubicTo(82f, 10f, 87f, 24f, 86f, 38f)
            moveTo(86f, 38f); cubicTo(84f, 22f, 92f, 8f, 104f, 6f); cubicTo(108f, 20f, 98f, 34f, 86f, 38f)
            moveTo(86f, 38f); cubicTo(94f, 28f, 106f, 24f, 116f, 29f); cubicTo(112f, 38f, 98f, 42f, 86f, 38f)
        }
        private val BODY = pixels("M9 24H23V26H25V46H7V26H9Z")
        private val BODY_IN = pixels("M10 24H22V27H24V45H8V27H10Z")
        private val POINTER = shape(0f, 0f, 5.5f, 17f, 9.2f, 10f, 16.7f, 7.4f)
        private val SWATCHES = listOf(
            Triple(0xFF5A2352, 0xFFF3DFE9, 0xFFE0A44A), Triple(0xFF1F6680, 0xFFDCEBF0, 0xFFF58A3A), Triple(0xFF226F49, 0xFFDFF0E6, 0xFFE7C14F),
            Triple(0xFF87580C, 0xFFF7EAD2, 0xFF5A2352), Triple(0xFF31307A, 0xFFE3E3F6, 0xFFEF6A5D), Triple(0xFF24212B, 0xFFECECF1, 0xFFC084B5),
        )
    }

    /** Draws into [scope], filling its width. */
    fun draw(scope: DrawScope, text: TextMeasurer, t: Float) {
        val k = scope.size.width / WIDTH
        Pen(scope, text).move({ scale(k, k, Offset.Zero) }) { picture(t) }
    }

    private fun Pen.picture(t: Float) {
        // Where he and his ladder are, and the file in his paw.
        class Stop(val mini: Mini, val lx: Float, val hy: Float)
        val at = PUTS.map { (r, i) -> SHELF[r][i].let { Stop(it, min(334f, it.x + it.w + 34), BAYS[r] + 6) } }
        val picked = SHELF[0][2]
        val n = floor((t - FROM) / BEAT).toInt()
        val u = (t - FROM) - n * BEAT
        val lx: Float
        val hy: Float
        var look = Offset(-2f, 0f)
        var held: Mini? = null
        var heldAt = Offset.Zero
        var heldRot = 0f
        if (t < FROM) {
            lx = mix(430f, at[0].lx, out((t - 300) / 550))
            hy = at[0].hy
        } else if (n < PUTS.size) {
            val a = at[max(n - 1, 0)]
            val b = at[n]
            val k = both(u / ROLL)
            lx = mix(a.lx, b.lx, k)
            hy = mix(a.hy, b.hy, k)
            look = Offset(-2f, if (u > ROLL) 1f else 0f)
            val g = out((u - ROLL) / PUT)
            held = b.mini
            heldAt = Offset(mix(lx - 34 - b.mini.w + 8, b.mini.x, g), mix(hy + 8, b.mini.y, g))
            heldRot = mix(-6f, b.mini.rot, g)
        } else {
            val k = both((t - SHELVED) / 500)
            lx = mix(at[2].lx, 318f, k)
            hy = mix(at[2].hy, 22f, k)
        }
        val go = both((t - OPEN) / 620)
        val fade = out(t / 320)

        // The glow, then the table it all ends on.
        scope.drawOval(Brush.radialGradient(listOf(colors.glow, colors.glow.copy(alpha = 0f)), Offset(195f, 205f), 200f), Offset(1f, -1f), Size(388f, 412f), fade)
        if (go > 0) move({ mix(0.86f, 1f, go).let { scale(it, it, Offset(195f, 228f)) } }) {
            fade(go).oval(11f, 48f, 368f, 368f, colors.table)
            fade(go).oval(19f, 52f, 352f, 352f, colors.tableHi)
        }
        if (go > 0.3f) LOOSE.forEachIndexed { i, q ->
            val k = out((t - OPEN - 240 - i * 45) / 380)
            fade(k).mini(q, q.x - (q.x + q.w / 2 - 195) * 0.3f * (1 - k), q.y - (q.y + q.h / 2 - 228) * 0.3f * (1 - k), q.rot)
        }
        if (go < 1) room(t, n, u, go, fade, Offset(lx, hy), look, held, heldAt, heldRot)
        if (t >= PICK) together(t, go, picked)
    }

    /** The bookcase, the files on it, Kitt behind it and Nekko on his ladder. */
    private fun Pen.room(t: Float, n: Int, u: Float, go: Float, fade: Float, ladder: Offset, look: Offset, held: Mini?, heldAt: Offset, heldRot: Float) {
        val room = 1 - go
        val lx = ladder.x
        val r = fade(room * 1.4f)
        move({ mix(0.9f, 1f, room).let { scale(it, it, Offset(195f, 205f)) } }) {
            // Kitt comes up from behind the case, looks down, and takes the one he has just put away.
            val up = out((t - KITT_AT) / 300)
            if (up > 0 && go < 0.02f) {
                val blink = t > KITT_AT + 330 && t < KITT_AT + 430
                r.kittAt(206f, mix(66f, 11f, up), 1.9f, if (blink) Eyes.BLINK else Eyes.LOOK, Offset(0f, if (t > KITT_AT + 420) 3f else 0f))
            }
            r.fade(fade).bookcase()
            if (up > 0.6f && go < 0.02f) r.kittToes(206f, 11f, 1.9f)
            SHELF.forEachIndexed { ri, row ->
                row.forEachIndexed { i, q ->
                    val p = PUTS.indexOf(ri to i)
                    if (p >= 0 && p >= n && t < SHELVED) return@forEachIndexed
                    if (ri == 0 && i == 2 && t >= PICK) return@forEachIndexed
                    val k = if (p < 0) out((t - 160 - (ri * 4 + i) * 45) / 280) else 1f
                    r.fade(k).mini(q, q.x, q.y - (1 - k) * 8, q.rot)
                }
            }
            r.fade(fade).box(44f, 66f, 302f, 3f, colors.ladderLo, 1.5f)
            val lad = r.fade(out((t - 250) / 250))
            lad.ladder(lx)
            val hx = lx - 25
            lad.body(hx, ladder.y, (sin(t / 420) * 1.5f).roundToInt().toFloat())
            held?.let { r.fade(out(u / 200)).mini(it, heldAt.x, heldAt.y, heldRot) }
            if (go < 0.02f) lad.move({ translate(hx, ladder.y); scale(1.55f, 1.55f, Offset.Zero) }) {
                val reach = if (n in PUTS.indices) 1 - out((u - ROLL - PUT) / REST) else 0f
                if (reach > 0) {
                    lad.box(-6 * reach + 4, 28f, 8f, 5f, NEKKO_LINE)
                    lad.box(-6 * reach + 4, 29f, 9f, 3f, NEKKO_FACE)
                    lad.box(-9 * reach + 3, 26f, 7f, 8f, NEKKO_LINE)
                    lad.box(-9 * reach + 4, 27f, 5f, 6f, NEKKO_FACE)
                }
                lad.nekko(if (t % 1700 < 110) Eyes.BLINK else Eyes.LOOK, look)
            }
        }
    }

    /** The page Kitt picked, opening on the table, and the two of them finishing it. */
    private fun Pen.together(t: Float, go: Float, picked: Mini) {
        fun seg(a: Float, b: Float) = ((t - a) / (b - a)).coerceIn(0f, 1f)
        val lift = out((t - PICK) / 300)
        val wk = seg(WRITE, WRITE + 1300)
        val dk = seg(DRAG, DRAG + 800)
        val px = mix(170f, 0f, both(dk * 1.2f))
        if (go > 0) {
            val fin = t > DONE
            val kittLooks = if (t < WRITE + 1300) Offset(2f, 2f) else Offset(0f, 3f)
            val nekkoLooks = if (t < WRITE + 900) Offset(-2f, 2f) else Offset(if (t < TICK) -1f else -2f, 3f)
            kittAt(mix(206f, 106f, go), mix(11f, 46f, go), mix(1.9f, 2.4f, go), if (fin) Eyes.SMILE else if (t % 2100 < 110) Eyes.BLINK else Eyes.LOOK, kittLooks)
            move({ translate(mix(293f, 206f, go), mix(22f, 46f, go)); mix(1.55f, 2.4f, go).let { scale(it, it, Offset.Zero) } }) {
                nekko(if (fin) Eyes.SMILE else if (t % 1700 < 110) Eyes.BLINK else Eyes.LOOK, nekkoLooks)
            }
        }
        val x = mix(picked.x, PAGE_X, go)
        val y = mix(picked.y - lift * 14, PAGE_Y, go)
        val w = mix(picked.w, PAGE_W, go)
        val h = mix(picked.h, PAGE_H, go)
        val radius = mix(3f, 12f, go)
        fade(0.12f + 0.14f * go).box(x + 2, y + 5, w, h, Color.Black, radius)
        val edge = 1.5f * (1 - go)
        box(x - edge, y - edge, w + edge * 2, h + edge * 2, PAGE, radius)
        val k = max(w / PAGE_W, h / PAGE_H)
        val ticks = (if (t >= TICK + 260) 1 else 0) + (if (t > TICK + 620) 1 else 0)
        move({ clipRect(x, y, x + w, y + h); translate(x + (w - PAGE_W * k) / 2, y); scale(k, k, Offset.Zero) }) {
            page(title = (wk * 2).coerceIn(0f, 1f), lines = (wk * 2 - 1).coerceIn(0f, 1f), picture = dk >= 0.84f, ticks = ticks, background = false)
        }
        if (dk > 0 && dk < 0.84f) move({ translate(PAGE_X + 20 + px, PAGE_Y + 20 + px * 0.5f); rotate(px * 0.04f, Offset.Zero) }) {
            fade(dk * 8).kyoto(0f, 0f, 154f, 78f)
        }
        if (go > 0.9f) {
            val toes = fade((go - 0.9f) * 10)
            toes.kittToes(106f, 46f, 2.4f)
            move({ translate(206f, 46f); scale(2.4f, 2.4f, Offset.Zero) }) { toes.toes(3f); toes.toes(22f) }
        }
        // Kitt writes, Nekko brings the picture, and each ticks a box.
        val bye = 1 - ((t - TOTAL + 320) / 260).coerceIn(0f, 1f)
        val along = (wk * 2 - 1) * 3
        val row = floor(along).toInt().coerceIn(0, 2)
        val part = if (along % 1 == 0f) 1f else (along % 1).coerceIn(0f, 1f)
        val kx = PAGE_X + 22 + if (wk < 0.5f) wk * 2 * 122 else LINES[row] * part
        val ky = PAGE_Y + if (wk < 0.5f) 108f else 134f + row * 13
        if (wk > 0 && t < TICK - 350) fade(wk * 10).run {
            box(kx, ky, 2f, if (wk < 0.5f) 19f else 13f, GINGER)
            box(kx, ky - 17, 32f, 17f, GINGER, 6f)
            words("Kitt", kx + 6, ky - 8.5f, 12f, FontWeight.SemiBold, INK)
        }
        if (t >= TICK - 350) {
            val e = both((t - TICK + 350) / 330)
            fade(bye).pointer(mix(kx, PAGE_X + 27, e), mix(ky, PAGE_Y + 197, e), GINGER, "Kitt")
        }
        if (t > DRAG - 250) {
            val e = both((t - TICK - 120) / 420)
            fade(min(bye, (t - DRAG + 250) / 200)).pointer(
                mix(PAGE_X + 132 + px, PAGE_X + 27, e), mix(PAGE_Y + 72 + px * 0.5f, PAGE_Y + 221, e), Color(0xFFD49CC8), "Nekko",
            )
        }
    }

    // ---- The room ----

    private fun Pen.bookcase() {
        fade(0.22f).oval(19f, 341f, 352f, 22f, Color.Black)
        box(44f, 60f, 302f, 288f, colors.case, 12f)
        box(44f, 60f, 302f, 10f, colors.caseHi, 5f)
        box(56f, 344f, 22f, 10f, colors.case, 2f)
        box(312f, 344f, 22f, 10f, colors.case, 2f)
        for (y in BAYS) box(56f, y, 278f, BAY, colors.bay, 5f)
        for (y in BAYS) box(56f, y + BAY - 1, 278f, 6f, colors.caseHi)
        fill(POT, Color(0xFFD98F6C))
        fill(LEAVES, colors.leaf)
        box(130f, 50f, 58f, 10f, Color(0xFF6BB8D4), 2f)
        box(134f, 40f, 50f, 10f, Color(0xFFE0A44A), 2f)
        box(131f, 31f, 47f, 9f, Color(0xFFC65A86), 2f)
    }

    private fun Pen.ladder(lx: Float) {
        for (i in 0 until 9) box(lx - 19, 84f + i * 29, 38f, 5f, colors.ladderLo, 1f)
        box(lx - 23, 58f, 7f, 292f, colors.ladder, 3f)
        box(lx + 16, 58f, 7f, 292f, colors.ladder, 3f)
        for (o in listOf(-19.5f, 19.5f)) move({ translate(lx + o, 350f); rotate(lx * 6, Offset.Zero) }) {
            oval(-6f, -6f, 12f, 12f, WORDS)
            box(-4f, -0.8f, 8f, 1.6f, colors.ladder)
            box(-0.8f, -4f, 1.6f, 8f, colors.ladder)
        }
    }

    /** Nekko's body and tail on the ladder, on his own pixel grid. */
    private fun Pen.body(x: Float, y: Float, sway: Float) = move({ translate(x, y); scale(1.55f, 1.55f, Offset.Zero) }) {
        box(23f, 38f, 9f, 5f, NEKKO_LINE)
        box(29f, 31 + sway, 5f, 12f, NEKKO_LINE)
        box(32f, 26 + sway, 5f, 8f, NEKKO_LINE)
        box(23f, 39f, 8f, 3f, NEKKO_FACE)
        box(30f, 32 + sway, 3f, 10f, NEKKO_FACE)
        box(33f, 27 + sway, 3f, 6f, NEKKO_FACE)
        fill(BODY, NEKKO_LINE)
        fill(BODY_IN, NEKKO_FACE)
        box(7f, 44f, 8f, 4f, NEKKO_LINE)
        box(17f, 44f, 8f, 4f, NEKKO_LINE)
        box(8f, 44f, 6f, 3f, NEKKO_FACE)
        box(18f, 44f, 6f, 3f, NEKKO_FACE)
        box(12f, 30f, 8f, 10f, Color(0xFF26242E))
    }

    private fun Pen.kittAt(x: Float, y: Float, scale: Float, e: Eyes, look: Offset) =
        move({ translate(x, y); scale(scale, scale, Offset.Zero) }) { kitt(e, colors.kittLine, look) }

    private fun Pen.kittToes(x: Float, y: Float, scale: Float) = move({ translate(x, y); scale(scale, scale, Offset.Zero) }) {
        toes(3f, GINGER, colors.kittLine)
        toes(22f, Color(0xFFF6EEE3), colors.kittLine)
    }

    /** A named pointer, as a cursor shows someone on the page. */
    private fun Pen.pointer(x: Float, y: Float, color: Color, name: String) {
        if (alpha <= 0) return
        move({ translate(x, y) }) {
            fill(POINTER, color)
            line(POINTER, Color.White, 1.5f, StrokeJoin.Round)
            box(13f, 14f, name.length * 7.4f + 13, 20f, color, 7f)
            words(name, 19.5f, 24f, 12.5f, FontWeight.SemiBold, INK)
        }
    }

    // ---- Files ----

    /** A small file: a white edge and a picture of its kind, tilted about its bottom middle. */
    private fun Pen.mini(q: Mini, x: Float, y: Float, rot: Float) = move({
        translate(x, y)
        rotate(rot, Offset(q.w / 2, q.h))
    }) {
        box(-1.5f, -1.5f, q.w + 3, q.h + 3, Color.White, 4f)
        if (q.kind == "page") move({ clipRect(0f, 0f, q.w, q.h); scale(q.w / PAGE_W, q.w / PAGE_W, Offset.Zero) }) {
            page(0f, 0f, picture = false, ticks = 0, background = true)
        } else move({ clipRect(0f, 0f, q.w, q.h); scale(q.w / 160, q.h / 120, Offset.Zero) }) { thumbnail(q.kind, q.seed) }
    }

    /** A kind's picture on a 160 x 120 grid, standing in for a computer's thumbnail. */
    private fun Pen.thumbnail(kind: String, seed: Int) {
        val sw = SWATCHES[seed % SWATCHES.size]
        val a = Color(sw.first)
        val soft = Color(sw.second)
        val b = Color(sw.third)
        when (kind) {
            "doc" -> {
                box(0f, 0f, 160f, 120f, Color(0xFFFAF8F4))
                box(22f, 18f, 70f + seed % 4 * 10, 9f, WORDS, 2f)
                for (i in 0 until 9) box(22f, 38f + i * 9, if (i % 4 == 3) 60f else 110f, 4f, if (i % 5 == 4) a else GREY, 1f)
            }
            "web" -> {
                box(0f, 0f, 160f, 120f, soft)
                box(12f, 9f, 18f, 4f, a, 2f)
                box(12f, 30f, 76f, 9f, a, 2f)
                box(12f, 43f, 56f, 9f, a, 2f)
                box(12f, 80f, 34f, 12f, b, 6f)
                box(98f, 28f, 50f, 66f, Color.White, 5f)
                oval(109f, 42f, 28f, 28f, b)
            }
            "diagram" -> {
                box(0f, 0f, 160f, 120f, Color(0xFFFBFAFC))
                box(46f, 59.2f, 68f, 1.6f, Color(0xFF8C8497))
                box(79.2f, 34f, 1.6f, 52f, Color(0xFF8C8497))
                box(12f, 51f, 36f, 18f, a, 4f)
                box(62f, 51f, 36f, 18f, a, 4f)
                box(114f, 51f, 36f, 18f, b, 4f)
                box(62f, 16f, 36f, 18f, a, 4f)
                box(62f, 86f, 36f, 18f, b, 4f)
            }
            "data" -> {
                box(0f, 0f, 160f, 120f, Color.White)
                for (i in 0 until 8) {
                    val h = 18f + (seed * 7 + i * 13) % 62
                    box(16f + i * 17, 102 - h, 11f, h, if (i == 5) b else a, 2f)
                }
            }
            "image" -> {
                box(0f, 0f, 160f, 120f, if (seed % 2 == 0) Color(0xFFF4B98A) else Color(0xFF9FD0DC))
                oval(30f + seed % 5 * 18, 24f, 30f, 30f, Color(0xFFFFF1D6))
                fill(imageHills, Color(0xFFB0566A))
                box(0f, 96f, 160f, 24f, Color(0xFF5A2352))
            }
            else -> { // design
                box(0f, 0f, 160f, 120f, soft)
                box(30f, 24f, 100f, 72f, Color.White, 10f)
                oval(68f, 36f, 24f, 24f, b)
                box(56f, 67f, 48f, 5f, WORDS, 2f)
                box(48f, 79f, 64f, 9f, a, 4f)
            }
        }
    }

    private val imageHills = shape(0f, 78f, 40f, 46f, 70f, 72f, 106f, 38f, 160f, 82f, 160f, 120f, 0f, 120f)
    private val dash = PathEffect.dashPathEffect(floatArrayOf(5f, 4f))
    private val check = Path().apply { moveTo(3.5f, 7.5f); lineTo(6.1f, 10.2f); lineTo(11.1f, 4.7f) }

    /** The example's page on a 194 x 250 grid: its title and lines as Kitt writes them, the picture Nekko brings, and the two boxes they tick. */
    private fun Pen.page(title: Float, lines: Float, picture: Boolean, ticks: Int, background: Boolean) {
        if (background) box(0f, 0f, PAGE_W, PAGE_H, PAGE)
        if (!picture) {
            box(20.7f, 20.7f, 152.6f, 76.6f, Color(0xFFF4F0F6), 7f)
            outline(20.7f, 20.7f, 152.6f, 76.6f, GREY, 1.5f, 7f, dash)
        }
        val typed = "Kyoto weekend".take((title * 13).roundToInt())
        if (typed.isNotEmpty()) words(typed, 20f, 126f, 18f, FontWeight.Bold, WORDS, bottom = true)
        LINES.forEachIndexed { i, w ->
            val k = (lines * 3 - i).coerceIn(0f, 1f)
            if (k > 0) box(20f, 138f + i * 13, w * k, 5f, Color(0xFFBDB6C6), 2f)
        }
        for (i in 0 until 2) {
            val y = 188f + i * 24
            if (ticks > i) {
                box(20f, y, 14f, 14f, Color(0xFF3A9A68), 4f)
                move({ translate(20f, y) }) { line(check, Color.White, 2f) }
            } else outline(20.7f, y + 0.7f, 12.6f, 12.6f, Color(0xFF8C8497), 1.4f, 3.5f)
            box(44f, y + 4.5f, if (i == 1) 78f else 104f, 5f, Color(0xFFBDB6C6), 2f)
        }
        if (picture) kyoto(20f, 20f, 154f, 78f)
    }
}
