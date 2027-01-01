package com.nekko.protocol

import java.time.Instant
import java.time.ZoneId
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

// Library v2 on the phone (nekko-designs/phone-library-tour-and-cards-design-v2.html), the pure parts, in step with the
// iPhone's LibraryShelf.swift: the groups and how many of each are built, the tour's steps, the size a card's picture is
// decoded at, and the capped cache the decoded pictures live in.

object LibraryShelf {
    /** A group starts with this many cards built. */
    const val FIRST_BATCH = 12
    /** Each Show more builds this many more. */
    const val BATCH = 100
    /** The id of the Shared with you group, which comes first when there is one. */
    const val SHARED_GROUP = "shared"
    /** The tour's example file. It joins Designs for the tour and leaves with it; it is never a real file. */
    const val EXAMPLE_KEY = "library.example"
    /** The order groups come in, as on the desktop: Designs first. */
    val ORDER = listOf("design", "doc", "web", "diagram", "data", "office", "image")

    data class Group(
        /** A kind, or [SHARED_GROUP]. */
        val id: String,
        /** Every file in the group that matches the search, newest first. */
        val entries: List<LibraryEntry>,
        /** How many cards are built: the rest wait behind Show more. */
        val built: Int,
    ) {
        val total get() = entries.size
        val shown get() = entries.take(built)
        /** How many the next Show more adds, or null when every card is built. */
        val more: Int? get() = if (built < total) min(BATCH, total - built) else null
    }

    /** The example file the tour opens: a design, "Kyoto weekend". */
    fun example(title: String) = LibraryEntry(
        key = EXAMPLE_KEY, deviceId = "", device = "", path = "/example/kyoto-weekend.html", title = title, kind = "design",
        chat = "", modifiedAt = 0.0, size = 0, thumbOnly = true, hasThumb = false,
    )

    /** Every word of [query] is in the title, the chat, the computer or [extra] (Shared with you, for a copy). */
    fun matches(e: LibraryEntry, query: String, extra: String = ""): Boolean {
        val words = query.lowercase().split(' ').filter { it.isNotBlank() }
        if (words.isEmpty()) return true
        val hay = "${e.name} ${e.chat} ${e.device} $extra".lowercase()
        return words.all { it in hay }
    }

    /**
     * The groups the page shows: Shared with you first (copies kept from a share link), then one per kind in [ORDER], each
     * newest first, only files matching [query], and none that is empty. A design's versions are one card, the newest.
     * [built] says how many cards a group has built so far (one not in it has [FIRST_BATCH]). [example], during the tour,
     * goes first in Designs, which it makes when there is none.
     */
    fun groups(
        entries: List<LibraryEntry>, query: String = "", sharedWords: String = "", built: Map<String, Int> = emptyMap(),
        example: LibraryEntry? = null,
    ): List<Group> {
        val newest = compareByDescending<LibraryEntry> { it.modifiedAt }.thenByDescending { it.key }
        val (shared, own) = entries.filter { it.key != EXAMPLE_KEY }.partition(SharedLinks::isShared)
        val out = mutableListOf<Group>()
        fun add(id: String, files: List<LibraryEntry>) {
            if (files.isNotEmpty()) out += Group(id, files, min(files.size, max(FIRST_BATCH, built[id] ?: FIRST_BATCH)))
        }
        add(SHARED_GROUP, shared.filter { matches(it, query, sharedWords) }.sortedWith(newest))
        val byKind = LibraryGate.groupDesigns(own).filter { matches(it, query) }.groupBy { it.kind }
        for (kind in ORDER) {
            val files = byKind[kind].orEmpty().sortedWith(newest)
            add(kind, if (kind == "design" && example != null) listOf(example) + files else files)
        }
        return out
    }

    /** How many cards a group has built after one more Show more. */
    fun showMore(group: Group) = min(group.total, group.built + BATCH)

    /** How a card says when its file changed: the time today, Yesterday, the weekday within the week, else the date. */
    enum class When { TIME, YESTERDAY, WEEKDAY, DATE }

    fun whenChanged(at: Double, now: Long, zone: ZoneId = ZoneId.systemDefault()): When {
        val day = Instant.ofEpochMilli(at.toLong()).atZone(zone).toLocalDate()
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        return when {
            day == today -> When.TIME
            day == today.minusDays(1) -> When.YESTERDAY
            day < today && day >= today.minusDays(6) -> When.WEEKDAY
            else -> When.DATE
        }
    }
}

/**
 * The first-visit tour. Nekko does each thing, then waits: a tap anywhere or Next goes on, Back goes back, Skip leaves.
 * The example is the only file it opens, and nothing is shared or sent.
 */
object LibraryTour {
    enum class Step(val needsWritingTogether: Boolean = false) {
        /** "Your files, grouped by kind." */
        LOOK,
        /** "Each kind starts with twelve." */
        MORE,
        /** "Tap a card to open it." */
        OPEN,
        /** "Share it from the top corner." */
        SHARE,
        /** "Add someone, and choose what they can do." */
        ADD,
        /** "Send it." */
        SEND,
        /** "When they open it, you see them here." */
        HERE(true),
        /** "You can both write at once." */
        WRITE(true),
        /** "Tap someone to follow along." */
        FOLLOW(true),
        /** "That's your Library." */
        AGAIN,
    }

    /** Steps 7 to 9 need writing together, cursors and following, which are switched off in Nekko Cloud: until then, steps 1 to 6 and 10. */
    fun steps(writingTogether: Boolean) = Step.entries.filter { writingTogether || !it.needsWritingTogether }

    /** Whether Library greets this visit: once, the first time it lists files, and never while a shared link is opening over it. */
    fun welcomes(seen: Boolean, listing: Boolean, files: Int, openingLink: Boolean) = !seen && listing && files > 0 && !openingLink

    /** Where the tour is: which step, and what Back and Next do there. */
    class Position(val steps: List<Step>, index: Int = 0) {
        val index = index.coerceIn(0, max(steps.size - 1, 0))
        val step get() = steps[index]
        val canGoBack get() = index > 0
        val isLast get() = index == steps.size - 1
        /** The next step, or null when Next on the last one finishes the tour. */
        fun next() = if (isLast) null else Position(steps, index + 1)
        fun back() = Position(steps, index - 1)
    }
}

/** The size a card's picture is decoded at: just enough pixels for it to fill its box, never the full image. */
object LibraryThumbSize {
    /** The scale, at most 1, at which an [imageWidth] x [imageHeight] picture still covers a [boxWidth] x [boxHeight] pixel box; 0 when either is empty. */
    fun fillScale(imageWidth: Int, imageHeight: Int, boxWidth: Int, boxHeight: Int): Double =
        if (imageWidth <= 0 || imageHeight <= 0 || boxWidth <= 0 || boxHeight <= 0) 0.0
        else min(1.0, max(boxWidth.toDouble() / imageWidth, boxHeight.toDouble() / imageHeight))

    /** The width and height to decode at, or null when either size is empty. */
    fun fill(imageWidth: Int, imageHeight: Int, boxWidth: Int, boxHeight: Int): Pair<Int, Int>? {
        val k = fillScale(imageWidth, imageHeight, boxWidth, boxHeight)
        if (k <= 0) return null
        // A hair under, so 300 * (1/3) does not round up to 101.
        fun side(n: Int) = max(1, ceil(n * k - 1e-6).toInt())
        return side(imageWidth) to side(imageHeight)
    }

    /** The largest power of two to skip pixels by (BitmapFactory's inSampleSize) that still leaves at least [fill]. */
    fun sample(imageWidth: Int, imageHeight: Int, boxWidth: Int, boxHeight: Int): Int {
        val k = fillScale(imageWidth, imageHeight, boxWidth, boxHeight)
        if (k <= 0) return 1
        var n = 1
        while (1.0 / (n * 2) >= k) n *= 2
        return n
    }
}

/**
 * A cache with a cap on the total cost of what it holds (bytes, for decoded pictures). Past the cap the least recently used
 * go first; something larger than the cap is not kept at all.
 */
class BoundedCache<K : Any, V : Any>(val costLimit: Long) {
    private class Item<V>(val value: V, val cost: Long)
    private val items = LinkedHashMap<K, Item<V>>(16, 0.75f, true)
    var totalCost = 0L
        private set

    val size @Synchronized get() = items.size

    /** The value, which counts as a use. */
    @Synchronized operator fun get(key: K): V? = items[key]?.value

    @Synchronized fun put(key: K, value: V, cost: Long) {
        remove(key)
        if (cost > costLimit) return
        items[key] = Item(value, cost)
        totalCost += cost
        val oldest = items.entries.iterator()
        while (totalCost > costLimit && oldest.hasNext()) {
            totalCost -= oldest.next().value.cost
            oldest.remove()
        }
    }

    @Synchronized fun removeWhere(matches: (K) -> Boolean) {
        items.keys.filter(matches).forEach(::remove)
    }

    @Synchronized fun remove(key: K) {
        items.remove(key)?.let { totalCost -= it.cost }
    }

    @Synchronized fun clear() {
        items.clear()
        totalCost = 0
    }
}
