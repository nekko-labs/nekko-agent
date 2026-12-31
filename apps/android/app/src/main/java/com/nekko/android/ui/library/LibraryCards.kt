package com.nekko.android.ui.library

import android.content.Context
import android.text.format.DateFormat
import android.text.format.DateUtils
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.layout.LazyLayoutCacheWindow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Palette
import androidx.compose.material.icons.outlined.Schema
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.components.NEKKO_FACE
import com.nekko.android.ui.components.NEKKO_LINE
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.LibraryEntry
import com.nekko.protocol.LibraryShelf
import com.nekko.protocol.SharePerson
import com.nekko.protocol.SharedLinks
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

// Library v2 (nekko-designs/phone-library-tour-and-cards-design-v2.html): files sit as cards in groups, one group per
// kind. Each group builds its first twelve cards, and Show more builds a hundred more. A card is only text until it is
// nearly on screen: the lazy list builds the next half screen, and each picture is decoded off the main thread at the
// size the card shows it, into a capped cache (LibraryThumbnails).

/** One line of the shelf's list. A group is its heading, its rows of cards, and Show more. */
private sealed interface Line {
    val group: LibraryShelf.Group
    val key: String
    class Head(override val group: LibraryShelf.Group) : Line { override val key get() = "head.${group.id}" }
    class Cards(override val group: LibraryShelf.Group, val entries: List<LibraryEntry>, val first: Boolean) : Line { override val key get() = "row.${group.id}.${entries[0].key}" }
    class More(override val group: LibraryShelf.Group, val count: Int) : Line { override val key get() = "more.${group.id}" }
}

private fun columns(group: LibraryShelf.Group) = if (group.id == "image") 3 else 2

private fun lines(groups: List<LibraryShelf.Group>, shut: Set<String>): List<Line> = buildList {
    for (g in groups) {
        add(Line.Head(g))
        if (g.id in shut) continue
        g.shown.chunked(columns(g)).forEachIndexed { i, row -> add(Line.Cards(g, row, i == 0)) }
        g.more?.let { add(Line.More(g, it)) }
    }
}

/** Where a group's heading and its Show more are in the shelf's list, for the tour to scroll to. */
internal fun shelfIndex(groups: List<LibraryShelf.Group>, key: String) = lines(groups, emptySet()).indexOfFirst { it.key == key }

/** Groups the page has folded away and how many cards each has built, kept while Library is open. */
class ShelfState {
    var built by mutableStateOf(emptyMap<String, Int>())
    var shut by mutableStateOf(emptySet<String>())
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun rememberShelfListState(): LazyListState =
    rememberLazyListState(cacheWindow = remember { LazyLayoutCacheWindow(aheadFraction = 0.5f, behindFraction = 0f) })

/** The chips, one per group: the one whose group is at the top is lit, and a tap brings its group there. */
@Composable
internal fun ShelfChips(groups: List<LibraryShelf.Group>, shelf: ShelfState, list: LazyListState, still: Boolean, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val shown by rememberUpdatedState(lines(groups, shelf.shut))
    var lit by remember { mutableStateOf<String?>(null) }
    // The group a chip jumped to stays lit until the page moves on from it, even one too near the end to reach the top.
    var jumped by remember { mutableStateOf<String?>(null) }
    var settled by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    val near = with(LocalDensity.current) { 48.dp.roundToPx() }
    LaunchedEffect(list) {
        snapshotFlow {
            // The last group whose heading has come within a heading's height of the top.
            val i = list.layoutInfo.visibleItemsInfo.lastOrNull { it.index == list.firstVisibleItemIndex || (it.offset < near && shown.getOrNull(it.index) is Line.Head) }?.index
            Triple(shown.getOrNull(i ?: 0)?.group?.id, list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset, settled)
        }.distinctUntilChanged().collect { (top, at, rest) ->
            if (jumped != null) {
                if (rest == null || at == rest) return@collect
                jumped = null
                settled = null
            }
            lit = top
        }
    }
    val current = jumped ?: lit?.takeIf { id -> groups.any { it.id == id } } ?: groups.firstOrNull()?.id
    val bar = rememberScrollState()
    val places = remember { mutableMapOf<String, IntRange>() }
    LaunchedEffect(current) {
        val at = places[current] ?: return@LaunchedEffect
        val middle = (at.first + at.last - bar.viewportSize) / 2
        if (still) bar.scrollTo(middle) else bar.animateScrollTo(middle, tween(200))
    }
    Row(modifier.fillMaxWidth().horizontalScroll(bar).padding(horizontal = 20.dp).testTag("library.chips"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        groups.forEach { g ->
            val on = g.id == current
            val fill by animateColorAsState(if (on) p.accent.copy(alpha = 0.22f) else p.surface2, if (still) snap() else tween(200), label = "chip")
            Box(
                Modifier
                    .onGloballyPositioned { val x = it.positionInParent().x.toInt(); places[g.id] = x..x + it.size.width }
                    .heightIn(min = 48.dp)
                    .clickable(role = Role.Tab, interactionSource = null, indication = null) {
                        val index = shown.indexOfFirst { it is Line.Head && it.group.id == g.id }
                        if (index < 0) return@clickable
                        jumped = g.id
                        settled = null
                        scope.launch {
                            if (still) list.scrollToItem(index) else list.glideTo(index, 360)
                            if (jumped == g.id) settled = list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset
                        }
                    }
                    .semantics { selected = on }
                    .testTag("library.chip.${g.id}"),
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.heightIn(min = 32.dp).clip(RoundedCornerShape(8.dp)).background(fill).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                    Text(groupName(g.id), style = MaterialTheme.typography.labelLarge, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium, color = if (on) p.ink else p.inkSoft)
                }
            }
        }
    }
}

/** The groups of cards. Library draws it under the search; the tour draws the same list on its stage. */
@Composable
internal fun ShelfList(
    groups: List<LibraryShelf.Group>, shelf: ShelfState, list: LazyListState, still: Boolean,
    picture: suspend (LibraryEntry) -> ByteArray?, onOpen: (LibraryEntry) -> Unit, modifier: Modifier = Modifier,
    /** Who a file is shared with, from here. */
    people: (LibraryEntry) -> List<SharePerson> = { emptyList() },
) {
    val lines = remember(groups, shelf.shut) { lines(groups, shelf.shut) }
    LazyColumn(modifier.fillMaxSize().testTag("library.list"), list, contentPadding = PaddingValues(top = 4.dp, bottom = 20.dp)) {
        items(lines.size, key = { lines[it].key }, contentType = { lines[it]::class }) { i ->
            val arrive = if (still) Modifier else Modifier.animateItem(tween(200), tween(200), tween(200))
            when (val line = lines[i]) {
                is Line.Head -> GroupHead(line.group, line.group.id in shelf.shut, still, arrive.padding(top = if (i == 0) 0.dp else 20.dp)) {
                    shelf.shut = if (line.group.id in shelf.shut) shelf.shut - line.group.id else shelf.shut + line.group.id
                }
                is Line.Cards -> CardRow(line, picture, people, onOpen, arrive)
                is Line.More -> MoreButton(line, arrive) { shelf.built += line.group.id to LibraryShelf.showMore(line.group) }
            }
        }
    }
}

@Composable
private fun GroupHead(g: LibraryShelf.Group, shut: Boolean, still: Boolean, modifier: Modifier, onToggle: () -> Unit) {
    val p = Nekko.palette
    val state = stringResource(if (shut) R.string.library_group_shut else R.string.library_group_open)
    val turn by animateFloatAsState(if (shut) -90f else 0f, if (still) snap() else tween(200), label = "fold")
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onToggle).padding(horizontal = 20.dp)
            .semantics(mergeDescendants = true) { heading(); stateDescription = state }.testTag("library.group.${g.id}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(groupName(g.id), style = MaterialTheme.typography.titleLarge, color = p.ink)
        Text("%,d".format(g.total), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint)
        Spacer(Modifier.weight(1f))
        Icon(Icons.Outlined.KeyboardArrowDown, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(20.dp).rotate(turn))
    }
}

@Composable
private fun CardRow(line: Line.Cards, picture: suspend (LibraryEntry) -> ByteArray?, people: (LibraryEntry) -> List<SharePerson>, onOpen: (LibraryEntry) -> Unit, modifier: Modifier) {
    val columns = columns(line.group)
    val gap = if (columns == 3) 8.dp else 12.dp
    Row(modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = if (line.first) 4.dp else gap), horizontalArrangement = Arrangement.spacedBy(gap)) {
        line.entries.forEach { e -> LibraryCard(e, picture, people(e), columns == 3, Modifier.weight(1f)) { onOpen(e) } }
        repeat(columns - line.entries.size) { Spacer(Modifier.weight(1f)) }
    }
}

/** Says how many are coming, and how many of the group are built. */
@Composable
private fun MoreButton(line: Line.More, modifier: Modifier, onMore: () -> Unit) {
    val p = Nekko.palette
    Row(
        modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp).fillMaxWidth().tourTarget("more.${line.group.id}").heightIn(min = 48.dp)
            .clip(RoundedCornerShape(24.dp)).background(p.surface2).clickable(role = Role.Button, onClick = onMore).testTag("library.more.${line.group.id}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    ) {
        Text(stringResource(R.string.library_show_more, line.count), style = MaterialTheme.typography.labelLarge, color = p.accent)
        Text(stringResource(R.string.library_built_of, line.group.built, line.group.total), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

/**
 * One file: its picture, its title, and one quiet line (when it changed, and the computer it came from). Images sit three to
 * a row with their title only.
 */
@Composable
private fun LibraryCard(e: LibraryEntry, picture: suspend (LibraryEntry) -> ByteArray?, people: List<SharePerson>, compact: Boolean, modifier: Modifier, onOpen: () -> Unit) {
    val p = Nekko.palette
    val context = LocalContext.current
    val example = e.key == LibraryShelf.EXAMPLE_KEY
    val exampleWord = stringResource(R.string.library_example)
    val sharedWords = stringResource(R.string.library_shared_with_you)
    val date = remember(e.modifiedAt) { if (example) "" else changed(context, e.modifiedAt) }
    val shared = SharedLinks.isShared(e)
    val description = when {
        example -> "${e.name}, $exampleWord"
        shared -> stringResource(R.string.library_shared_row_description, e.name, stringResource(kindLabel(e.kind)), date)
        else -> stringResource(R.string.library_row_description, e.name, stringResource(kindLabel(e.kind)), e.device.ifBlank { "?" }, date)
    } + if (people.isEmpty()) "" else ". " + stringResource(R.string.library_share_with, people.joinToString { it.displayName })
    Column(
        modifier.tourTarget(if (example) "example" else null).clip(RoundedCornerShape(12.dp)).background(p.surface).clickable(role = Role.Button, onClick = onOpen)
            // Before clearAndSetSemantics, which would clear a tag that came after it.
            .testTag("library.row").clearAndSetSemantics { contentDescription = description },
    ) {
        val height = if (compact) 112.dp else 122.dp
        if (example) Box(Modifier.fillMaxWidth().height(height)) {
            KyotoPicture(Modifier.fillMaxSize())
            // Fixed ink on a fixed dark plate, over a picture whose colours do not follow the theme.
            Text(
                exampleWord, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = NEKKO_LINE,
                modifier = Modifier.padding(8.dp).clip(RoundedCornerShape(8.dp)).background(NEKKO_FACE.copy(alpha = 0.85f)).padding(horizontal = 8.dp, vertical = 2.dp),
            )
        } else Box {
            LibraryPicture(e, picture, Modifier.fillMaxWidth().height(height))
            ShareFaces(people, p.surface, Modifier.align(Alignment.TopEnd).padding(8.dp))
        }
        Text(
            e.name, style = if (compact) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = p.ink,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = if (compact) Modifier.padding(8.dp) else Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp),
        )
        if (!compact) Text(
            if (example) exampleWord else listOf(date, if (shared) sharedWords else e.device).filter { it.isNotBlank() }.joinToString(" \u00b7 "),
            style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 2.dp, bottom = 12.dp),
        )
    }
}

/** The time today, Yesterday, the weekday within the week, else the date (with its year once that is not this one). */
private fun changed(context: Context, at: Double): String {
    val ms = at.toLong()
    return when (LibraryShelf.whenChanged(at, System.currentTimeMillis())) {
        LibraryShelf.When.TIME -> DateFormat.getTimeFormat(context).format(ms)
        LibraryShelf.When.YESTERDAY -> context.getString(R.string.library_when_yesterday)
        LibraryShelf.When.WEEKDAY -> DateUtils.formatDateTime(context, ms, DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY)
        LibraryShelf.When.DATE -> DateUtils.formatDateTime(context, ms, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH)
    }
}

/** A file's picture: a plain tile and its kind's glyph until the decoded picture is ready, which then fades in. One already cached shows at once. */
@Composable
internal fun LibraryPicture(e: LibraryEntry, picture: suspend (LibraryEntry) -> ByteArray?, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val context = LocalContext.current
    BoxWithConstraints(modifier.background(p.surface2), contentAlignment = Alignment.Center) {
        val w = constraints.maxWidth
        val h = constraints.maxHeight
        val key = "${e.key}|${e.modifiedAt}|${e.size}|${e.previewRevision}|${e.hasThumb}|$w|$h"
        val ready = remember(key) { LibraryThumbnails.cached(key) }
        var image by remember(key) { mutableStateOf<ImageBitmap?>(ready) }
        LaunchedEffect(key) { if (image == null && (e.hasThumb || !e.thumbOnly)) image = LibraryThumbnails.load(context, key, w, h) { picture(e) } }
        val shown by animateFloatAsState(if (image == null) 0f else 1f, if (ready != null) snap() else tween(160), label = "picture")
        if (shown < 1f) Icon(kindGlyph(e.kind), contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(24.dp).alpha(1 - shown))
        image?.let { Image(it, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().alpha(shown).testTag("library.picture.${e.kind}")) }
    }
}

/** The example's picture, drawn. */
@Composable
internal fun KyotoPicture(modifier: Modifier = Modifier) = Canvas(modifier) { Pen(this, null).kyoto(0f, 0f, size.width, size.height) }

/** A group's name, on its chip and over its cards. */
@Composable
private fun groupName(id: String) = stringResource(if (id == LibraryShelf.SHARED_GROUP) R.string.library_shared_with_you else kindLabel(id))

internal fun kindLabel(kind: String): Int = when (kind) {
    "doc" -> R.string.library_kind_doc
    "web" -> R.string.library_kind_web
    "design" -> R.string.library_kind_design
    "diagram" -> R.string.library_kind_diagram
    "data" -> R.string.library_kind_data
    "image" -> R.string.library_kind_image
    else -> R.string.library_kind_office
}

private fun kindGlyph(kind: String) = when (kind) {
    "doc" -> Icons.AutoMirrored.Outlined.Article
    "web" -> Icons.Outlined.Language
    "design" -> Icons.Outlined.Palette
    "diagram" -> Icons.Outlined.Schema
    "data" -> Icons.Outlined.BarChart
    "image" -> Icons.Outlined.Image
    else -> Icons.Outlined.Description
}

/**
 * Scrolls so [index] is at the top, over [ms], easing in and out. The list only knows the heights it has laid out, so each
 * frame covers its share of what is now thought to be left, and the last frame lands on it exactly.
 */
internal suspend fun LazyListState.glideTo(index: Int, ms: Int, offset: Int = 0) {
    fun left(): Float {
        val seen = layoutInfo.visibleItemsInfo
        seen.firstOrNull { it.index == index }?.let { return (it.offset + offset).toFloat() }
        val mean = if (seen.isEmpty()) 0f else seen.sumOf { it.size }.toFloat() / seen.size
        return if (index < firstVisibleItemIndex) (index - firstVisibleItemIndex) * mean - firstVisibleItemScrollOffset
        else (index - firstVisibleItemIndex) * mean - firstVisibleItemScrollOffset + offset
    }
    scroll {
        var before = 0f
        androidx.compose.animation.core.animate(0f, 1f, animationSpec = tween(ms, easing = FastOutSlowInEasing)) { now, _ ->
            if (before < 1f) scrollBy(left() * ((now - before) / (1 - before)).coerceIn(0f, 1f))
            before = now
        }
    }
    scrollToItem(index, offset)
}

// ---- What the tour's paw taps ----

/** Where each of the tour's targets is. Outside the tour there is none, and [tourTarget] does nothing. */
internal class TourTargets { val places = mutableMapOf<String, LayoutCoordinates>() }

internal val LocalTourTargets = staticCompositionLocalOf<TourTargets?> { null }

/** Tells the tour where this is, under [id]. */
@Composable
internal fun Modifier.tourTarget(id: String?): Modifier {
    val targets = LocalTourTargets.current
    return if (id == null || targets == null) this else onGloballyPositioned { targets.places[id] = it }
}
