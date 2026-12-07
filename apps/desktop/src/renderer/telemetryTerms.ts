import { telemetryTermsOutdated } from '@nekko-agent/shared';
import { isScreenWindow } from './displays.js';
import { openSettingsGroup } from './settingsIndex.js';
import { useStore } from './store.js';

/**
 * Someone who turned usage reports on under older terms (no location) keeps
 * those terms until they accept the new ones in Settings. So they know there
 * is a choice to make, the app says so: at most once a week, from the main
 * window, until they accept or turn reports off (decision 0145).
 */

export const REMIND_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const LAST_REMINDER_KEY = 'nekko.telemetryTerms.lastReminder';

/** Whether to remind now, recording the reminder when it is made. */
export function claimReminder(now: number, store: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  const saved = store.getItem(LAST_REMINDER_KEY);
  const last = saved === null ? NaN : Number(saved);
  if (Number.isFinite(last) && now - last < REMIND_EVERY_MS) return false;
  store.setItem(LAST_REMINDER_KEY, String(now));
  return true;
}

export function startTelemetryTermsReminder(): () => void {
  if (isScreenWindow) return () => {};
  let done = false;
  const check = () => {
    const { settings } = useStore.getState();
    if (done || !settings) return;
    done = true;
    if (!telemetryTermsOutdated(settings.telemetry)) return;
    let remind = true;
    try { remind = claimReminder(Date.now(), localStorage); } catch { /* no storage: remind anyway */ }
    if (!remind) return;
    useStore.getState().pushToast('info', "Usage reports can now include your approximate location and time zone. Yours won't until you accept.", {
      action: { label: 'Review', run: () => openSettingsGroup('usage-reports') },
    });
  };
  check();
  return done ? () => {} : useStore.subscribe(check);
}
