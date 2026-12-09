/**
 * OS notifications for billing notices, shared by the Electron shell (main owns
 * the native notification) and the browser transport (the page posts it).
 *
 * Only an urgent notice of a known kind notifies, once per notice id: a payment
 * that failed, retries that ran out, a trial ending tomorrow with no method.
 * The words are fixed here, not taken from the page, so the shell never posts
 * text it was handed. A notification is an extra: the email is the durable
 * notice, and a notice never depends on this being shown.
 */
import type { BillingNotice } from './renderer/billingNotices.js';

/** Shell-only IPC, deliberately absent from the public host contract. */
export const BILLING_NOTICE_CHANNEL = 'chrome:billing-notice';

/** A click opens Settings, Account. */
export const BILLING_NOTIFICATION_LINK = 'nekko-agent://settings/account';

export type BillingNotificationKind = 'payment-failed' | 'payment-retries-ended' | 'trial-ending';

const TEXT: Record<BillingNotificationKind, { title: string; body: string }> = {
  'payment-failed': {
    title: 'Payment did not go through',
    body: 'Update your payment method to keep Nekko Cloud Pro. Open Settings, Account.',
  },
  'payment-retries-ended': {
    title: 'Nekko Cloud Pro has ended',
    body: 'The payment could not be taken, so your account is on the Free plan. Your data is kept.',
  },
  'trial-ending': {
    title: 'Your trial ends tomorrow',
    body: 'Add a payment method to keep Pro, or move to the Free plan. Your data is kept.',
  },
};

/** The fixed words for a kind, or null for anything else (a renderer cannot choose its own text). */
export function billingNotificationFor(kind: unknown): { title: string; body: string } | null {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(TEXT, kind)
    ? TEXT[kind as BillingNotificationKind] : null;
}

export interface BillingNotificationContext {
  /** Settings: Desktop notifications and Billing notifications are both on. */
  enabled: boolean;
  /** Notice ids already told on this device. */
  told: ReadonlySet<string>;
}

/** The notices that should notify now. Pure. */
export function decideBillingNotifications(
  notices: readonly Pick<BillingNotice, 'id' | 'kind' | 'severity'>[],
  ctx: BillingNotificationContext,
): { id: string; kind: BillingNotificationKind }[] {
  if (!ctx.enabled) return [];
  const out: { id: string; kind: BillingNotificationKind }[] = [];
  for (const n of notices) {
    if (n.severity !== 'urgent' || ctx.told.has(n.id) || !billingNotificationFor(n.kind)) continue;
    if (out.some((o) => o.id === n.id)) continue;
    out.push({ id: n.id, kind: n.kind as BillingNotificationKind });
  }
  return out;
}

/** Whether billing notifications are on in settings (default on; `desktopNotifications` is the master switch). */
export function billingNotificationsEnabled(settings: { desktopNotifications?: boolean; billingNotifications?: boolean } | null | undefined): boolean {
  return settings?.desktopNotifications !== false && settings?.billingNotifications !== false;
}
