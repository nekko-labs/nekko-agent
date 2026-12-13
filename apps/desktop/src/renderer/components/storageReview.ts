import type { IdlePreview, IdleScanProgress, IdleWorktree } from '@nekko-agent/shared';

// #4877 supplies the optional checkout identity. Treat it as opaque.
export type ReviewRow = IdleWorktree & { reviewKey?: string };
export type ReviewPreview = IdlePreview & { idle: ReviewRow[] };
export type Choice = 'keep' | 'pin' | 'snooze' | 'selected';
export type Decision = { stamp: string; choice: Choice; until?: number };
export type Review = {
  decisions: Map<string, Decision>;
  baseline: Map<string, string>;
  reason: 'all' | ReviewRow['reason'];
  changes: boolean;
  scroll: number;
};

export const week = 7 * 86_400_000;
export const hasReviewKey = (row: ReviewRow) => typeof row.reviewKey === 'string' && row.reviewKey.length > 0;
export const reviewStamp = (row: ReviewRow) => JSON.stringify([hasReviewKey(row) ? row.reviewKey : null, row.head, row.branch ?? null, row.reason]);
const storageKey = (profile: string) => `nekko.storageReview.v1.${profile}`;

export function readReview(profile: string): Review {
  const empty: Review = { decisions: new Map(), baseline: new Map(), reason: 'all', changes: false, scroll: 0 };
  try {
    const { decisions, baseline, reason, changes, scroll } = JSON.parse(localStorage.getItem(storageKey(profile)) ?? '{}');
    return {
      decisions: new Map(decisions), baseline: new Map(baseline),
      reason: reason === 'merged' || reason === 'pushed' ? reason : 'all',
      changes: changes === true, scroll: Number.isFinite(scroll) && scroll >= 0 ? scroll : 0,
    };
  } catch { return empty; }
}

export function writeReview(profile: string, review: Review) {
  try {
    localStorage.setItem(storageKey(profile), JSON.stringify({ ...review, decisions: [...review.decisions], baseline: [...review.baseline] }));
  } catch { /* Storage unavailable: the review still works for this visit. */ }
}

export function choiceFor(review: Review, row: ReviewRow, now: number): Choice | undefined {
  const d = review.decisions.get(row.root);
  if (d?.stamp !== reviewStamp(row)) return;
  if (d.choice === 'selected' && !hasReviewKey(row)) return;
  if (d.choice === 'snooze' && !(Number(d.until) > now)) return;
  return d.choice;
}

/** Drop choices for vanished, replaced or no-longer-idle checkouts. */
export function reconcile(review: Review, rows: ReviewRow[], now: number): Review {
  const decisions = new Map<string, Decision>();
  const baseline = new Map<string, string>();
  for (const row of rows) {
    const d = review.decisions.get(row.root);
    const currentChoice = choiceFor(review, row, now);
    if (d && currentChoice) decisions.set(row.root, d);
    const prior = review.baseline.get(row.root);
    // A due snooze is up for review again, even if the user marked the scan reviewed.
    if (prior !== undefined && !(d?.choice === 'snooze' && !currentChoice)) baseline.set(row.root, prior);
  }
  return { ...review, decisions, baseline };
}

type Scan = {
  latest: IdleScanProgress | null;
  listeners: Set<(p: IdleScanProgress | null) => void>;
  result: Promise<ReviewPreview | null>;
  cancel: () => void;
};

// The renderer owns live polls, not the Settings component. Never persist a
// scan ID or inventory: reopening after a reload must consult the daemon.
const scans = new WeakMap<typeof window.nekko, Map<string, Scan>>();
export function idleReviewScan(profile: string): Scan {
  const bridge = window.nekko;
  const byProfile = scans.get(bridge) ?? new Map<string, Scan>();
  scans.set(bridge, byProfile);
  const existing = byProfile.get(profile);
  if (existing) return existing;
  let cancelled = false;
  let wake: (() => void) | undefined;
  const scan: Scan = {
    latest: null, listeners: new Set(), result: Promise.resolve(null),
    cancel: () => { cancelled = true; wake?.(); },
  };
  byProfile.set(profile, scan);
  scan.result = (async () => {
    let id: number | undefined;
    try {
      let progress = await bridge.scanIdleWorktrees({ action: 'start' });
      while (true) {
        if (typeof progress?.id !== 'number' || (id !== undefined && progress.id !== id)) throw new Error('The worktree check ended. Try again.');
        id = progress.id;
        if (cancelled) return null;
        if (progress.preview) return progress.preview;
        scan.latest = progress;
        for (const listener of scan.listeners) listener(progress);
        await new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, 350);
          wake = () => { window.clearTimeout(timer); resolve(); };
        });
        if (cancelled) return null;
        progress = await bridge.scanIdleWorktrees({ action: 'status', id });
      }
    } finally {
      try { if (id !== undefined) await bridge.scanIdleWorktrees({ action: 'cancel', id }); }
      catch { /* The check may already have expired. */ }
      finally { byProfile.delete(profile); }
    }
  })();
  return scan;
}
