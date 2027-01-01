/**
 * BillingProvider: common interface for the simulated and Stripe billing paths.
 * The simulated provider implements the full in-app billing flow. Task J wires
 * in Stripe equivalents for every route here when the Stripe account exists.
 *
 * The Stripe mapping for each operation is documented inline.
 */

import type { FastifyInstance } from "fastify";
import type { Db } from "./db.js";
import type { Features } from "./features.js";
import type { LifecycleSink } from "./lifecycle-events.js";
import type { Interval } from "./offers.js";
import type { Plan } from "./auth.js";
import type { BillingNotice } from "./billing-notices.js";

export type { Interval };

/**
 * A digital wallet a payment method can come from. The ids are Stripe's
 * `card.wallet.type` values, so task J can pass them through unchanged.
 */
export type WalletId = "apple_pay" | "google_pay";

/** Wallet names as shown to people (receipts, emails, the account view). */
export const WALLET_LABELS: Record<WalletId, string> = {
  apple_pay: "Apple Pay",
  google_pay: "Google Pay",
};

/** Summary of a payment method on file. */
export interface PaymentMethodSummary {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  /** The wallet the method came from, or null for a card typed in directly. */
  wallet: WalletId | null;
}

/**
 * How a method reads in a sentence: "Visa ending in 4242" for a card,
 * "Apple Pay (Visa ending in 4242)" for a wallet.
 */
export function describePaymentMethod(m: { brand?: string | null; last4?: string | null; wallet?: string | null }): string {
  const card = m.brand && m.last4 ? `${m.brand} ending in ${m.last4}` : "";
  const wallet = m.wallet && m.wallet in WALLET_LABELS ? WALLET_LABELS[m.wallet as WalletId] : "";
  if (wallet && card) return `${wallet} (${card})`;
  return wallet || card || "your payment method";
}

/** Billing details collected for invoices. */
export interface BillingDetails {
  invoiceName?: string | null;
  invoiceEmail?: string | null;
  isCompany?: boolean;
  companyName?: string | null;
  taxIdType?: string | null;
  taxIdValue?: string | null;
  /**
   * VIES verification status for EU VAT numbers.
   * 'verified' = VIES confirmed valid (reverse charge applies when eligible).
   * 'invalid'  = VIES confirmed invalid (standard VAT applies).
   * 'pending'  = VIES was unreachable; standard VAT applied conservatively; retried later.
   * null       = not checked (uk_vat or other non-EU type, or never attempted).
   */
  taxIdViesStatus?: "verified" | "invalid" | "pending" | null;
  taxIdVerifiedAt?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  addressCity?: string | null;
  addressRegion?: string | null;
  addressPostal?: string | null;
  addressCountry?: string | null;
}

/** Overall billing status for the account. */
export type SubscriptionStatus = "none" | "trialing" | "active" | "past_due" | "canceled";

/** Upcoming invoice preview amounts. */
export interface UpcomingInvoicePreview {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  currency: string;
  date: string;
}

/**
 * Consumer-facing display price for a plan interval.
 * Always the tax-inclusive total the consumer pays (EU Price Indication Directive).
 */
export interface DisplayPrice {
  /** Total amount the consumer pays including any applicable tax (minor units). */
  amountMinor: number;
  currency: string;
  /** Whether the original catalog price already included the tax. */
  taxIncluded: boolean;
  /**
   * Human-readable tax label shown next to the price, e.g. "incl. 20% VAT".
   * Empty string when no tax applies in the buyer's country.
   */
  taxLabel: string;
}

/**
 * EU/EEA/GB statutory withdrawal right window.
 * Shown only to non-company buyers in EU/EEA/GB within the 14-day period after contract start.
 */
export interface WithdrawalInfo {
  /** True when within the 14-day window and not yet withdrawn. */
  eligible: boolean;
  /** ISO date-time when the 14-day window closes, or null when not applicable. */
  until: string | null;
}

/** Full billing account state returned by GET /v1/billing/account. */
export interface BillingAccount {
  mode: "simulated" | "stripe";
  plan: Plan;
  status: SubscriptionStatus;
  interval: Interval | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  paymentMethod: PaymentMethodSummary | null;
  billingDetails: BillingDetails | null;
  upcomingInvoice: UpcomingInvoicePreview | null;
  earlyCardBonusAvailable: boolean;
  earlyCardBonusDays: number;
  /** False once an account has had its trial, or while it has a plan: a trial would be refused. Null, whatever the history, until the email is verified. */
  trialAvailable: boolean | null;
  /** Days of trial when it starts with no payment method. From the catalog, never fixed here. */
  trialDays: number;
  /** Days of trial when a payment method is added at the start: the base days plus the early-card bonus. */
  trialDaysWithMethod: number;
  /** The wallets this provider can take, so clients show only those. Empty when none. */
  wallets: WalletId[];
  prices: { monthly: number; yearly: number; currency: string };
  /**
   * Consumer-facing display prices including tax for the buyer's country.
   * Always shown with tax included (EU Price Indication Directive).
   * null when no billing country is set.
   */
  display: { monthly: DisplayPrice; yearly: DisplayPrice } | null;
  /**
   * True when the buyer's billing country is in the EU, EEA or GB and they are
   * not a registered company. The UI must collect `withdrawalWaiver: true` on
   * the next trial start or plan change before the API will accept it.
   */
  requiresWithdrawalWaiver: boolean;
  /**
   * Statutory 14-day withdrawal right window (Directive (EU) 2023/2673).
   * Only present for EU/EEA/GB non-company buyers; null for all others.
   * The UI shows "Withdraw from contract here" when eligible === true.
   */
  withdrawal: WithdrawalInfo | null;
  /**
   * What the account should be told right now, derived from the subscription
   * (see billing-notices.ts). Most urgent first. Clients show these words as
   * they are and never keep their own copies.
   */
  notices: BillingNotice[];
}

/** Preview of a plan change. */
export interface ChangePreview {
  fromPlan: Plan;
  toPlan: Plan;
  fromInterval: Interval;
  toInterval: Interval;
  /** Credit for the unused portion of the current period (negative means credit). */
  proratedCreditMinor: number;
  /** What is charged now, tax included: the total of the invoice the change makes. 0 when the change waits for the period to end. */
  immediateChargeMinor: number;
  /** The tax within immediateChargeMinor. */
  taxMinor: number;
  /** Date the change takes effect. null means immediately. */
  effectiveAt: string | null;
  currency: string;
  note: string;
}

/** Summary row in the invoice list. */
export interface InvoiceSummary {
  id: string;
  number: string | null;
  status: string;
  totalMinor: number;
  currency: string;
  paidAt: string | null;
  createdAt: string;
}

/** Full invoice detail. */
export interface InvoiceDetail {
  id: string;
  number: string | null;
  status: string;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxRate: number | null;
  taxJurisdiction: string | null;
  taxWording: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  paymentMethod: PaymentMethodSummary | null;
  buyer: BillingDetails & { email?: string | null };
  sellerName: string | null;
  lines: { id: string; kind: string; description: string; amountMinor: number }[];
  createdAt: string;
}

/**
 * Input for the simulated payment method. Accepts only named test methods.
 * "visa-success" and "mastercard-success" charge successfully.
 * "visa-declines" causes the next invoice attempt to fail (payment_failed event,
 * past_due status, then retry schedule, then drop to Free).
 *
 * Stripe mapping (task J): replace with Stripe's SetupIntent / PaymentMethod API.
 * The route accepts a `paymentMethodId` from Stripe.js and attaches it to the customer.
 */
export type TestMethodId =
  | "visa-success"
  | "visa-declines"
  | "mastercard-success"
  | "amex-success"
  | "apple-pay-success"
  | "apple-pay-declines"
  | "google-pay-success"
  | "google-pay-declines"
  /**
   * Test methods that carry a billing-address country.
   * The simulated provider reads this to enforce EU/EEA/UK withdrawal-waiver rules
   * in the same way the real Stripe path uses the card's billing country.
   * These are purely test-time fixtures: a real client cannot supply a method country
   * through the API request body.
   */
  | "visa-de"
  | "mastercard-gb"
  | "visa-us";

/**
 * Decoded test method into stored brand/last4/exp.
 *
 * A wallet method stands for a card inside a wallet: the brand and last4 are the
 * wallet's device card, as Stripe reports them next to `card.wallet.type`.
 * `wallet` is null for a card entered directly.
 *
 * `country` is the billing-address country attached to the payment method.
 * When present the simulated provider uses it as the authoritative country for
 * EU/EEA/UK waiver checks (mirroring what Stripe returns in card.country).
 * It is a code-time fixture only: no API request body can supply this value.
 */
export const TEST_METHODS: Record<TestMethodId, { brand: string; last4: string; expMonth: number; expYear: number; declines: boolean; wallet: WalletId | null; country?: string }> = {
  "visa-success":        { brand: "Visa",       last4: "4242", expMonth: 12, expYear: 2029, declines: false, wallet: null },
  "visa-declines":       { brand: "Visa",       last4: "0002", expMonth: 12, expYear: 2029, declines: true,  wallet: null },
  "mastercard-success":  { brand: "Mastercard", last4: "4444", expMonth: 12, expYear: 2029, declines: false, wallet: null },
  "amex-success":        { brand: "Amex",       last4: "8431", expMonth: 12, expYear: 2029, declines: false, wallet: null },
  "apple-pay-success":   { brand: "Visa",       last4: "1881", expMonth: 12, expYear: 2029, declines: false, wallet: "apple_pay" },
  "apple-pay-declines":  { brand: "Visa",       last4: "1882", expMonth: 12, expYear: 2029, declines: true,  wallet: "apple_pay" },
  "google-pay-success":  { brand: "Mastercard", last4: "5511", expMonth: 12, expYear: 2029, declines: false, wallet: "google_pay" },
  "google-pay-declines": { brand: "Mastercard", last4: "5512", expMonth: 12, expYear: 2029, declines: true,  wallet: "google_pay" },
  /** German card: EEA country, requires withdrawal waiver. */
  "visa-de":             { brand: "Visa",       last4: "4911", expMonth: 12, expYear: 2029, declines: false, wallet: null, country: "DE" },
  /** UK card: requires withdrawal waiver. */
  "mastercard-gb":       { brand: "Mastercard", last4: "4815", expMonth: 12, expYear: 2029, declines: false, wallet: null, country: "GB" },
  /** US-issued card: outside the region, so it never asks for the waiver by itself. */
  "visa-us":             { brand: "Visa",       last4: "4012", expMonth: 12, expYear: 2029, declines: false, wallet: null, country: "US" },
};

/**
 * The wallets the simulated provider can take. A real provider answers its own
 * list (Stripe mapping note, task J): the Express Checkout Element with a
 * SetupIntent covers Apple Pay, Google Pay and Link. Samsung Pay on Stripe
 * exists only in hosted Checkout for Asia Pacific accounts
 * (https://docs.stripe.com/payments/wallets), so Samsung phones elsewhere use
 * Google Pay or a card. Whether to offer Link or Samsung Pay is a decision for task J.
 */
export const SIMULATED_WALLETS: WalletId[] = ["apple_pay", "google_pay"];

/**
 * BillingProvider: minimal contract for account management and server wiring.
 * Both StripeProvider and SimulatedProvider implement this.
 */
export interface BillingProvider {
  readonly mode: "simulated" | "stripe";

  /**
   * Cancels billing at once and keeps all invoices.
   * Called by account closing (task C) and DELETE /v1/account.
   * Stripe mapping: `stripe.subscriptions.cancel(subscriptionId, { invoice_now: false })` +
   *   set `sim_subscriptions.status = 'canceled'` and `users.plan = 'free'`.
   * @param db The database connection (passed from the caller).
   */
  cancelBillingNow(userId: string, db: Db): Promise<void>;

  /**
   * Registers billing routes on the Fastify app. Called from server.ts when
   * this provider is configured.
   */
  registerRoutes(app: FastifyInstance, db: Db, features: Features, publicUrl: string, sink?: LifecycleSink): void;
}

/**
 * Refuses the simulated provider beside a live Stripe key: it hands out plans
 * without charging, so on a service that takes real payments it is a mistake.
 */
export function refuseSimulatedWithLiveStripe(env: NodeJS.ProcessEnv): void {
  if (env.NEKKO_BILLING_PROVIDER === "simulated" && /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY?.trim() ?? "")) {
    throw new Error("NEKKO_BILLING_PROVIDER=simulated is set together with a live Stripe key. Unset one of them.");
  }
}

/** What the StripeProvider exposes beyond the base interface. */
export interface StripeLikeProvider extends BillingProvider {
  /** Delete the Stripe customer record (cancels subscriptions). Used by deleteAccount. */
  deleteCustomer(customerId: string): Promise<void>;
}
