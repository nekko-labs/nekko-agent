// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tellAboutBilling } from './billingNotifications.js';
import { setBillingNotices, type BillingNotice } from './billingNotices.js';

const mk = (over: Partial<BillingNotice>): BillingNotice => ({
  id: 'payment-failed:2027-04-01', kind: 'payment-failed', severity: 'urgent', text: 't', date: null,
  action: 'update-payment-method', dismissible: false, neutralText: 'n', ...over,
});

afterEach(() => { localStorage.clear(); setBillingNotices([]); });

describe('telling about billing', () => {
  it('posts once per notice id, even across passes and restarts of the store', () => {
    const post = vi.fn();
    setBillingNotices([mk({})]);
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('payment-failed', 'payment-failed:2027-04-01');
  });

  it('a new failure with a new id tells again', () => {
    const post = vi.fn();
    setBillingNotices([mk({})]);
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    setBillingNotices([mk({ id: 'payment-failed:2027-05-01' })]);
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not pop one up while the window is in front, and does not tell later either', () => {
    const post = vi.fn();
    setBillingNotices([mk({})]);
    tellAboutBilling({ enabled: true, windowHidden: false, post });
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    expect(post).not.toHaveBeenCalled();
  });

  it('posts nothing when switched off, and tells later when switched on', () => {
    const post = vi.fn();
    setBillingNotices([mk({})]);
    tellAboutBilling({ enabled: false, windowHidden: true, post });
    expect(post).not.toHaveBeenCalled();
    tellAboutBilling({ enabled: true, windowHidden: true, post });
    expect(post).toHaveBeenCalledTimes(1);
  });
});
