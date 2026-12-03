/**
 * The live preview while a card is dragged into order in the Agents panel: a
 * space opens where it will land, with a line in it, and the cards below glide
 * down to make it, so the list flows with the pointer. The carried card stays,
 * faded, where it came from until it is dropped.
 *
 * Where it lands is read from the cards' places as they were when the pointer
 * entered the group (their slots), never from the card under the pointer: a
 * card that has moved for the space would otherwise flip the drop back and forth.
 */

import type { DropSide } from './panelOrder.js';

/** A card's place in its group, measured before anything moved: top and height in px from the group's top. */
export type CardSlot = { key: string; top: number; height: number };

/** Where a drop lands: beside `key`, or at the end of an empty group (null). */
export type DropAt = { key: string | null; side: DropSide };

/**
 * The slot the pointer is in, `y` px from the group's top: before the first card
 * whose middle is below it, else after the last.
 */
export function dropAtY(slots: ReadonlyArray<CardSlot>, y: number): DropAt {
  const below = slots.find((s) => y < s.top + s.height / 2);
  if (below) return { key: below.key, side: 'before' };
  const last = slots[slots.length - 1];
  return last ? { key: last.key, side: 'after' } : { key: null, side: 'after' };
}

/**
 * Where the space for the drop opens: above the card `before`, or below the
 * group's last card (`before` null). None when the drop would leave the carried
 * card where it is (next to its own place), or the group has no cards.
 */
export function dropSpace(slots: ReadonlyArray<CardSlot>, moved: string, at: DropAt): { before: string | null } | null {
  if (at.key == null) return null;
  const keys = slots.map((s) => s.key);
  const i = keys.indexOf(at.key);
  if (i < 0) return null;
  const before = at.side === 'before' ? at.key : keys[i + 1] ?? null;
  const own = keys.indexOf(moved);
  if (own >= 0 && (before === moved || before === (keys[own + 1] ?? null))) return null;
  return { before };
}
