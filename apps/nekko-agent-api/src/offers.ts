import config from "./billing-config.json" with { type: "json" };

/**
 * Prices, trial and offers for Nekko Cloud Pro (#3935). `billing-config.json`
 * is a copy of the `billing` section of packages/shared/src/plan-catalog.json
 * (this service builds from its own folder, so it can't import the shared
 * package); offers.test.ts fails when the two drift apart.
 */
export type Offer = {
  code: string;
  active: boolean;
  title: string;
  detail: string;
  audience: string;
  expires: string | null;
} & ({ kind: "percent"; percentOff: number; months: number } | { kind: "trial"; trialDays: number });

export interface BillingConfig {
  entity: string;
  currency: string;
  pro: { monthlyCents: number; yearlyCents: number; trialDays: number };
  linkBase: string;
  referral: { enabled: boolean; prefix: string; referredTrialDays: number; referrerCreditMonths: number; capPerYear: number };
  offers: Offer[];
}

export const BILLING: BillingConfig = config as BillingConfig;

/** A code as typed or linked: trimmed, lowercase. Null when it is not a well-formed code. */
export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? code : null;
}

export type OfferLookup = { status: "ok"; offer: Offer } | { status: "unknown" | "inactive" | "expired" };

/** What a catalog code is worth right now; anything but "ok" falls back to the standard price. */
export function lookupOffer(raw: unknown, now: Date = new Date(), billing: Pick<BillingConfig, "offers"> = BILLING): OfferLookup {
  const code = normalizeCode(raw);
  const offer = code ? billing.offers.find((o) => o.code === code) : undefined;
  if (!offer) return { status: "unknown" };
  if (!offer.active) return { status: "inactive" };
  if (offer.expires && now.getTime() >= Date.parse(offer.expires)) return { status: "expired" };
  return { status: "ok", offer };
}

/** The Stripe coupon id a percent offer maps to; scripts/stripe-setup.mjs creates it under this id. */
export const couponId = (code: string): string => `nekko-${code}`;

/** Free days a checkout starts with: an offer's own days when longer than the standard trial. */
export function trialDays(offer?: Offer, billing: Pick<BillingConfig, "pro"> = BILLING): number {
  return Math.max(billing.pro.trialDays, offer?.kind === "trial" ? offer.trialDays : 0);
}

/** Free days for a checkout with this code applied: an offer's own trial, or a referred friend's. */
export function appliedTrialDays(a?: { kind: "offer" | "referral"; offer?: Offer }, billing: BillingConfig = BILLING): number {
  return a?.kind === "referral" ? Math.max(billing.pro.trialDays, billing.referral.referredTrialDays) : trialDays(a?.offer, billing);
}

export type Interval = "month" | "year";

export interface Applied {
  code: string;
  kind: "offer" | "referral";
  /** The catalog offer, for kind "offer". */
  offer?: Offer;
}

export interface CheckoutInput {
  priceId: string;
  customer: string;
  userId: string;
  successUrl: string;
  cancelUrl: string;
  applied?: Applied;
}

/**
 * The form Stripe's Checkout Sessions API gets. Stripe refuses
 * `allow_promotion_codes` together with `discounts`, so a pre-applied percent
 * offer replaces the code box and everything else keeps it.
 */
export function checkoutForm(i: CheckoutInput, billing: BillingConfig = BILLING): Record<string, string> {
  const a = i.applied;
  const days = appliedTrialDays(a, billing);
  const form: Record<string, string> = {
    mode: "subscription",
    customer: i.customer,
    client_reference_id: i.userId,
    "line_items[0][price]": i.priceId,
    "line_items[0][quantity]": "1",
    "subscription_data[metadata][user_id]": i.userId,
    "subscription_data[trial_period_days]": String(days),
    success_url: i.successUrl,
    cancel_url: i.cancelUrl,
  };
  if (a) form["subscription_data[metadata][offer_code]"] = a.code;
  if (a?.offer?.kind === "percent") form["discounts[0][coupon]"] = couponId(a.offer.code);
  else form.allow_promotion_codes = "true";
  return form;
}
