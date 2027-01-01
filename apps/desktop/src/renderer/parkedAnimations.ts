import { useEffect, useRef, type RefObject } from 'react';
import { afterPaint } from './afterPaint.js';

/**
 * Holds the animations of a parked pane and lets them run again when it is shown.
 *
 * The workspace keeps recently used chats mounted, parked under the one on
 * screen, so a decoration looping inside one (the mascot, a pixel spinner)
 * would keep costing frames nobody sees (#3407). A stylesheet rule keyed on the
 * pane's `data-pane-hidden` attribute held them first, but that attribute flips
 * on every chat switch, and a rule matching every descendant made the browser
 * restyle the whole transcript of both panes inside the switch: the warm switch
 * went from about 12 ms to 25 ms at p50 (#712). Pausing the animations that are
 * actually running, through the Web Animations API and after the switch has
 * painted, costs a short list and no restyle. Playing them again waits for the
 * frame too: React runs a click's effects before the paint, and play() makes the
 * browser settle every pending style first, inside the switch (#1998).
 *
 * An animation that starts while the pane is parked runs until it is parked
 * again; a parked chat stops repainting its live turn, so that is rare. The
 * decor clock skips parked panes on its own (decorClock.ts).
 */
export function useParkedAnimations(ref: RefObject<HTMLElement | null>, shown: boolean): void {
  // Only what this hook paused: a decoration the decor clock holds stays with it.
  const held = useRef<Animation[]>([]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.getAnimations !== 'function') return;
    if (shown) {
      if (!held.current.length) return;
      return afterPaint(() => {
        for (const a of held.current) if (a.playState === 'paused') a.play();
        held.current = [];
      });
    }
    return afterPaint(() => {
      const running = el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      for (const a of running) a.pause();
      // Parked again before the last ones were played: those are still held.
      held.current = [...held.current, ...running];
    });
  }, [ref, shown]);
}
