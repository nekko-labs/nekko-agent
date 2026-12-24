#!/usr/bin/env node
/**
 * Writes scripts/fixtures/text-merge-vectors.json: what the desktop's merge by line (textMerge.ts) makes of 200 pairs
 * of edits, so the phones' own copies of it can be held to the same answers (#5727). Run it after changing the merge.
 */
import { writeFileSync } from 'node:fs';
import { followEdit, lineEndingsLike, mergeText } from '../apps/desktop/src/renderer/textMerge.ts';

let seed = 5727;
const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
const WORDS = ['', 'a', 'b', '# Plan', '- [ ] tickets', '🐈 cats', '計画', 'the end'];
const text = (lines) => Array.from({ length: lines }, () => WORDS[rnd(WORDS.length)]).join('\n');
function edit(base) {
  const lines = base.split('\n');
  for (let i = rnd(5); i > 0; i--) {
    const at = rnd(lines.length + 1);
    lines.splice(at, rnd(3), ...Array.from({ length: rnd(3) }, () => WORDS[rnd(WORDS.length)]));
  }
  return lines.join('\n');
}
const merge = [];
for (let i = 0; i < 200; i++) {
  const base = text(rnd(14));
  const mine = edit(base), theirs = edit(base);
  merge.push({ base, mine, theirs, ...mergeText(base, mine, theirs) });
}
const follow = merge.slice(0, 40).map(({ base, text: after }) => {
  const at = rnd(base.length + 1);
  return { before: base, after, at, to: followEdit(base, after, at) };
});
const endings = [['a\nb\n', 'x\r\ny'], ['a\r\nb', 'x\ny'], ['a', '\r\n'], ['', 'x']].map(([t, like]) => ({ text: t, like, out: lineEndingsLike(t, like) }));
writeFileSync(new URL('./fixtures/text-merge-vectors.json', import.meta.url), JSON.stringify({ merge, follow, endings }, null, 1) + '\n');
