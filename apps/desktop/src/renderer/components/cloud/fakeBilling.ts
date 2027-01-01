/**
 * A pretend billing account, for looking at every screen and flow without one
 * (Settings > Developer > Open a state). It answers the billing pages as the
 * Cloud API would, from memory: no request leaves the app, no account is read
 * or changed, and a reload or Restore ends it. Amounts are made up.
 */
import type { CloudStatus } from '@nekko-agent/shared';
import type { DevState } from '../../store.js';
import { requiresWaiverForCountry } from '../../trialStart.js';
import type { BillingAccount, BillingRequest, InvoiceSummary, PaymentMethodSummary } from './billingApi.js';

export type BillingState = Extract<DevState, `billing${string}`>;
export const isBillingState = (s: DevState | null): s is BillingState => !!s?.startsWith('billing');

const DAY = 86_400_000;
const MONTHLY = 100, YEARLY = 1000, TRIAL = 14, BONUS = 7;
const CARDS: Record<string, PaymentMethodSummary> = {
  'visa-success': { brand: 'Visa', last4: '4242', expMonth: 8, expYear: 2029, wallet: null },
  'mastercard-success': { brand: 'Mastercard', last4: '4444', expMonth: 3, expYear: 2030, wallet: null },
  'amex-success': { brand: 'Amex', last4: '8431', expMonth: 11, expYear: 2028, wallet: null },
};

/** A month or a year on, staying in the month it lands in (31 January is followed by 28 February). */
function later(from: Date, interval: 'month' | 'year'): Date {
  const d = new Date(from), day = d.getDate();
  d.setDate(1);
  if (interval === 'year') d.setFullYear(d.getFullYear() + 1); else d.setMonth(d.getMonth() + 1);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d;
}

export function createFakeBilling(state: BillingState, now: () => number = Date.now, wait = 260): BillingRequest {
  const iso = (ms: number) => new Date(ms).toISOString();
  const account: BillingAccount = {
    mode: 'simulated', plan: 'free', status: 'none', interval: null, trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
    paymentMethod: null, billingDetails: null, upcomingInvoice: null, earlyCardBonusAvailable: false, earlyCardBonusDays: BONUS,
    trialDays: TRIAL, trialDaysWithMethod: TRIAL + BONUS, wallets: [], prices: { monthly: MONTHLY, yearly: YEARLY, currency: 'usd' },
    display: null, requiresWithdrawalWaiver: false, withdrawal: null, notices: [],
  };
  const invoices: InvoiceSummary[] = [];
  const bill = (totalMinor: number, at: number) => invoices.unshift({ id: `test-${invoices.length + 1}`, number: `TEST-${String(invoices.length + 1).padStart(3, '0')}`, status: 'paid', totalMinor, currency: 'usd', paidAt: iso(at), createdAt: iso(at) });

  if (state === 'billingTrial') Object.assign(account, { plan: 'pro', status: 'trialing', interval: 'month', trialEndsAt: iso(now() + 9.5 * DAY), earlyCardBonusAvailable: true });
  else if (state !== 'billingFree') {
    [90, 60, 30].forEach((d) => bill(MONTHLY, now() - (d - 20) * DAY));
    Object.assign(account, {
      plan: 'pro', status: 'active', interval: 'month', currentPeriodEnd: iso(now() + 20 * DAY), paymentMethod: CARDS['visa-success'],
      billingDetails: { invoiceName: 'Alex Rivera', addressCity: 'Springfield', addressCountry: 'US' },
    });
    if (state === 'billingFailed') Object.assign(account, { status: 'past_due', currentPeriodEnd: iso(now() - DAY) });
    if (state === 'billingEnding') account.cancelAtPeriodEnd = true;
    if (state === 'billingEnded') Object.assign(account, { plan: 'free', status: 'none', trialAvailable: false, interval: null, currentPeriodEnd: null, paymentMethod: null });
  }
  const price = () => (account.interval === 'year' ? YEARLY : MONTHLY);
  const answer = (): BillingAccount => {
    const next = account.status === 'trialing' ? account.trialEndsAt : account.status === 'active' ? account.currentPeriodEnd : null;
    return structuredClone({ ...account, upcomingInvoice: next && account.paymentMethod && !account.cancelAtPeriodEnd ? { subtotalMinor: price(), taxMinor: 0, totalMinor: price(), currency: 'usd', date: next } : null });
  };
  const fail = (error: string): never => { throw new Error(error); };
  const live = () => account.status === 'active' || account.status === 'trialing';
  const credit = () => Math.round(MONTHLY * Math.min(1, Math.max(0, (Date.parse(account.currentPeriodEnd!) - now()) / (30 * DAY))));

  const handle = (method: string, path: string, body: Record<string, unknown>): unknown => {
    switch (`${method} ${path.split('?')[0]}`) {
      case 'GET /v1/billing/account': return answer();
      case 'GET /v1/billing/plans': return { display: null };
      case 'POST /v1/billing/trial': {
        if (account.status !== 'none') return fail('already-subscribed');
        if (account.trialAvailable === false) return fail('trial-already-used');
        const card = typeof body.method === 'string' ? CARDS[body.method] ?? fail('payment-method-declined') : null;
        const days = card ? TRIAL + BONUS : TRIAL;
        Object.assign(account, {
          plan: 'pro', status: 'trialing', interval: body.interval === 'year' ? 'year' : 'month', trialEndsAt: iso(now() + days * DAY), paymentMethod: card, earlyCardBonusAvailable: !card,
          requiresWithdrawalWaiver: requiresWaiverForCountry(String(body.buyerCountry ?? ''), false),
          billingDetails: body.buyerCountry ? { addressCountry: String(body.buyerCountry) } : null,
        });
        return { trialEndsAt: account.trialEndsAt, trialDays: days, paymentMethod: card };
      }
      case 'POST /v1/billing/payment-method': {
        const card = CARDS[String(body.test)] ?? fail('payment-method-declined');
        account.paymentMethod = card;
        if (account.earlyCardBonusAvailable && account.trialEndsAt) { account.trialEndsAt = iso(Date.parse(account.trialEndsAt) + BONUS * DAY); account.earlyCardBonusAvailable = false; }
        if (account.status === 'past_due') { bill(price(), now()); Object.assign(account, { status: 'active', currentPeriodEnd: later(new Date(now()), account.interval ?? 'month').toISOString() }); }
        return { ...card };
      }
      case 'POST /v1/billing/change/preview': {
        if (!live()) return fail('no-active-subscription');
        const year = body.interval === 'year';
        return { fromPlan: 'pro', toPlan: 'pro', fromInterval: account.interval, toInterval: year ? 'year' : 'month', currency: 'usd', note: '', proratedCreditMinor: year ? credit() : 0, immediateChargeMinor: year ? YEARLY - credit() : 0, effectiveAt: year ? null : account.currentPeriodEnd };
      }
      case 'POST /v1/billing/change': {
        if (!live()) return fail('no-active-subscription');
        if (account.requiresWithdrawalWaiver && body.withdrawalWaiver !== true) return fail('withdrawal-waiver-required');
        if (body.interval === 'year' && body.expectedChargeMinor !== undefined && body.expectedChargeMinor !== YEARLY - credit()) return fail('quote-changed');
        if (body.interval === 'year') { bill(YEARLY - credit(), now()); account.currentPeriodEnd = later(new Date(now()), 'year').toISOString(); }
        account.interval = body.interval === 'year' ? 'year' : 'month';
        return {};
      }
      case 'POST /v1/billing/cancel': if (!live()) return fail('no-active-subscription'); account.cancelAtPeriodEnd = true; return {};
      case 'POST /v1/billing/resume': account.cancelAtPeriodEnd = false; return {};
      case 'PUT /v1/billing/details': account.billingDetails = { ...body }; return { ok: true, taxIdViesStatus: null };
      case 'GET /v1/billing/invoices': return { invoices: structuredClone(invoices) };
      default: {
        const link = /^GET \/v1\/billing\/invoices\/([\w-]+)\/link$/.exec(`${method} ${path}`);
        const invoice = link && invoices.find((i) => i.id === link[1]);
        if (!invoice) return fail('Not part of the pretend account.');
        return { url: `data:text/html,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>${invoice.number}</title><body style="font:16px system-ui;margin:48px"><h1>${invoice.number}</h1><p>A test invoice from a pretend account. Nothing was charged.</p>`)}` };
      }
    }
  };
  return async <T,>(method: string, path: string, body?: unknown) => {
    await new Promise((r) => setTimeout(r, wait));
    return handle(method, path, (body ?? {}) as Record<string, unknown>) as T;
  };
}

/** What the Account page reads beside billing, for the pretend account: nobody's email, devices or chats. */
export function fakeBillingStatus(paid: boolean): CloudStatus {
  return {
    signedIn: true, oauthPending: false, keysStoredIn: '', account: { email: 'alex@example.com', plan: paid ? 'pro' : 'free', canSync: paid, features: { billing: true } },
    sync: {
      phase: paid ? 'idle' : 'needs-plan', enabled: paid, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: null, error: null, progress: null, chats: paid ? 148 : 0, pushed: 0, pulled: 0, skipped: {},
      fingerprint: null, joinCode: null, devices: [], usage: paid ? { bytes: 2.1 * 2 ** 30, limit: 10 * 2 ** 30 } : { bytes: 0, limit: 0 },
    },
  };
}
