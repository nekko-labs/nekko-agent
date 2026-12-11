import { useEffect, useState, type RefObject } from 'react';
import { reducedMotionQuery } from '../../motion.js';

/**
 * The reply being written (#4676): it streams a word at a time, each new word
 * fades in, and a wide band in the accent colour drifts through the ink text.
 * Both stop when the turn ends and under reduced motion (OS or Settings >
 * Accessibility). Built to cost the streaming frame almost nothing (#712):
 *
 * - Word streaming cuts the live text at its last whole word, which also means
 *   fewer re-renders than one per token.
 * - The fade marks only the newest text with CSS Custom Highlights (no DOM
 *   changes), found by walking back from the end, so a long reply costs no more
 *   per word than a short one.
 * - The wave is one composited band moved by transform; a blend mode tints only
 *   what it covers, so the text never repaints for it.
 */

/** The text up to its last whole word: everything through the last whitespace, or all of it once it ends in one. */
export function wholeWords(text: string): string {
  if (!text || /\s$/.test(text)) return text;
  const cut = Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), text.lastIndexOf('\t'));
  return cut < 0 ? '' : text.slice(0, cut + 1);
}

/** True while `active` and motion is allowed, following live changes to the OS or the setting. Listens only while active. */
export function useMotionAllowed(active: boolean): boolean {
  const [allowed, setAllowed] = useState(() => active && !reducedMotionQuery().matches);
  useEffect(() => {
    if (!active) { setAllowed(false); return; }
    const query = reducedMotionQuery();
    const changed = () => setAllowed(!query.matches);
    query.addEventListener('change', changed);
    changed();
    return () => query.removeEventListener('change', changed);
  }, [active]);
  return allowed;
}

/** The drifting band. Sits inside the live reply's text box, behind nothing it can catch: it ignores the pointer and screen readers. */
export function StreamWave() {
  return <span className="stream-wave" aria-hidden="true"><span className="stream-wave-band" /></span>;
}

/** Steps of the fade, newest first; each lasts FADE_STEP_MS. Matches `::highlight(stream-fade-N)` in styles.css. */
export const FADE_STEPS = 4;
const FADE_STEP_MS = 60;

type Registry = { set(name: string, value: unknown): unknown; delete(name: string): unknown };
type HighlightLike = { add(range: Range): unknown; delete(range: Range): unknown };

function highlights(): { registry: Registry; steps: HighlightLike[] } | null {
  const css = (globalThis as { CSS?: { highlights?: Registry } }).CSS;
  const Ctor = (globalThis as { Highlight?: new () => HighlightLike }).Highlight;
  if (!css?.highlights || !Ctor) return null;
  const shared = highlights as unknown as { cache?: HighlightLike[] };
  if (!shared.cache) {
    shared.cache = Array.from({ length: FADE_STEPS }, (_, i) => {
      const h = new Ctor();
      css.highlights!.set(`stream-fade-${i}`, h);
      return h;
    });
  }
  return { registry: css.highlights, steps: shared.cache };
}

/** The range covering the last `count` characters of `root`'s text, found from the end. */
export function tailRange(root: Node, count: number): Range | null {
  if (count <= 0) return null;
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  // Elements are skipped, not rejected, so the root's last logical child is its last text node, wherever it sits.
  const node = walker.lastChild();
  if (!node) return null;
  const end = node, endOffset = node.textContent?.length ?? 0;
  let left = count, start = node, startOffset = endOffset;
  for (let n: Node | null = node; n; n = walker.previousNode()) {
    const len = n.textContent?.length ?? 0;
    start = n;
    if (len >= left) { startOffset = len - left; left = 0; break; }
    left -= len;
    startOffset = 0;
  }
  const range = doc.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  return range;
}

/**
 * Fade in whatever text `ref` gains while `active`: the new tail goes through
 * FADE_STEPS highlights, from faint to full, then drops out of them.
 */
export function useWordFade(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const root = ref.current;
    const hl = active ? highlights() : null;
    if (!root || !hl) return;
    let seen = root.textContent?.length ?? 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const owned = new Set<Range>();
    const advance = (range: Range, step: number) => {
      hl.steps[step - 1]?.delete(range);
      if (step >= FADE_STEPS) { owned.delete(range); return; }
      hl.steps[step].add(range);
      const t = setTimeout(() => { timers.delete(t); advance(range, step + 1); }, FADE_STEP_MS);
      timers.add(t);
    };
    const observer = new MutationObserver(() => {
      const now = root.textContent?.length ?? 0;
      const grew = now - seen;
      seen = now;
      const range = grew > 0 ? tailRange(root, grew) : null;
      if (!range) return;
      owned.add(range);
      advance(range, 0);
    });
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const t of timers) clearTimeout(t);
      for (const range of owned) for (const h of hl.steps) h.delete(range);
    };
  }, [ref, active]);
}
