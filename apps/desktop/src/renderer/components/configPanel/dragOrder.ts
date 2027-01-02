import { useCallback, useRef } from 'react';

const MS = 160;
const EASE = 'cubic-bezier(.23, 1, .32, 1)';

/**
 * Dragging to reorder: the item follows the pointer and the others step into
 * their new places. Mouse and pen only; a finger scrolls, and holds for the
 * menu, which moves things too (as the keyboard does).
 *
 * Put `onPointerDown` on the list and `data-drag-id` on each item.
 */
export function useDragOrder(onDrop: (ids: string[]) => void, axis: 'both' | 'y' = 'both') {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  return useCallback((e: React.PointerEvent<HTMLElement>) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>('[data-drag-id]');
    if (!item || e.button !== 0 || e.pointerType === 'touch' || (e.target as HTMLElement).closest('[data-no-drag]')) return;
    const list = e.currentTarget;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let items: HTMLElement[] | null = null;
    let boxes: DOMRect[] = [];
    let from = 0;
    let to = 0;
    const move = (ev: PointerEvent) => {
      const dx = axis === 'y' ? 0 : ev.clientX - x0;
      const dy = ev.clientY - y0;
      if (!items) {
        if (Math.hypot(ev.clientX - x0, dy) < 5) return;
        items = [...list.querySelectorAll<HTMLElement>('[data-drag-id]')];
        boxes = items.map((x) => x.getBoundingClientRect());
        from = to = items.indexOf(item);
        item.dataset.dragging = '';
        list.dataset.reordering = '';
      }
      const own = boxes[from]!;
      const cx = own.left + own.width / 2 + dx;
      const cy = own.top + own.height / 2 + dy;
      let best = Infinity;
      boxes.forEach((b, n) => { const d = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy); if (d < best) { best = d; to = n; } });
      item.style.transition = 'none';
      item.style.transform = `translate(${dx}px, ${dy}px) scale(${axis === 'y' ? 1.01 : 1.04})`;
      items.forEach((x, n) => {
        if (n === from) return;
        const place = n > from && n <= to ? n - 1 : n < from && n >= to ? n + 1 : n;
        x.style.transition = `transform ${MS}ms ${EASE}`;
        x.style.transform = place === n ? '' : `translate(${boxes[place]!.left - boxes[n]!.left}px, ${boxes[place]!.top - boxes[n]!.top}px)`;
      });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!items) return;
      // The click that ends a drag is not a choice.
      const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      const moving = items;
      if (ev.type === 'pointercancel') to = from;
      const end = () => {
        for (const x of moving) { x.style.transition = ''; x.style.transform = ''; }
        delete item.dataset.dragging;
        delete list.dataset.reordering;
        if (to === from) return;
        const ids = moving.map((x) => x.dataset.dragId!);
        const [id] = ids.splice(from, 1);
        ids.splice(to, 0, id!);
        drop.current(ids);
      };
      item.style.transition = `transform ${MS}ms ${EASE}`;
      item.style.transform = `translate(${boxes[to]!.left - boxes[from]!.left}px, ${boxes[to]!.top - boxes[from]!.top}px)`;
      setTimeout(end, MS);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [axis]);
}
