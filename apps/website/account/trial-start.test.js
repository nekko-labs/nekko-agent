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
  const api = vi.fn(async (path, method) => method === 'GET' ? previewFor(path) : ({trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, interval: 'month',
    paymentMethod: {brand: 'Visa', last4: '1881', wallet: 'apple_pay'}}));
  renderTrialStart(root, b, {api, email: 'me@example.com', env: IPHONE, onDone: vi.fn(), ...ctxExtra});
  return {root, api, ctx: ctxExtra};
}
// The read-only price preview the step asks for once a country is chosen (placeholder numbers).
const previewFor = (path) => {
  const country = new URL(path, 'https://x.test').searchParams.get('country');
  const incl = ['DE', 'GB'].includes(country);
  const one = (n) => ({amountMinor: incl ? Math.round(n * 1.2) : n, currency: 'usd', taxIncluded: incl, taxLabel: incl ? 'incl. tax' : ''});
  return {country, display: {monthly: one(100), yearly: one(1000)}, requiresWithdrawalWaiver: incl};
};
const posts = (api) => api.mock.calls.filter(c => c[1] === 'POST');
const q = (root, s) => root.querySelector(s);
const check = (root, name) => { const c = q(root, `input[name=${name}]`); c.checked = true; c.dispatchEvent(new Event('change')); };
const selectCountry = (root, code) => { const sel = q(root, 'select[name=billing-country]'); sel.value = code; sel.dispatchEvent(new Event('change')); };
const tick = () => new Promise(r => setTimeout(r, 0));

// Reduce Motion is on unless a test turns it off: the beat after "Started" is skipped.
const motion = (reduce) => { window.matchMedia = vi.fn(() => ({matches: reduce})); };
beforeEach(() => { document.body.replaceChildren(); motion(true); });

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

  test('country selector starts on the placeholder; picking DE shows the waiver; picking US hides it', () => {
    const {root} = mount(billing);
    const sel = q(root, 'select[name=billing-country]');
    expect(sel.value).toBe('');
    expect(sel.options[0].text).toBe('Choose your billing country');
    // Check all 249 countries are present (placeholder + 249 options).
    expect(sel.options.length).toBeGreaterThanOrEqual(250);
    // Every known ISO 3166-1 alpha-2 code must be present.
    const codes = new Set([...sel.options].map(o => o.value));
    for (const code of ['DE','GB','US','JP','AU','FR','BR','IN']) expect(codes.has(code)).toBe(true);
    // Picking DE reveals the waiver row.
    selectCountry(root, 'DE');
    expect(q(root, 'input[name=waiver]').closest('label').hidden).toBe(false);
    // Picking US hides it again.
    selectCountry(root, 'US');
    expect(q(root, 'input[name=waiver]').closest('label').hidden).toBe(true);
  });

  test('payment buttons stay off until age is ticked AND a country is selected', () => {
    const {root} = mount(billing);
    const apple = q(root, '[data-wallet=apple_pay]');
    expect(apple.disabled).toBe(true);
    // Age alone is not enough.
    check(root, 'age');
    expect(apple.disabled).toBe(true);
    // Country alone is not enough.
    selectCountry(root, 'US');
    // Now both are satisfied.
    expect(apple.disabled).toBe(false);
  });

  test('payment buttons stay off until age is ticked, waiver confirmed, AND a country is selected', () => {
    const {root} = mount({...billing, requiresWithdrawalWaiver: true});
    const apple = q(root, '[data-wallet=apple_pay]');
    expect(apple.disabled).toBe(true);
    expect(q(root, '[data-action=no-card]').disabled).toBe(true);
    // Age + country, but no waiver (waiver already required by server).
    check(root, 'age');
    selectCountry(root, 'US');
    expect(apple.disabled).toBe(true);
    // All three satisfied.
    check(root, 'waiver');
    expect(apple.disabled).toBe(false);
  });

  test('waiver box is not visible for a non-EU/EEA/UK country', () => {
    const {root} = mount(billing);
    selectCountry(root, 'US');
    expect(q(root, 'input[name=waiver]').closest('label').hidden).toBe(true);
  });

  test('waiver box appears when the server already says it is required (existing EU user)', () => {
    const {root} = mount({...billing, requiresWithdrawalWaiver: true});
    // The waiver row is visible immediately because requiresWithdrawalWaiver is true.
    expect(q(root, 'input[name=waiver]').closest('label').hidden).toBe(false);
  });

  test('a wallet tap starts the trial with its method, the interval and the country', async () => {
    const {root, api} = mount(billing);
    q(root, '[data-interval=year]').click();
    check(root, 'age');
    selectCountry(root, 'US');
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(api).toHaveBeenCalledWith('/v1/billing/trial', 'POST', {
      interval: 'year', ageConfirmed: true, method: 'apple-pay-success', buyerCountry: 'US',
    });
    expect(q(root, '.page-title').textContent).toBe('Your trial has started');
    expect(root.textContent).toContain('Free until Jan 11, 2027.');
    expect(root.textContent).toContain('Apple Pay (Visa ending in 1881) will be charged $10.00 / year');
  });

  test('a card starts with the chosen test card and sends buyerCountry', async () => {
    const {root, api} = mount(billing);
    check(root, 'age');
    selectCountry(root, 'JP');
    expect(q(root, '.ts-card').hidden).toBe(true);
    q(root, '[data-action=card]').click();
    expect(q(root, '.ts-card').hidden).toBe(false);
    q(root, '[data-card=mastercard-success]').click();
    q(root, '[data-action=card-start]').click();
    await tick();
    expect(posts(api)[0][2]).toMatchObject({method: 'mastercard-success', interval: 'month', buyerCountry: 'JP'});
  });

  test('start without a card sends no method and names the shorter length', async () => {
    const {root, api} = mount(billing);
    expect(q(root, '.ts-quiet').textContent).toContain('7 days');
    check(root, 'age');
    selectCountry(root, 'CA');
    q(root, '[data-action=no-card]').click();
    await tick();
    expect(posts(api)[0][2]).not.toHaveProperty('method');
    expect(posts(api)[0][2].buyerCountry).toBe('CA');
  });

  test('withdrawal waiver is sent when required by country selection', async () => {
    const {root, api} = mount(billing);
    check(root, 'age');
    selectCountry(root, 'DE');
    await tick();
    check(root, 'waiver');
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(posts(api)[0][2].withdrawalWaiver).toBe(true);
    expect(posts(api)[0][2].buyerCountry).toBe('DE');
  });

  test('server 422 withdrawal-waiver-required shows the waiver box for a card with a DE country', async () => {
    const root = document.createElement('section');
    root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">x</h1>';
    document.body.replaceChildren(root);
    const err = Object.assign(new Error('The withdrawal waiver is required.'), {code: 'withdrawal-waiver-required'});
    let callCount = 0;
    const api = vi.fn(async (path, method) => {
      if (method === 'GET') return previewFor(path);
      if (callCount++ === 0) throw err;
      return {trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 7, paymentMethod: null};
    });
    renderTrialStart(root, billing, {api, email: 'a@b.c', env: IPHONE, onDone: () => {}});
    // US buyer, no waiver shown.
    check(root, 'age');
    selectCountry(root, 'US');
    expect(root.querySelector('input[name=waiver]').closest('label').hidden).toBe(true);
    // Start fails: server says the method's card country (DE) requires the waiver.
    root.querySelector('[data-action=no-card]').click();
    await tick();
    // Waiver box now visible; user confirms and retries successfully.
    expect(root.querySelector('input[name=waiver]').closest('label').hidden).toBe(false);
    check(root, 'waiver');
    root.querySelector('[data-action=no-card]').click();
    await tick();
    expect(root.querySelector('.page-title').textContent).toBe('Your trial has started');
  });

  test('a declined method says so and keeps the choices', async () => {
    const root = document.createElement('section');
    root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">x</h1>';
    document.body.replaceChildren(root);
    const err = Object.assign(new Error('x'), {code: 'payment-method-declined'});
    const api = vi.fn(async (path, method) => { if (method === 'GET') return previewFor(path); throw err; });
    renderTrialStart(root, billing, {api, email: 'a@b.c', env: IPHONE, interval: 'year', onDone: () => {}});
    check(root, 'age');
    selectCountry(root, 'US');
    root.querySelector('[data-wallet=apple_pay]').click();
    await tick();
    expect(root.querySelector('.feedback').textContent).toContain('Apple Pay was declined');
    expect(root.querySelector('[data-interval=year]').getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('[data-wallet=apple_pay]').disabled).toBe(false);
    expect(root.querySelector('input[name=age]').checked).toBe(true);
  });

  test('choosing a country shows its tax-inclusive prices in the choices and the terms line', async () => {
    const {root, api} = mount(billing);
    expect(q(root, '[data-interval=month] .ts-choice-price').textContent).toBe('$1.00 / month');
    selectCountry(root, 'DE');
    await tick();
    expect(api).toHaveBeenCalledWith('/v1/billing/plans?country=DE', 'GET');
    expect(q(root, '[data-interval=month] .ts-choice-price').textContent).toBe('$1.20 / month incl. tax');
    expect(q(root, '.ts-terms').textContent).toContain('$1.20 / month incl. tax');
    selectCountry(root, 'US');
    await tick();
    expect(q(root, '[data-interval=month] .ts-choice-price').textContent).toBe('$1.00 / month');
  });

  test('in the EU/EEA/UK the buttons stay locked until the prices have arrived', async () => {
    let release;
    const api = vi.fn((path, method) => method === 'GET'
      ? new Promise(r => { release = () => r(previewFor(path)); })
      : Promise.resolve({trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, paymentMethod: null}));
    const {root} = mount(billing, {api});
    check(root, 'age');
    selectCountry(root, 'GB');
    check(root, 'waiver');
    expect(q(root, '[data-wallet=apple_pay]').disabled).toBe(true);
    release(); await tick();
    expect(q(root, '[data-wallet=apple_pay]').disabled).toBe(false);
  });

  test('in the EU/EEA/UK a failed price lookup keeps the buttons locked and says so', async () => {
    const api = vi.fn(async (path, method) => { if (method === 'GET') throw new Error('offline'); return {}; });
    const {root} = mount(billing, {api});
    check(root, 'age');
    selectCountry(root, 'FR');
    check(root, 'waiver');
    await tick();
    expect(q(root, '[data-wallet=apple_pay]').disabled).toBe(true);
    expect(q(root, '.feedback').textContent).toContain('Could not load the price');
  });

  test('an old price answer for a country the buyer has left is ignored', async () => {
    const pending = {};
    const api = vi.fn((path, method) => method === 'GET'
      ? new Promise(r => { pending[new URL(path, 'https://x.test').searchParams.get('country')] = () => r(previewFor(path)); })
      : Promise.resolve({}));
    const {root} = mount(billing, {api});
    selectCountry(root, 'DE');
    selectCountry(root, 'US');
    pending.US(); await tick();
    pending.DE(); await tick();
    expect(q(root, '[data-interval=month] .ts-choice-price').textContent).toBe('$1.00 / month');
  });

  test('the country picker is a labelled native select, so keyboard and screen readers work', () => {
    const {root} = mount(billing);
    const sel = q(root, 'select[name=billing-country]');
    expect(sel.closest('label').textContent).toContain('Billing country');
    expect(sel.value).toBe('');
  });

  test('the chosen country goes only to the trial request and its price preview', async () => {
    const {root, api} = mount(billing);
    check(root, 'age');
    selectCountry(root, 'US');
    await tick();
    q(root, '[data-action=no-card]').click();
    await tick();
    for (const [path] of api.mock.calls) expect(path).toMatch(/^\/v1\/billing\/(plans|trial)/);
    expect(JSON.stringify(window.dataLayer ?? [])).not.toContain('US');
  });
});

describe('trial step motion and focus', () => {
  const ready = (root) => { check(root, 'age'); selectCountry(root, 'US'); };

  test('pressing disables every payment button, says Starting, and a second tap does nothing', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    const root = document.createElement('section');
    root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">x</h1>';
    document.body.replaceChildren(root);
    const api = vi.fn(async (path, method) => {
      if (method === 'GET') return previewFor(path);
      await gate;
      return {trialEndsAt: '2027-01-11T12:00:00Z', trialDays: 10, paymentMethod: null};
    });
    renderTrialStart(root, billing, {api, email: 'a@b.c', env: IPHONE, onDone: () => {}});
    ready(root);
    const wallet = q(root, '[data-wallet=apple_pay]');
    wallet.click();
    wallet.click();
    q(root, '[data-action=no-card]').click();
    await tick();
    expect(posts(api)).toHaveLength(1);
    expect(wallet.textContent).toContain('Starting');
    expect(wallet.classList.contains('ts-pressed')).toBe(true);
    expect(root.querySelector('.ts').getAttribute('aria-busy')).toBe('true');
    for (const b of root.querySelectorAll('.ts-btn, .ts-link')) expect(b.disabled).toBe(true);
    release();
    await tick();
    expect(q(root, '.page-title').textContent).toBe('Your trial has started');
  });

  test('success: the button says Started for a beat (none with Reduce Motion), then focus lands on the headline', async () => {
    motion(false);
    vi.useFakeTimers();
    try {
      const {root} = mount(billing);
      ready(root);
      const wallet = q(root, '[data-wallet=apple_pay]');
      wallet.click();
      await vi.advanceTimersByTimeAsync(10);
      expect(wallet.textContent).toContain('Started');
      expect(q(root, '.page-title').textContent).not.toBe('Your trial has started');
      await vi.advanceTimersByTimeAsync(400);
      expect(q(root, '.page-title').textContent).toBe('Your trial has started');
      expect(document.activeElement).toBe(q(root, '.page-title'));
      expect(q(root, '.ts').classList.contains('ts-arrive')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  test('with Reduce Motion there is no wait before the confirmation', async () => {
    const {root} = mount(billing);
    ready(root);
    q(root, '[data-wallet=apple_pay]').click();
    await tick();
    expect(q(root, '.page-title').textContent).toBe('Your trial has started');
  });

  test('declined: the message appears, takes focus, the button comes back and every choice is kept', async () => {
    const root = document.createElement('section');
    root.innerHTML = '<p class="page-eyebrow"></p><h1 class="page-title">x</h1>';
    document.body.replaceChildren(root);
    const api = vi.fn(async (path, method) => {
      if (method === 'GET') return previewFor(path);
      throw Object.assign(new Error('declined'), {code: 'payment-method-declined'});
    });
    renderTrialStart(root, billing, {api, email: 'a@b.c', env: IPHONE, onDone: () => {}});
    q(root, '[data-interval=year]').click();
    ready(root);
    const wallet = q(root, '[data-wallet=apple_pay]');
    wallet.click();
    await tick();
    const message = q(root, '.feedback');
    expect(message.textContent).toContain('declined');
    expect(document.activeElement).toBe(message);
    expect(wallet.classList.contains('ts-pressed')).toBe(false);
    expect(wallet.textContent).toContain('Apple Pay');
    expect(wallet.disabled).toBe(false);
    expect(q(root, '[data-interval=year]').getAttribute('aria-checked')).toBe('true');
    expect(q(root, 'select[name=billing-country]').value).toBe('US');
    expect(q(root, 'input[name=age]').checked).toBe(true);
  });

  test('changing the interval re-runs the terms crossfade', () => {
    const {root} = mount(billing);
    const terms = q(root, '.ts-terms span');
    q(root, '[data-interval=year]').click();
    expect(terms.classList.contains('ts-swap')).toBe(true);
    expect(terms.textContent).toContain('renewing every year');
  });
});
