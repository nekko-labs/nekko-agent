import { EASE_OUT } from './easing.js';
import { reducedMotionQuery } from './motion.js';

/** The row folds shut toward its left edge. */
export const ROW_CLOSE_MS = 260;
/** Then the space it held closes, sliding the rows below it up. */
export const ROW_COLLAPSE_MS = 220;
/** The stardust lingers a little past the collapse; it never blocks input. */
export const STARDUST_MS = 900;
const STARDUST_GRAINS = 14;

/** Rows tagged with this attribute (holding the chat id) get the exit. */
export const ARCHIVE_ROW_ATTR = 'data-archive-row';

/**
 * A sidebar group tagged with this leaves the panel once its last card goes
 * (a status or date group, unless empty groups are shown). Archiving that
 * last card folds the whole group, heading and all, so the panel below slides
 * up instead of jumping when the heading disappears (#2187).
 */
export const LEAVES_WHEN_EMPTY_ATTR = 'data-leaves-when-empty';
const CARD_SELECTOR = '[data-agent-card]';

/** The group this row's exit should fold too: one that leaves when empty, with no other card staying in it. */
export function leavingGroup(row: HTMLElement): HTMLElement | null {
  const group = row.closest?.<HTMLElement>(`[${LEAVES_WHEN_EMPTY_ATTR}]`);
  if (!group || group.dataset.leaving) return null;
  const staying = [...group.querySelectorAll<HTMLElement>(CARD_SELECTOR)]
    .some((card) => card !== row && !row.contains(card) && !card.dataset.archiving && !card.closest('[data-archiving]'));
  return staying ? null : group;
}

export function findArchiveRow(sessionId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${ARCHIVE_ROW_ATTR}="${CSS.escape(sessionId)}"]`);
}

/**
 * Plays the archive exit on a sidebar row, then runs `archive`, so the panel
 * cannot drop the row (or its group) before the exit has played. The row
 * closes to the left, stardust drifts out of where it vanished, and its height
 * collapses so the rows below slide up into its place. When it was the last
 * card of a group that leaves when empty, the group folds with it. If
 * `archive` reports failure the row (and its group) is put back as it was.
 */
export async function archiveWithExit(row: HTMLElement | null, archive: () => Promise<boolean>): Promise<void> {
  if (!row || row.dataset.archiving || reducedMotionQuery().matches) {
    if (!row?.dataset.archiving) await archive();
    return;
  }
  row.dataset.archiving = 'true';
  row.style.pointerEvents = 'none';
  const rect = row.getBoundingClientRect();
  const computed = getComputedStyle(row);

  const close = row.animate(
    [
      { clipPath: 'inset(0 0 0 0 round 8px)', opacity: 1 },
      { clipPath: 'inset(0 100% 0 0 round 8px)', opacity: 0.6 },
    ],
    { duration: ROW_CLOSE_MS, easing: EASE_OUT, fill: 'forwards' },
  );
  await settled(close, ROW_CLOSE_MS);
  scatterStardust(rect);

  // The last card of a group that is about to go: fold the group, heading included,
  // so its heading does not vanish in one frame after the row has slid away.
  const group = leavingGroup(row);
  if (group) group.dataset.leaving = 'true';
  const target = group ?? row;
  const box = group ? group.getBoundingClientRect() : rect;
  const style = group ? getComputedStyle(group) : computed;
  const collapse = target.animate(
    [
      { height: `${box.height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1, overflow: 'hidden' },
      { height: '0px', marginTop: '0px', marginBottom: '0px', opacity: group ? 0 : 1, overflow: 'hidden' },
    ],
    { duration: ROW_COLLAPSE_MS, delay: 60, easing: EASE_OUT, fill: 'forwards' },
  );
  await settled(collapse, ROW_COLLAPSE_MS + 60);

  // Archive once the exit has played. Started together, a quick engine took the
  // row (and its group's heading) off the panel mid-exit, so the panel jumped
  // anyway (#2187). The exit is about half a second.
  let done = false;
  try {
    done = await archive();
  } finally {
    // Archived rows are unmounted by now; a failed one comes back.
    if (!done) {
      close.cancel();
      collapse.cancel();
      row.style.pointerEvents = '';
      delete row.dataset.archiving;
      if (group) delete group.dataset.leaving;
    }
  }
  // The panel drops the folded group once the archive lands. Should it stay
  // after all (a view change mid-exit), open it again rather than leave it at no height.
  if (done && group) {
    window.setTimeout(() => {
      if (!group.isConnected) return;
      collapse.cancel();
      delete group.dataset.leaving;
    }, GROUP_SETTLE_MS);
  }
}

/** How long the panel has to drop an emptied group before its fold is undone. */
export const GROUP_SETTLE_MS = 600;

/**
 * An animation's end, or its scheduled end if the page stops painting (a
 * hidden window gets no frames), so archiving a chat never hangs on it.
 */
function settled(animation: Animation, ms: number): Promise<unknown> {
  return Promise.race([animation.finished, new Promise((resolve) => window.setTimeout(resolve, ms + 50))]);
}

/**
 * Fine glittering grains left behind at the point the row folded into,
 * trailing back along the line it travelled. Lives on the body so it
 * outlasts the row it came from.
 */
export function scatterStardust(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): void {
  const dust = document.createElement('div');
  dust.className = 'archive-stardust';
  dust.setAttribute('aria-hidden', 'true');
  dust.style.left = `${rect.left + 6}px`;
  dust.style.top = `${rect.top + rect.height / 2}px`;
  const reach = Math.min(rect.width * 0.6, 140);
  for (let i = 0; i < STARDUST_GRAINS; i += 1) {
    const grain = document.createElement('i');
    const t = i / (STARDUST_GRAINS - 1);
    // Spread along the row's path, thinning out the further they get.
    grain.style.setProperty('--dust-x0', `${(t * reach * 0.35).toFixed(1)}px`);
    grain.style.setProperty('--dust-x', `${(t * reach + 8 + Math.random() * 18).toFixed(1)}px`);
    grain.style.setProperty('--dust-y', `${((Math.random() - 0.5) * rect.height * 1.1).toFixed(1)}px`);
    grain.style.setProperty('--dust-size', `${(2 + Math.random() * 3).toFixed(1)}px`);
    grain.style.setProperty('--dust-delay', `${Math.round(t * 140 + Math.random() * 60)}ms`);
    if (i % 4 === 0) grain.className = 'is-star';
    dust.append(grain);
  }
  document.body.append(dust);
  window.setTimeout(() => dust.remove(), STARDUST_MS);
}
