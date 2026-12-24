package com.nekko.protocol

import java.io.ByteArrayOutputStream
import java.security.SecureRandom

/**
 * One text that several people type in at once (#5722, docs/library-live-protocol.md): the part of Yjs that a room
 * uses, in Kotlin. A document holds one `Y.Text` named `text` with plain strings, and reads and writes Yjs's own v1
 * updates and relative positions, so it converges with the desktop's document. Anything else in an update (formatting,
 * embeds, other types) is refused whole. Ported from Yjs 13 (MIT, © Kevin Jahns): the integration order, splitting and
 * update layout have to be the same to the letter; `LiveTextTest` holds them to updates that Yjs itself made.
 *
 * Positions count UTF-16 units, as Kotlin strings do. Not safe to use from two threads at once.
 */
class LiveText(val client: Long = SecureRandom().nextInt().toLong() and 0xffffffffL) {
    /** A character's name: who typed it, and their how-manieth it was. */
    data class Id(val client: Long, val clock: Int)

    /** A stretch of characters typed together. [text] is null once they are deleted; [listed] is false for a stretch whose place is gone. */
    private class Item(val client: Long, var clock: Int, var origin: Id?, var rightOrigin: Id?, var text: String?, var length: Int, val listed: Boolean = true) {
        var left: Item? = null
        var right: Item? = null
        val deleted get() = text == null
        val end get() = clock + length
        val lastId get() = Id(client, end - 1)
        val id get() = Id(client, clock)
    }

    /** Something read from an update that waits for what it builds on. */
    private class Waiting(val item: Item, val skip: Boolean = false)

    /** Ranges of characters, by who typed them. */
    class Ranges {
        internal val by = sortedMapOf<Long, MutableList<IntArray>>(reverseOrder())
        val isEmpty get() = by.isEmpty()
        internal fun add(client: Long, clock: Int, length: Int) {
            val list = by.getOrPut(client) { mutableListOf() }
            val last = list.lastOrNull()
            if (last != null && last[0] + last[1] == clock) last[1] += length else list += intArrayOf(clock, length)
        }
        internal fun addAll(o: Ranges) = o.by.forEach { (c, l) -> l.forEach { add(c, it[0], it[1]) } }
        internal inline fun each(use: (Long, Int, Int) -> Unit) = by.forEach { (c, l) -> l.forEach { use(c, it[0], it[1]) } }
        internal fun tidy(): Ranges = Ranges().also { out ->
            by.forEach { (c, l) ->
                val merged = mutableListOf<IntArray>()
                l.sortedBy { it[0] }.forEach { r ->
                    val last = merged.lastOrNull()
                    if (last != null && last[0] + last[1] >= r[0]) last[1] = maxOf(last[1], r[0] + r[1] - last[0]) else merged += r.copyOf()
                }
                out.by[c] = merged
            }
        }
    }

    private val items = HashMap<Long, ArrayList<Item>>()
    private var start: Item? = null
    private val waiting = HashMap<Long, ArrayList<Waiting>>()
    private var waitingDeletes = Ranges()

    /** Characters shown now. */
    var length = 0
        private set

    override fun toString(): String = buildString(length) {
        var i = start
        while (i != null) { i.text?.let(::append); i = i.right }
    }

    private fun state(client: Long) = items[client]?.lastOrNull()?.end ?: 0
    /** How much of each person's typing is here. */
    fun state(): Map<Long, Int> = items.mapValues { it.value.last().end }

    // ---- Finding and splitting ----

    private fun indexOf(list: List<Item>, clock: Int): Int {
        var lo = 0
        var hi = list.size - 1
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val i = list[mid]
            if (clock < i.clock) hi = mid - 1 else if (clock >= i.end) lo = mid + 1 else return mid
        }
        error("not here: $clock")
    }

    private fun find(id: Id): Item = items.getValue(id.client).let { it[indexOf(it, id.clock)] }

    private fun split(i: Item, at: Int): Item {
        val text = i.text
        var head = text?.substring(0, at)
        var tail = text?.substring(at)
        // Half a character on each side would not survive being sent: both sides become the replacement character, as in Yjs.
        if (head != null && tail != null && head.last().isHighSurrogate()) {
            head = head.dropLast(1) + '\uFFFD'
            tail = "\uFFFD" + tail.drop(1)
        }
        val r = Item(i.client, i.clock + at, Id(i.client, i.clock + at - 1), i.rightOrigin, tail, i.length - at, i.listed)
        i.text = head
        i.length = at
        if (i.listed) {
            r.left = i
            r.right = i.right
            i.right?.left = r
            i.right = r
        }
        val list = items.getValue(i.client)
        list.add(indexOf(list, i.clock) + 1, r)
        return r
    }

    private fun cleanStart(id: Id): Item = find(id).let { if (it.clock < id.clock) split(it, id.clock - it.clock) else it }
    private fun cleanEnd(id: Id): Item = find(id).also { if (it.end > id.clock + 1) split(it, id.clock + 1 - it.clock) }

    // ---- Putting a stretch in its place ----

    /** Yjs's `Item.integrate`: where two people typed in the same place, everyone comes to the same order. */
    private fun integrate(i: Item, skip: Int) {
        if (skip > 0) {
            i.clock += skip
            i.origin = Id(i.client, i.clock - 1)
            // Half a character here would have been split here already.
            i.text = i.text?.substring(skip)?.let { if (it.first().isLowSurrogate()) "\uFFFD" + it.drop(1) else it }
            i.length -= skip
        }
        var listed = i.listed
        if (listed) {
            i.left = i.origin?.let(::cleanEnd)
            i.right = i.rightOrigin?.let(::cleanStart)
            // What it was typed beside is gone altogether, and so is it.
            if (i.left?.listed == false || i.right?.listed == false) listed = false
        }
        if (!listed) {
            add(Item(i.client, i.clock, null, null, null, i.length, listed = false))
            return
        }
        var left = i.left
        val right = i.right
        if ((left == null && (right == null || right.left != null)) || (left != null && left.right !== right)) {
            var o = if (left != null) left.right else start
            val conflicting = HashSet<Item>()
            val before = HashSet<Item>()
            while (o != null && o !== right) {
                before += o
                conflicting += o
                val from = o.origin
                if (i.origin == from) {
                    if (o.client < i.client) {
                        left = o
                        conflicting.clear()
                    } else if (i.rightOrigin == o.rightOrigin) break
                } else if (from != null && find(from) in before) {
                    if (find(from) !in conflicting) {
                        left = o
                        conflicting.clear()
                    }
                } else break
                o = o.right
            }
            i.left = left
        }
        if (left != null) {
            i.right = left.right
            left.right = i
        } else {
            i.right = start
            start = i
        }
        i.right?.left = i
        if (!i.deleted) length += i.length
        add(i)
    }

    private fun add(i: Item) { items.getOrPut(i.client) { ArrayList() }.add(i) }

    /** Joins stretches that belong together, so a page typed a letter at a time stays a few stretches long. */
    private fun tidy(touched: Ranges) = touched.each { c, clock, len ->
        val list = items[c] ?: return@each
        var at = minOf(indexOf(list, minOf(clock + len, list.last().end) - 1) + 1, list.size - 1)
        while (at > 0) {
            val r = list[at]
            val l = list[at - 1]
            val joins = l.listed == r.listed && l.deleted == r.deleted && (!l.listed || (l.right === r && r.origin == l.lastId && l.rightOrigin == r.rightOrigin))
            if (joins) {
                l.text = l.text?.plus(r.text)
                l.length += r.length
                if (l.listed) {
                    l.right = r.right
                    r.right?.left = l
                }
                list.removeAt(at)
            }
            if (l.clock < clock) break
            at--
        }
    }

    // ---- Typing ----

    /** What was typed here in one go: the first character it added, and what it deleted. */
    class Change internal constructor(internal val from: Int, internal val to: Int, internal val deleted: Ranges, internal val gone: List<Gone>) {
        val isEmpty get() = from == to && deleted.isEmpty
    }

    /** Text deleted here, kept so that undo can put it back. */
    internal class Gone(val client: Long, val clock: Int, val text: String)

    private fun erase(i: Item, deleted: Ranges, gone: MutableList<Gone>?) {
        val text = i.text ?: return
        gone?.add(Gone(i.client, i.clock, text))
        deleted.add(i.client, i.clock, i.length)
        i.text = null
        length -= i.length
    }

    /** Replaces [remove] characters at [at] with [insert]. */
    fun edit(at: Int, remove: Int, insert: String): Change {
        require(at >= 0 && remove >= 0 && at + remove <= length) { "outside the text" }
        val from = state(client)
        val deleted = Ranges()
        val gone = mutableListOf<Gone>()
        var left: Item? = null
        var right = start
        fun pass(n: Int, use: (Item) -> Unit) {
            var count = n
            while (count > 0) {
                val i = right!!
                if (!i.deleted) {
                    if (count < i.length) split(i, count)
                    count -= i.length
                    use(i)
                }
                left = i
                right = i.right
            }
        }
        pass(at) {}
        pass(remove) { erase(it, deleted, gone) }
        while (right?.deleted == true) { left = right; right = right?.right }
        if (insert.isNotEmpty()) place(left, right, insert)
        return done(Change(from, state(client), deleted, gone))
    }

    private fun place(left: Item?, right: Item?, text: String) = Item(client, state(client), left?.lastId, right?.id, whole(text), text.length).also { integrate(it, 0) }

    private fun done(c: Change): Change {
        tidy(Ranges().apply { addAll(c.deleted); if (c.to > c.from) add(client, c.from, c.to - c.from) }.tidy())
        return c
    }

    /** Which characters undo typed again, for the steps before it that speak of the first ones. */
    private val again = ArrayList<Pair<Id, IntArray>>()
    private fun follow(id: Id): Id {
        var now = id
        while (true) now = again.lastOrNull { (was, to) -> was.client == now.client && now.clock >= was.clock && now.clock < was.clock + to[1] }
            ?.let { (was, to) -> Id(client, to[0] + now.clock - was.clock) } ?: return now
    }

    /** Takes [c] back: only what was typed or deleted here, wherever it is by now. Answers the change that made. */
    fun revert(c: Change): Change {
        val from = state(client)
        val deleted = Ranges()
        val gone = mutableListOf<Gone>()
        // First what was deleted comes back in front of where it was, unless an undo already brought it.
        for (g in c.gone) {
            var at = 0
            while (at < g.text.length) {
                val id = Id(g.client, g.clock + at)
                fun back(n: Int) = follow(Id(g.client, id.clock + n)).let { it != Id(g.client, id.clock + n) && !find(it).deleted }
                val here = back(0)
                val i = cleanStart(id)
                val n = minOf(i.length, g.text.length - at).let { most -> if (again.isEmpty()) most else (1 until most).firstOrNull { back(it) != here } ?: most }
                if (!here) {
                    if (n < i.length) split(i, n)
                    val typed = place(i.left, i, g.text.substring(at, at + n))
                    again += id to intArrayOf(typed.clock, n)
                }
                at += n
            }
        }
        var clock = c.from
        while (clock < c.to) {
            val now = follow(Id(client, clock))
            if (now.clock >= from) { clock++; continue }
            val i = cleanStart(now)
            // One character at a time only where an undo typed it again.
            val n = if (now.clock == clock) (1 until minOf(i.length, c.to - clock)).firstOrNull { follow(Id(client, clock + it)).clock != clock + it } ?: minOf(i.length, c.to - clock) else 1
            if (n < i.length) split(i, n)
            erase(i, deleted, gone)
            clock += n
        }
        return done(Change(from, state(client), deleted.tidy(), gone))
    }

    // ---- Updates ----

    /** [c] and everything typed here after it began, as an update. */
    fun update(from: Int, deleted: Ranges): ByteArray = Out().apply {
        val list = items[client]
        if (list == null || from >= state(client)) number(0) else {
            number(1)
            structs(client, list, from)
        }
        ranges(deleted.tidy())
    }.bytes()

    /** Everything here that [known] lacks (all of it by default). Every deletion is always included, as Yjs does. */
    fun update(known: Map<Long, Int> = emptyMap()): ByteArray = Out().apply {
        val lacking = items.keys.filter { state(it) > (known[it] ?: 0) }.sortedDescending()
        number(lacking.size)
        lacking.forEach { structs(it, items.getValue(it), known[it] ?: 0) }
        val deleted = Ranges()
        items.forEach { (c, list) -> list.forEach { if (it.deleted) deleted.add(c, it.clock, it.length) } }
        ranges(deleted)
    }.bytes()

    private fun Out.structs(client: Long, list: List<Item>, from: Int) {
        val first = indexOf(list, from)
        number(list.size - first)
        number(client)
        number(from)
        for (n in first until list.size) {
            val i = list[n]
            val skip = if (n == first) from - i.clock else 0
            if (!i.listed) {
                byte(0)
                number(i.length - skip)
                continue
            }
            val origin = if (skip > 0) Id(client, from - 1) else i.origin
            val right = i.rightOrigin
            byte((if (i.deleted) DELETED else STRING) or (if (origin != null) 0x80 else 0) or (if (right != null) 0x40 else 0))
            origin?.let(::id)
            right?.let(::id)
            if (origin == null && right == null) {
                number(1)
                string(NAME)
            }
            i.text?.let { string(whole(it.substring(skip))) } ?: number(i.length - skip)
        }
    }

    private fun Out.ranges(r: Ranges) {
        number(r.by.size)
        r.by.forEach { (c, l) ->
            number(c)
            number(l.size)
            l.forEach { number(it[0]); number(it[1]) }
        }
    }

    /** Takes in an update from someone else. Throws, changing nothing, for bytes that are not one. */
    fun apply(update: ByteArray) {
        val r = In(update)
        val read = ArrayList<Waiting>()
        repeat(r.count()) {
            val structs = r.count()
            val from = r.number()
            var clock = r.int()
            repeat(structs) {
                val info = r.byte()
                val kind = info and 0x1f
                val w = if (kind == GONE || kind == SKIP) r.int().let { Waiting(Item(from, clock, null, null, null, it, listed = false), skip = kind == SKIP) } else {
                    val origin = if (info and 0x80 != 0) r.id() else null
                    val right = if (info and 0x40 != 0) r.id() else null
                    // Nothing can be typed beside what comes after it.
                    for (by in listOfNotNull(origin, right)) require(by.client != from || by.clock < clock) { "out of order" }
                    if (origin == null && right == null) {
                        if (r.int() != 1 || r.string() != NAME) throw IllegalArgumentException("another part of the document")
                        if (info and 0x20 != 0) throw IllegalArgumentException("not text")
                    }
                    when (kind) {
                        STRING -> r.string().let { Waiting(Item(from, clock, origin, right, it, it.length)) }
                        DELETED -> r.int().let { Waiting(Item(from, clock, origin, right, null, it)) }
                        else -> throw IllegalArgumentException("not text")
                    }
                }
                require(w.item.length > 0 && clock.toLong() + w.item.length < Int.MAX_VALUE) { "an empty stretch" }
                clock += w.item.length
                read += w
            }
        }
        val deletes = Ranges()
        repeat(r.count()) {
            val c = r.number()
            repeat(r.count()) { deletes.add(c, r.int(), r.int()) }
        }

        val touched = Ranges()
        for (w in read) if (!w.skip) waiting.getOrPut(w.item.client) { ArrayList() } += w
        waiting.values.forEach { l -> l.sortBy { it.item.clock } }
        // Whatever can go in does, until nothing more can.
        do {
            var went = false
            for (c in waiting.keys.toList().sortedDescending()) {
                val list = waiting.getValue(c)
                while (list.isNotEmpty()) {
                    val i = list[0].item
                    val have = state(c)
                    if (i.end > have) {
                        if (i.clock > have || !here(i.origin) || !here(i.rightOrigin)) break
                        integrate(i, have - i.clock)
                        touched.add(c, have, state(c) - have)
                        went = true
                    }
                    list.removeAt(0)
                }
                if (list.isEmpty()) waiting.remove(c)
            }
        } while (went && waiting.isNotEmpty())

        val later = Ranges()
        for (all in listOf(waitingDeletes, deletes)) all.each { c, clock, len ->
            val have = state(c)
            if (clock + len > have) maxOf(clock, have).let { later.add(c, it, clock + len - it) }
            var at = clock
            while (at < minOf(clock + len, have)) {
                val i = find(Id(c, at))
                if (!i.deleted) {
                    val s = cleanStart(Id(c, at))
                    if (s.end > clock + len) split(s, clock + len - s.clock)
                    erase(s, touched, null)
                    at = s.end
                } else at = i.end
            }
        }
        waitingDeletes = later.tidy()
        tidy(touched.tidy())
    }

    private fun here(id: Id?) = id == null || state(id.client) > id.clock

    // ---- Places ----

    /** The place at [index], which stays with the character there while others type (Yjs's relative position). */
    fun place(index: Int): ByteArray = Out().apply {
        var n = index
        var i = start
        while (i != null) {
            if (!i.deleted) {
                if (i.length > n) break
                n -= i.length
            }
            i = i.right
        }
        if (i != null) {
            byte(0)
            id(Id(i.client, i.clock + n))
        } else {
            byte(1)
            string(NAME)
        }
        byte(0)
    }.bytes()

    /** Where [place] is now, or null when what it speaks of has not arrived. */
    fun index(place: ByteArray): Int? {
        val r = In(place)
        val at = when (r.byte()) {
            0 -> r.id()
            1 -> return if (r.string() == NAME) length else null
            else -> return null
        }
        if (at.clock >= state(at.client)) return null
        val before = if (r.isEmpty) false else r.byte() and 0x40 != 0
        val id = follow(at)
        val i = find(id)
        if (!i.listed) return null
        var n = if (i.deleted) 0 else id.clock - i.clock + if (before) 1 else 0
        var l = i.left
        while (l != null) {
            if (!l.deleted) n += l.length
            l = l.left
        }
        return n
    }

    // ---- lib0's bytes ----

    private class Out {
        private val out = ByteArrayOutputStream()
        fun bytes(): ByteArray = out.toByteArray()
        fun byte(b: Int) = out.write(b)
        fun number(n: Int) = number(n.toLong())
        fun number(n: Long) {
            var v = n
            while (v > 0x7f) {
                out.write((v and 0x7f).toInt() or 0x80)
                v = v ushr 7
            }
            out.write(v.toInt())
        }
        fun string(s: String) = s.toByteArray(Charsets.UTF_8).let { number(it.size); out.write(it, 0, it.size) }
        fun id(id: Id) { number(id.client); number(id.clock) }
    }

    private class In(private val b: ByteArray) {
        private var at = 0
        val isEmpty get() = at >= b.size
        fun byte(): Int = if (at < b.size) b[at++].toInt() and 0xff else throw IllegalArgumentException("cut short")
        fun number(): Long {
            var v = 0L
            var shift = 0
            while (true) {
                val n = byte()
                v = v or ((n and 0x7f).toLong() shl shift)
                if (n < 0x80) return v
                shift += 7
                require(shift <= 49) { "a number too large" }
            }
        }
        fun int(): Int = number().also { require(it < Int.MAX_VALUE) { "a number too large" } }.toInt()
        /** How many things follow, each at least a byte long. */
        fun count(): Int = int().also { require(it <= b.size - at) { "cut short" } }
        fun string(): String {
            val n = count()
            return String(b, at, n, Charsets.UTF_8).also { at += n }
        }
        fun id() = Id(number(), int())
    }

    companion object {
        private const val NAME = "text"
        private const val GONE = 0
        private const val DELETED = 1
        private const val STRING = 4
        private const val SKIP = 10

        /** [text] with any half character replaced, which could not be sent. */
        private fun whole(text: String): String {
            var out: StringBuilder? = null
            var i = 0
            while (i < text.length) {
                val c = text[i]
                if (c.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()) i++
                else if (c.isSurrogate()) (out ?: StringBuilder(text).also { out = it }).setCharAt(i, '\uFFFD')
                i++
            }
            return out?.toString() ?: text
        }
    }
}
