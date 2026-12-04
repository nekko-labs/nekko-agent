import { openFeedback } from './components/FeedbackSheet.js';
import { isScreenWindow } from './displays.js';
import { useStore } from './store.js';

/**
 * When the engine exits on its own and comes back (main/engine-process.ts
 * `onRecovered`), offer to tell the team what happened: a toast whose
 * "Send report" opens Send feedback with the crash filled in and the app
 * info (with the support code, while reports are on) switched on.
 *
 * Works whether or not usage reports are on: the app knows about its own
 * crash, so nothing has to identify anyone to offer help. At most one offer
 * an hour, across every window (they share localStorage), and never from a
 * window on another display.
 */

export const OFFER_EVERY_MS = 60 * 60 * 1000;
const LAST_OFFER_KEY = 'nekko.crashHelp.lastOffer';

/** Whether to offer now, recording the offer when it is made. */
export function claimOffer(now: number, store: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const saved = store.getItem(LAST_OFFER_KEY);
  const last = saved === null ? NaN : Number(saved);
  if (Number.isFinite(last) && now - last < OFFER_EVERY_MS) return false;
  store.setItem(LAST_OFFER_KEY, String(now));
  return true;
}

export function crashSummary(exit: string): string {
  return `Nekko's engine stopped unexpectedly (${exit})`;
}

export function startCrashHelp(): () => void {
  if (isScreenWindow) return () => {};
  return window.nekko.onEngineRecovered?.((exit) => {
    let offer = true;
    try { offer = claimOffer(Date.now(), localStorage); } catch { /* no storage: offer anyway */ }
    if (!offer) return;
    useStore.getState().pushToast('error', "Nekko's engine stopped unexpectedly and restarted. Tell us what happened?", {
      action: { label: 'Send report', run: () => openFeedback('crash', { kind: 'improve', summary: crashSummary(exit), includeInfo: true }) },
    });
  }) ?? (() => {});
}
