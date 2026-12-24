import { describe, expect, it } from 'vitest';
import vectors from '../../../../scripts/fixtures/text-merge-vectors.json';
import { followEdit, lineEndingsLike, mergeText } from './textMerge.js';

const base = 'one\ntwo\nthree\nfour\nfive';

describe('merging two people’s edits', () => {
  // The phones hold their own merge to the same file: write it again with scripts/text-merge-vectors.mjs.
  it('answers what the phones are held to', () => {
    for (const { base, mine, theirs, text, conflict } of vectors.merge) expect(mergeText(base, mine, theirs)).toEqual({ text, conflict });
    for (const { before, after, at, to } of vectors.follow) expect(followEdit(before, after, at)).toBe(to);
    for (const { text, like, out } of vectors.endings) expect(lineEndingsLike(text, like)).toBe(out);
  });

  it('keeps edits to different lines from both', () => {
    expect(mergeText(base, 'ONE\ntwo\nthree\nfour\nfive', 'one\ntwo\nthree\nfour\nFIVE\nsix')).toEqual({ text: 'ONE\ntwo\nthree\nfour\nFIVE\nsix', conflict: false });
    expect(mergeText(base, 'one\nthree\nfour\nfive', 'one\ntwo\nthree\nnew\nfour\nfive')).toEqual({ text: 'one\nthree\nnew\nfour\nfive', conflict: false });
  });

  it('takes whichever side changed when only one did, and the same edit once', () => {
    expect(mergeText(base, base, 'x')).toEqual({ text: 'x', conflict: false });
    expect(mergeText(base, 'x', base)).toEqual({ text: 'x', conflict: false });
    expect(mergeText(base, 'one\n2\nthree\nfour\nfive', 'one\n2\nthree\nfour\nfive!')).toEqual({ text: 'one\n2\nthree\nfour\nfive!', conflict: false });
  });

  it('says when both changed the same lines, keeping mine there and theirs elsewhere', () => {
    expect(mergeText(base, 'one\nMINE\nthree\nfour\nfive', 'one\nTHEIRS\nthree\nfour\nFIVE')).toEqual({ text: 'one\nMINE\nthree\nfour\nFIVE', conflict: true });
    expect(mergeText('a', 'a\nmine', 'a\ntheirs')).toMatchObject({ conflict: true });
    expect(mergeText('', 'mine', 'theirs')).toEqual({ text: 'mine', conflict: true });
  });

  it('never drops or invents a line in random disjoint edits', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const src = Array.from({ length: 40 }, () => `line ${rnd(8)}`);
      const edit = (from: number, to: number, tag: string) => src.map((l, i) => (i >= from && i < to && rnd(3) === 0 ? `${tag}${i}` : l));
      const mine = edit(0, 18, 'm'), theirs = edit(22, 40, 't');
      const want = src.map((l, i) => (mine[i] !== l ? mine[i] : theirs[i]));
      expect(mergeText(src.join('\n'), mine.join('\n'), theirs.join('\n'))).toEqual({ text: want.join('\n'), conflict: false });
    }
  });

  it('stays quick on two unrelated large files', () => {
    const big = (t: string) => Array.from({ length: 20_000 }, (_, i) => `${t}${i}`).join('\n');
    const started = Date.now();
    expect(mergeText(big('a'), big('b'), big('c')).conflict).toBe(true);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('keeps the caret beside its text', () => {
    expect(followEdit('hello world', 'hello big world', 5)).toBe(5);
    expect(followEdit('hello world', 'oh hello world', 5)).toBe(8);
    expect(followEdit('abc def', 'abc', 6)).toBe(3);
    expect(followEdit('a\nb\nc', 'a\nX\nb\nc', 4)).toBe(6);
  });

  it('keeps a file’s own line endings', () => {
    expect(lineEndingsLike('a\nb\n', 'x\r\ny')).toBe('a\r\nb\r\n');
    expect(lineEndingsLike('a\r\nb', 'x\ny')).toBe('a\nb');
  });
});
