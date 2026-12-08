// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tellAboutBilling } from './billingNotifications.js';
import { setBillingNotices, type BillingNotice } from './billingNotices.js';

const mk = (over: Partial<BillingNotice>): BillingNotice => ({
  id: 'payment-failed:2027-04-01', kind: 'payment-failed', severity: 'urgent', text: 't', date: null,
  action: 'update-payment-method', dismissible: false, neutralText: 'n', ...over,
});

afterEach(() => { setBillingNotices([]); });

/** A tiny stand-in for the settings the hook keeps the told ids in. */
function world() {
  let told: string[] = [];
  const post = vi.fn();
  const pass = (o: { enabled?: boolean; windowHidden?: boolean } = {}) =>
    tellAboutBilling({ enabled: true, windowHidden: true, ...o, told, post, remember: (ids) => { told = ids; } });
  return { post, pass, told: () => told };
}

describe('telling about billing', () => {
  it('posts once per notice id, across passes and restarts', () => {
    const w = world();
    setBillingNotices([mk({})]);
    w.pass();
    w.pass();
    expect(w.post).toHaveBeenCalledTimes(1);
    expect(w.post).toHaveBeenCalledWith('payment-failed', 'payment-failed:2027-04-01');
    expect(w.told()).toEqual(['payment-failed:2027-04-01']);
  });

  it('a new failure with a new id tells again', () => {
    const w = world();
    setBillingNotices([mk({})]);
    w.pass();
    setBillingNotices([mk({ id: 'payment-failed:2027-05-01' })]);
    w.pass();
    expect(w.post).toHaveBeenCalledTimes(2);
  });

  it('does not pop one up while the window is in front, and does not tell later either', () => {
    const w = world();
    setBillingNotices([mk({})]);
    w.pass({ windowHidden: false });
    w.pass();
    expect(w.post).not.toHaveBeenCalled();
    expect(w.told()).toHaveLength(1);
  });

  it('posts nothing when switched off, and tells later when switched on', () => {
    const w = world();
    setBillingNotices([mk({})]);
    w.pass({ enabled: false });
    expect(w.post).not.toHaveBeenCalled();
    expect(w.told()).toEqual([]);
    w.pass();
    expect(w.post).toHaveBeenCalledTimes(1);
  });

  it('keeps at most 99 ids', () => {
    const w = world();
    for (let i = 0; i < 120; i++) { setBillingNotices([mk({ id: 'payment-failed:' + i })]); w.pass(); }
    expect(w.told().length).toBe(99);
  });
});
