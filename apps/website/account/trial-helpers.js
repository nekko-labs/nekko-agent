/**
 * Pure helpers for the one-step trial start on /account.
 * No DOM, no fetch: testable in Node.
 *
 * Nothing commercial lives here. Prices, trial lengths and the early-card bonus
 * come from the Cloud API at runtime; every number below is an argument.
 *
 * The desktop app keeps the same wording in
 * apps/desktop/src/renderer/trialStart.ts. A test there checks the two agree.
 */
import {formatMoney, formatDate} from './helpers.js';

/**
 * Countries where the EU/EEA/UK consumer-protection withdrawal waiver applies:
 * EU 27 member states, EEA non-EU (IS, LI, NO), and the United Kingdom.
 * Must stay in sync with the EEA_AND_UK set in simulated-billing.ts.
 */
export const EEA_AND_UK = new Set([
  'AT','BE','BG','CY','CZ','DE','DK','EE','ES','FI','FR','GR','HR','HU',
  'IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK',
  'IS','LI','NO','GB',
]);

/**
 * Returns true when the billing country requires a withdrawal waiver from a
 * non-company buyer. Mirrors requiresWaiver() in simulated-billing.ts.
 * `isCompany` defaults to false (conservative: show the waiver unless the user
 * has declared they are buying on behalf of a company).
 */
export function requiresWaiverForCountry(country, isCompany) {
  if (!country) return false;
  if (isCompany) return false;
  return EEA_AND_UK.has(country.toUpperCase());
}

/**
 * Returns a 2-letter ISO 3166-1 alpha-2 country code inferred from the
 * browser's primary locale (e.g. "de-DE" -> "DE"). This is a hint only:
 * the VPN or OS language do not reliably identify the billing country.
 * Returns '' when no region subtag is present.
 */
export function countryHint() {
  try {
    const lang = (typeof navigator !== 'undefined' ? navigator.language : '') || '';
    const parts = lang.split('-');
    const region = parts.length >= 2 ? parts[parts.length - 1].toUpperCase() : '';
    return region.length === 2 && /^[A-Z]{2}$/.test(region) ? region : '';
  } catch { return ''; }
}

/** The test method each wallet button starts, while billing is simulated. */
export const WALLET_TEST_METHOD = {
  apple_pay: 'apple-pay-success',
  google_pay: 'google-pay-success',
};

/** Wallet names as people know them. */
export const WALLET_LABEL = {
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
};

/** The named test cards shown under "Use a card" while billing is simulated. */
export const TEST_CARDS = ['visa-success', 'mastercard-success', 'amex-success', 'visa-declines'];

/** "1 day" or "N days". */
export function daysText(n) {
  return n === 1 ? '1 day' : n + ' days';
}

/**
 * Days of trial the API answers: with a payment method (the base days plus the
 * early-card bonus) or without one. Falls back to the other value, then to 0,
 * for an older API that answers neither.
 */
export function trialDays(billing, withMethod) {
  const base = Number.isFinite(billing?.trialDays) ? billing.trialDays : null;
  const withM = Number.isFinite(billing?.trialDaysWithMethod) ? billing.trialDaysWithMethod : null;
  if (withMethod) return withM ?? (base !== null ? base + (billing?.earlyCardBonusDays || 0) : 0);
  return base ?? 0;
}

/** The headline: how many free days the one-tap path gives. */
export function headline(days) {
  return days > 0 ? 'Try Nekko Cloud free for ' + daysText(days) : 'Try Nekko Cloud free';
}

/** What the yearly choice saves against twelve months, as a whole percent, or null. */
export function savingPercent(monthlyMinor, yearlyMinor) {
  if (!(monthlyMinor > 0) || !(yearlyMinor > 0)) return null;
  const pct = Math.round(100 - (yearlyMinor / (monthlyMinor * 12)) * 100);
  return pct > 0 ? pct : null;
}

/**
 * The amount, currency and tax label to show for an interval. The API's display
 * price (tax-inclusive where it says so) wins over the raw catalog price.
 */
export function choicePrice(billing, interval) {
  const key = interval === 'year' ? 'yearly' : 'monthly';
  const display = billing?.display?.[key];
  if (display) return {amountMinor: display.amountMinor, currency: display.currency, taxLabel: display.taxLabel || ''};
  const amountMinor = billing?.prices?.[key];
  if (typeof amountMinor !== 'number') return null;
  return {amountMinor, currency: billing.prices.currency, taxLabel: ''};
}

/** "$1.00 / month", with the tax label after it where the API gives one. */
export function priceText(billing, interval) {
  const p = choicePrice(billing, interval);
  if (!p) return '';
  const money = formatMoney(p.amountMinor, p.currency);
  if (!money) return '';
  return money + ' / ' + (interval === 'year' ? 'year' : 'month') + (p.taxLabel ? ' ' + p.taxLabel : '');
}

/** The yearly saving for this account's numbers (display prices when present). */
export function yearlySaving(billing) {
  const m = choicePrice(billing, 'month');
  const y = choicePrice(billing, 'year');
  if (!m || !y || m.currency !== y.currency) return null;
  return savingPercent(m.amountMinor, y.amountMinor);
}

/** ISO date `days` after `now`. */
export function endDate(now, days) {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/**
 * Which of the wallets the API offers fit this device, in the order to show.
 * `env` is {applePay: boolean, userAgent: string}. Apple Pay needs the browser
 * to say it can pay; Google Pay is for Android and Chrome. The wallet native to
 * the device comes first.
 */
export function walletsForDevice(offered, env) {
  const ua = (env && env.userAgent) || '';
  const android = /Android/i.test(ua);
  const fits = {
    apple_pay: !!(env && env.applePay),
    google_pay: android || /Chrome\//.test(ua),
  };
  const order = android ? ['google_pay', 'apple_pay'] : ['apple_pay', 'google_pay'];
  const list = Array.isArray(offered) ? offered : [];
  return order.filter(id => list.includes(id) && fits[id]);
}

/**
 * The line above the payment buttons: what it costs after the trial, that it
 * renews until cancelled, and the first charge date. `endIso` is when the trial
 * ends with a payment method. The links to the Subscription terms and Privacy
 * policy are added by the page after this text.
 */
export function termsText({interval, price, days, endIso}) {
  const every = interval === 'year' ? 'year' : 'month';
  const date = formatDate(endIso);
  const free = days > 0 ? 'Free for ' + daysText(days) + '. ' : '';
  return free + 'Then ' + price + ', renewing every ' + every + ' until you cancel. ' +
    'First charge on ' + date + '. Cancel before then and you pay nothing.';
}

/** The quiet line under "Start without a card". */
export function noCardText({days, endIso}) {
  return 'Free for ' + daysText(days) + '. On ' + formatDate(endIso) +
    ' your account moves to the Free plan unless you add a payment method.';
}

/** What the page says after a trial starts. `method` is the described method, or '' for none. */
export function startedText({endIso, price, method}) {
  const date = formatDate(endIso);
  if (method) {
    return {
      title: 'Your trial has started',
      lead: 'Free until ' + date + '.',
      next: method + ' will be charged ' + price + ' on ' + date + ' unless you cancel before then. We email you before it ends.',
    };
  }
  return {
    title: 'Your trial has started',
    lead: 'Free until ' + date + '.',
    next: 'Add a payment method before then to keep Pro. If you do not, your account moves to the Free plan and nothing is deleted.',
  };
}

/** A method on file as one phrase: "Apple Pay (Visa ending in 1881)" or "Visa ending in 4242". */
export function describeMethod(pm) {
  if (!pm) return '';
  const card = pm.brand && pm.last4 ? pm.brand + ' ending in ' + pm.last4 : '';
  const wallet = WALLET_LABEL[pm.wallet] || '';
  if (wallet && card) return wallet + ' (' + card + ')';
  return wallet || card;
}

/** The message for a declined method; the choices stay as they were. */
export function declinedText(wallet) {
  return wallet ? WALLET_LABEL[wallet] + ' was declined. Try another way to pay.' : 'That card was declined. Try another card or a wallet.';
}

/**
 * `?start=trial` (optionally `&interval=year`) on /account opens the trial step
 * once signed in. Anything else is ignored.
 */
export function startRequest(search) {
  const p = new URLSearchParams(search || '');
  if (p.get('start') !== 'trial') return null;
  return {interval: p.get('interval') === 'year' ? 'year' : 'month'};
}

/** The step opens only for an account with no subscription and no plan. */
export function shouldOpenTrialStart(request, billing) {
  if (!request || !billing) return false;
  if (billing.status && billing.status !== 'none') return false;
  return !billing.plan || billing.plan === 'free';
}

/** The link the apps and the desktop open to land on this step. */
export function trialStartUrl(interval) {
  return 'https://nekkoagent.com/account?start=trial' + (interval === 'year' ? '&interval=year' : '');
}
