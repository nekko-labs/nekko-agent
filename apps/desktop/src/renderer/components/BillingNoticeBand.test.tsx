// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BillingNoticeBand } from './BillingNoticeBand.js';
import { BillingNoticeList } from './cloud/BillingNoticeList.js';
import { resetDismissedBillingNotices, setBillingNotices, type BillingNotice } from '../billingNotices.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mk = (over: Partial<BillingNotice>): BillingNotice => ({
  id: 'payment-failed:2027-04-01', kind: 'payment-failed', severity: 'urgent', text: 'Your last payment did not go through. We try again on 13 March 2027. Update your payment method to keep Pro.',
  date: null, action: 'update-payment-method', dismissible: false, neutralText: 'n', ...over,
});

describe('billing notice band and list', () => {
  let root: Root | undefined;
  afterEach(() => { act(() => root?.unmount()); root = undefined; resetDismissedBillingNotices(); setBillingNotices([]); });
  const mount = (el: React.ReactElement) => {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(el));
    return host;
  };

  it('shows only an urgent notice app-wide, and opens Settings, Account', () => {
    setBillingNotices([mk({ id: 'a', severity: 'info', kind: 'cancels-on', text: 'quiet', dismissible: true })]);
    const open = vi.fn();
    const host = mount(<BillingNoticeBand openAccount={open} />);
    expect(host.textContent).toBe('');
    act(() => setBillingNotices([mk({})]));
    expect(host.querySelector('[data-billing-notice="payment-failed"]')).not.toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('has no Not now on a notice that cannot be dismissed', () => {
    setBillingNotices([mk({ id: 'payment-retries-ended:2027-03-01', kind: 'payment-retries-ended' })]);
    const host = mount(<BillingNoticeBand openAccount={() => {}} />);
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open account']);
  });

  it('Not now hides a dismissible urgent notice', () => {
    setBillingNotices([mk({ id: 'trial-ending:2027-03-11', kind: 'trial-ending', dismissible: true })]);
    const host = mount(<BillingNoticeBand openAccount={() => {}} />);
    const notNow = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Not now')!;
    act(() => notNow.click());
    expect(host.textContent).toBe('');
  });

  it('the list is a polite status region, runs the action and offers dismiss only where safe', () => {
    const onAction = vi.fn();
    const host = mount(<BillingNoticeList onAction={onAction} notices={[mk({}), mk({ id: 'c', kind: 'cancels-on', severity: 'info', action: 'resume', dismissible: true, text: 'ends' })]} />);
    expect(host.querySelector('[role="status"][aria-live="polite"]')).not.toBeNull();
    const rows = host.querySelectorAll('.billing-notice');
    expect([...rows[0].querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Update payment method']);
    expect([...rows[1].querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Resume', 'Dismiss']);
    act(() => rows[0].querySelector<HTMLButtonElement>('button')!.click());
    expect(onAction).toHaveBeenCalledWith('update-payment-method', expect.objectContaining({ kind: 'payment-failed' }));
  });
});
