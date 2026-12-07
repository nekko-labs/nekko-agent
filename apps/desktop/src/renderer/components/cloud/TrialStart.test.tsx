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

let root: Root | undefined;
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { nekko: object }).nekko = { openPath };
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
const flush = () => act(async () => { await Promise.resolve(); });

describe('desktop trial start', () => {
  it('headline shows the API days, the account and both choices with the computed saving', () => {
    render();
    expect(q('trial-headline').textContent).toBe('Try Nekko Cloud free for 10 days');
    expect(host.textContent).toContain('For me@example.com');
    expect(host.textContent).toContain('$1.00 / month');
    expect(host.textContent).toContain('$10.00 / year, save 17%');
    expect(host.querySelector('[role=radio][aria-checked=true]')?.textContent).toContain('Monthly');
  });

  it('the terms line follows the chosen interval', () => {
    render();
    expect(q('trial-terms').textContent).toContain('renewing every month');
    click([...host.querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Yearly'))!);
    expect(q('trial-terms').textContent).toContain('renewing every year');
    expect(q('trial-terms').textContent).toContain('$10.00 / year');
  });

  it('wallets are one button that opens the website step; nothing starts here', () => {
    render();
    expect((q('trial-browser') as HTMLButtonElement).disabled).toBe(true);
    tickAge();
    click([...host.querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Yearly'))!);
    click(q('trial-browser'));
    expect(openPath).toHaveBeenCalledWith('https://nekkoagent.com/account?start=trial&interval=year');
    expect(api).not.toHaveBeenCalled();
  });

  it('no browser button when the API offers no wallets', () => {
    render({ ...billing, wallets: [] });
    expect(q('trial-browser')).toBeNull();
  });

  it('a test card starts the trial with the interval and the method', async () => {
    api.mockResolvedValue({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, paymentMethod: { brand: 'Mastercard', last4: '4444', wallet: null } });
    render();
    tickAge();
    click(q('trial-use-card'));
    click([...q('trial-card-panel').querySelectorAll('[role=radio]')].find((e) => e.textContent?.includes('Mastercard'))!);
    click(q('trial-card-start'));
    await flush();
    expect(api).toHaveBeenCalledWith('POST', '/v1/billing/trial', { interval: 'month', ageConfirmed: true, method: 'mastercard-success' });
    expect(q('trial-started').textContent).toContain('Free until Jan 11, 2027.');
    expect(q('trial-started').textContent).toContain('Mastercard ending in 4444 will be charged');
  });

  it('start without a card sends no method', async () => {
    api.mockResolvedValue({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null });
    render();
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    tickAge();
    click(q('trial-no-card'));
    await flush();
    expect(api.mock.calls[0][2]).toEqual({ interval: 'month', ageConfirmed: true });
    expect(q('trial-started').textContent).toContain('Add a payment method');
  });

  it('the waiver gates the buttons and is sent', async () => {
    api.mockResolvedValue({ trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null });
    render({ ...billing, requiresWithdrawalWaiver: true });
    tickAge();
    expect((q('trial-no-card') as HTMLButtonElement).disabled).toBe(true);
    click(q('trial-withdrawal-waiver').querySelector('input')!);
    click(q('trial-no-card'));
    await flush();
    expect(api.mock.calls[0][2].withdrawalWaiver).toBe(true);
  });

  it('a declined card says so and keeps the choices', async () => {
    api.mockRejectedValue(new Error('payment-method-declined'));
    render();
    tickAge();
    click(q('trial-use-card'));
    click(q('trial-card-start'));
    await flush();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('declined');
    expect(q('trial-card-panel')).not.toBeNull();
    expect((q('trial-card-start') as HTMLButtonElement).disabled).toBe(false);
  });
});
