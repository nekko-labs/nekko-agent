package com.nekko.android.ui.library

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.ScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.LiveCaret
import com.nekko.protocol.LiveFile
import com.nekko.protocol.LiveStatus
import com.nekko.protocol.SharedEdits
import com.nekko.protocol.TextMerge
import com.nekko.protocol.WsTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch

/** A shared text file this phone may join live: its share, and whether its account may write there. */
internal data class LiveTarget(val id: String, val key: String, val writes: Boolean)

/** Someone else who is here, and their place in the room's order, which is their colour on every screen. */
internal data class LivePerson(val person: String, val name: String, val editor: Boolean, val color: Color)

/** A caret as this page draws it: [anchor] and [head] are places in the text on screen. */
internal data class DrawnCaret(val id: String, val person: String, val name: String, val color: Color, val anchor: Int, val head: Int, val at: Long)

/**
 * One open file's seat in its live room (#5722): joins when the file opens, keeps the text on screen and the room's
 * text the same, and leaves with the page. [on] stays false while Nekko Cloud has editing together switched off, and
 * the page is then exactly the ordinary one. Everything runs on [scope]'s one thread.
 */
internal class LiveEditing(
    val target: LiveTarget,
    private val edits: SharedEdits,
    private val transport: WsTransport,
    private val scope: CoroutineScope,
    private val times: LiveFile.Times = LiveFile.Times(),
    /** The version on this phone, shown until the room answers. */
    private val saved: suspend () -> String?,
    private val events: Events,
) {
    interface Events {
        /** In the room: what an ordinary editor held goes in with [takeOver]. */
        fun joined()
        /** Out of it, with [value] as it was last shown. Ordinary saving goes on. [lost] is for want of a connection. */
        fun over(value: TextFieldValue, lost: Boolean)
        fun conflict()
    }

    private var file: LiveFile? = null
    private var gone = false
    private var joining: Job? = null
    private var again: Job? = null
    private var leaving: Job? = null
    private var holding: Job? = null
    private var typedAt = 0L
    private var typing = false

    var on by mutableStateOf(false)
        private set
    var value by mutableStateOf(TextFieldValue())
        private set
    var status by mutableStateOf(LiveStatus.CONNECTING)
        private set
    var people by mutableStateOf<List<LivePerson>>(emptyList())
        private set
    var carets by mutableStateOf<List<DrawnCaret>>(emptyList())
        private set
    var canUndo by mutableStateOf(false)
        private set
    var canRedo by mutableStateOf(false)
        private set
    /** The person whose place this screen goes to. */
    var following by mutableStateOf<String?>(null)
        private set

    fun join() {
        if (gone || file != null || joining?.isActive == true) return
        again?.cancel()
        joining = scope.launch {
            var ended = false
            val room = LiveFile.open(target.id, target.key, target.writes, saved() ?: return@launch, edits, scope, transport, times) {
                if (it == LiveFile.Change.OVER || it == LiveFile.Change.LOST) ended = true
                heard(it)
            } ?: return@launch
            if (ended) return@launch
            if (gone) { room.close(); return@launch }
            file = room
            value = TextFieldValue(room.text)
            events.joined()
            refresh()
            on = true
        }
    }

    /** Leaves with the page. What is typed is kept, and stored when this phone is the one that stores. */
    fun leave() {
        gone = true
        listOf(again, leaving, holding).forEach { it?.cancel() }
        out()?.let { scope.launch { it.close() } }
    }

    /** The app went out of sight: what is typed is saved now, and the seat is given up after a while. */
    fun away() {
        val room = file ?: return
        leaving?.cancel()
        leaving = scope.launch {
            room.save()
            delay(AWAY_MS)
            val last = value
            if (out() == null) return@launch
            room.close()
            events.over(last, lost = true)
        }
    }

    fun back() {
        leaving?.cancel()
        file?.retry() ?: join()
    }

    fun save() { file?.let { scope.launch { it.save() } } }

    private fun out(): LiveFile? = file.also {
        file = null
        on = false
        following = null
        people = emptyList()
        carets = emptyList()
    }

    private fun heard(e: LiveFile.Change) {
        val room = file ?: return
        when (e) {
            LiveFile.Change.TEXT -> { if (!typing) takeIn(); refresh() }
            LiveFile.Change.PEOPLE -> refresh()
            LiveFile.Change.CONFLICT -> events.conflict()
            LiveFile.Change.OVER, LiveFile.Change.LOST -> {
                holding?.cancel()
                val last = shown(room.text)
                out()
                val lost = e == LiveFile.Change.LOST
                if (lost && !gone) again = scope.launch { delay(AGAIN_MS); join() }
                if (!gone) events.over(last, lost)
            }
        }
    }

    /** What an ordinary editor had typed since [from], when the room was entered with that editor open. */
    fun takeOver(from: String, next: TextFieldValue) {
        val room = file ?: return
        room.type(from, next.text)
        val text = room.text
        value = if (text == next.text) next else TextFieldValue(text, TextRange(TextMerge.follow(next.text, text, next.selection.start), TextMerge.follow(next.text, text, next.selection.end)))
    }

    fun change(next: TextFieldValue) {
        val room = file ?: return
        val before = value
        val typed = next.text != before.text
        if (typed && !target.writes) return
        value = next
        if (typed) {
            following = null
            typedAt = now()
            typing = true
            try { room.type(before.text, next.text) } finally { typing = false }
        }
        takeIn()
        if (target.writes) point()
        refresh()
    }

    private fun point() {
        val room = file ?: return
        val text = room.text
        fun place(i: Int) = if (text == value.text) i else TextMerge.follow(value.text, text, i)
        room.select(place(value.selection.start), place(value.selection.end))
    }

    /** The room's text goes in under the caret, but not into a word the keyboard is composing this moment. */
    private fun takeIn() {
        val room = file ?: return
        if (room.text == value.text) return
        val left = typedAt + HOLD_MS - now()
        if (value.composition != null && left > 0) {
            if (holding?.isActive != true) holding = scope.launch { delay(left); holding = null; takeIn(); refresh() }
            return
        }
        value = shown(room.text)
    }

    private fun shown(text: String) = if (text == value.text) value
    else TextFieldValue(text, TextRange(TextMerge.follow(value.text, text, value.selection.start), TextMerge.follow(value.text, text, value.selection.end)))

    fun undo() { file?.undo(); refresh() }
    fun redo() { file?.redo(); refresh() }

    fun follow(person: String?) { following = person?.takeIf { p -> people.any { it.person == p && it.editor } } }

    private fun refresh() {
        val room = file ?: return
        val order = room.people
        fun color(person: String) = FACES[order.indexOf(person).coerceAtLeast(0) % FACES.size]
        status = room.status
        people = room.peers.distinctBy { it.person }.map { LivePerson(it.person, it.name, it.editor, color(it.person)) }
        val text = room.text
        fun place(i: Int) = if (text == value.text) i else TextMerge.follow(text, value.text, i)
        carets = room.carets.filter { it.peer.id != room.me }.map { c: LiveCaret ->
            DrawnCaret(c.peer.id, c.peer.person, c.peer.name, color(c.peer.person), place(c.anchor), place(c.head), c.at)
        }
        canUndo = room.canUndo
        canRedo = room.canRedo
        if (people.none { it.person == following }) following = null
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        /** After losing the room for want of a connection. */
        const val AGAIN_MS = 60_000L
        /** Out of sight this long gives the seat up: others should not see someone who has gone. */
        const val AWAY_MS = 30_000L
        /** A pause this long ends a word, for a keyboard that never says so. */
        const val HOLD_MS = 400L
    }
}

/** "Owner" is what Nekko Cloud calls whoever shared the file. */
@Composable
internal fun liveName(name: String) = if (name == "Owner") stringResource(R.string.library_share_owner) else name

/** The line under the file's name while it is live; TalkBack hears it once as people come and go, never per letter. */
@Composable
internal fun liveLine(live: LiveEditing): String = when (live.status) {
    LiveStatus.OFFLINE, LiveStatus.ENDED -> stringResource(if (live.target.writes) R.string.library_live_reconnecting else R.string.library_live_reconnecting_view)
    LiveStatus.CONNECTING -> stringResource(R.string.library_live_connecting)
    LiveStatus.LIVE, LiveStatus.WAITING -> {
        val names = live.people.map { liveName(it.name) }
        if (names.isEmpty()) stringResource(R.string.library_live_on) else stringResource(R.string.library_live_with, names.joinToString(", "))
    }
}

/** A letter on a person's colour. */
@Composable
internal fun LiveFace(name: String, color: Color, modifier: Modifier = Modifier, size: Int = 32) {
    // The circle is drawn at a fixed size, so its letter is too, at any font size.
    val letter = with(LocalDensity.current) { (size * 0.44f).dp.toSp() }
    Box(modifier.size(size.dp).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        Text(name.trim().take(1).uppercase(), fontSize = letter, lineHeight = letter, fontWeight = FontWeight.SemiBold, color = ON_FACE)
    }
}

/** Everyone else here. Tapping someone who can edit follows them. */
@Composable
internal fun LiveFaces(live: LiveEditing, onFollow: (String?) -> Unit) {
    val paper = Nekko.palette.paper
    AnimatedVisibility(live.people.isNotEmpty(), enter = fadeIn(tween(160)), exit = fadeOut(tween(120))) {
        Row(Modifier.fillMaxWidth().background(paper).padding(horizontal = 12.dp).testTag("library.live.people"), verticalAlignment = Alignment.CenterVertically) {
            live.people.take(MAX_FACES).forEach { who ->
                val name = liveName(who.name)
                val followed = live.following == who.person
                val label = stringResource(if (!who.editor) R.string.library_live_viewing else if (followed) R.string.library_live_following else R.string.library_live_follow, name)
                Box(
                    Modifier.size(48.dp).clip(CircleShape)
                        .then(if (who.editor) Modifier.clickable { onFollow(if (followed) null else who.person) } else Modifier)
                        .clearAndSetSemantics {
                            contentDescription = label
                            testTag = "library.live.face"
                            if (who.editor) { role = Role.Button; selected = followed }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.then(if (followed) Modifier.border(2.dp, onPaper(who.color), CircleShape) else Modifier).padding(4.dp)) {
                        LiveFace(name, who.color, Modifier.alpha(if (who.editor) 1f else 0.6f))
                    }
                }
            }
            if (live.people.size > MAX_FACES) Text("+${live.people.size - MAX_FACES}", style = MaterialTheme.typography.bodyMedium, color = Nekko.palette.inkSoft, modifier = Modifier.padding(start = 4.dp))
        }
    }
}

/** Everyone else's selections, under the letters. */
internal fun Modifier.liveSelections(live: LiveEditing?, layout: () -> TextLayoutResult?): Modifier = if (live == null) this else drawBehind {
    val text = layout() ?: return@drawBehind
    val end = text.layoutInput.text.length
    live.carets.forEach { c ->
        val from = minOf(c.anchor, c.head).coerceIn(0, end)
        val to = maxOf(c.anchor, c.head).coerceIn(0, end)
        if (to > from) drawPath(text.getPathForRange(from, to), c.color, alpha = 0.32f)
    }
}

/** Everyone else's carets over the text: a line where they are, and their name while they move. */
@Composable
internal fun LiveCarets(live: LiveEditing, layout: TextLayoutResult?, still: Boolean) {
    val text = layout ?: return
    val end = text.layoutInput.text.length
    live.carets.forEach { c ->
        key(c.id) {
            val at = text.getCursorRect(c.head.coerceIn(0, end))
            val first = text.getLineForOffset(c.head.coerceIn(0, end)) == 0
            LiveCaretMark(liveName(c.name), c.color, c.at, still, at.left, at.top, at.bottom, text.size.width, below = first)
        }
    }
}

/** One caret, its line at [x] from [top] to [bottom] in the parent. */
@Composable
internal fun LiveCaretMark(name: String, color: Color, moved: Any, still: Boolean, x: Float, top: Float, bottom: Float, width: Int, below: Boolean, stays: Boolean = false) {
    // The name shows while they move, then leaves the caret alone.
    val shown = remember { Animatable(1f) }
    LaunchedEffect(moved, stays) {
        shown.snapTo(1f)
        if (stays) return@LaunchedEffect
        delay(NAME_MS)
        shown.animateTo(0f, if (still) snap() else tween(300))
    }
    val line = onPaper(color)
    Box(
        Modifier.place { _, _ -> (x - 1.dp.toPx()).toInt() to top.toInt() }
            .size(2.dp, with(LocalDensity.current) { (bottom - top).toDp() }).background(line, CircleShape)
            .clearAndSetSemantics { testTag = "library.live.caret.$name" },
    )
    Text(
        name, color = ON_FACE, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium,
        modifier = Modifier
            // Above its line, or under it on the first one, and never past the page's edge.
            .place { w, h -> (x - 1.dp.toPx()).toInt().coerceIn(0, maxOf(0, width - w)) to if (below) bottom.toInt() else top.toInt() - h }
            .alpha(shown.value).widthIn(max = 160.dp).background(color, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp).clearAndSetSemantics {},
    )
}

/** Places a child freely over its parent, taking no room there. */
private fun Modifier.place(at: androidx.compose.ui.unit.Density.(width: Int, height: Int) -> Pair<Int, Int>) = layout { measurable, _ ->
    val it = measurable.measure(androidx.compose.ui.unit.Constraints())
    layout(0, 0) { val (x, y) = at(it.width, it.height); it.place(x, y) }
}

/** While following, the page goes where they are. Scrolling it by hand stops that. */
@Composable
internal fun LiveFollowing(live: LiveEditing, layout: TextLayoutResult?, scroll: ScrollState, inset: Float, still: Boolean) {
    LaunchedEffect(live, scroll) { scroll.interactionSource.interactions.collect { if (it is DragInteraction.Start) live.follow(null) } }
    val caret = live.carets.filter { it.person == live.following }.maxByOrNull { it.at }
    val y = if (caret == null || layout == null) null else layout.getCursorRect(caret.head.coerceIn(0, layout.layoutInput.text.length)).center.y + inset
    LaunchedEffect(live.following, y, scroll.viewportSize) {
        if (y == null || scroll.viewportSize == 0) return@LaunchedEffect
        val seen = y - scroll.value
        // They are in the middle of the page already: it stays put.
        if (seen > scroll.viewportSize * 0.15f && seen < scroll.viewportSize * 0.7f) return@LaunchedEffect
        val to = (y - scroll.viewportSize * 0.35f).toInt().coerceIn(0, scroll.maxValue)
        if (still) scroll.scrollTo(to) else scroll.animateScrollTo(to, tween(350))
    }
}

/** The followed person's colour around the page, and the way out of it. */
@Composable
internal fun BoxScope.LiveFollowBar(live: LiveEditing, still: Boolean) {
    val who = live.people.firstOrNull { it.person == live.following }
    // It fades out still saying who it was.
    var last by remember { mutableStateOf(who) }
    if (who != null && who != last) last = who
    AnimatedVisibility(who != null, Modifier.matchParentSize(), enter = fadeIn(tween(200)), exit = fadeOut(tween(200))) {
        Box(Modifier.border(4.dp, last?.color ?: Color.Transparent))
    }
    AnimatedVisibility(
        who != null, Modifier.align(Alignment.BottomCenter).padding(24.dp),
        enter = fadeIn(tween(200)) + slideInVertically(if (still) snap() else tween(200)) { it / 4 }, exit = fadeOut(tween(200)),
    ) { last?.let { FollowPill(stringResource(R.string.library_live_following, liveName(it.name)), it.color, Modifier.testTag("library.live.following")) { live.follow(null) } } }
}

@Composable
internal fun FollowPill(text: String, color: Color, modifier: Modifier = Modifier, stop: Modifier = Modifier, onStop: () -> Unit) = Row(
    modifier.shadow(6.dp, CircleShape).background(color, CircleShape).padding(start = 20.dp, end = 4.dp).heightIn(min = 48.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
) {
    Text(text, color = ON_FACE, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite })
    Box(
        stop.heightIn(min = 48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onStop).padding(vertical = 4.dp).testTag("library.live.stop"),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.heightIn(min = 40.dp).background(ON_FACE, CircleShape).padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.library_live_stop), color = Color.White, style = MaterialTheme.typography.titleSmall)
        }
    }
}

/** The room's text for a page that draws it, a few times a second at most: a long file is slow to draw for every letter. */
@Composable
internal fun liveText(live: LiveEditing?): String? {
    if (live?.on != true) return null
    val text by produceState(live.value.text, live) { snapshotFlow { live.value.text }.conflate().collect { value = it; delay(250) } }
    return text
}

/** A face's colour dark enough to read as a line on a light page. */
@Composable
private fun onPaper(color: Color) = if (Nekko.palette.paper.luminance() > 0.5f) lerp(color, Color.Black, 0.35f) else color

private const val MAX_FACES = 5
private const val NAME_MS = 2_600L
private val ON_FACE = Color(0xFF17171D)
