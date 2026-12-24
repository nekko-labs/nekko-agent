package com.nekko.protocol

/**
 * Bringing two people's edits of one shared text together (#5727): the desktop's three-way merge by line
 * (apps/desktop/src/renderer/textMerge.ts), step for step, so two devices never settle the same edits differently
 * (`scripts/fixtures/text-merge-vectors.json` holds them equal). Edits to different lines all stay. Where both changed
 * the same lines `mine` wins and [Merged.conflict] is true, so the caller can keep the other version whole.
 */
object TextMerge {
    data class Merged(val text: String, val conflict: Boolean)

    private class Hunk(val from: Int, var to: Int, val lines: MutableList<String>) {
        fun same(o: Hunk) = from == o.from && to == o.to && lines == o.lines
        /** Whether two edits touch the same lines; two insertions at one place do too. */
        fun clashes(o: Hunk) = (from < o.to && o.from < to) || (from == o.from && (from == to || o.from == o.to))
    }

    /** Past this many differences the changed middle counts as one edit, which bounds the work on two unrelated files. */
    private const val MAX_EDITS = 2_000

    /** What turns [a] into [b], as replaced line ranges of [a] (Myers' diff, after trimming what both share at the ends). */
    private fun diff(a: List<String>, b: List<String>): List<Hunk> {
        var start = 0
        while (start < a.size && start < b.size && a[start] == b[start]) start++
        var endA = a.size
        var endB = b.size
        while (endA > start && endB > start && a[endA - 1] == b[endB - 1]) { endA--; endB-- }
        if (start == endA && start == endB) return emptyList()
        val whole = listOf(Hunk(start, endA, b.subList(start, endB).toMutableList()))
        val n = endA - start
        val m = endB - start
        if (n == 0 || m == 0) return whole

        // Furthest reach per diagonal (-1 where none has been), one snapshot per edit count, then walked backwards.
        val most = minOf(MAX_EDITS, n + m)
        val mid = most + 2
        val v = IntArray(2 * mid + 1) { -1 }
        v[mid + 1] = 0
        val trace = ArrayList<IntArray>()
        fun reach(of: IntArray, center: Int, k: Int) = of.getOrElse(center + k) { -1 }
        var found = false
        var d = 0
        while (d <= n + m && !found) {
            if (d > MAX_EDITS) return whole
            trace.add(v.copyOfRange(mid - d - 1, mid + d + 2))
            var k = -d
            while (k <= d) {
                val down = k == -d || (k != d && reach(v, mid, k - 1) < reach(v, mid, k + 1))
                var x = if (down) maxOf(0, reach(v, mid, k + 1)) else maxOf(0, reach(v, mid, k - 1)) + 1
                while (x < n && x - k < m && a[start + x] == b[start + x - k]) x++
                v[mid + k] = x
                if (x >= n && x - k >= m) { found = true; break }
                k += 2
            }
            d++
        }
        class Step(val x: Int, val y: Int, val insert: Boolean)
        val steps = ArrayList<Step>()
        var x = n
        var y = m
        for (at in trace.size - 1 downTo 1) {
            val snap = trace[at]
            val k = x - y
            val down = k == -at || (k != at && reach(snap, at + 1, k - 1) < reach(snap, at + 1, k + 1))
            val from = if (down) k + 1 else k - 1
            val px = maxOf(0, reach(snap, at + 1, from))
            steps += Step(px, px - from, down)
            x = px
            y = px - from
        }
        val hunks = ArrayList<Hunk>()
        for (s in steps.asReversed()) {
            val at = start + s.x
            var last = hunks.lastOrNull()
            if (last == null || last.to != at) last = Hunk(at, at, mutableListOf()).also { hunks += it }
            if (s.insert) last.lines += b[start + s.y] else last.to = at + 1
        }
        return hunks
    }

    fun merge(base: String, mine: String, theirs: String): Merged {
        if (mine == theirs || theirs == base) return Merged(mine, false)
        if (mine == base) return Merged(theirs, false)
        val lines = base.split('\n')
        val ours = diff(lines, mine.split('\n'))
        var conflict = false
        val kept = diff(lines, theirs.split('\n')).filter { q ->
            val hit = ours.filter { it.clashes(q) }
            if (hit.any { !it.same(q) }) conflict = true
            hit.isEmpty()
        }
        val out = ArrayList<String>()
        var at = 0
        for (h in (ours + kept).sortedWith(compareBy<Hunk> { it.from }.thenBy { it.to })) {
            // A line two edits both reach past is written once, as `slice` answers nothing for a range that has passed.
            if (h.from > at) out += lines.subList(at, h.from)
            out += h.lines
            at = h.to
        }
        out += lines.subList(at, lines.size)
        return Merged(out.joinToString("\n"), conflict)
    }

    /** Where the caret at [at] in [before] sits once the text became [after]: it stays beside the same text. */
    fun follow(before: String, after: String, at: Int): Int {
        var head = 0
        while (head < at && head < after.length && before[head] == after[head]) head++
        if (head == at) return at
        var tail = 0
        while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] == after[after.length - 1 - tail]) tail++
        return if (at >= before.length - tail) at + after.length - before.length else minOf(at, after.length - tail)
    }

    fun lf(text: String) = text.replace("\r\n", "\n")

    /** [text] with the line endings [like] uses: a text box turns CRLF into LF, which is not an edit. */
    fun endingsLike(text: String, like: String): String = lf(text).let { if ("\r\n" in like) it.replace("\n", "\r\n") else it }
}
