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

export type { Interval };

/** Summary of a payment method on file. */
export interface PaymentMethodSummary {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** Billing details collected for invoices. */
export interface BillingDetails {
  invoiceName?: string | null;
  invoiceEmail?: string | null;
  isCompany?: boolean;
  companyName?: string | null;
  taxIdType?: string | null;
  taxIdValue?: string | null;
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
  prices: { monthly: number; yearly: number; currency: string };
  /**
   * True when the buyer's billing country is in the EU, EEA or GB and they are
   * not a registered company. The UI must collect `withdrawalWaiver: true` on
   * the next trial start or plan change before the API will accept it.
   */
  requiresWithdrawalWaiver: boolean;
}

/** Preview of a plan change. */
export interface ChangePreview {
  fromPlan: Plan;
  toPlan: Plan;
  fromInterval: Interval;
  toInterval: Interval;
  /** Credit for the unused portion of the current period (negative means credit). */
  proratedCreditMinor: number;
  /** Amount charged immediately (0 for month-to-year upgrades that are deferred). */
  immediateChargeMinor: number;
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
  | "amex-success";

/** Decoded test method into stored brand/last4/exp. */
export const TEST_METHODS: Record<TestMethodId, { brand: string; last4: string; expMonth: number; expYear: number; declines: boolean }> = {
  "visa-success":      { brand: "Visa",       last4: "4242", expMonth: 12, expYear: 2029, declines: false },
  "visa-declines":     { brand: "Visa",       last4: "0002", expMonth: 12, expYear: 2029, declines: true  },
  "mastercard-success":{ brand: "Mastercard", last4: "4444", expMonth: 12, expYear: 2029, declines: false },
  "amex-success":      { brand: "Amex",       last4: "8431", expMonth: 12, expYear: 2029, declines: false },
};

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

/** What the StripeProvider exposes beyond the base interface. */
export interface StripeLikeProvider extends BillingProvider {
  /** Delete the Stripe customer record (cancels subscriptions). Used by deleteAccount. */
  deleteCustomer(customerId: string): Promise<void>;
}
