import {describe, test, expect} from 'vitest';
import {
  invoiceUrl,
  formatMoney,
  formatDate,
  daysUntil,
  intervalLabel,
  intervalPer,
  derivePlanState,
  planDetailLine,
  testMethodLabel,
  formatTaxRate,
} from './helpers.js';

describe('formatMoney', () => {
  test('formats USD cents', () => {
    expect(formatMoney(2000, 'usd')).toBe('$20.00');
  });
  test('formats EUR cents', () => {
    expect(formatMoney(1999, 'eur')).toMatch(/19\.99/);
  });
  test('formats zero', () => {
    expect(formatMoney(0, 'usd')).toBe('$0.00');
  });
  test('returns empty string for missing args', () => {
    expect(formatMoney(null, 'usd')).toBe('');
    expect(formatMoney(100, '')).toBe('');
    expect(formatMoney(undefined, 'usd')).toBe('');
  });
  test('falls back for unknown currency', () => {
    const result = formatMoney(100, 'XYZ');
    expect(result).toMatch(/1\.00/);
  });
});

describe('formatDate', () => {
  test('formats ISO string', () => {
    const result = formatDate('2027-01-07T00:00:00Z');
    expect(result).toMatch(/Jan/);
    expect(result).toMatch(/7/);
    expect(result).toMatch(/2027/);
  });
  test('returns empty string for null', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
  });
});

describe('daysUntil', () => {
  test('returns 0 days for past date', () => {
    expect(daysUntil('2020-01-01T00:00:00Z')).toBe('0 days');
  });
  test('returns empty string for missing value', () => {
    expect(daysUntil('')).toBe('');
    expect(daysUntil(null)).toBe('');
  });
  test('pluralizes correctly', () => {
    const future = new Date(Date.now() + 1.5 * 24 * 60 * 60 * 1000).toISOString();
    expect(daysUntil(future)).toMatch(/day/);
  });
});

describe('intervalLabel', () => {
  test('month => Monthly', () => {
    expect(intervalLabel('month')).toBe('Monthly');
  });
  test('year => Yearly', () => {
    expect(intervalLabel('year')).toBe('Yearly');
  });
  test('unknown returns empty string', () => {
    expect(intervalLabel(null)).toBe('');
    expect(intervalLabel('')).toBe('');
  });
});

describe('intervalPer', () => {
  test('month => per month', () => {
    expect(intervalPer('month')).toBe('per month');
  });
  test('year => per year', () => {
    expect(intervalPer('year')).toBe('per year');
  });
});

describe('derivePlanState', () => {
  test('null => none', () => {
    expect(derivePlanState(null)).toBe('none');
    expect(derivePlanState(undefined)).toBe('none');
  });
  test('status=none, plan=free => free', () => {
    expect(derivePlanState({status: 'none', plan: 'free', paymentMethod: null, cancelAtPeriodEnd: false})).toBe('free');
  });
  test('status=trialing with card => trialing', () => {
    expect(derivePlanState({status: 'trialing', plan: 'pro', paymentMethod: {brand: 'Visa', last4: '4242'}, cancelAtPeriodEnd: false})).toBe('trialing');
  });
  test('status=trialing without card => trialing-no-card', () => {
    expect(derivePlanState({status: 'trialing', plan: 'pro', paymentMethod: null, cancelAtPeriodEnd: false})).toBe('trialing-no-card');
  });
  test('status=active, not cancelling => active', () => {
    expect(derivePlanState({status: 'active', plan: 'pro', paymentMethod: {brand: 'Visa', last4: '4242'}, cancelAtPeriodEnd: false})).toBe('active');
  });
  test('status=active, cancelAtPeriodEnd => active-cancels', () => {
    expect(derivePlanState({status: 'active', plan: 'pro', paymentMethod: {brand: 'Visa', last4: '4242'}, cancelAtPeriodEnd: true})).toBe('active-cancels');
  });
  test('status=past_due => past-due', () => {
    expect(derivePlanState({status: 'past_due', plan: 'pro', paymentMethod: {brand: 'Visa', last4: '4242'}, cancelAtPeriodEnd: false})).toBe('past-due');
  });
  test('status=canceled => free', () => {
    expect(derivePlanState({status: 'canceled', plan: 'free', paymentMethod: null, cancelAtPeriodEnd: false})).toBe('free');
  });
});

describe('planDetailLine', () => {
  test('returns empty for null', () => {
    expect(planDetailLine(null)).toBe('');
  });
  test('includes interval and renewal date for active', () => {
    const line = planDetailLine({
      status: 'active', interval: 'month',
      currentPeriodEnd: '2027-01-07T00:00:00Z',
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      paymentMethod: {brand: 'Visa', last4: '4242'},
    });
    expect(line).toContain('Monthly');
    expect(line).toContain('2027');
    expect(line).toContain('Visa');
  });
  test('shows cancels for active-cancels state', () => {
    const line = planDetailLine({
      status: 'active', interval: 'month',
      currentPeriodEnd: '2027-01-07T00:00:00Z',
      cancelAtPeriodEnd: true,
      trialEndsAt: null,
      paymentMethod: null,
    });
    expect(line).toContain('cancels');
  });
  test('shows trial end date', () => {
    const line = planDetailLine({
      status: 'trialing', interval: null,
      currentPeriodEnd: null, cancelAtPeriodEnd: false,
      trialEndsAt: '2027-01-14T00:00:00Z',
      paymentMethod: null,
    });
    expect(line).toContain('Trial ends');
  });
});

describe('testMethodLabel', () => {
  test('returns friendly label for known methods', () => {
    expect(testMethodLabel('visa-success')).toContain('Visa');
    expect(testMethodLabel('visa-declines')).toContain('declines');
    expect(testMethodLabel('mastercard-success')).toContain('Mastercard');
  });
  test('returns id for unknown methods', () => {
    expect(testMethodLabel('unknown')).toBe('unknown');
  });
});

describe('formatTaxRate', () => {
  test('formats 0.21 as 21%', () => {
    expect(formatTaxRate(0.21)).toBe('21%');
  });
  test('formats 0.1 as 10%', () => {
    expect(formatTaxRate(0.1)).toBe('10%');
  });
  test('returns empty for null', () => {
    expect(formatTaxRate(null)).toBe('');
    expect(formatTaxRate(undefined)).toBe('');
  });
});

describe('wallet methods in the account view', () => {
  test('planDetailLine names the wallet', () => {
    const line = planDetailLine({
      status: 'trialing', trialEndsAt: '2027-01-11T00:00:00Z',
      paymentMethod: {brand: 'Visa', last4: '1881', wallet: 'apple_pay'},
    });
    expect(line).toContain('Apple Pay (Visa ending 1881)');
  });
  test('testMethodLabel knows the wallets', () => {
    expect(testMethodLabel('google-pay-success')).toBe('Google Pay (succeeds)');
  });
});

describe('invoiceUrl', () => {
  const base = 'https://nekko-agent-api.fly.dev';
  test('opens our own and the payment provider\'s pages', () => {
    for (const url of [base + '/v1/billing/invoices/1/download?token=x', 'https://api.nekkoagent.com/i', 'https://invoice.stripe.com/i/x']) expect(invoiceUrl(url, base)).toBe(url);
    expect(invoiceUrl('http://localhost:8787/i', 'http://localhost:8787')).toBe('http://localhost:8787/i');
  });
  test('opens nothing else', () => {
    for (const url of ['javascript:alert(1)', 'http://api.nekkoagent.com/i', 'https://nekkoagent.com.evil.example/i', 'https://evilnekkoagent.com/', '', undefined]) expect(invoiceUrl(url, base)).toBeNull();
  });
});
