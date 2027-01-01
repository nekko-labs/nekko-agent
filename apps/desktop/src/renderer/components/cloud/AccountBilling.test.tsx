// @vitest-environment jsdom
// Plan and billing in every state, with the pretend account of Settings > Developer
// (its amounts are made up: no real prices in the public repo).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountBilling } from './AccountBilling.js';
import { BillingApi, type BillingAccount, type BillingRequest, type ChangePreview } from './billingApi.js';
import { createFakeBilling, fakeBillingStatus, type BillingState } from './fakeBilling.js';
import { rawBillingNotices, setBillingNotices } from '../../billingNotices.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../../cloudApiHelper.js', () => ({ cloudApi: vi.fn() }));
import { cloudApi } from '../../cloudApiHelper.js';
const realApi = cloudApi as unknown as ReturnType<typeof vi.fn>;

const openPath = vi.fn();
let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  Element.prototype.scrollIntoView = () => {};
  (window as unknown as { nekko: object }).nekko = { openPath, cloudReferral: async () => null };
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host.remove(); setBillingNotices([]); });

// Each act applies what came back; the next one lets what that asked for come back too.
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { for (let k = 0; k < 4; k++) await new Promise((r) => setTimeout(r, 0)); }); };
const calls: [string, string, unknown][] = [];
async function show(state: BillingState, wrap?: (r: BillingRequest) => BillingRequest) {
  calls.length = 0;
  const fake = createFakeBilling(state, Date.now, 0);
  const request = ((m: 'GET', p: string, b: unknown) => { calls.push([m, p, b]); return (wrap ? wrap(fake) : fake)(m, p, b); }) as BillingRequest;
  root = createRoot(host);
  await act(async () => root!.render(<BillingApi.Provider value={{ request, pretend: true }}><AccountBilling status={fakeBillingStatus(state !== 'billingFree')} /></BillingApi.Provider>));
  await settle();
}
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => (el as HTMLElement).click()); await settle(); };
const radio = (text: string) => [...host.querySelectorAll('[role=radio]')].find((r) => r.textContent === text);
const banner = () => host.querySelector<HTMLElement>('.settings-banner')!;
const card = (id: string) => host.querySelector(`[data-card="${id}"]`);

describe('Plan and billing', () => {
  it('says it is loading until the account answers, and lets you try again when it does not', async () => {
    let fail = true;
    await show('billingActive', (r) => ((m: 'GET', p: string, b: unknown) => (fail && p.endsWith('/account') ? Promise.reject(new Error('offline')) : r(m, p, b))) as BillingRequest);
    expect(host.textContent).toContain('Could not load your plan');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('offline');
    fail = false;
    await press([...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again'));
    expect(banner().textContent).toContain('Active');
  });

  it('asks for the interval you picked, changes nothing until you confirm, and bills the switch', async () => {
    await show('billingActive');
    expect(host.querySelectorAll('[data-testid="billing-invoices-list"] li')).toHaveLength(3);
    await press(radio('Yearly'));
    // The API reads `interval`; without it every preview was for monthly.
    expect(calls.find(([, p]) => p.endsWith('/change/preview'))?.[2]).toEqual({ interval: 'year' });
    expect(q('billing-change-preview')!.textContent).toMatch(/Starts today\..*comes off the first year\. You pay \$/);
    expect(calls.some(([, p]) => p === '/v1/billing/change')).toBe(false);
    await press(q('billing-change-cancel'));
    expect(q('billing-change-preview')).toBeNull();
    await press(radio('Yearly'));
    await press(q('billing-change-confirm'));
    expect(radio('Yearly')!.getAttribute('aria-checked')).toBe('true');
    expect(q('billing-price-display')!.textContent).toContain('each year, next on');
    expect(host.querySelectorAll('[data-testid="billing-invoices-list"] li')).toHaveLength(4);
    // Back to monthly waits for the year to end.
    await press(radio('Monthly'));
    expect(q('billing-change-preview')!.textContent).toContain('You stay on yearly until');
  });

  it('shows the yearly upgrade total supplied by the service without recalculating tax', async () => {
    await show('billingActive', (r) => (async (m, p, b) => p.endsWith('/change/preview')
      ? { ...await r<ChangePreview>(m, p, b), immediateChargeMinor: 1131 }
      : r(m, p, b)) as BillingRequest);
    await press(radio('Yearly'));
    const total = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'usd' }).format(11.31);
    expect(q('billing-change-preview')?.textContent).toContain(`You pay ${total} now.`);
  });

  it('cancels after asking, rests the banner, and takes it back from there', async () => {
    await show('billingActive');
    await press(q('billing-cancel'));
    expect(calls.some(([, p]) => p.endsWith('/cancel'))).toBe(false);
    await press(q('billing-cancel-confirm-btn'));
    expect(banner().dataset.tone).toBe('rest');
    expect(banner().querySelector('[data-eyes]')!.getAttribute('data-eyes')).toBe('shut');
    expect(q('billing-cancel')).toBeNull();
    expect(radio('Yearly')).toBeUndefined();
    await press(q('billing-resume'));
    expect(banner().dataset.tone).toBe('plan');
  });

  it('a card added in a trial turns the green days into days of the trial', async () => {
    await show('billingTrial');
    const days = (kind?: string) => host.querySelectorAll(`.trial-days > ${kind ? `[data-day="${kind}"]` : 'i'}`).length;
    expect(banner().textContent).toContain('10 days left to try');
    expect([days(), days('bonus')]).toEqual([21, 7]);
    await press(q('billing-add-pm-btn'));
    await press(card('mastercard-success'));
    expect(banner().textContent).toContain('17 days left to try');
    expect([days(), days('bonus')]).toEqual([21, 0]);
    expect(host.querySelector('.pay-card')!.textContent).toContain('4444');
    expect(host.textContent).toContain('None yet. Your first comes when the trial ends.');
  });

  it('a declined card shakes and says so; a good one brings a failed plan back', async () => {
    await show('billingFailed');
    expect(banner().dataset.tone).toBe('alert');
    await press(q('billing-update-pm'));
    await press(card('visa-declines'));
    expect(card('visa-declines')!.hasAttribute('data-declined')).toBe(true);
    expect(host.querySelector('[role=alert]')!.textContent).toContain('declined');
    await press(card('amex-success'));
    expect(banner().dataset.tone).toBe('plan');
    expect(host.querySelector('.pay-choices')).toBeNull();
  });

  it('starts a trial from no plan, and shows an ended one without an offer it cannot keep', async () => {
    await show('billingFree');
    expect(banner().textContent).toContain('You are on the Free plan');
    expect(q('trial-start-step')).toBeTruthy();
    expect(q('billing-invoices')).toBeNull();
    act(() => root!.unmount());
    await show('billingEnded');
    expect(banner().textContent).toContain('Your plan has ended');
    // One trial per account: the API refuses a second.
    expect(q('trial-start-step')).toBeNull();
    expect(q('billing-pay')).toBeNull();
  });

  it.each(['none', 'canceled'])('shows the retry-ended notice in the banner when status is %s', async (status) => {
    await show('billingFree', (r) => (async (m, p, b) => p.endsWith('/account')
      ? { ...await r<BillingAccount>(m, p, b), status, notices: [{
        id: 'payment-retries-ended:2027-03-01', kind: 'payment-retries-ended', severity: 'urgent',
        dismissible: false, action: 'view-plan', date: '2027-03-01', text: 'Payment retries ended.', neutralText: '',
      }] }
      : r(m, p, b)) as BillingRequest);
    expect(banner().textContent).toContain('Your plan has ended');
    expect(banner().textContent).toContain('We could not take your payment.');
    expect(q('trial-start-step')).toBeNull();
    expect(host.textContent).not.toContain('Payment retries ended.'); // The banner already says it.
  });

  it('reads the account again after saving billing details, as the answer is not one', async () => {
    await show('billingActive');
    await press(q('billing-details-edit'));
    await act(async () => { (q('billing-details-form') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(banner().textContent).toContain('Active');
    expect(q('billing-details')!.textContent).toContain('Alex Rivera');
  });

  it('keeps the pretend account out of the real one’s notices and requests', async () => {
    setBillingNotices([{ id: 'x', kind: 'method-expiring', severity: 'info', text: 'Real', date: null, action: 'view-plan', dismissible: true, neutralText: '' }]);
    await show('billingFailed');
    expect(rawBillingNotices().map((n) => n.text)).toEqual(['Real']);
    expect(host.textContent).not.toContain('Real');
    expect(realApi).not.toHaveBeenCalled();
  });
});
