/**
 * Wording and arithmetic for the one-step trial start, shared in meaning with
 * nekkoagent.com/account (apps/website/account/trial-helpers.js). A test
 * (trialStart.test.ts) runs both with the same inputs and checks they agree.
 *
 * Nothing commercial lives here: prices, trial lengths and the early-card
 * bonus are arguments, read from the Cloud API at runtime.
 */

export type TrialInterval = 'month' | 'year';

export interface TrialPriceBilling {
  prices: { monthly: number; yearly: number; currency: string };
  display: {
    monthly: { amountMinor: number; currency: string; taxLabel: string };
    yearly: { amountMinor: number; currency: string; taxLabel: string };
  } | null;
}

export interface TrialDaysBilling {
  trialDays?: number;
  trialDaysWithMethod?: number;
  earlyCardBonusDays?: number;
}

/** Minor units as money, the way the website does (two decimals, English). */
export function money(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
  } catch {
    return `${currency.toUpperCase()} ${(minor / 100).toFixed(2)}`;
  }
}

/** A date as the website shows it: "Jan 7, 2027". */
export function shortDate(iso: string): string {
  return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(iso));
}

export function daysText(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

export function trialDays(b: TrialDaysBilling | null | undefined, withMethod: boolean): number {
  const base = Number.isFinite(b?.trialDays) ? (b!.trialDays as number) : null;
  const withM = Number.isFinite(b?.trialDaysWithMethod) ? (b!.trialDaysWithMethod as number) : null;
  if (withMethod) return withM ?? (base !== null ? base + (b?.earlyCardBonusDays || 0) : 0);
  return base ?? 0;
}

export function headline(days: number): string {
  return days > 0 ? `Try Nekko Cloud free for ${daysText(days)}` : 'Try Nekko Cloud free';
}

export function savingPercent(monthlyMinor: number, yearlyMinor: number): number | null {
  if (!(monthlyMinor > 0) || !(yearlyMinor > 0)) return null;
  const pct = Math.round(100 - (yearlyMinor / (monthlyMinor * 12)) * 100);
  return pct > 0 ? pct : null;
}

function choicePrice(b: TrialPriceBilling, interval: TrialInterval) {
  const key = interval === 'year' ? 'yearly' : 'monthly';
  const d = b.display?.[key];
  if (d) return { amountMinor: d.amountMinor, currency: d.currency, taxLabel: d.taxLabel || '' };
  const amountMinor = b.prices?.[key];
  if (typeof amountMinor !== 'number') return null;
  return { amountMinor, currency: b.prices.currency, taxLabel: '' };
}

export function priceText(b: TrialPriceBilling, interval: TrialInterval): string {
  const p = choicePrice(b, interval);
  if (!p) return '';
  return `${money(p.amountMinor, p.currency)} / ${interval === 'year' ? 'year' : 'month'}${p.taxLabel ? ` ${p.taxLabel}` : ''}`;
}

export function yearlySaving(b: TrialPriceBilling): number | null {
  const m = choicePrice(b, 'month');
  const y = choicePrice(b, 'year');
  if (!m || !y || m.currency !== y.currency) return null;
  return savingPercent(m.amountMinor, y.amountMinor);
}

export function endDate(now: number, days: number): string {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

export function termsText(o: { interval: TrialInterval; price: string; days: number; endIso: string }): string {
  const every = o.interval === 'year' ? 'year' : 'month';
  const free = o.days > 0 ? `Free for ${daysText(o.days)}. ` : '';
  return `${free}Then ${o.price}, renewing every ${every} until you cancel. First charge on ${shortDate(o.endIso)}. Cancel before then and you pay nothing.`;
}

export function noCardText(o: { days: number; endIso: string }): string {
  return `Free for ${daysText(o.days)}. On ${shortDate(o.endIso)} your account moves to the Free plan unless you add a payment method.`;
}

export function startedText(o: { endIso: string; price: string; method: string }) {
  const date = shortDate(o.endIso);
  return {
    title: 'Your trial has started',
    lead: `Free until ${date}.`,
    next: o.method
      ? `${o.method} will be charged ${o.price} on ${date} unless you cancel before then. We email you before it ends.`
      : 'Add a payment method before then to keep Pro. If you do not, your account moves to the Free plan and nothing is deleted.',
  };
}

const WALLET_LABEL: Record<string, string> = { apple_pay: 'Apple Pay', google_pay: 'Google Pay' };

export function describeMethod(pm: { brand?: string; last4?: string; wallet?: string | null } | null | undefined): string {
  if (!pm) return '';
  const card = pm.brand && pm.last4 ? `${pm.brand} ending in ${pm.last4}` : '';
  const wallet = (pm.wallet && WALLET_LABEL[pm.wallet]) || '';
  if (wallet && card) return `${wallet} (${card})`;
  return wallet || card;
}

/** The website step that can take a wallet; the desktop opens it in the browser. */
export function trialStartUrl(interval: TrialInterval): string {
  return `https://app.nekkoagent.com/account?start=trial${interval === 'year' ? '&interval=year' : ''}`;
}

/** The named test cards, in the order the website lists them, while billing is simulated. */
export const TEST_CARDS: { id: string; label: string }[] = [
  { id: 'visa-success', label: 'Visa ending 4242 (succeeds)' },
  { id: 'mastercard-success', label: 'Mastercard ending 4444 (succeeds)' },
  { id: 'amex-success', label: 'Amex ending 8431 (succeeds)' },
  { id: 'visa-declines', label: 'Visa ending 0002 (declines)' },
];

/**
 * EU/EEA/UK countries where the statutory withdrawal-right waiver is required
 * for non-company buyers. Mirrors EEA_AND_UK in trial-helpers.js and
 * EEA_AND_UK in simulated-billing.ts.
 */
export const EEA_AND_UK_CODES: ReadonlySet<string> = new Set([
  'AT','BE','BG','CY','CZ','DE','DK','EE','ES','FI','FR','GR','HR','HU',
  'IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK',
  'IS','LI','NO','GB',
]);

/**
 * Returns true when the billing country requires a withdrawal waiver for a
 * non-company buyer. Mirrors requiresWaiverForCountry() in trial-helpers.js
 * and requiresWaiver() in simulated-billing.ts.
 */
export function requiresWaiverForCountry(country: string, isCompany: boolean): boolean {
  if (!country) return false;
  if (isCompany) return false;
  return EEA_AND_UK_CODES.has(country.toUpperCase());
}

/** Label for the billing country selector (must stay in sync with the website). */
export const COUNTRY_LABEL = 'Billing country';

/** Placeholder for the billing country selector (must stay in sync with the website). */
export const COUNTRY_PLACEHOLDER = 'Choose your billing country';
