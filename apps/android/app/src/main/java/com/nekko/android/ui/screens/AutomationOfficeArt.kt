package com.nekko.android.ui.screens

import android.os.SystemClock
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import com.nekko.android.R
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.hypot

internal val officeJobColors = listOf(0xfff2b134, 0xff3fae78, 0xff9a6cf5, 0xff58b4dc, 0xffef6a55).map { Color(it) }
private val officeCoats = listOf(0xffa8690f, 0xff2a7450, 0xff6d35d6, 0xff1f6680, 0xffb23a2d).map { Color(it) }
private val findings = listOf(R.string.office_finding_0, R.string.office_finding_1, R.string.office_finding_2, R.string.office_finding_3, R.string.office_finding_4)
private val routes = listOf(
    listOf(44f to 70f, 70f to 84f, 70f to 140f, 153f to 142f, 153f to 226f),
    listOf(138f to 68f, 148f to 84f, 148f to 140f, 154f to 142f, 154f to 226f),
    listOf(222f to 76f, 204f to 88f, 204f to 142f, 154f to 143f, 154f to 226f),
    listOf(66f to 222f, 88f to 206f, 88f to 146f, 153f to 144f, 153f to 226f),
    listOf(256f to 222f, 232f to 206f, 232f to 146f, 156f to 144f, 156f to 226f),
)
private val regions = listOf(floatArrayOf(5f, 5f, 90f, 92f), floatArrayOf(97f, 5f, 76f, 92f), floatArrayOf(175f, 5f, 140f, 92f), floatArrayOf(5f, 167f, 106f, 128f), floatArrayOf(209f, 167f, 106f, 128f))

/** A self-contained native rendering of the five-job office. Job indices are zero-based. */
@Composable
internal fun AutomationOfficeArt(selectedJob: Int?, reduceMotion: Boolean, modifier: Modifier = Modifier, onRoom: (Int) -> Unit) {
    val job = selectedJob?.takeIf { it in 0..4 }
    var time by remember { mutableLongStateOf(if (reduceMotion) 13900L else 0L) }
    LaunchedEffect(reduceMotion, job) {
        if (reduceMotion) {
            time = 13900L
        } else if (job == null) {
            var previous = SystemClock.uptimeMillis()
            while (true) {
                delay(33) // Pixel sprites do not need to redraw at full display refresh.
                val now = SystemClock.uptimeMillis()
                time += (now - previous).coerceAtMost(100L)
                previous = now
            }
        }
    }
    val zoom by animateFloatAsState(if (job == null) 0f else 1f, tween(if (reduceMotion) 0 else 280), label = "office zoom")
    val home by animateFloatAsState(if (job == null) 0f else 1f, tween(if (reduceMotion) 0 else 460), label = "runners return")
    // Retain the last room while zooming out.
    var lastJob by remember { androidx.compose.runtime.mutableIntStateOf(0) }
    if (job != null) lastJob = job
    val shown by remember(job, reduceMotion) {
        derivedStateOf {
            job ?: if (reduceMotion) 0 else (0..4).firstOrNull { i ->
                val elapsed = time - 3000L - i * 2400L
                elapsed >= 0 && elapsed % 12000L in 121L..2139L
            }
        }
    }
    val description = stringResource(R.string.office_art_description)
    Box(modifier.semantics { contentDescription = description }.pointerInput(job) {
        if (job == null) detectTapGestures { tap ->
            val x = tap.x / size.width * 320f
            val y = tap.y / size.height * 300f
            val hit = regions.indexOfFirst { (left, top, width, height) ->
                x in left..(left + width) && y in top..(top + height)
            }
            if (hit >= 0) onRoom(hit)
        }
    }) {
        Canvas(Modifier.matchParentSize()) {
            clipRect {
                val region = regions[lastJob]
                val targetScale = minOf(320f / region[2], 300f / region[3]).coerceAtMost(2.5f)
                val scale = 1f + (targetScale - 1f) * zoom
                val centerX = 160f + (region[0] + region[2] / 2f - 160f) * zoom
                val centerY = 150f + (region[1] + region[3] / 2f - 150f) * zoom
                withTransform({
                    scale(scaleX = size.width / 320f, scaleY = size.height / 300f, pivot = Offset.Zero)
                    translate(160f, 150f)
                    scale(scale, scale, pivot = Offset.Zero)
                    translate(-centerX, -centerY)
                }) { drawOffice(time, home, job) }
            }
        }
        shown?.let { finding ->
            Text(
                text = stringResource(findings[finding]),
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp, start = 12.dp, end = 12.dp)
                    .background(Color(0xfffffaf3), RoundedCornerShape(8.dp)).padding(horizontal = 10.dp, vertical = 6.dp),
                color = Color(0xff292333), fontSize = 12.sp, lineHeight = 15.sp,
            )
        }
    }
}

private fun DrawScope.rect(x: Number, y: Number, w: Number, h: Number, color: Long) {
    drawRect(Color(color), Offset(x.toFloat(), y.toFloat()), Size(w.toFloat(), h.toFloat()))
}

private fun DrawScope.drawOffice(time: Long, home: Float, selected: Int?) {
    rect(0, 0, 320, 300, 0xff3a2a44)
    fun room(x: Int, y: Int, w: Int, h: Int, a: Long, b: Long, tile: Int, wood: Boolean = false) {
        rect(x - 3, y - 3, w + 6, h + 6, 0xff5c4468)
        rect(x, y, w, h, a)
        if (wood) {
            for (yy in 7 until h step 8) rect(x, y + yy, w, 1, b)
        } else {
            for (yy in 0 until h step tile) for (xx in 0 until w step tile) {
                if ((xx / tile + yy / tile) % 2 == 1) rect(x + xx, y + yy, minOf(tile, w - xx), minOf(tile, h - yy), b)
            }
        }
        rect(x, y, w, 9, 0xff8a6a94)
        rect(x, y + 8, w, 1, 0xff5c4468)
    }
    room(8, 8, 84, 86, 0xffd6ab74, 0xffbd9160, 8, true)
    room(100, 8, 70, 86, 0xffe9eef2, 0xffd5dfe6, 8)
    room(178, 8, 134, 86, 0xff8a78b8, 0xff8371b1, 10)
    rect(5, 100, 310, 60, 0xffcdbfd0)
    for (x in 5 until 315 step 20) rect(x, 100, 1, 60, 0xffc1b1c5)
    rect(5, 129, 310, 1, 0xffc1b1c5)
    room(8, 170, 100, 122, 0xffa9d0e0, 0xff9cc6d8, 10)
    room(212, 170, 100, 122, 0xff4c4a68, 0xff464462, 10)
    room(116, 190, 88, 102, 0xffa8704f, 0xff8f5c3f, 8, true)
    listOf(62 to 0xffd6ab74, 140 to 0xffdfe6ec, 196 to 0xff8674b4).forEach { (x, c) -> rect(x, 93, 18, 11, c) }
    rect(80, 159, 18, 11, 0xffa2cbdc); rect(224, 159, 18, 11, 0xff494765)
    rect(148, 160, 24, 30, 0xffcdbfd0); rect(148, 186, 24, 14, 0xffa8704f)
    // Furniture and equipment are part of the illustration, not application UI colors.
    rect(18, 42, 54, 18, 0xff7a4a34); rect(18, 42, 54, 14, 0xffa8704f)
    rect(23, 44, 10, 7, 0xffffffff); rect(38, 46, 10, 7, 0xffffffff); rect(54, 44, 12, 7, 0xfff2b134)
    rect(12, 19, 18, 13, 0xff8fc3dd); rect(20, 19, 1, 13, 0xffffffff); rect(70, 18, 20, 18, 0xffe0574a)
    for (i in 0..6) rect(100 + i * 10, 14, 10, 9, if (i % 2 == 0) 0xffe0574a else 0xffffffff)
    rect(112, 34, 46, 20, 0xfffff6df); rect(126, 37, 18, 12, 0xff26242e); rect(131, 39, 8, 8, 0xff6bb8d4)
    rect(196, 52, 98, 8, 0xffc08f4a); rect(204, 20, 82, 28, 0xff1c1a2a); rect(206, 22, 78, 24, 0xff2b2844)
    for (i in 0..4) rect(210 + (i % 2) * 3, 24 + i * 4, 30 + (i * 7) % 25, 2, if (i % 2 == 0) 0xffa6f0c8 else 0xffffb3ad)
    rect(16, 190, 84, 16, 0xfff1f3f7)
    listOf(22, 50, 78).forEachIndexed { i, x -> rect(x, 185, 12, 18, 0xff26242e); rect(x + 1, 186, 10, 15, 0xfffdfbf8); drawRect(officeJobColors[i + 2], Offset((x + 3).toFloat(), 188f), Size(6f, 4f)) }
    rect(18, 262, 30, 16, 0xff58b4dc); rect(62, 256, 24, 24, 0xff8dbfd2)
    listOf(222, 242, 262, 282).forEachIndexed { i, x ->
        rect(x, 180, 18, 36, 0xff26242e); rect(x + 1, 181, 16, 3, 0xff454159)
        for (j in 0..3) { rect(x + 2, 186 + j * 7, 14, 5, 0xff3a3750); rect(x + 4, 188 + j * 7, 2, 2, if ((time / 380 + i + j) % 4 == 0L) 0xff2c7a57 else 0xff4ec98a) }
    }
    rect(226, 256, 62, 18, 0xff6d6a86); rect(232, 254, 18, 12, 0xff1c1a2a); rect(234, 256, 14, 8, 0xff4ec98a)
    rect(256, 254, 18, 12, 0xff1c1a2a); rect(258, 256, 14, 8, 0xff58b4dc)
    rect(128, 214, 64, 50, 0xffc65a86); rect(130, 216, 60, 46, 0xffd87ba0)
    rect(130, 238, 60, 24, 0xff7a4a34); rect(172, 241, 12, 8, 0xff26242e); rect(173, 242, 10, 6, 0xff58b4dc)
    rect(150, 266, 20, 12, 0xff3a3046); rect(152, 264, 16, 10, 0xff5a4a6c)
    listOf(76 to 92, 182 to 92, 298 to 92, 90 to 288, 214 to 288, 188 to 216, 120 to 216).forEach { (x, y) ->
        rect(x + 2, y - 8, 8, 8, 0xffb8694a); rect(x + 1, y - 9, 10, 3, 0xffd18560)
        rect(x + 4, y - 20, 4, 12, 0xff3f8a66); rect(x, y - 16, 4, 6, 0xff4f9c77); rect(x + 8, y - 17, 4, 7, 0xff3f8a66)
    }
    rect(160, 115, 34, 19, 0xff14b8a6); rect(162, 117, 30, 15, 0xff5fd3c4)
    // Colleagues at the review, testing and operations desks.
    drawCrew(244f, 76f, 2, true, time); drawCrew(266f, 76f, 2, true, time)
    drawCrew(36f, 222f, 3, true, time); drawCrew(280f, 232f, 4, true, time)
    for (i in 0..4) {
        val route = routes[i]
        val lengths = route.zipWithNext { a, b -> hypot(b.first - a.first, b.second - a.second) }
        val length = lengths.sum()
        val due = 3000L + i * 2400L
        val u = if (time < due) (time - due).toFloat() else ((time - due + 6600L) % 12000L - 6600L).toFloat()
        val travel = length / .052f
        val distance = when {
            u < -travel -> 0f
            u < 0 -> length + u * .052f
            u < 1250 -> length
            u < 1250 + travel -> length - (u - 1250) * .052f
            else -> 0f
        }.coerceIn(0f, length) * (1f - home)
        var d = distance
        var x = route.last().first; var y = route.last().second
        for (j in lengths.indices) {
            if (d <= lengths[j]) {
                val fraction = d / lengths[j]
                x = route[j].first + (route[j + 1].first - route[j].first) * fraction
                y = route[j].second + (route[j + 1].second - route[j].second) * fraction
                break
            }
            d -= lengths[j]
        }
        drawCrew(x, y, i, distance < 1f && selected != i, time)
        if (distance > 1f && u < 0 && home < .01f) {
            rect(x - 7, y - 27, 14, 11, 0xfffffaf3)
            drawRect(officeJobColors[i], Offset(x - 7, y - 27), Size(14f, 2f))
        }
    }
    // Nekko at the hallway desk.
    rect(168, 106, 18, 20, 0xff16161c); rect(171, 102, 3, 5, 0xff16161c); rect(181, 102, 3, 5, 0xff16161c)
    rect(171, 109, 3, 3, 0xffffffff); rect(180, 109, 3, 3, 0xffffffff); rect(176, 114, 2, 1, 0xffc97b9c)
    rect(171, 123, 12, 9, 0xffc65a86); rect(168, 107, 2, 8, 0xff14b8a6); rect(184, 107, 2, 8, 0xff14b8a6)
}

private fun DrawScope.drawCrew(x: Float, y: Float, i: Int, back: Boolean, time: Long) {
    val ears = listOf(".O..........O.", "OCO........OCO", "OCCOOOOOOOOCCO", "OCCCCCCCCCCCCO", "OCCCCCCCCCCCCO")
    val face = if (back) listOf("OCCCCCCCCCCCCO", "OCCCCCCCCCCCCO", "OCCCCCCCCCCCCO") else listOf("OCCEECCCCEECCO", "OCCEECCCCEECCO", "OCCCCCNNCCCCCO")
    val foot = if (time / 130 % 2L == 0L) "...OCCOOCCO..." else "....OOOOCCO..."
    val rows = ears + face + listOf(".OCCCCCCCCCCO.", "..OOOOOOOOOO..", "...OSSSSSSO...", "..OCSSSSSSCO..", "..OCSSSSSSCO..", "...OSSSSSSO...", foot, "....OO..OO....")
    rows.forEachIndexed { yy, row -> row.forEachIndexed { xx, c ->
        val color = when (c) { 'O' -> Color(0xfff6ecf1); 'C' -> officeCoats[i]; 'S' -> officeJobColors[i]; 'E' -> Color.White; 'N' -> Color(0xffd98aa9); else -> Color.Transparent }
        if (color != Color.Transparent) drawRect(color, Offset(x - 7 + xx, y - 16 + yy), Size(1f, 1f))
    } }
}
