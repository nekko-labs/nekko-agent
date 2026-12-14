import {describe, test, expect} from 'vitest';
import {
  daysText, trialDays, headline, savingPercent, choicePrice, priceText, yearlySaving, endDate,
  walletsForDevice, termsText, noCardText, startedText, describeMethod, declinedText,
  startRequest, shouldOpenTrialStart, trialStartUrl,
} from './trial-helpers.js';

// Placeholder numbers only: the real ones come from the API.
const billing = {
  mode: 'simulated', plan: 'free', status: 'none',
  prices: {monthly: 100, yearly: 1000, currency: 'usd'}, display: null,
  trialDays: 7, trialDaysWithMethod: 10, earlyCardBonusDays: 3,
  wallets: ['apple_pay', 'google_pay'],
};

describe('days', () => {
  test('daysText pluralizes', () => {
    expect(daysText(1)).toBe('1 day');
    expect(daysText(10)).toBe('10 days');
  });
  test('trialDays reads the API, with and without a method', () => {
    expect(trialDays(billing, true)).toBe(10);
    expect(trialDays(billing, false)).toBe(7);
  });
  test('trialDays falls back to base plus bonus for an older API', () => {
    expect(trialDays({trialDays: 7, earlyCardBonusDays: 3}, true)).toBe(10);
    expect(trialDays({}, true)).toBe(0);
    expect(trialDays(null, false)).toBe(0);
  });
  test('headline shows the number the API answered, and no number when there is none', () => {
    expect(headline(10)).toBe('Try Nekko Cloud free for 10 days');
    expect(headline(0)).toBe('Try Nekko Cloud free');
  });
});

describe('saving and prices', () => {
  test('savingPercent is computed from the numbers', () => {
    expect(savingPercent(100, 1000)).toBe(17);
    expect(savingPercent(100, 1200)).toBeNull();
    expect(savingPercent(0, 1000)).toBeNull();
    expect(savingPercent(null, null)).toBeNull();
  });
  test('priceText uses catalog prices, per interval', () => {
    expect(priceText(billing, 'month')).toBe('$1.00 / month');
    expect(priceText(billing, 'year')).toBe('$10.00 / year');
  });
  test('display prices win and carry the tax label', () => {
    const b = {...billing, display: {
      monthly: {amountMinor: 120, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT'},
      yearly: {amountMinor: 1200, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT'},
    }};
    expect(priceText(b, 'month')).toMatch(/1\.20 \/ month incl\. 20% VAT$/);
    expect(choicePrice(b, 'year').currency).toBe('eur');
    expect(yearlySaving(b)).toBe(17);
  });
  test('priceText is empty without prices', () => {
    expect(priceText({}, 'month')).toBe('');
    expect(yearlySaving({})).toBeNull();
  });
  test('endDate adds days', () => {
    expect(endDate('2027-01-01T00:00:00Z', 10).slice(0, 10)).toBe('2027-01-11');
  });
});

describe('walletsForDevice', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36';
  const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
  const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36';
  const both = ['apple_pay', 'google_pay'];

  test('iPhone Safari: Apple Pay only', () => {
    expect(walletsForDevice(both, {applePay: true, userAgent: IPHONE})).toEqual(['apple_pay']);
  });
  test('Android Chrome: Google Pay first', () => {
    expect(walletsForDevice(both, {applePay: false, userAgent: ANDROID})).toEqual(['google_pay']);
  });
  test('Mac Safari: Apple Pay; Mac Chrome: Google Pay', () => {
    expect(walletsForDevice(both, {applePay: true, userAgent: MAC_SAFARI})).toEqual(['apple_pay']);
    expect(walletsForDevice(both, {applePay: false, userAgent: MAC_CHROME})).toEqual(['google_pay']);
  });
  test('a browser with Apple Pay and Chrome lists the native wallet first', () => {
    expect(walletsForDevice(both, {applePay: true, userAgent: MAC_CHROME})).toEqual(['apple_pay', 'google_pay']);
    expect(walletsForDevice(both, {applePay: true, userAgent: ANDROID})).toEqual(['google_pay', 'apple_pay']);
  });
  test('only wallets the API offers, and none when nothing fits', () => {
    expect(walletsForDevice(['apple_pay'], {applePay: true, userAgent: ANDROID})).toEqual(['apple_pay']);
    expect(walletsForDevice([], {applePay: true, userAgent: IPHONE})).toEqual([]);
    expect(walletsForDevice(undefined, {applePay: true, userAgent: IPHONE})).toEqual([]);
    expect(walletsForDevice(both, {applePay: false, userAgent: IPHONE})).toEqual([]);
  });
});

describe('wording', () => {
  const endIso = '2027-01-11T12:00:00Z';
  test('terms name the interval, price, renewal, first charge date and days', () => {
    const month = termsText({interval: 'month', price: '$1.00 / month', days: 10, endIso});
    expect(month).toContain('Free for 10 days.');
    expect(month).toContain('Then $1.00 / month, renewing every month until you cancel.');
    expect(month).toContain('First charge on Jan 11, 2027.');
    const year = termsText({interval: 'year', price: '$10.00 / year', days: 10, endIso});
    expect(year).toContain('renewing every year until you cancel');
    expect(year).not.toContain('every month');
  });
  test('the no-card line gives its own, shorter length and what happens', () => {
    const t = noCardText({days: 7, endIso});
    expect(t).toContain('7 days');
    expect(t).toContain('Free plan');
  });
  test('started text with and without a method', () => {
    const w = startedText({endIso, price: '$1.00 / month', method: 'Apple Pay (Visa ending in 1881)'});
    expect(w.lead).toBe('Free until Jan 11, 2027.');
    expect(w.next).toContain('Apple Pay (Visa ending in 1881) will be charged $1.00 / month on Jan 11, 2027');
    expect(startedText({endIso, price: 'x', method: ''}).next).toContain('Add a payment method');
  });
  test('describeMethod names the wallet', () => {
    expect(describeMethod({brand: 'Visa', last4: '1881', wallet: 'apple_pay'})).toBe('Apple Pay (Visa ending in 1881)');
    expect(describeMethod({brand: 'Visa', last4: '4242', wallet: null})).toBe('Visa ending in 4242');
    expect(describeMethod(null)).toBe('');
  });
  test('declined text names the wallet or the card', () => {
    expect(declinedText('google_pay')).toContain('Google Pay');
    expect(declinedText(null)).toContain('card was declined');
  });
  test('no price, trial length or offer code is written into the wording', () => {
    const all = [headline(0), noCardText({days: 0, endIso}), termsText({interval: 'month', price: '', days: 0, endIso})].join(' ');
    expect(all).not.toMatch(/[$€£]\s?\d/);
  });
});

describe('the ?start=trial link', () => {
  test('parses start and interval', () => {
    expect(startRequest('?start=trial')).toEqual({interval: 'month'});
    expect(startRequest('?start=trial&interval=year')).toEqual({interval: 'year'});
    expect(startRequest('?start=trial&interval=weekly')).toEqual({interval: 'month'});
    expect(startRequest('?start=other')).toBeNull();
    expect(startRequest('')).toBeNull();
  });
  test('opens only for an account with no subscription', () => {
    const req = {interval: 'month'};
    expect(shouldOpenTrialStart(req, {status: 'none', plan: 'free'})).toBe(true);
    expect(shouldOpenTrialStart(req, {status: 'trialing', plan: 'pro'})).toBe(false);
    expect(shouldOpenTrialStart(req, {status: 'active', plan: 'pro'})).toBe(false);
    expect(shouldOpenTrialStart(req, {status: 'none', plan: 'pro'})).toBe(false);
    expect(shouldOpenTrialStart(null, {status: 'none', plan: 'free'})).toBe(false);
    expect(shouldOpenTrialStart(req, null)).toBe(false);
  });
  test('builds the link the apps open', () => {
    expect(trialStartUrl('month')).toBe('https://app.nekkoagent.com/account?start=trial');
    expect(trialStartUrl('year')).toBe('https://app.nekkoagent.com/account?start=trial&interval=year');
  });
});
