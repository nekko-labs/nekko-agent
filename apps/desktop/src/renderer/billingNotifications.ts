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

/**
 * One pass: decide, post what is due and remember it. `told` is the ids already told on this
 * computer (kept in the app's settings, so a restart does not tell again). Exported for tests.
 */
export function tellAboutBilling(opts: {
  enabled: boolean;
  windowHidden: boolean;
  told: readonly string[];
  post: (kind: BillingNotificationKind, id: string) => void;
  remember: (ids: string[]) => void;
}): void {
  const due = decideBillingNotifications(rawBillingNotices(), { enabled: opts.enabled, told: new Set(opts.told) });
  if (!due.length) return;
  // The band is already on screen when the window is in front: remember the notice, do not also pop one up.
  if (opts.windowHidden) for (const d of due) opts.post(d.kind, d.id);
  opts.remember([...opts.told, ...due.map((d) => d.id)].slice(-99));
}

/** Mount once near the top of the app. */
export function useBillingNotifications(): void {
  useEffect(() => {
    // What was told this session, so a pass that runs before the saved settings come back never tells twice.
    let mirror: string[] = [];
    const run = () => tellAboutBilling({
      enabled: billingNotificationsEnabled(useStore.getState().settings),
      told: [...new Set([...(useStore.getState().settings?.billingNoticesTold ?? []), ...mirror])],
      remember: (ids) => {
        mirror = ids; void window.nekko.updateSettings({ billingNoticesTold: ids }).then(() => useStore.getState().refreshSettings(false)).catch(() => {}); },
      windowHidden: document.hidden || !document.hasFocus(),
      post: (kind, id) => {
        if (window.nekkoChrome?.postBillingNotice) window.nekkoChrome.postBillingNotice(kind, id);
        else postInPage(kind, id);
      },
    });
    // Settings load after the first render: wait for them, so a told notice is never told twice.
    if (useStore.getState().settingsLoaded) run();
    const offStore = useStore.subscribe((s, prev) => { if (s.settingsLoaded && !prev.settingsLoaded) run(); });
    const off = subscribeBillingNotices(run);
    return () => { off(); offStore(); };
  }, []);
}
