/**
 * The Agents panel's manual order outside project grouping: one ranked list of
 * cards, shared by every grouping (Activity, Date, Computer, None) and the
 * Terminals and Photos and videos lists. A group shows its cards in the order
 * they hold in this list, so dragging in one group never moves another's.
 *
 * Project grouping keeps its own order, saved on each chat per project, because
 * a drop there also files the chat under a project.
 *
 * A per-window preference, remembered like the view itself.
 */

export const PANEL_ORDER_KEY = 'nekko.agentPanelOrder';

export function parsePanelOrder(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const saved = JSON.parse(raw);
    return Array.isArray(saved) ? [...new Set(saved.filter((k): k is string => typeof k === 'string'))] : [];
  } catch { return []; }
}

export function readPanelOrder(): string[] {
  try { return parsePanelOrder(localStorage.getItem(PANEL_ORDER_KEY)); } catch { return []; }
}

export function savePanelOrder(order: ReadonlyArray<string>): void {
  try { localStorage.setItem(PANEL_ORDER_KEY, JSON.stringify(order)); } catch { /* private mode */ }
}

/**
 * Sort by rank in the list; cards never dragged sit below the ranked ones, in
 * the fallback order, as they do in project grouping.
 */
export function byPanelOrder<T>(order: ReadonlyArray<string>, keyOf: (item: T) => string, fallback: (a: T, b: T) => number) {
  const rank = new Map(order.map((k, i) => [k, i]));
  return (a: T, b: T): number => {
    const ra = rank.get(keyOf(a));
    const rb = rank.get(keyOf(b));
    if (ra != null && rb != null) return ra - rb;
    if (ra != null) return -1;
    if (rb != null) return 1;
    return fallback(a, b);
  };
}

/** Which side of the card under the pointer a dragged card lands on. */
export type DropSide = 'before' | 'after';

/**
 * Where `moved` lands in `sequence` (which holds it) when dropped on `side` of
 * `target` (the end, when null), as the cards then read.
 */
export function placeBeside<T>(sequence: ReadonlyArray<T>, moved: T, target: T | null, side: DropSide = 'before'): T[] {
  if (moved === target) return [...sequence];
  const rest = sequence.filter((k) => k !== moved);
  const at = target == null ? -1 : rest.indexOf(target);
  rest.splice(at < 0 ? rest.length : side === 'after' ? at + 1 : at, 0, moved);
  return rest;
}

/**
 * The list after `moved` is dropped on `side` of `target` (or at the end of the
 * group, when null), given the group's cards in the order they show. The whole group is
 * ranked from then on, so it keeps exactly the order on screen; its block takes
 * the place of its first ranked card, which leaves every other group's order as
 * it was. Keys gone from the panel are kept: a chat filtered out for now keeps
 * its place for when it shows again.
 */
export function placeInPanelOrder(
  order: ReadonlyArray<string>,
  group: ReadonlyArray<string>,
  moved: string,
  target: string | null,
  side: DropSide = 'before',
): string[] {
  if (moved === target) return [...order];
  const sequence = placeBeside(group.includes(moved) ? group : [...group, moved], moved, target, side);
  const inBlock = new Set(sequence);
  const first = order.findIndex((k) => inBlock.has(k));
  const rest = order.filter((k) => !inBlock.has(k));
  // Where the block goes among the rest: after the rest's keys that came before its first card.
  const insertAt = first < 0 ? 0 : order.slice(0, first).filter((k) => !inBlock.has(k)).length;
  return [...rest.slice(0, insertAt), ...sequence, ...rest.slice(insertAt)];
}
