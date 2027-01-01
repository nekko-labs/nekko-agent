package com.nekko.android.ui.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.simple.rememberReduceMotion
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.ui.theme.Palette
import com.nekko.protocol.Block
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import kotlin.math.abs
import kotlin.math.ceil

/** The desktop's `--tooth` and `--depth` (`.paper-cut` in styles.css). */
private val TOOTH = 64.dp
private val DEPTH = 22.dp

/** How long after finishing a compaction still plays its cut (the desktop's `FRESH_MS`). */
private const val FRESH_MS = 5_000L

/** The desktop's `--ease-out`. */
private val EaseOut = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

/** The table seen through the cut, as the desktop's `--cut-table`, `--cut-rim` and `--cut-shade`. */
private class CutColors(p: Palette) {
    val table: Color
    val rim: Color
    val shade: Color

    init {
        if (p.paper.luminance() < 0.5f) {
            // Dark: near-black in the paper's own hue, and a faint rim so the edge shows on near-black themes.
            val ink = Color(p.paper.red * 0.4f, p.paper.green * 0.4f, p.paper.blue * 0.4f)
            table = ink.copy(alpha = 0.78f); rim = p.ink.copy(alpha = 0.16f); shade = ink.copy(alpha = 0.85f)
        } else {
            table = p.ink.copy(alpha = 0.10f); rim = Color.Transparent; shade = p.ink.copy(alpha = 0.24f)
        }
    }
}

/**
 * A compaction cuts the chat in two like paper, as on the desktop and the iPhone
 * (nekko-designs/compaction-paper-cut-design-v2.html). The chat itself is the paper, so this
 * draws only the gap: the table seen through it, cut to a sawtooth top and bottom, with each
 * half's shadow falling on it. [bleed] reaches across the transcript's gutters to its edges.
 */
private fun DrawScope.paperCut(colors: CutColors, bleed: Float) {
    val tooth = TOOTH.toPx()
    val depth = DEPTH.toPx()
    val h = size.height
    val mid = size.width / 2
    // The teeth line up on the middle of the width, as the desktop's masks do (50%).
    val start = mid - ceil(mid / tooth + bleed / tooth + 1) * tooth
    val xs = generateSequence(start) { it + tooth }.takeWhile { it <= size.width + bleed + tooth }.toList()
    // The upper half's bottom edge points up at the middle; the lower half's top edge is the same cut moved down.
    fun Path.top() = xs.forEach { lineTo(it, 0f); lineTo(it + tooth / 2, depth) }
    val bottom = xs.flatMap { listOf(Offset(it, h - depth), Offset(it + tooth / 2, h)) }
    val gap = Path().apply {
        moveTo(xs.first(), 0f); top()
        bottom.asReversed().forEach { lineTo(it.x, it.y) }
        close()
    }
    val upper = Path().apply {
        moveTo(xs.first(), -depth * 6); top(); lineTo(xs.last() + tooth, -depth * 6); close()
    }
    val lower = Path().apply {
        moveTo(bottom.first().x, h + depth * 6); bottom.forEach { lineTo(it.x, it.y) }; lineTo(bottom.last().x, h + depth * 6); close()
    }
    // CSS blur b is a Gaussian of sigma b / 2; Android's shadow radius r is sigma (r * 0.57735 + 0.5).
    fun radius(blur: Float) = ((blur.dp.toPx() / 2 - 0.5f) / 0.57735f).coerceAtLeast(0.01f)
    val shadows = listOf(
        Triple(upper, colors.rim, 0f to 1f), Triple(upper, colors.shade, 2f to 2f), Triple(upper, colors.shade, 12f to 12f),
        Triple(lower, colors.rim, 0f to -1f), Triple(lower, colors.shade, 4f to -2f),
    )
    drawIntoCanvas { canvas ->
        canvas.saveLayer(Rect(-bleed, -depth * 3, size.width + bleed, h + depth * 3), Paint())
        canvas.drawPath(gap, Paint().apply { color = colors.table })
        for ((sheet, color, shadow) in shadows) {
            if (color.alpha == 0f) continue
            // The sheet is drawn too, but lies outside the gap, and the last step erases it.
            val paint = Paint().apply { this.color = Color.Black }
            paint.asFrameworkPaint().setShadowLayer(radius(shadow.first), 0f, shadow.second.dp.toPx(), color.toArgb())
            canvas.drawPath(sheet, paint)
        }
        // Keep only what falls in the gap: erase both halves (a blend only touches what a path covers).
        val erase = Paint().apply { blendMode = BlendMode.DstOut }
        canvas.drawPath(upper, erase)
        canvas.drawPath(lower, erase)
        canvas.restore()
    }
}

@Composable
internal fun CompactionSection(event: Block.Compaction) {
    val p = Nekko.palette
    val colors = remember(p) { CutColors(p) }
    var open by rememberSaveable(event.id) { mutableStateOf(false) }
    val hasSummary = event.summary.isNotBlank()
    val reduceMotion = rememberReduceMotion()
    // Only a compaction that just finished pulls apart; scrolling back to one does not.
    val fresh = remember(event.id) { !reduceMotion && event.at?.let { abs(System.currentTimeMillis() - it) < FRESH_MS } == true }
    val parted = remember(event.id) { Animatable(if (fresh) 0f else 1f) }
    LaunchedEffect(event.id) { if (parted.value < 1f) parted.animateTo(1f, tween(260, easing = EaseOut)) }
    Column(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .drawBehind {
                val s = 0.35f + 0.65f * parted.value
                scale(scaleX = 1f, scaleY = s) { paperCut(colors, bleed = 24.dp.toPx()) }
            }
            .padding(vertical = DEPTH + 14.dp)
            .alpha(parted.value),
    ) {
        val disclosure = if (!hasSummary) Modifier else Modifier.clickable(role = Role.Button) { open = !open }
        Column(Modifier.fillMaxWidth().then(disclosure), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val small = MaterialTheme.typography.bodySmall
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.Bottom) {
                Text(stringResource(R.string.compaction_title), color = p.ink, style = MaterialTheme.typography.titleSmall)
                event.at?.let { Text(DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)), color = p.inkSoft, style = small) }
            }
            event.count?.takeIf { it > 0 }?.let { Text(stringResource(R.string.compaction_count, it), color = p.inkSoft, style = small) }
            val before = event.before?.takeIf { it > 0 }
            val after = event.after?.takeIf { it > 0 }
            if (before != null || after != null) {
                val label = when {
                    before == null -> R.string.compaction_new
                    after == null -> R.string.compaction_previous
                    else -> R.string.compaction_context
                }
                val number = NumberFormat.getIntegerInstance()
                val text = stringResource(label, listOfNotNull(before, after).joinToString(" → ") { number.format(it) })
                Text(if (event.estimated) stringResource(R.string.compaction_estimate, text) else text, color = p.ink, style = small)
            }
            if (hasSummary) {
                Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = p.accent,
                        modifier = Modifier.size(14.dp).rotate(if (open) 90f else 0f))
                    Text(stringResource(if (open) R.string.compaction_hide else R.string.compaction_show), color = p.accent,
                        style = small.copy(fontWeight = FontWeight.Medium), modifier = Modifier.padding(start = 2.dp))
                }
            }
        }
        if (open && hasSummary) MarkdownText(event.summary, color = p.inkSoft, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
    }
}
