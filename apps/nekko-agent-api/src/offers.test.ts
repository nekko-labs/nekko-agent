import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, appliedTrialDays, checkoutForm, lookupOffer, metadataTrialDays, normalizeCode, settingsFromEnv } from "./offers.js";

const SETTINGS = { trialDays: 3, linkBase: "https://links.test/go/", referral: { enabled: true, prefix: "r-", referredTrialDays: 5, referrerCreditMonths: 1, capPerYear: 4 } };

const promo = (over: Record<string, unknown> = {}) => ({
  id: "promo_1", code: "TEST-CODE", active: true, expires_at: null, max_redemptions: null, times_redeemed: 0, metadata: {},
  coupon: { name: "Test offer", valid: true, percent_off: 7, duration: "repeating", duration_in_months: 2 }, ...over,
});
const stripeWith = (...data: unknown[]) => ({ call: async () => ({ data }) }) as never;

describe("settings", () => {
  it("have neutral defaults: no trial, referrals off", () => {
    expect(DEFAULT_SETTINGS.trialDays).toBe(0);
    expect(DEFAULT_SETTINGS.referral.enabled).toBe(false);
    expect(settingsFromEnv({})).toEqual(DEFAULT_SETTINGS);
  });
  it("read the environment and ignore anything malformed", () => {
    expect(settingsFromEnv({ NEKKO_BILLING_TRIAL_DAYS: "4", NEKKO_REFERRALS_ENABLED: "true", NEKKO_REFERRAL_TRIAL_DAYS: "6", NEKKO_REFERRAL_CREDIT_MONTHS: "2", NEKKO_REFERRAL_CAP_PER_YEAR: "3", NEKKO_LINK_BASE: "https://l.test/go/" }))
      .toEqual({ trialDays: 4, earlyCardBonusDays: 0, linkBase: "https://l.test/go/", referral: { enabled: true, prefix: "r-", referredTrialDays: 6, referrerCreditMonths: 2, capPerYear: 3 } });
    expect(settingsFromEnv({ NEKKO_BILLING_EARLY_CARD_BONUS_DAYS: "7", NEKKO_BILLING_TRIAL_DAYS: "14" }))
      .toMatchObject({ earlyCardBonusDays: 7, trialDays: 14 });
    expect(settingsFromEnv({ NEKKO_BILLING_TRIAL_DAYS: "-1", NEKKO_REFERRAL_CAP_PER_YEAR: "lots", NEKKO_LINK_BASE: "http://insecure.test/" })).toEqual(DEFAULT_SETTINGS);
  });
});

describe("lookupOffer against Stripe promotion codes", () => {
  const now = new Date("2030-01-01T00:00:00Z");
  it("honours an active promotion code, ignoring case and spaces", async () => {
    const hit = await lookupOffer(stripeWith(promo()), " TEST-code ", now);
    expect(hit).toEqual({ status: "ok", offer: { code: "test-code", promotionId: "promo_1", title: "Test offer", detail: "7% off for 2 months", trialDays: 0, discounts: true } });
  });
  it("reads a trial length from metadata, and does not treat its marker coupon as a discount", async () => {
    const hit = await lookupOffer(stripeWith(promo({ metadata: { trial_days: "9" }, coupon: { name: "Trial", percent_off: 100, duration: "once" } })), "test-code", now);
    expect(hit).toMatchObject({ status: "ok", offer: { trialDays: 9, discounts: false, detail: "9 days of Pro free" } });
    expect(metadataTrialDays({ trial_days: "0" })).toBe(0);
    expect(metadataTrialDays({ trial_days: "abc" })).toBe(0);
    expect(metadataTrialDays(undefined)).toBe(0);
  });
  it("falls back for unknown, inactive, expired, used-up and invalid-coupon codes", async () => {
    expect((await lookupOffer(stripeWith(), "test-code", now)).status).toBe("unknown");
    expect((await lookupOffer(stripeWith(promo()), "other", now)).status).toBe("unknown");
    expect((await lookupOffer(stripeWith(promo({ active: false })), "test-code", now)).status).toBe("inactive");
    expect((await lookupOffer(stripeWith(promo({ expires_at: Math.floor(now.getTime() / 1000) - 1 })), "test-code", now)).status).toBe("expired");
    expect((await lookupOffer(stripeWith(promo({ max_redemptions: 1, times_redeemed: 1 })), "test-code", now)).status).toBe("expired");
    expect((await lookupOffer(stripeWith(promo({ coupon: { valid: false, percent_off: 7 } })), "test-code", now)).status).toBe("expired");
    expect((await lookupOffer(stripeWith(promo()), "../x", now)).status).toBe("unknown");
  });
  it("prefers an active code when an old inactive one shares the name", async () => {
    expect((await lookupOffer(stripeWith(promo({ id: "old", active: false }), promo({ id: "new" })), "test-code", now))).toMatchObject({ status: "ok", offer: { promotionId: "new" } });
  });
  it("does not ask Stripe about a malformed code", async () => {
    let asked = false;
    await lookupOffer({ call: async () => { asked = true; return { data: [] }; } } as never, "no spaces here", now);
    expect(asked).toBe(false);
    expect(normalizeCode("A")).toBeNull();
  });
});

describe("checkoutForm", () => {
  const base = { priceId: "price_1", customer: "cus_1", userId: "u1", successUrl: "s", cancelUrl: "c" };
  const offer = { code: "test-code", promotionId: "promo_1", title: "t", detail: "d", trialDays: 0, discounts: true };
  it("starts the configured trial with a code box", () => {
    const f = checkoutForm(base, SETTINGS);
    expect(f["subscription_data[trial_period_days]"]).toBe("3");
    expect(f.allow_promotion_codes).toBe("true");
  });
  it("sends no trial when none is configured", () => {
    expect(checkoutForm(base, DEFAULT_SETTINGS)["subscription_data[trial_period_days]"]).toBeUndefined();
  });
  it("never sends discounts together with allow_promotion_codes", () => {
    const f = checkoutForm({ ...base, applied: { code: "test-code", kind: "offer", offer } }, SETTINGS);
    expect(f["discounts[0][promotion_code]"]).toBe("promo_1");
    expect(f.allow_promotion_codes).toBeUndefined();
  });
  it("takes the longest of the standard, offer and referral trials", () => {
    expect(appliedTrialDays({ code: "r-abc", kind: "referral" }, SETTINGS)).toBe(5);
    expect(appliedTrialDays({ code: "x", kind: "offer", offer: { ...offer, trialDays: 9, discounts: false } }, SETTINGS)).toBe(9);
    expect(appliedTrialDays({ code: "x", kind: "offer", offer: { ...offer, trialDays: 1 } }, SETTINGS)).toBe(3);
  });
});
