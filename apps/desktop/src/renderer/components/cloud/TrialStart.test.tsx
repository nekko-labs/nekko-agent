// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TrialStart, type TrialStartBilling } from './TrialStart.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../cloudApiHelper.js', () => ({ cloudApi: vi.fn() }));
import { cloudApi } from '../../cloudApiHelper.js';
const api = cloudApi as ReturnType<typeof vi.fn>;
const openPath = vi.fn();

// Placeholder numbers only.
const billing: TrialStartBilling = {
  mode: 'simulated', requiresWithdrawalWaiver: false, wallets: ['apple_pay', 'google_pay'],
  prices: { monthly: 100, yearly: 1000, currency: 'usd' }, display: null,
  trialDays: 7, trialDaysWithMethod: 10, earlyCardBonusDays: 3,
};

const setReduce = (reduce: boolean) => { window.matchMedia = vi.fn(() => ({ matches: reduce })) as unknown as typeof window.matchMedia; };
let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  api.mockImplementation(route(() => Promise.resolve({})));
  (window as unknown as { nekko: object }).nekko = { openPath };
  // Reduce Motion is on unless a test turns it off: the beat after Started is skipped.
  setReduce(true);
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => { act(() => root?.unmount()); root = undefined; host.remove(); });

const render = (b: TrialStartBilling = billing, onDone = async () => {}) => {
  root = createRoot(host);
  act(() => root!.render(<TrialStart billing={b} email="me@example.com" onDone={onDone} />));
};
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tickAge = () => click(q('trial-age-confirm').querySelector('input')!);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const selectCountry = async (code: string) => {
  act(() => {
    const sel = q('trial-country-select') as HTMLSelectElement;
    sel.value = code;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
};
// The read-only price preview asked once a country is chosen (placeholder numbers).
const preview = (path: string) => {
  const country = new URL(path, 'https://x.test').searchParams.get('country');
  const incl = country === 'DE' || country === 'GB';
  const one = (n: number) => ({ amountMinor: incl ? Math.round(n * 1.2) : n, currency: 'usd', taxIncluded: incl, taxLabel: incl ? 'incl. tax' : '' });
  return { country, display: { monthly: one(100), yearly: one(1000) } };
};
const route = (post: () => Promise<unknown>) => (method: string, path: string) => (method === 'GET' ? Promise.resolve(preview(path)) : post());
const posts = () => api.mock.calls.filter((c) => c[0] === 'POST');

describe('desktop trial start', () => {
  it('headline shows the API days, the account and both choices with the computed saving', async () => {
    render();
    expect(q('trial-headline').textContent).toBe('Try Nekko Cloud free for 10 days');
    expect(host.textContent).toContain('For me@example.com');
    expect(host.textContent).toContain('$1.00 / month');
    expect(host.textContent).toContain('$10.00 / year, save 17%');
    expect(host.querySelector('[role=radio][aria-checked=true]')?.textContent).toContain('Monthly');
  });

  it('the terms line follows the chosen interval', async () => {
    render();
    expect(q('trial-terms').textContent).toContain('renewing every month');
    click([...host.querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Yearly'))!);
    expect(q('trial-terms').textContent).toContain('renewing every year');
    expect(q('trial-terms').textContent).toContain('$10.00 / year');
  });

  it('country selector starts on the placeholder; has 249+ options', async () => {
    render();
    const sel = q('trial-country-select') as HTMLSelectElement;
    expect(sel.value).toBe('');
    expect(sel.options[0].text).toBe('Choose your billing country');
    // placeholder + 249 ISO codes
    expect(sel.options.length).toBeGreaterThanOrEqual(250);
    // Spot-check a few codes.
    const codes = new Set([...sel.options].map((o) => o.value));
    for (const code of ['DE', 'GB', 'US', 'JP', 'AU', 'FR', 'BR', 'IN']) {
      expect(codes.has(code)).toBe(true);
    }
  });

  it('country label text matches the shared constant', async () => {
    render();
    expect(q('trial-country-label').textContent).toContain('Billing country');
  });

  it('payment buttons are disabled until age AND country are both provided', async () => {
    render();
    // Age alone is not enough.
    tickAge();
    expect((q('trial-use-card') as HTMLButtonElement).disabled).toBe(true);
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    // Country too.
    await selectCountry('US');
    expect((q('trial-use-card') as HTMLButtonElement).disabled).toBe(false);
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(false);
  });

  it('picking a DE country shows the waiver checkbox; picking US hides it', async () => {
    render();
    expect(q('trial-withdrawal-waiver')).toBeNull();
    await selectCountry('DE');
    expect(q('trial-withdrawal-waiver')).not.toBeNull();
    await selectCountry('US');
    expect(q('trial-withdrawal-waiver')).toBeNull();
  });

  it('wallets are one button that opens the website step; nothing starts here', async () => {
    render();
    expect((q('trial-browser') as HTMLButtonElement).disabled).toBe(true);
    tickAge();
    await selectCountry('US');
    click([...host.querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Yearly'))!);
    click(q('trial-browser'));
    expect(openPath).toHaveBeenCalledWith('https://app.nekkoagent.com/account?start=trial&interval=year');
    expect(posts()).toHaveLength(0);
  });

  it('no browser button when the API offers no wallets', async () => {
    render({ ...billing, wallets: [] });
    expect(q('trial-browser')).toBeNull();
  });

  it('a test card starts the trial with the interval, the method and buyerCountry', async () => {
    api.mockImplementation(route(()=> Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, paymentMethod: { brand: 'Mastercard', last4: '4444', wallet: null } })));
    render();
    tickAge();
    await selectCountry('US');
    click(q('trial-use-card'));
    click([...q('trial-card-panel').querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Mastercard'))!);
    click(q('trial-card-start'));
    await flush();
    expect(api).toHaveBeenCalledWith('POST', '/v1/billing/trial', {
      interval: 'month', ageConfirmed: true, method: 'mastercard-success', buyerCountry: 'US',
    });
    expect(q('trial-started').textContent).toContain('Free until Jan 11, 2027.');
    expect(q('trial-started').textContent).toContain('Mastercard ending in 4444 will be charged');
  });

  it('start without a card sends no method and includes buyerCountry', async () => {
    api.mockImplementation(route(()=> Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null })));
    render();
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    tickAge();
    await selectCountry('CA');
    click(q('trial-no-card'));
    await flush();
    expect(posts()[0][2]).toEqual({ interval: 'month', ageConfirmed: true, buyerCountry: 'CA' });
    expect(q('trial-started').textContent).toContain('Add a payment method');
  });

  it('the waiver gates the buttons and is sent with the EU country', async () => {
    api.mockImplementation(route(()=> Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null })));
    render();
    tickAge();
    await selectCountry('DE');
    // Waiver box is now visible; buttons still disabled until waiver is ticked.
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    click(q('trial-withdrawal-waiver').querySelector('input')!);
    click(q('trial-no-card'));
    await flush();
    expect(posts()[0][2]).toMatchObject({ withdrawalWaiver: true, buyerCountry: 'DE' });
  });

  it('server-required waiver (requiresWithdrawalWaiver: true) shows waiver immediately', async () => {
    api.mockImplementation(route(()=> Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null })));
    render({ ...billing, requiresWithdrawalWaiver: true });
    // Waiver box visible before any country selection.
    expect(q('trial-withdrawal-waiver')).not.toBeNull();
    tickAge();
    await selectCountry('US');
    // Waiver still required (server-required; not dependent on selected country).
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    click(q('trial-withdrawal-waiver').querySelector('input')!);
    click(q('trial-no-card'));
    await flush();
    expect(posts()[0][2].withdrawalWaiver).toBe(true);
  });

  it('a declined card says so and keeps the choices', async () => {
    api.mockImplementation(route(() => Promise.reject(new Error('payment-method-declined'))));
    render();
    tickAge();
    await selectCountry('US');
    click(q('trial-use-card'));
    click(q('trial-card-start'));
    await flush();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('declined');
    expect(q('trial-card-panel')).not.toBeNull();
    expect((q('trial-card-start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('choosing a country shows its tax-inclusive prices in the choices and the terms line', async () => {
    render();
    expect(host.textContent).toContain('$1.00 / month');
    await selectCountry('DE');
    expect(api).toHaveBeenCalledWith('GET', '/v1/billing/plans?country=DE');
    expect(host.textContent).toContain('$1.20 / month incl. tax');
    expect(q('trial-terms').textContent).toContain('$1.20 / month incl. tax');
    await selectCountry('US');
    expect(host.textContent).toContain('$1.00 / month');
    expect(host.textContent).not.toContain('incl. tax');
  });

  it('in the EU/EEA/UK the buttons stay locked until the prices have arrived, and a failure keeps them locked', async () => {
    api.mockImplementation((method: string) => (method === 'GET' ? Promise.reject(new Error('offline')) : Promise.resolve({})));
    render();
    tickAge();
    await selectCountry('FR');
    click(q('trial-withdrawal-waiver').querySelector('input')!);
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    expect(q('trial-price-retry')).not.toBeNull();
    api.mockImplementation(route(() => Promise.resolve({})));
    click(q('trial-price-retry'));
    await flush();
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(false);
  });

  it('outside the region a failed price lookup does not block', async () => {
    api.mockImplementation((method: string) => (method === 'GET' ? Promise.reject(new Error('offline')) : Promise.resolve({})));
    render();
    tickAge();
    await selectCountry('US');
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a 422 for the waiver (the method country asked) shows the waiver box and the retry sends it', async () => {
    let first = true;
    api.mockImplementation((method: string, path: string) => {
      if (method === 'GET') return Promise.resolve(preview(path));
      if (first) { first = false; return Promise.reject(new Error('withdrawal-waiver-required')); }
      return Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null });
    });
    render();
    tickAge();
    await selectCountry('US');
    expect(q('trial-withdrawal-waiver')).toBeNull();
    click(q('trial-no-card'));
    await flush();
    expect(q('trial-withdrawal-waiver')).not.toBeNull();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('waiver');
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    click(q('trial-withdrawal-waiver').querySelector('input')!);
    click(q('trial-no-card'));
    await flush();
    expect(posts()[1][2]).toMatchObject({ buyerCountry: 'US', withdrawalWaiver: true });
  });

  it('the country picker is a labelled native select', () => {
    render();
    expect(q('trial-country-label').contains(q('trial-country-select'))).toBe(true);
    expect((q('trial-country-select') as HTMLSelectElement).value).toBe('');
  });
});

describe('desktop trial step motion and focus', () => {
  const ready = async () => { tickAge(); await selectCountry('US'); };

  it('pressing says Starting, switches every button off and a second press sends nothing', async () => {
    let release!: (v: unknown) => void;
    const gate = new Promise((r) => { release = r; });
    api.mockImplementation(route(() => gate.then(() => ({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, paymentMethod: null }))));
    render();
    await ready();
    click(q('trial-no-card'));
    click(q('trial-no-card'));
    await flush();
    expect(posts()).toHaveLength(1);
    expect(q('trial-no-card').textContent).toContain('Starting');
    expect(q('trial-no-card').getAttribute('aria-busy')).toBe('true');
    expect((q('trial-use-card') as HTMLButtonElement).disabled).toBe(true);
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    release(undefined);
    await flush();
    expect(q('trial-started')).not.toBeNull();
  });

  it('on success focus moves to the confirmation headline', async () => {
    api.mockImplementation(route(() => Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null })));
    render();
    await ready();
    click(q('trial-no-card'));
    await flush();
    expect(document.activeElement).toBe(q('trial-started').querySelector('p'));
  });

  it('with motion on, the button says Started for a beat before the confirmation', async () => {
    setReduce(false);
    api.mockImplementation(route(() => Promise.resolve({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null })));
    render();
    await ready();
    click(q('trial-no-card'));
    await flush();
    expect(q('trial-no-card').textContent).toContain('Started');
    expect(host.querySelector('[data-testid="trial-started"]')).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(q('trial-started')).not.toBeNull();
  });

  it('declined: the message takes focus, the button comes back and the choices are kept', async () => {
    api.mockImplementation(route(() => Promise.reject(new Error('payment-method-declined'))));
    render();
    click([...host.querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Yearly'))!);
    await ready();
    click(q('trial-use-card'));
    click(q('trial-card-start'));
    await flush();
    const alert = host.querySelector('[role=alert]') as HTMLElement;
    expect(alert.textContent).toContain('declined');
    expect(document.activeElement).toBe(alert);
    expect(q('trial-card-start').textContent).toBe('Start free trial');
    expect((q('trial-card-start') as HTMLButtonElement).disabled).toBe(false);
    expect(host.querySelector('[role=radio][aria-checked=true]')?.textContent).toContain('Yearly');
    expect((q('trial-country-select') as HTMLSelectElement).value).toBe('US');
  });
});
