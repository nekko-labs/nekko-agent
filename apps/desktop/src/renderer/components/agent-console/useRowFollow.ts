import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

/** How far a row may slide when the list reorders (docs/design-system.md). */
const SLIDE = 8;

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const rowsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-row-key]')];
/** A row's top inside the list, wherever the list is scrolled. */
const topIn = (box: HTMLElement, row: HTMLElement) => row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;

/**
 * Keeps the person's place when rows change order.
 *
 * Loading a model moves its row up its computer's group, which in a long list
 * took it out of sight. The row that was acted on stays where it was on the
 * screen and the list moves around it, with keyboard focus still on its
 * button. When nobody acted (another device loaded something), the first row
 * in view stays put instead, so the list never jumps under the pointer.
 *
 * `order` names the current order; a change of it is a move.
 */
export function useRowFollow(scroller: RefObject<HTMLElement | null>, order: string) {
  const tops = useRef(new Map<string, number>());
  const was = useRef(order);
  const acted = useRef<{ row: string; control?: string } | null>(null);

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) { tops.current = new Map(); was.current = order; return; }
    const before = tops.current;
    const moved = was.current !== order && before.size > 0;
    was.current = order;
    if (moved) {
      const from = box.scrollTop;
      const rows = rowsOf(box);
      const now = new Map(rows.map((row) => [row.dataset.rowKey!, topIn(box, row)]));
      const inView = (key: string) => { const top = before.get(key); return top !== undefined && top > from - 24 && top < from + box.clientHeight; };
      const own = acted.current && inView(acted.current.row) && now.has(acted.current.row) ? acted.current : null;
      // At the very top the loaded row arriving is what there is to see.
      const key = own?.row ?? (from > 4 ? [...before.keys()].find((k) => inView(k) && now.has(k)) : undefined);
      if (key) box.scrollTop = from + now.get(key)! - before.get(key)!;
      const to = box.scrollTop;
      if (own) {
        const row = rows.find((r) => r.dataset.rowKey === own.row)!;
        // The list's ends can keep it from staying put: then it is brought into view.
        const top = now.get(own.row)!;
        const head = row.closest('[data-model-part]')?.querySelector<HTMLElement>('h3')?.offsetHeight ?? 0;
        if (top < to + head) box.scrollTop = top - head;
        else if (top + row.offsetHeight > to + box.clientHeight) box.scrollTop = top + row.offsetHeight - box.clientHeight;
        // Moving a button in the page drops its focus.
        const lost = !document.activeElement || document.activeElement === document.body;
        if (own.control && lost) row.querySelector<HTMLElement>(`[data-row-control="${own.control}"]`)?.focus({ preventScroll: true });
      }
      const end = box.scrollTop;
      if (!reduced()) for (const row of rows) {
        const old = before.get(row.dataset.rowKey!);
        if (old === undefined || !row.animate) continue;
        const shift = (old - from) - (now.get(row.dataset.rowKey!)! - end);
        if (Math.abs(shift) < 1) continue;
        row.animate([{ transform: `translateY(${Math.max(-SLIDE, Math.min(SLIDE, shift))}px)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      }
    }
    tops.current = new Map(rowsOf(box).map((row) => [row.dataset.rowKey!, topIn(box, row)]));
  });

  /** Remember the row (and its button) the next move should keep in place. */
  const follow = useCallback((row: string, control?: string) => { acted.current = { row, control }; }, []);
  return follow;
}
