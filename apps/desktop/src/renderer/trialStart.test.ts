/**
 * The desktop's trial wording must say what nekkoagent.com/account says.
 * Runs the website's helpers (plain JS, no build) and these with the same inputs.
 * Placeholder numbers only.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as desk from './trialStart.js';

const website = resolve(__dirname, '../../../website/account/trial-helpers.js');
const web = await import(/* @vite-ignore */ pathToFileURL(website).href) as Record<string, (...a: unknown[]) => unknown>;

const billing = {
  prices: { monthly: 100, yearly: 1000, currency: 'usd' }, display: null,
  trialDays: 7, trialDaysWithMethod: 10, earlyCardBonusDays: 3,
};
const taxed = {
  ...billing,
  display: {
    monthly: { amountMinor: 120, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT' },
    yearly: { amountMinor: 1200, currency: 'eur', taxIncluded: true, taxLabel: 'incl. 20% VAT' },
  },
};
const endIso = '2027-01-11T12:00:00Z';

describe('desktop and website say the same thing', () => {
  it('days, headline, saving and prices', () => {
    for (const b of [billing, taxed, {}]) {
      for (const withMethod of [true, false]) expect(desk.trialDays(b, withMethod)).toBe(web.trialDays(b, withMethod));
      for (const i of ['month', 'year'] as const) expect(desk.priceText(b as never, i)).toBe(web.priceText(b, i));
      expect(desk.yearlySaving(b as never)).toBe(web.yearlySaving(b));
    }
    for (const n of [0, 1, 10]) { expect(desk.headline(n)).toBe(web.headline(n)); expect(desk.daysText(n)).toBe(web.daysText(n)); }
  });

  it('terms, no-card line and the started text', () => {
    for (const interval of ['month', 'year'] as const) {
      const price = desk.priceText(billing, interval);
      expect(desk.termsText({ interval, price, days: 10, endIso })).toBe(web.termsText({ interval, price, days: 10, endIso }));
    }
    expect(desk.noCardText({ days: 7, endIso })).toBe(web.noCardText({ days: 7, endIso }));
    for (const method of ['', 'Apple Pay (Visa ending in 1881)']) {
      expect(desk.startedText({ endIso, price: '$1.00 / month', method })).toEqual(web.startedText({ endIso, price: '$1.00 / month', method }));
    }
  });

  it('method names and the browser link', () => {
    const pm = { brand: 'Visa', last4: '1881', wallet: 'apple_pay' };
    expect(desk.describeMethod(pm)).toBe(web.describeMethod(pm));
    expect(desk.describeMethod({ brand: 'Visa', last4: '4242', wallet: null })).toBe('Visa ending in 4242');
    for (const i of ['month', 'year'] as const) expect(desk.trialStartUrl(i)).toBe(web.trialStartUrl(i));
  });

  it('lists the same test cards as the website', async () => {
    expect(desk.TEST_CARDS.map((c) => c.id)).toEqual(web.TEST_CARDS as unknown as string[]);
    const helpers = await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, '../../../website/account/helpers.js')).href) as { testMethodLabel: (id: string) => string };
    for (const c of desk.TEST_CARDS) expect(c.label).toBe(helpers.testMethodLabel(c.id));
  });
});
