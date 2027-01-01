/**
 * Discount codes, trial and referral settings for checkout. Nothing here
 * holds a price, a code or a term: prices are Stripe prices (read at runtime),
 * an offer is a Stripe Promotion Code (Stripe is the source of truth for
 * whether it exists, is active, has expired or has run out), and the trial and
 * referral terms are server settings read from the environment.
 */

export interface ReferralSettings {
  enabled: boolean;
  /** What a personal referral code starts with, so it is told apart from an offer code. */
  prefix: string;
  /** Free days a referred account's first checkout starts with. */
  referredTrialDays: number;
  /** Months of the referrer's own monthly price credited per paying friend. */
  referrerCreditMonths: number;
  /** Credits one referrer can earn in any 365 days. */
  capPerYear: number;
}

export interface BillingSettings {
  /** Free days every checkout starts with (0: no trial). */
  trialDays: number;
  /** Where a code's link lives; a code is appended. */
  linkBase: string;
  /**
   * Extra trial days when a payment method is added during the trial
   * (early-card bonus). Default 0 in code; set via NEKKO_BILLING_EARLY_CARD_BONUS_DAYS.
   * The actual value used in production is a server setting, never committed.
   */
  earlyCardBonusDays: number;
  referral: ReferralSettings;
}

const int = (v: string | undefined, fallback: number, min = 0, max = 3650): number => {
  const n = v === undefined || v.trim() === "" ? NaN : Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** Neutral defaults: no trial and referrals off until the operator sets them. */
export const DEFAULT_SETTINGS: BillingSettings = {
  trialDays: 0,
  linkBase: "https://nekkoagent.com/go/",
  earlyCardBonusDays: 0,
  referral: { enabled: false, prefix: "r-", referredTrialDays: 0, referrerCreditMonths: 1, capPerYear: 6 },
};

/** Reads the settings from the environment (Fly secrets or env lines); anything missing or malformed keeps its default. */
export function settingsFromEnv(env: Record<string, string | undefined> = process.env): BillingSettings {
  const d = DEFAULT_SETTINGS;
  return {
    trialDays: int(env.NEKKO_BILLING_TRIAL_DAYS, d.trialDays, 0, 730),
    linkBase: env.NEKKO_LINK_BASE?.startsWith("https://") ? env.NEKKO_LINK_BASE : d.linkBase,
    earlyCardBonusDays: int(env.NEKKO_BILLING_EARLY_CARD_BONUS_DAYS, d.earlyCardBonusDays, 0, 90),
    referral: {
      enabled: env.NEKKO_REFERRALS_ENABLED === "true",
      prefix: d.referral.prefix,
      referredTrialDays: int(env.NEKKO_REFERRAL_TRIAL_DAYS, d.referral.referredTrialDays, 0, 730),
      referrerCreditMonths: int(env.NEKKO_REFERRAL_CREDIT_MONTHS, d.referral.referrerCreditMonths, 1, 24),
      capPerYear: int(env.NEKKO_REFERRAL_CAP_PER_YEAR, d.referral.capPerYear, 1, 1000),
    },
  };
}

/** A code as typed or linked: trimmed, lowercase. Null when it is not a well-formed code. */
export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? code : null;
}

/** A Stripe Promotion Code that is valid right now, reduced to what checkout and the pages need. */
export interface Offer {
  /** The normalized code. */
  code: string;
  /** The Stripe promotion code id, pre-applied to checkout. */
  promotionId: string;
  /** From the coupon's name. */
  title: string;
  /** Plain words made from the coupon (percent or amount off, for how long) and the trial. */
  detail: string;
  /** Free days that replace the standard trial when longer, from the promotion code's `trial_days` metadata. */
  trialDays: number;
  /** Whether the coupon takes money off (a trial-only offer has none). */
  discounts: boolean;
}

export type OfferLookup = { status: "ok"; offer: Offer } | { status: "unknown" | "inactive" | "expired" };

interface StripePromotionCode {
  id: string;
  code: string;
  active: boolean;
  expires_at?: number | null;
  max_redemptions?: number | null;
  times_redeemed?: number;
  metadata?: Record<string, string>;
  coupon: { name?: string | null; valid?: boolean; percent_off?: number | null; amount_off?: number | null; currency?: string | null; duration?: string; duration_in_months?: number | null; metadata?: Record<string, string> };
}

interface Api {
  call<T>(method: "GET", path: string, form?: Record<string, string>): Promise<T>;
}

/** Reads a promotion code's `trial_days` metadata; anything but a sane whole number is ignored. */
export function metadataTrialDays(meta: Record<string, string> | undefined): number {
  const n = Number(meta?.trial_days);
  return Number.isInteger(n) && n >= 1 && n <= 730 ? n : 0;
}

function describe(p: StripePromotionCode, trialDays: number): { detail: string; discounts: boolean } {
  const c = p.coupon;
  const parts: string[] = [];
  const hasPercent = typeof c.percent_off === "number" && c.percent_off > 0;
  const hasAmount = typeof c.amount_off === "number" && c.amount_off > 0;
  // A 100% off, once coupon on a trial-days code is only the object Stripe needs to hold the code, not a discount.
  const marker = trialDays > 0 && c.percent_off === 100 && c.duration === "once";
  const discounts = (hasPercent || hasAmount) && !marker;
  if (discounts) {
    const off = hasPercent ? `${c.percent_off}% off` : `${((c.amount_off as number) / 100).toFixed(2)} ${(c.currency ?? "").toUpperCase()} off`;
    const when = c.duration === "forever" ? "" : c.duration === "repeating" && c.duration_in_months ? ` for ${c.duration_in_months} month${c.duration_in_months === 1 ? "" : "s"}` : c.duration === "once" ? " on the first payment" : "";
    parts.push(off + when);
  }
  if (trialDays > 0) parts.push(`${trialDays} days of Pro free`);
  return { detail: parts.join(", "), discounts };
}

/**
 * Checks a code against Stripe's Promotion Codes. Stripe decides: the code
 * must exist and be active, not past `expires_at`, not out of redemptions, and
 * its coupon still valid. Anything else falls back to the standard checkout.
 */
export async function lookupOffer(stripe: Api, raw: unknown, now: Date = new Date()): Promise<OfferLookup> {
  const code = normalizeCode(raw);
  if (!code) return { status: "unknown" };
  const list = await stripe.call<{ data: StripePromotionCode[] }>("GET", "/v1/promotion_codes", { code, limit: "10", "expand[0]": "data.coupon" });
  // Promotion codes are case-insensitive in Stripe; an inactive one may share the code with an active one.
  const matches = (list.data ?? []).filter((p) => p.code.toLowerCase() === code);
  if (!matches.length) return { status: "unknown" };
  const live = matches.find((p) => p.active);
  const p = live ?? matches[0];
  if (!p.active) return { status: "inactive" };
  if ((p.expires_at && now.getTime() >= p.expires_at * 1000) || p.coupon?.valid === false) return { status: "expired" };
  if (p.max_redemptions && (p.times_redeemed ?? 0) >= p.max_redemptions) return { status: "expired" };
  const trialDays = metadataTrialDays(p.metadata);
  const { detail, discounts } = describe(p, trialDays);
  return { status: "ok", offer: { code, promotionId: p.id, title: p.coupon.name?.trim() || "Offer", detail, trialDays, discounts } };
}

export type Interval = "month" | "year";

export interface Applied {
  code: string;
  kind: "offer" | "referral";
  offer?: Offer;
}

/** Free days for a checkout with this code applied: the longest of the standard trial, the offer's and the referral's. None once the customer has subscribed before. */
export function appliedTrialDays(a: Applied | undefined, s: BillingSettings, trialUsed = false): number {
  if (trialUsed) return 0;
  return Math.max(s.trialDays, a?.kind === "referral" ? s.referral.referredTrialDays : 0, a?.offer?.trialDays ?? 0);
}

export interface CheckoutInput {
  priceId: string;
  customer: string;
  userId: string;
  successUrl: string;
  cancelUrl: string;
  applied?: Applied;
  /** The customer already had a subscription, so this one starts without a trial. */
  trialUsed?: boolean;
}

/**
 * The form Stripe's Checkout Sessions API gets. Stripe refuses
 * `allow_promotion_codes` together with `discounts`, so a pre-applied
 * discounting offer replaces the code box and everything else keeps it.
 */
export function checkoutForm(i: CheckoutInput, s: BillingSettings): Record<string, string> {
  const a = i.applied;
  const days = appliedTrialDays(a, s, i.trialUsed);
  const form: Record<string, string> = {
    mode: "subscription",
    customer: i.customer,
    client_reference_id: i.userId,
    "line_items[0][price]": i.priceId,
    "line_items[0][quantity]": "1",
    "subscription_data[metadata][user_id]": i.userId,
    success_url: i.successUrl,
    cancel_url: i.cancelUrl,
  };
  if (days > 0) form["subscription_data[trial_period_days]"] = String(days);
  if (a) form["subscription_data[metadata][offer_code]"] = a.code;
  if (a?.offer?.discounts) form["discounts[0][promotion_code]"] = a.offer.promotionId;
  else form.allow_promotion_codes = "true";
  return form;
}
