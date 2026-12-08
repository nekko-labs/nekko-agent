/**
 * Billing notices in the app: what the Cloud API says the account should be
 * told right now (`notices` on GET /v1/billing/account). The words come from the
 * API, so the website, this app and the Local Web UI say the same thing; this
 * file only holds them, remembers which were dismissed and words the buttons.
 * A test compares the button words with nekkoagent.com/account
 * (apps/website/account/notices.js).
 *
 * The engine's account read (every 10 minutes, on a settings nudge and on a
 * user action) does not carry billing status, so the renderer reads the notices
 * itself, at the same moments the account changes: when the cloud status event
 * says so, when the window comes back, and on the engine's 10 minute cadence.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { cloudApi } from './cloudApiHelper.js';

export type NoticeSeverity = 'info' | 'warning' | 'urgent';
export type NoticeAction = 'add-payment-method' | 'update-payment-method' | 'resume' | 'view-plan';

export interface BillingNotice {
  id: string;
  kind: string;
  severity: NoticeSeverity;
  text: string;
  date: string | null;
  action: NoticeAction;
  dismissible: boolean;
  neutralText: string;
}

export const NOTICE_ACTION_LABELS: Record<NoticeAction, string> = {
  'add-payment-method': 'Add a payment method',
  'update-payment-method': 'Update payment method',
  resume: 'Resume',
  'view-plan': 'View plan',
};

export function noticeActionLabel(action: string): string {
  return (NOTICE_ACTION_LABELS as Record<string, string>)[action] ?? '';
}

const DISMISSED_KEY = 'nekko.dismissedBillingNotices';

function readDismissed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/** Remember a dismissed notice. A notice that cannot be dismissed is never remembered. */
export function dismissBillingNotice(notice: BillingNotice): void {
  if (!notice.dismissible) return;
  try {
    const ids = readDismissed().filter((id) => id !== notice.id).slice(-49);
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...ids, notice.id]));
  } catch { /* storage blocked: the notice just comes back */ }
  emit();
}

/** The notices to show: a dismissed one stays hidden, unless it cannot be dismissed. */
export function visibleBillingNotices(notices: BillingNotice[], dismissed: string[] = readDismissed()): BillingNotice[] {
  return notices.filter((n) => !n.dismissible || !dismissed.includes(n.id));
}

// ---- the one shared copy ----

let current: BillingNotice[] = [];
let snapshot: BillingNotice[] = [];
const listeners = new Set<() => void>();

function emit() {
  snapshot = visibleBillingNotices(current);
  listeners.forEach((l) => l());
}

/** Replace what is known (also used by tests). */
export function setBillingNotices(notices: BillingNotice[] | null | undefined): void {
  current = Array.isArray(notices) ? notices : [];
  emit();
}

let lastRead = 0;
/** Read the notices from the API. A 404 means billing is off for this account: nothing to show. */
export async function refreshBillingNotices(force = false, now = Date.now()): Promise<void> {
  if (!force && now - lastRead < 30_000) return;
  lastRead = now;
  try {
    const ba = await cloudApi<{ notices?: BillingNotice[] }>('GET', '/v1/billing/account');
    setBillingNotices(ba.notices);
  } catch {
    // Billing off, signed out or offline: keep what we had.
  }
}

/** The visible notices, most urgent first (the API already orders them). */
export function useBillingNotices(): BillingNotice[] {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => snapshot,
    () => snapshot,
  );
}

/** Mount once near the top of the app: keeps the notices current while signed in with billing on. */
export function useBillingNoticesSync(): void {
  useEffect(() => {
    let live = true;
    const read = (force = false) => { if (live) void refreshBillingNotices(force); };
    const apply = (status: { signedIn: boolean; account: { features?: { billing?: boolean } } | null } | null) => {
      if (!live) return;
      if (status?.signedIn && status.account?.features?.billing) read();
      else setBillingNotices([]);
    };
    const off = window.nekko.onCloudStatus?.((s) => apply(s));
    window.nekko.cloudStatus?.().then((s) => apply(s)).catch(() => {});
    const onFocus = () => read();
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => read(), 10 * 60_000);
    return () => { live = false; off?.(); window.removeEventListener('focus', onFocus); window.clearInterval(timer); };
  }, []);
}
