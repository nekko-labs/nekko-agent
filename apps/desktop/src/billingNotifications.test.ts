import { describe, expect, it } from 'vitest';
import {
  BILLING_NOTIFICATION_LINK, billingNotificationFor, billingNotificationsEnabled, decideBillingNotifications,
} from './billingNotifications.js';

const n = (id: string, kind: string, severity: 'info' | 'warning' | 'urgent') => ({ id, kind, severity });

describe('billing notifications policy', () => {
  it('notifies for the three urgent kinds, once per id', () => {
    const notices = [n('payment-failed:a', 'payment-failed', 'urgent'), n('payment-retries-ended:b', 'payment-retries-ended', 'urgent'), n('trial-ending:c', 'trial-ending', 'urgent')];
    expect(decideBillingNotifications(notices, { enabled: true, told: new Set() }).map((d) => d.kind)).toEqual(['payment-failed', 'payment-retries-ended', 'trial-ending']);
    expect(decideBillingNotifications(notices, { enabled: true, told: new Set(['payment-failed:a', 'trial-ending:c']) }).map((d) => d.id)).toEqual(['payment-retries-ended:b']);
  });

  it('stays quiet for info and warning notices and unknown kinds', () => {
    const notices = [n('x', 'trial-ending', 'warning'), n('y', 'cancels-on', 'info'), n('z', 'method-expiring', 'urgent'), n('w', 'renewal-coming', 'info')];
    expect(decideBillingNotifications(notices, { enabled: true, told: new Set() })).toEqual([]);
  });

  it('is off when switched off, and only the master switch and its own switch matter', () => {
    const notices = [n('a', 'payment-failed', 'urgent')];
    expect(decideBillingNotifications(notices, { enabled: false, told: new Set() })).toEqual([]);
    expect(billingNotificationsEnabled({})).toBe(true);
    expect(billingNotificationsEnabled({ billingNotifications: false })).toBe(false);
    expect(billingNotificationsEnabled({ desktopNotifications: false })).toBe(false);
    expect(billingNotificationsEnabled(null)).toBe(true);
  });

  it('has fixed words and opens Settings, Account', () => {
    expect(billingNotificationFor('payment-failed')).toEqual({ title: 'Payment did not go through', body: 'Update your payment method to keep Nekko Cloud Pro. Open Settings, Account.' });
    expect(billingNotificationFor('payment-retries-ended')?.title).toBe('Nekko Cloud Pro has ended');
    expect(billingNotificationFor('trial-ending')?.title).toBe('Your trial ends tomorrow');
    expect(billingNotificationFor('toString')).toBeNull();
    expect(billingNotificationFor({ title: 'x' })).toBeNull();
    expect(BILLING_NOTIFICATION_LINK).toBe('nekko-agent://settings/account');
  });

  it('carries no amount', () => {
    for (const k of ['payment-failed', 'payment-retries-ended', 'trial-ending']) {
      const t = billingNotificationFor(k)!;
      expect(`${t.title} ${t.body}`).not.toMatch(/[$€£]|\d/);
    }
  });
});
