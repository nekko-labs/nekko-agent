// @vitest-environment jsdom
// Plan and billing in every state, with the pretend account of Settings > Developer
// (its amounts are made up: no real prices in the public repo).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountBilling } from './AccountBilling.js';
import { BillingApi, type BillingRequest } from './billingApi.js';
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
    expect(q('billing-price-display')!.textContent).toContain('each year');
    expect(q('billing-upcoming')!.textContent).toMatch(/^Next charge: \$10 on /);
    expect(host.querySelectorAll('[data-testid="billing-invoices-list"] li')).toHaveLength(4);
    // Back to monthly waits for the year to end.
    await press(radio('Monthly'));
    expect(q('billing-change-preview')!.textContent).toContain('You stay on yearly until');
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

  it('shows the total the service will charge, tax included, beside the price', async () => {
    await show('billingActive', (r) => (async (m: 'GET', p: string, b: unknown) => {
      const a = await r<Record<string, unknown>>(m, p, b);
      if (p.endsWith('/change/preview')) return { ...a, immediateChargeMinor: 1190, taxMinor: 190 };
      return p.endsWith('/account') ? { ...a, upcomingInvoice: { subtotalMinor: 100, taxMinor: 19, totalMinor: 119, currency: 'usd', date: '2027-02-01T00:00:00Z' } } : a;
    }) as BillingRequest);
    expect(q('billing-upcoming')!.textContent).toContain('$1.19');
    await press(radio('Yearly'));
    expect(q('billing-change-preview')!.textContent).toContain('You pay $11.90 now, tax included.');
    expect(q('billing-upcoming')).toBeNull();
  });

  it('asks for a new quote when the billing details change under an open one', async () => {
    let hold: (() => void) | null = null, quotes = 0;
    await show('billingActive', (r) => (async (m: 'GET', p: string, b: unknown) => {
      const a = await r<object>(m, p, b);
      if (!p.endsWith('/change/preview')) return a;
      if (++quotes === 1) return { ...a, immediateChargeMinor: 1000, taxMinor: 0 };
      await new Promise<void>((done) => { hold = done; });
      return { ...a, immediateChargeMinor: 1190, taxMinor: 190 };
    }) as BillingRequest);
    await press(radio('Yearly'));
    expect(q('billing-change-preview')!.textContent).toContain('You pay $10');
    await press(q('billing-details-edit'));
    await act(async () => { (q('billing-details-form') as HTMLFormElement).requestSubmit(); });
    await settle();
    // The old amount is gone and can't be confirmed while the new one is on its way.
    expect(quotes).toBeGreaterThan(1);
    expect(q('billing-change-preview')!.textContent).not.toContain('You pay');
    expect((q('billing-change-confirm') as HTMLButtonElement).disabled).toBe(true);
    hold!();
    await settle();
    expect(q('billing-change-preview')!.textContent).toContain('You pay $11.90 now, tax included.');
    expect((q('billing-change-confirm') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the new total instead of charging one that was not shown', async () => {
    let total = 1000;
    const sent: unknown[] = [];
    await show('billingActive', (r) => (async (m: 'GET', p: string, b: unknown) => {
      if (p.endsWith('/change')) { sent.push(b); if ((b as { expectedChargeMinor: number }).expectedChargeMinor !== 1190) { total = 1190; throw new Error('quote-changed'); } return {}; }
      const a = await r<object>(m, p, b);
      return p.endsWith('/change/preview') ? { ...a, immediateChargeMinor: total, taxMinor: total - 1000 } : a;
    }) as BillingRequest);
    await press(radio('Yearly'));
    await press(q('billing-change-confirm'));
    expect(sent).toMatchObject([{ interval: 'year', expectedChargeMinor: 1000 }]);
    expect(host.querySelector('[role=alert]')!.textContent).toContain('nothing was charged');
    expect(q('billing-change-preview')!.textContent).toContain('You pay $11.90 now');
    await press(q('billing-change-confirm'));
    expect(sent[1]).toMatchObject({ expectedChargeMinor: 1190 });
  });

  it('says a new total could not be read, and lets you ask again', async () => {
    let down = false;
    await show('billingActive', (r) => (async (m: 'GET', p: string, b: unknown) => {
      if (p.endsWith('/change')) { down = true; throw new Error('quote-changed'); }
      if (down && p.endsWith('/change/preview')) throw new Error('offline');
      return r(m, p, b);
    }) as BillingRequest);
    await press(radio('Yearly'));
    await press(q('billing-change-confirm'));
    expect(q('billing-change-preview')!.textContent).toContain('offline');
    expect(q('billing-change-preview')!.textContent).not.toContain('Check the new one');
    down = false;
    await press(q('billing-change-retry'));
    expect(q('billing-change-preview')!.textContent).toContain('You pay $');
    expect(q('billing-change-retry')).toBeNull();
  });

  it('offers a trial the service says is there, whatever an old notice says', async () => {
    const notice = { id: 'payment-retries-ended:1', kind: 'payment-retries-ended', severity: 'urgent', text: '', date: null, action: 'view-plan', dismissible: false };
    await show('billingFree', (r) => (async (m: 'GET', p: string, b: unknown) => ({ ...(await r<object>(m, p, b)), ...(p.endsWith('/account') ? { trialAvailable: true, notices: [notice] } : {}) })) as BillingRequest);
    expect(q('trial-start-step')).toBeTruthy();
  });

  it('hides the next charge when the account cannot be read after saving details', async () => {
    let saved = false;
    await show('billingActive', (r) => (async (m: string, p: string, b: unknown) => {
      if (saved && p.endsWith('/account')) throw new Error('offline');
      if (m === 'PUT') saved = true;
      return r(m as 'GET', p, b);
    }) as BillingRequest);
    expect(q('billing-upcoming')).toBeTruthy();
    await press(q('billing-details-edit'));
    await act(async () => { (q('billing-details-form') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(q('billing-upcoming')).toBeNull();
  });

  it('drops the old quote even when the account cannot be read after saving details', async () => {
    let saved = false;
    await show('billingActive', (r) => (async (m: 'GET', p: string, b: unknown) => {
      if (saved && p.endsWith('/account')) throw new Error('offline');
      if (m as string === 'PUT') saved = true;
      const a = await r<object>(m, p, b);
      return p.endsWith('/change/preview') ? { ...a, immediateChargeMinor: saved ? 1190 : 1000, taxMinor: saved ? 190 : 0 } : a;
    }) as BillingRequest);
    await press(radio('Yearly'));
    await press(q('billing-details-edit'));
    await act(async () => { (q('billing-details-form') as HTMLFormElement).requestSubmit(); });
    await settle();
    expect(q('billing-change-preview')!.textContent).toContain('You pay $11.90 now, tax included.');
  });

  it('calls a plan ended from the notice when an older service does not say the trial is used', async () => {
    const notice = { id: 'payment-retries-ended:1', kind: 'payment-retries-ended', severity: 'urgent', text: '', date: null, action: 'view-plan', dismissible: false };
    await show('billingFree', (r) => (async (m: 'GET', p: string, b: unknown) => ({ ...(await r<object>(m, p, b)), ...(p.endsWith('/account') ? { notices: [notice] } : {}) })) as BillingRequest);
    expect(banner().textContent).toContain('We could not take your payment');
    expect(q('trial-start-step')).toBeNull();
  });

  it('offers no trial to someone whose plan was given to them', async () => {
    await show('billingFree', (r) => (async (m: 'GET', p: string, b: unknown) => ({ ...(await r<object>(m, p, b)), ...(p.endsWith('/account') ? { plan: 'pro', trialAvailable: false } : {}) })) as BillingRequest);
    // The app's own copy of the plan can still say free.
    expect(banner().textContent).toContain('Nekko Cloud Pro');
    expect(banner().textContent).toContain('Active');
    expect(q('trial-start-step')).toBeNull();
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
