// @vitest-environment jsdom
import {describe, test, expect, vi, beforeEach} from 'vitest';
import {renderTrialStart} from './trial-start.js';

const billing = {
  mode: 'simulated', plan: 'free', status: 'none',
  prices: {monthly: 100, yearly: 1000, currency: 'usd'}, display: null,
  trialDays: 7, trialDaysWithMethod: 10, earlyCardBonusDays: 3,
  wallets: ['apple_pay', 'google_pay'], requiresWithdrawalWaiver: false,
};
const IPHONE = {applePay: true, userAgent: 'iPhone Safari'};
const ANDROID = {applePay: false, userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile'};

function mount(b, ctxExtra = {}) {
  const root = document.createElement('section');
  root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">Plan and billing</h1>';
  document.body.replaceChildren(root);
  const api = vi.fn(async () => ({trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, interval: 'month',
    paymentMethod: {brand: 'Visa', last4: '1881', wallet: 'apple_pay'}}));
  renderTrialStart(root, b, {api, email: 'me@example.com', env: IPHONE, onDone: vi.fn(), ...ctxExtra});
  return {root, api, ctx: ctxExtra};
}
const q = (root, s) => root.querySelector(s);
const check = (root, name) => { const c = q(root, `input[name=${name}]`); c.checked = true; c.dispatchEvent(new Event('change')); };
const tick = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => { document.body.replaceChildren(); });

describe('trial start step', () => {
  test('headline has the API days and names the account', () => {
    const {root} = mount(billing);
    expect(q(root, '.page-title').textContent).toBe('Try Nekko Cloud free for 10 days');
    expect(q(root, '.page-eyebrow').textContent).toBe('For me@example.com');
  });

  test('monthly is selected first; yearly shows the computed saving; choosing switches the terms', () => {
    const {root} = mount(billing);
    expect(q(root, '[data-interval=month]').getAttribute('aria-checked')).toBe('true');
    expect(q(root, '[data-interval=year]').textContent).toContain('Save 17%');
    expect(q(root, '.ts-terms').textContent).toContain('renewing every month');
    q(root, '[data-interval=year]').click();
    expect(q(root, '[data-interval=year]').getAttribute('aria-checked')).toBe('true');
    expect(q(root, '.ts-terms').textContent).toContain('$10.00 / year');
    expect(q(root, '.ts-terms').textContent).toContain('renewing every year');
    expect(q(root, '.ts-terms a[href="/subscription-terms"]')).toBeTruthy();
    expect(q(root, '.ts-terms a[href="/privacy"]')).toBeTruthy();
  });

  test('interval from the link is the starting choice', () => {
    const {root} = mount(billing, {interval: 'year'});
    expect(q(root, '[data-interval=year]').getAttribute('aria-checked')).toBe('true');
  });

  test('on an iPhone Apple Pay is on top, tagged Test; Google Pay is absent', () => {
    const {root} = mount(billing);
    const btns = [...root.querySelectorAll('.ts-pay > button')].map(b => b.textContent);
    expect(btns[0]).toContain('Apple Pay');
    expect(btns[0]).toContain('Test');
    expect(btns[1]).toBe('Use a card');
    expect(q(root, '[data-wallet=google_pay]')).toBeNull();
  });

  test('on Android Google Pay is on top', () => {
    const {root} = mount(billing, {env: ANDROID});
    expect(q(root, '.ts-pay > button').dataset.wallet).toBe('google_pay');
    expect(q(root, '[data-wallet=apple_pay]')).toBeNull();
  });

  test('no wallets offered: the card is the primary choice', () => {
    const {root} = mount({...billing, wallets: []});
    expect(q(root, '[data-wallet]')).toBeNull();
    expect(q(root, '[data-action=card]').className).toContain('ts-btn-primary');
  });

  test('payment buttons stay off until the age box is ticked, and the waiver where required', () => {
    const {root} = mount({...billing, requiresWithdrawalWaiver: true});
    const apple = q(root, '[data-wallet=apple_pay]');
    expect(apple.disabled).toBe(true);
    expect(q(root, '[data-action=no-card]').disabled).toBe(true);
    check(root, 'age');
    expect(apple.disabled).toBe(true);
    check(root, 'waiver');
    expect(apple.disabled).toBe(false);
  });

  test('no waiver box where it is not required', () => {
    const {root} = mount(billing);
    expect(q(root, 'input[name=waiver]')).toBeNull();
  });

  test('a wallet tap starts the trial with its method and the interval, then shows the end date', async () => {
    const {root, api} = mount(billing);
    q(root, '[data-interval=year]').click();
    check(root, 'age');
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(api).toHaveBeenCalledWith('/v1/billing/trial', 'POST', {interval: 'year', ageConfirmed: true, method: 'apple-pay-success'});
    expect(q(root, '.page-title').textContent).toBe('Your trial has started');
    expect(root.textContent).toContain('Free until Jan 11, 2027.');
    expect(root.textContent).toContain('Apple Pay (Visa ending in 1881) will be charged $10.00 / year');
  });

  test('a card starts with the chosen test card', async () => {
    const {root, api} = mount(billing);
    check(root, 'age');
    expect(q(root, '.ts-card').hidden).toBe(true);
    q(root, '[data-action=card]').click();
    expect(q(root, '.ts-card').hidden).toBe(false);
    q(root, '[data-card=mastercard-success]').click();
    q(root, '[data-action=card-start]').click();
    await tick();
    expect(api.mock.calls[0][2]).toMatchObject({method: 'mastercard-success', interval: 'month'});
  });

  test('start without a card sends no method and names the shorter length', async () => {
    const {root, api} = mount(billing);
    expect(q(root, '.ts-quiet').textContent).toContain('7 days');
    check(root, 'age');
    q(root, '[data-action=no-card]').click();
    await tick();
    expect(api.mock.calls[0][2]).not.toHaveProperty('method');
  });

  test('withdrawal waiver is sent when required', async () => {
    const {root, api} = mount({...billing, requiresWithdrawalWaiver: true});
    check(root, 'age'); check(root, 'waiver');
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(api.mock.calls[0][2].withdrawalWaiver).toBe(true);
  });

  test('a declined method says so and keeps the choices', async () => {
    const root = document.createElement('section');
    root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">x</h1>';
    document.body.replaceChildren(root);
    const err = Object.assign(new Error('x'), {code: 'payment-method-declined'});
    const api = vi.fn(async () => { throw err; });
    renderTrialStart(root, billing, {api, email: 'a@b.c', env: IPHONE, interval: 'year', onDone: () => {}});
    check(root, 'age');
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(q(root, '.feedback').textContent).toContain('Apple Pay was declined');
    expect(q(root, '[data-interval=year]').getAttribute('aria-checked')).toBe('true');
    expect(q(root, '[data-wallet=apple_pay]').disabled).toBe(false);
    expect(q(root, 'input[name=age]').checked).toBe(true);
  });
});
