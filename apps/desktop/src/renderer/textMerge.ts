/**
 * Bringing two people's edits of one shared text together (#4678): a three-way
 * merge by line over the version both started from. Edits to different lines
 * all stay. Where both changed the same lines `mine` wins and `conflict` is
 * true, so the caller can keep the other version whole instead of losing it.
 */
interface Hunk { from: number; to: number; lines: string[] }

/** Past this many differences the changed middle counts as one edit, which bounds the work on two unrelated files. */
const MAX_EDITS = 2_000;

/** What turns `a` into `b`, as replaced line ranges of `a` (Myers' diff, after trimming what both share at the ends). */
function diffLines(a: string[], b: string[]): Hunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (start === endA && start === endB) return [];
  const whole: Hunk[] = [{ from: start, to: endA, lines: b.slice(start, endB) }];
  const n = endA - start, m = endB - start;
  if (!n || !m) return whole;

  // Furthest reach per diagonal, one snapshot per edit count, then walked backwards.
  const trace: Array<Map<number, number>> = [];
  let v = new Map<number, number>([[1, 0]]);
  let found = false;
  for (let d = 0; d <= n + m && !found; d++) {
    if (d > MAX_EDITS) return whole;
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      while (x < n && x - k < m && a[start + x] === b[start + x - k]) x++;
      v.set(k, x);
      if (x >= n && x - k >= m) { found = true; break; }
    }
  }
  const steps: Array<{ x: number; y: number; insert: boolean }> = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
    const px = v.get(down ? k + 1 : k - 1) ?? 0;
    const py = px - (down ? k + 1 : k - 1);
    steps.push({ x: px, y: py, insert: down });
    x = px; y = py;
  }
  const hunks: Hunk[] = [];
  for (const s of steps.reverse()) {
    const at = start + s.x;
    let last = hunks.at(-1);
    if (!last || last.to !== at) hunks.push((last = { from: at, to: at, lines: [] }));
    if (s.insert) last.lines.push(b[start + s.y]); else last.to = at + 1;
  }
  return hunks;
}

/** Whether two edits touch the same lines; two insertions at one place do too. */
const clash = (p: Hunk, q: Hunk) => (p.from < q.to && q.from < p.to) || (p.from === q.from && (p.from === p.to || q.from === q.to));

export function mergeText(base: string, mine: string, theirs: string): { text: string; conflict: boolean } {
  if (mine === theirs || theirs === base) return { text: mine, conflict: false };
  if (mine === base) return { text: theirs, conflict: false };
  const lines = base.split('\n');
  const ours = diffLines(lines, mine.split('\n'));
  const others = diffLines(lines, theirs.split('\n'));
  const same = (p: Hunk, q: Hunk) => p.from === q.from && p.to === q.to && p.lines.length === q.lines.length && p.lines.every((l, i) => l === q.lines[i]);
  let conflict = false;
  const kept = others.filter((q) => {
    const hit = ours.filter((p) => clash(p, q));
    if (hit.some((p) => !same(p, q))) conflict = true;
    return !hit.length;
  });
  const out: string[] = [];
  let at = 0;
  for (const h of [...ours, ...kept].sort((p, q) => p.from - q.from || p.to - q.to)) {
    out.push(...lines.slice(at, h.from), ...h.lines);
    at = h.to;
  }
  out.push(...lines.slice(at));
  return { text: out.join('\n'), conflict };
}

/** Where the caret at `at` in `before` sits once the text became `after`: it stays beside the same text. */
export function followEdit(before: string, after: string, at: number): number {
  let head = 0;
  while (head < at && head < after.length && before[head] === after[head]) head++;
  if (head === at) return at;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return at >= before.length - tail ? at + after.length - before.length : Math.min(at, after.length - tail);
}

/** `text` with the line endings `like` uses: an editor's text box turns CRLF into LF, which is not an edit. */
export function lineEndingsLike(text: string, like: string): string {
  const lf = text.replace(/\r\n/g, '\n');
  return /\r\n/.test(like) ? lf.replace(/\n/g, '\r\n') : lf;
}
