/**
 * Tells the person, once per notice id, that something about their billing needs
 * attention: an OS notification for an urgent notice that first appears
 * (see ../billingNotifications.ts for which and the fixed words). Reads the
 * shared notices store, so it adds no request of its own.
 */
import { useEffect } from 'react';
import { useStore } from './store.js';
import { openSettingsPage } from './settingsPage.js';
import { subscribeBillingNotices, rawBillingNotices } from './billingNotices.js';
import { billingNotificationFor, billingNotificationsEnabled, decideBillingNotifications, type BillingNotificationKind } from '../billingNotifications.js';

const TOLD_KEY = 'nekko.toldBillingNotices';

function readTold(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TOLD_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}
function writeTold(ids: string[]): void {
  try { localStorage.setItem(TOLD_KEY, JSON.stringify(ids.slice(-99))); } catch { /* storage blocked: it may tell again */ }
}

/** Show a notification in a browser tab (the Local Web UI). The Electron shell asks main to. */
function postInPage(kind: BillingNotificationKind, id: string): void {
  const text = billingNotificationFor(kind);
  if (!text || typeof Notification === 'undefined') return;
  const show = () => {
    try {
      const n = new Notification(text.title, { body: text.body, tag: `billing:${id}` });
      n.onclick = () => { window.focus(); openSettingsPage('account'); n.close(); };
    } catch { /* the platform refused; the band still shows it */ }
  };
  if (Notification.permission === 'granted') show();
  else if (Notification.permission === 'default') Notification.requestPermission().then((p) => { if (p === 'granted') show(); }).catch(() => {});
}

/** One pass: decide, post what is due and remember it. Exported for tests. */
export function tellAboutBilling(opts: { enabled: boolean; windowHidden: boolean; post: (kind: BillingNotificationKind, id: string) => void }): void {
  const told = readTold();
  const due = decideBillingNotifications(rawBillingNotices(), { enabled: opts.enabled, told: new Set(told) });
  if (!due.length) return;
  // The band is already on screen when the window is in front: remember the notice, do not also pop one up.
  if (opts.windowHidden) for (const d of due) opts.post(d.kind, d.id);
  writeTold([...told, ...due.map((d) => d.id)]);
}

/** Mount once near the top of the app. */
export function useBillingNotifications(): void {
  useEffect(() => {
    const run = () => tellAboutBilling({
      enabled: billingNotificationsEnabled(useStore.getState().settings),
      windowHidden: document.hidden || !document.hasFocus(),
      post: (kind, id) => {
        if (window.nekkoChrome?.postBillingNotice) window.nekkoChrome.postBillingNotice(kind, id);
        else postInPage(kind, id);
      },
    });
    run();
    return subscribeBillingNotices(run);
  }, []);
}
