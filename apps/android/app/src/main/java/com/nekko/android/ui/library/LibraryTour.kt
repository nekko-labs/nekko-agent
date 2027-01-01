package com.nekko.android.ui.library

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.CloudSync
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.PixelCat
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryShelf
import com.nekko.protocol.LibraryTour
import com.nekko.protocol.LibraryTour.Step
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.max
import kotlin.math.min

// Library v2's tour (nekko-designs/phone-library-tour-and-cards-design-v2.html, "The tour"), the iPhone's LibraryTour.swift:
// Nekko works a smaller copy of the Library one step at a time. Each step he does the thing, then waits: a tap anywhere or
// Next goes on, Back goes back, Skip leaves. The example joins Designs for the tour and leaves with it; nothing real is
// opened, shared or sent. Steps 7 to 9 show writing together, and are left out while the account doesn't have it
// (LibraryTour.steps).

/** What stands on the stage, and where Nekko's paw is. */
private class Stage(val still: Boolean, val list: LazyListState) {
    val shelf = ShelfState()
    val targets = TourTargets()
    var groups: List<LibraryShelf.Group> = emptyList()
    var root: LayoutCoordinates? = null

    var docOpen by mutableStateOf(false)
    /** The share sheet as the example shows it: Kitt plays the person you add. Nothing is sent. */
    var sheet by mutableStateOf(false)
    var typed by mutableStateOf("")
    var kittCanEdit by mutableStateOf<Boolean?>(null)
    var rolesOpen by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var sent by mutableStateOf(false)
    var menuOpen by mutableStateOf(false)
    var cardAt by mutableStateOf(TransformOrigin.Center)

    /** The example's page once Kitt is in it: what each has written, and where they are. */
    val page = ScrollState(0)
    var kittHere by mutableStateOf(false)
    var kittAt by mutableStateOf<At?>(null)
    var tea by mutableStateOf("")
    var umbrella by mutableStateOf<String?>(null)
    var food by mutableStateOf(FOOD.first)
    var total by mutableStateOf(TOTAL.first)
    var following by mutableStateOf(false)
    /** What the two write, in this phone's language. */
    var words = "" to ""
    enum class At { TEA, FOOD }

    val paw = Animatable(Offset.Zero, Offset.VectorConverter)
    val pawShown = Animatable(0f)
    val press = Animatable(1f)
    var ripple by mutableStateOf(Offset.Zero)
    val rippling = Animatable(1f)
    /** Next nudges right twice once a step has finished, to say it is waiting. */
    val nudge = Animatable(0f)

    /** The state [step] starts from, whatever was happening. */
    suspend fun reset(step: Step) {
        menuOpen = false
        sent = false
        rolesOpen = false
        sending = false
        typed = ""
        pawShown.snapTo(0f)
        press.snapTo(1f)
        rippling.snapTo(1f)
        if (step == Step.LOOK || step == Step.MORE) shelf.built = emptyMap()
        if (step != Step.OPEN) list.scrollToItem(0)
        docOpen = step.ordinal in Step.SHARE.ordinal..Step.FOLLOW.ordinal
        page.scrollTo(0)
        kittHere = step == Step.WRITE || step == Step.FOLLOW
        kittAt = when (step) { Step.WRITE -> At.TEA; Step.FOLLOW -> At.FOOD; else -> null }
        tea = if (kittHere) words.first else ""
        umbrella = if (step == Step.FOLLOW) words.second else null
        food = if (step == Step.FOLLOW) FOOD.second else FOOD.first
        total = if (step == Step.FOLLOW) TOTAL.second else TOTAL.first
        following = false
        sheet = step == Step.ADD || step == Step.SEND
        kittCanEdit = if (step == Step.SEND) true else null
    }

    suspend fun play(step: Step) {
        when (step) {
            Step.LOOK -> {
                delay(700)
                groups.getOrNull(1)?.let { scroll(shelfIndex(groups, "head.${it.id}"), 1300) }
                delay(250)
                scroll(0, 900)
            }
            Step.MORE -> {
                val g = groups.firstOrNull { it.more != null }
                if (g == null) { delay(400); return }
                scroll(shelfIndex(groups, "more.${g.id}"), 900, middle = true)
                tap("more.${g.id}") { shelf.built += g.id to LibraryShelf.showMore(g) }
                delay(350)
                away()
            }
            Step.OPEN -> {
                scroll(0, 700)
                tap("example") { aimAtCard(); docOpen = true }
                delay(420)
                away()
            }
            Step.SHARE -> {
                delay(300)
                tap("share") { sheet = true }
                delay(420)
                away()
            }
            Step.ADD -> {
                tap("field") {}
                for (n in 1..4) { typed = "kitt".take(n); delay(90) }
                delay(200)
                tap("suggestion") { kittCanEdit = false; typed = "" }
                delay(250)
                tap("role") { rolesOpen = true }
                delay(250)
                tap("role.edit") { kittCanEdit = true; rolesOpen = false }
                away()
            }
            Step.SEND -> {
                tap("send") { sending = true }
                away()
                delay(700)
                sheet = false
                sent = true
                delay(900)
            }
            Step.AGAIN -> {
                delay(300)
                sent = false
                if (following) {
                    tap("stop") { following = false }
                    delay(200)
                    away()
                }
                docOpen = false
                scroll(0, 300)
                delay(200)
                menuOpen = true
            }
            Step.HERE -> {
                sent = false
                delay(400)
                kittHere = true
                delay(700)
                kittAt = At.TEA
                write(words.first, 85) { tea = it }
            }
            Step.WRITE -> {
                show("umbrella", 0.3f)
                tap("umbrella") { umbrella = "" }
                away()
                kittAt = At.FOOD
                coroutineScope {
                    launch { write(words.second, 90) { umbrella = it } }
                    delay(300)
                    write(FOOD.second, 160) { food = it }
                }
                total = TOTAL.second
            }
            Step.FOLLOW -> {
                glide(0, 500)
                delay(200)
                tap("kitt") { following = true }
                delay(200)
                away()
                show("food", 0.45f, 1300)
            }
        }
    }

    private suspend fun write(text: String, ms: Long, put: (String) -> Unit) {
        if (!still) for (n in 1 until text.length) { put(text.take(n)); delay(ms) }
        put(text)
    }

    /** Scrolls the example's page until [target] is [part] of the way down it. */
    private suspend fun show(target: String, part: Float, ms: Int = 700) {
        val place = targets.places[target]?.takeIf { it.isAttached } ?: return
        val stage = targets.places["stage"]?.takeIf { it.isAttached } ?: return
        val box = stage.localBoundingBoxOf(place, clipBounds = false)
        glide((page.value + box.center.y - stage.size.height * part).toInt(), ms)
    }

    private suspend fun glide(to: Int, ms: Int) {
        val at = to.coerceIn(0, page.maxValue)
        if (still) { page.scrollTo(at); delay(120) } else if (at != page.value) page.animateScrollTo(at, tween(ms, easing = FastOutSlowInEasing))
    }

    /** Scrolls the stage's Library; reduced motion cuts straight there. */
    private suspend fun scroll(index: Int, ms: Int, middle: Boolean = false) {
        if (index < 0) return
        val offset = if (middle) -list.layoutInfo.viewportSize.height / 2 else 0
        if (still) { list.scrollToItem(index, offset); delay(120) } else list.glideTo(index, ms, offset)
    }

    /** Nekko's paw goes to a target, presses it, and the target does its thing. */
    private suspend fun tap(target: String, action: () -> Unit) {
        delay(60) // the target is laid out after the last change
        val from = root?.takeIf { it.isAttached }
        val place = targets.places[target]?.takeIf { it.isAttached }
        if (from == null || place == null) { action(); return }
        val box = from.localBoundingBoxOf(place, clipBounds = false)
        // A wide or tall one is tapped off its middle, so what it says stays in sight.
        val at = Offset(box.left + box.width * (if (place.size.width > from.size.width * 0.6f) 0.62f else 0.5f), box.top + box.height * (if (box.height > from.size.height * 0.1f) 0.6f else 0.5f))
        if (still || pawShown.value == 0f) {
            paw.snapTo(at)
            pawShown.animateTo(1f, tween(if (still) 0 else 200))
            delay(60)
        } else paw.animateTo(at, tween(560, easing = FastOutSlowInEasing))
        delay(140)
        if (!still) press.animateTo(0.88f, tween(110))
        action()
        ripple = at
        if (!still) {
            rippling.snapTo(0f)
            press.animateTo(1f, tween(140))
            rippling.animateTo(1f, tween(280, easing = LinearOutSlowInEasing))
        } else delay(140)
    }

    private suspend fun away() { pawShown.animateTo(0f, tween(if (still) 0 else 200)) }

    /** The example opens out of its card. */
    private fun aimAtCard() {
        val card = targets.places["example"]?.takeIf { it.isAttached } ?: return
        val stage = targets.places["stage"]?.takeIf { it.isAttached } ?: return
        val c: Rect = stage.localBoundingBoxOf(card, clipBounds = false)
        if (stage.size.width > 0 && stage.size.height > 0) cardAt = TransformOrigin(c.center.x / stage.size.width, c.center.y / stage.size.height)
    }
}

@Composable
internal fun LibraryTourPage(entries: List<LibraryEntry>, picture: suspend (LibraryEntry) -> ByteArray?, still: Boolean, writingTogether: Boolean, onClose: (skipped: Boolean) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val list = rememberShelfListState()
    val stage = remember(list, still) { Stage(still, list) }
    val steps = remember { LibraryTour.steps(writingTogether) }
    var index by rememberSaveable { mutableIntStateOf(0) }
    val at = LibraryTour.Position(steps, index)
    val example = LibraryShelf.example(stringResource(R.string.library_kyoto))
    val sharedWords = stringResource(R.string.library_shared_with_you)
    val groups = remember(entries, stage.shelf.built, example) { LibraryShelf.groups(entries, sharedWords = sharedWords, built = stage.shelf.built, example = example) }
    stage.groups = groups
    stage.words = stringResource(R.string.library_kyoto_tea) to stringResource(R.string.library_kyoto_umbrella)

    val run = remember { arrayOfNulls<Job>(1) }
    val finished = remember { intArrayOf(-1) }

    /** Puts the stage where step [i] begins, unless the step before has just finished there, then plays it. */
    fun go(i: Int) {
        if (i !in steps.indices) return
        val before = run[0]
        val clean = finished[0] == i - 1 && i > 0
        finished[0] = -1
        index = i
        run[0] = scope.launch {
            before?.cancel()
            before?.join()
            stage.nudge.snapTo(0f)
            if (!clean) stage.reset(steps[i])
            delay(if (clean) 120 else 420)
            stage.play(steps[i])
            finished[0] = i
            if (!still) repeat(2) { stage.nudge.animateTo(1f, tween(250)); stage.nudge.animateTo(0f, tween(250)) }
        }
    }
    fun next() { if (at.isLast) onClose(false) else go(index + 1) }

    val staged = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) {
        go(index)
        staged.animateTo(1f, tween(500, easing = FastOutSlowInEasing))
    }
    BackHandler { if (at.canGoBack) go(index - 1) else onClose(true) }

    val spoken = tourWords(at.step).let { (first, more) -> listOfNotNull(first, more).joinToString(" ") }
    val density = LocalDensity.current
    BoxWithConstraints(
        // Each step's instruction is the pane's title, which TalkBack reads as it changes.
        Modifier.fillMaxSize().background(p.accent.copy(alpha = 0.08f).compositeOver(p.paper)).systemBarsPadding().onGloballyPositioned { stage.root = it }
            .semantics { paneTitle = spoken }.testTag("library.tour"),
    ) {
        val top = with(density) { 56.dp.toPx() }
        val w = constraints.maxWidth.toFloat()
        val h = constraints.maxHeight.toFloat()
        // The words' height, with large text too, so the stage never sits under them.
        var talk by remember { mutableIntStateOf(with(density) { 132.dp.roundToPx() }) }
        val scale = min(0.78f, max(0.3f, (h - top - talk) / h))
        CompositionLocalProvider(LocalTourTargets provides stage.targets) {
            Box(
                Modifier
                    .requiredSize(maxWidth, maxHeight)
                    .graphicsLayer {
                        val k = staged.value
                        val s = 1 + (scale - 1) * k
                        transformOrigin = TransformOrigin(0f, 0f)
                        scaleX = s
                        scaleY = s
                        translationX = (w - w * scale) / 2 * k
                        translationY = top * k
                        shape = RoundedCornerShape(32.dp.toPx() * k / s)
                        clip = true
                        shadowElevation = 10.dp.toPx() * k
                    }
                    .tourTarget("stage")
                    .background(p.paper)
                    .testTag("library.tour.stage")
                    .clearAndSetSemantics {},
            ) { StageContent(stage, groups, picture) }
        }
        // A tap anywhere goes on, and none reaches the stage. Not a stop for TalkBack: Next is.
        val goOn by rememberUpdatedState(::next)
        Box(Modifier.fillMaxSize().testTag("library.tour.anywhere").pointerInput(Unit) { detectTapGestures { goOn() } })
        Paw(stage)
        TourTop(at, onSkip = { onClose(!at.isLast) })
        TourTalk(at, spoken, stage, Modifier.align(Alignment.BottomCenter).onSizeChanged { talk = max(it.height, with(density) { 132.dp.roundToPx() }) }, onBack = { go(index - 1) }, onNext = ::next)
    }
}

/** Each step's one instruction, and the line under it. */
@Composable
private fun tourWords(step: Step): Pair<String, String?> = when (step) {
    Step.LOOK -> R.string.library_tour_look to R.string.library_tour_look_more
    Step.MORE -> R.string.library_tour_twelve to R.string.library_tour_twelve_more
    Step.OPEN -> R.string.library_tour_open to R.string.library_tour_open_more
    Step.SHARE -> R.string.library_tour_share to null
    Step.ADD -> R.string.library_tour_add to R.string.library_tour_add_more
    Step.SEND -> R.string.library_tour_send to R.string.library_tour_send_more
    Step.HERE -> R.string.library_tour_here to null
    Step.WRITE -> R.string.library_tour_write to null
    Step.FOLLOW -> R.string.library_tour_follow to R.string.library_tour_follow_more
    Step.AGAIN -> R.string.library_tour_again to R.string.library_tour_again_more
}.let { (a, b) -> stringResource(a) to b?.let { stringResource(it) } }

// ---- The bars ----

@Composable
private fun TourTop(at: LibraryTour.Position, onSkip: () -> Unit) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        at.steps.indices.forEach { i -> Box(Modifier.weight(1f).height(4.dp).clip(CircleShape).background(if (i <= at.index) p.accent else p.ink.copy(alpha = 0.18f))) }
        TextButton(onClick = onSkip, modifier = Modifier.heightIn(min = 48.dp).testTag("library.tour.skip")) {
            Text(stringResource(if (at.isLast) R.string.library_tour_done else R.string.library_tour_skip), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft)
        }
    }
}

@Composable
private fun TourTalk(at: LibraryTour.Position, spoken: String, stage: Stage, modifier: Modifier, onBack: () -> Unit, onNext: () -> Unit) {
    val p = Nekko.palette
    val back = stringResource(R.string.library_tour_back)
    val next = stringResource(if (at.isLast) R.string.library_tour_done else R.string.library_tour_next)
    val place = stringResource(R.string.library_built_of, at.index + 1, at.steps.size)
    Row(modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack, enabled = at.canGoBack, modifier = Modifier.size(48.dp, 88.dp).testTag("library.tour.back")) {
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, contentDescription = back, tint = p.ink, modifier = Modifier.size(32.dp).alpha(if (at.canGoBack) 1f else 0.25f))
        }
        AnimatedContent(
            at.step, Modifier.weight(1f).clearAndSetSemantics {}, label = "words",
            transitionSpec = {
                if (stage.still) fadeIn(snap()) togetherWith fadeOut(snap())
                else (fadeIn(tween(260)) + slideInVertically(tween(260)) { it / 8 }) togetherWith fadeOut(tween(90))
            },
        ) { step ->
            val (first, more) = tourWords(step)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PixelCat(Modifier.size(46.dp), happy = step == Step.AGAIN)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(first, style = MaterialTheme.typography.titleMedium, color = p.ink)
                    more?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft) }
                }
            }
        }
        IconButton(
            onClick = onNext,
            modifier = Modifier.size(48.dp, 88.dp).semantics { contentDescription = next; stateDescription = "$place. $spoken" }.testTag("library.tour.next"),
        ) {
            Icon(
                if (at.isLast) Icons.Filled.Check else Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.accent,
                modifier = Modifier.size(if (at.isLast) 26.dp else 32.dp).graphicsLayer { translationX = stage.nudge.value * 5.dp.toPx() },
            )
        }
    }
}

/** Nekko's paw and the ring a press leaves, over everything. */
@Composable
private fun Paw(stage: Stage) {
    val accent = Nekko.palette.accent
    Canvas(Modifier.fillMaxSize()) {
        val k = stage.rippling.value
        if (k < 1) drawCircle(accent, 28.dp.toPx() * (0.4f + 0.75f * k), stage.ripple, alpha = 0.9f * (1 - k), style = Stroke(3.dp.toPx()))
    }
    Canvas(
        Modifier.size(56.dp, 123.dp).graphicsLayer {
            translationX = stage.paw.value.x - size.width / 2
            translationY = stage.paw.value.y + 6.dp.toPx()
            transformOrigin = TransformOrigin(0.5f, 0f)
            scaleX = stage.press.value
            scaleY = stage.press.value
            alpha = stage.pawShown.value
            compositingStrategy = CompositingStrategy.Offscreen
        },
    ) {
        if (stage.pawShown.value == 0f) return@Canvas
        Pen(this, null).move({ scale(size.width / 9, size.height / 19.8f, Offset.Zero) }) { paw() }
        // His arm fades out on its way down.
        drawRect(Brush.verticalGradient(0.6f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
    }
}

// ---- The stage ----

@Composable
private fun StageContent(stage: Stage, groups: List<LibraryShelf.Group>, picture: suspend (LibraryEntry) -> ByteArray?) {
    val p = Nekko.palette
    val still = stage.still
    fun <T> pace(ms: Int) = if (still) snap<T>() else tween<T>(ms)
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            // Library's own top, drawn: back, its name, More and the search.
            Row(Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(Icons.AutoMirrored.Filled.ArrowBack, p.inkSoft)
                Text(stringResource(R.string.library_title), style = MaterialTheme.typography.titleLarge, color = p.ink, modifier = Modifier.weight(1f).padding(start = 4.dp))
                Glyph(Icons.Filled.MoreHoriz, p.inkSoft, Modifier.clip(CircleShape).background(if (stage.menuOpen) p.accent.copy(alpha = 0.22f) else Color.Transparent))
            }
            Row(
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp).fillMaxWidth().height(56.dp).clip(RoundedCornerShape(28.dp)).background(p.surface2).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkFaint)
                Text(stringResource(R.string.library_search), style = MaterialTheme.typography.bodyLarge, color = p.inkFaint)
            }
            if (groups.size > 1) ShelfChips(groups, stage.shelf, stage.list, still)
            ShelfList(groups, stage.shelf, stage.list, still, picture, onOpen = {})
        }
        AnimatedVisibility(
            stage.docOpen,
            enter = if (still) fadeIn(snap()) else scaleIn(tween(360, easing = FastOutSlowInEasing), 0.5f, stage.cardAt) + fadeIn(tween(200)),
            exit = if (still) fadeOut(snap()) else fadeOut(tween(200)),
        ) { ExampleDoc(stage) }
        AnimatedVisibility(stage.sheet, enter = fadeIn(pace(200)), exit = fadeOut(pace(200))) { Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.45f))) }
        AnimatedVisibility(
            stage.sheet, Modifier.align(Alignment.BottomCenter),
            enter = if (still) fadeIn(snap()) else slideInVertically(tween(300)) { it }, exit = if (still) fadeOut(snap()) else slideOutVertically(tween(240)) { it },
        ) { ExampleShare(stage) }
        AnimatedVisibility(
            stage.menuOpen, Modifier.align(Alignment.TopEnd).padding(end = 12.dp, top = 60.dp),
            enter = fadeIn(pace(160)) + if (still) fadeIn(snap()) else scaleIn(tween(160), 0.96f, TransformOrigin(1f, 0f)), exit = fadeOut(pace(120)),
        ) {
            Column(Modifier.shadow(8.dp, RoundedCornerShape(12.dp)).background(p.surface2).width(236.dp).padding(vertical = 8.dp)) {
                MenuRow(Icons.Filled.Replay, stringResource(R.string.library_watch_tour))
                MenuRow(Icons.Outlined.CloudSync, stringResource(R.string.library_cloud_sync))
            }
        }
        AnimatedVisibility(
            stage.sent, Modifier.align(Alignment.BottomCenter).padding(horizontal = 20.dp, vertical = 40.dp),
            enter = fadeIn(pace(200)) + if (still) fadeIn(snap()) else slideInVertically(tween(200)) { it / 4 }, exit = fadeOut(pace(120)) + if (still) fadeOut(snap()) else scaleOut(tween(120), 0.98f),
        ) { LibraryToast(stringResource(R.string.library_share_sent, "Kitt")) }
    }
}

@Composable
private fun Glyph(icon: ImageVector, tint: Color, modifier: Modifier = Modifier) =
    Box(modifier.size(48.dp), contentAlignment = Alignment.Center) { Icon(icon, contentDescription = null, tint = tint) }

@Composable
private fun MenuRow(icon: ImageVector, text: String) {
    val p = Nekko.palette
    Row(Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(icon, contentDescription = null, tint = p.inkSoft)
        Text(text, style = MaterialTheme.typography.bodyLarge, color = p.ink)
    }
}

/** One line that rises over the page's foot. */
@Composable
internal fun LibraryToast(text: String, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    Text(
        text, style = MaterialTheme.typography.bodyMedium, color = p.ink,
        modifier = modifier.fillMaxWidth().shadow(6.dp, RoundedCornerShape(12.dp)).background(p.surface2).padding(horizontal = 16.dp, vertical = 14.dp),
    )
}

/** "Kyoto weekend", the example: a page with its picture, a plan and a budget. Only words, never a real file. */
@Composable
private fun ExampleDoc(stage: Stage) {
    val p = Nekko.palette
    @Composable fun check(text: String, faint: Boolean = false, modifier: Modifier = Modifier, by: Pair<String, Color>? = null) =
        Row(modifier.heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(20.dp).border(1.6.dp, p.inkFaint, RoundedCornerShape(4.dp)))
            Written(text, by, stage.still, color = if (faint) p.inkFaint else p.ink)
        }
    @Composable fun check(text: Int) = check(stringResource(text))
    @Composable fun heading(text: Int) = Text(stringResource(text), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(top = 24.dp, bottom = 8.dp))
    @Composable fun cost(text: Int, amount: String, bold: Boolean = false, modifier: Modifier = Modifier, by: Pair<String, Color>? = null) = Row(modifier.fillMaxWidth().heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
        val weight = if (bold) FontWeight.SemiBold else FontWeight.Normal
        Text(stringResource(text), style = MaterialTheme.typography.bodyLarge, fontWeight = weight, color = p.ink, modifier = Modifier.weight(1f))
        Written(amount, by, stage.still, fontWeight = weight, last = true)
    }
    val kitt = "Kitt" to KITT
    val you = stringResource(R.string.library_share_you) to YOU
    Box {
    Column(Modifier.fillMaxSize().background(p.paper)) {
        Row(Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Glyph(Icons.AutoMirrored.Filled.ArrowBack, p.inkSoft)
            Spacer(Modifier.weight(1f))
            AnimatedVisibility(stage.kittHere, enter = fadeIn(tween(200)) + if (stage.still) fadeIn(snap()) else scaleIn(tween(260), 0.6f), exit = fadeOut(snap())) {
                Box(Modifier.tourTarget("kitt").size(48.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.border(2.dp, if (stage.following) KITT else Color.Transparent, CircleShape).padding(4.dp)) { KittFace() }
                }
            }
            Glyph(Icons.Filled.Share, p.inkSoft, Modifier.tourTarget("share"))
        }
        // Only the tour scrolls it.
        Column(Modifier.fillMaxSize().verticalScroll(stage.page, enabled = false).padding(horizontal = 24.dp).padding(bottom = 40.dp)) {
            KyotoPicture(Modifier.fillMaxWidth().height(168.dp).clip(RoundedCornerShape(12.dp)))
            Text(stringResource(R.string.library_kyoto), style = MaterialTheme.typography.headlineMedium, color = p.ink, modifier = Modifier.padding(top = 20.dp))
            Text(stringResource(R.string.library_kyoto_line), style = MaterialTheme.typography.bodyLarge, color = p.inkSoft, modifier = Modifier.padding(top = 4.dp))
            heading(R.string.library_kyoto_saturday)
            check(R.string.library_kyoto_inari)
            check(R.string.library_kyoto_lunch)
            if (stage.kittAt == Stage.At.TEA || stage.tea.isNotEmpty()) check(stage.tea, by = kitt.takeIf { stage.kittAt == Stage.At.TEA })
            heading(R.string.library_kyoto_pack)
            check(R.string.library_kyoto_shoes)
            check(stage.umbrella ?: stringResource(R.string.library_kyoto_add), faint = stage.umbrella == null, Modifier.tourTarget("umbrella"), by = you.takeIf { stage.umbrella != null })
            heading(R.string.library_kyoto_sunday)
            check(R.string.library_kyoto_bus)
            check(R.string.library_kyoto_coffee)
            check(R.string.library_kyoto_home)
            heading(R.string.library_kyoto_budget)
            cost(R.string.library_kyoto_trains, "¥28,000")
            cost(R.string.library_kyoto_nights, "¥36,000")
            cost(R.string.library_kyoto_food, stage.food, modifier = Modifier.tourTarget("food"), by = kitt.takeIf { stage.kittAt == Stage.At.FOOD })
            cost(R.string.library_kyoto_total, stage.total, bold = true)
        }
    }
    AnimatedVisibility(stage.following, Modifier.matchParentSize(), enter = fadeIn(tween(200)), exit = fadeOut(tween(200))) { Box(Modifier.border(4.dp, KITT, RoundedCornerShape(32.dp))) }
    AnimatedVisibility(stage.following, Modifier.align(Alignment.BottomCenter).padding(32.dp), enter = fadeIn(tween(200)), exit = fadeOut(tween(200))) {
        FollowPill(stringResource(R.string.library_live_following, "Kitt"), KITT, stop = Modifier.tourTarget("stop")) {}
    }
    }
}

/** Words on the example's page, with the caret of whoever is writing them. At the row's end ([last]) their name stays inside it. */
@Composable
private fun Written(text: String, by: Pair<String, Color>?, still: Boolean, color: Color = Nekko.palette.ink, fontWeight: FontWeight? = null, last: Boolean = false) {
    var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
    Box {
        Text(text, style = MaterialTheme.typography.bodyLarge, fontWeight = fontWeight, color = color, onTextLayout = { laid = it })
        val at = laid?.takeIf { by != null }?.let { it.getCursorRect(it.layoutInput.text.length) }
        if (by != null && at != null) LiveCaretMark(by.first, by.second, by, still, at.right, at.top, at.bottom, if (last) laid!!.size.width else Int.MAX_VALUE, below = false, stays = true)
    }
}

/** Food and the total, before and after Kitt changes them. */
private val FOOD = "¥15,000" to "¥18,000"
private val TOTAL = "¥79,000" to "¥82,000"
private val KITT = Color(0xFFE39A5C)
private val YOU = Color(0xFFD49CC8)

// ---- The example's share sheet ----

@Composable
private fun ExampleShare(stage: Stage) {
    val p = Nekko.palette
    val kitt = stage.kittCanEdit
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)).background(p.surface).padding(horizontal = 20.dp).padding(top = 12.dp, bottom = 28.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.library_share_title, stringResource(R.string.library_kyoto)), style = MaterialTheme.typography.titleLarge, color = p.ink, maxLines = 1, modifier = Modifier.weight(1f))
            Glyph(Icons.Filled.Close, p.inkSoft)
        }
        Box(
            Modifier.fillMaxWidth().tourTarget("field").heightIn(min = 52.dp).clip(RoundedCornerShape(12.dp)).background(p.surface2)
                .border(2.dp, if (stage.typed.isEmpty()) Color.Transparent else p.accent, RoundedCornerShape(12.dp)).padding(horizontal = 16.dp),
            contentAlignment = Alignment.CenterStart,
        ) { Text(stage.typed.ifEmpty { stringResource(R.string.library_share_field) }, style = MaterialTheme.typography.bodyLarge, color = if (stage.typed.isEmpty()) p.inkFaint else p.ink) }
        if (kitt == null && stage.typed.isNotEmpty()) PersonRow("Kitt", "kitt@example.com", Modifier.tourTarget("suggestion"), face = { KittFace() }) {}
        PersonRow(stringResource(R.string.library_share_you), null, face = {
            Box(Modifier.size(32.dp).background(YOU, CircleShape), contentAlignment = Alignment.Center) { Icon(Icons.Filled.Person, contentDescription = null, tint = Color(0xFF17171D), modifier = Modifier.size(18.dp)) }
        }) { Text(stringResource(R.string.library_share_owner), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint) }
        if (kitt != null) Box {
            PersonRow("Kitt", stringResource(R.string.library_example), face = { KittFace() }) {
                Row(Modifier.tourTarget("role").heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(if (kitt) R.string.library_share_can_edit else R.string.library_share_can_view), style = MaterialTheme.typography.labelLarge, color = p.accent)
                    Icon(Icons.Filled.KeyboardArrowDown, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
                }
            }
            // Over the rows, taking no room among them.
            if (stage.rolesOpen) Box(Modifier.align(Alignment.TopEnd).height(0.dp)) {
                Column(Modifier.offset(y = (-128).dp).requiredSize(184.dp, 160.dp).shadow(8.dp, RoundedCornerShape(12.dp)).background(p.surface2).padding(vertical = 8.dp)) {
                    RoleRow(stringResource(R.string.library_share_can_view), !kitt, p.ink)
                    RoleRow(stringResource(R.string.library_share_can_edit), kitt, p.ink, Modifier.tourTarget("role.edit"))
                    RoleRow(stringResource(R.string.library_share_remove), false, p.danger)
                }
            }
        }
        PersonRow(stringResource(R.string.library_share_only_people), stringResource(R.string.library_share_only_people_line), face = {
            Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Lock, contentDescription = null, tint = p.inkSoft) }
        }) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint) }
        Box(Modifier.padding(top = 12.dp).fillMaxWidth().tourTarget("send").heightIn(min = 52.dp).clip(CircleShape).background(p.accent), contentAlignment = Alignment.Center) {
            if (stage.sending) CircularProgressIndicator(Modifier.size(24.dp), color = p.accentInk, strokeWidth = 2.5.dp)
            else Text(stringResource(if (kitt == null) R.string.library_share_copy else R.string.library_share_send), style = MaterialTheme.typography.titleMedium, color = p.accentInk)
        }
        if (kitt != null) Box(Modifier.fillMaxWidth().heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.library_share_copy), style = MaterialTheme.typography.bodyLarge, color = p.accent)
        }
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally)) {
            Icon(Icons.Outlined.Lock, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(14.dp))
            Text(stringResource(R.string.library_share_sealed), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
    }
}

@Composable
internal fun PersonRow(title: String, detail: String?, modifier: Modifier = Modifier, face: @Composable () -> Unit, trailing: @Composable RowScope.() -> Unit) {
    val p = Nekko.palette
    Row(modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        face()
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint) }
        }
        trailing()
    }
}

@Composable
private fun RoleRow(text: String, on: Boolean, color: Color, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().height(48.dp).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodyLarge, color = color, modifier = Modifier.weight(1f))
        if (on) Icon(Icons.Filled.Check, contentDescription = null, tint = Nekko.palette.accent, modifier = Modifier.size(20.dp))
    }
}

/** Kitt's face on his colour. */
@Composable
internal fun KittFace(modifier: Modifier = Modifier.size(32.dp)) = Canvas(modifier) {
    drawCircle(KITT)
    val k = size.width * 0.78f / 28
    Pen(this, null).move({ translate(size.width * 0.11f, size.height * 0.15f); scale(k, k, Offset.Zero); translate(-2f, -3f) }) { kitt(Eyes.LOOK, KITT_LINE) }
}
