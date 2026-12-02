import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BILLING, checkoutForm, lookupOffer, normalizeCode, trialDays } from "./offers.js";

describe("the offers copy", () => {
  it("matches the billing section of packages/shared/src/plan-catalog.json", () => {
    const catalog = JSON.parse(readFileSync(new URL("../../../packages/shared/src/plan-catalog.json", import.meta.url), "utf8"));
    expect(BILLING).toEqual(catalog.billing);
  });

  it("holds the agreed defaults", () => {
    expect(BILLING.entity).toBe("Nekko Labs LLC");
    expect(BILLING.pro).toEqual({ monthlyCents: 2000, yearlyCents: 18000, trialDays: 14 });
    expect(BILLING.referral).toMatchObject({ referredTrialDays: 30, referrerCreditMonths: 1, capPerYear: 12 });
  });

  it("only lists well-formed, unique codes that cannot be mistaken for a referral link", () => {
    const codes = BILLING.offers.map((o) => o.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) {
      expect(normalizeCode(c)).toBe(c);
      expect(c.startsWith(BILLING.referral.prefix)).toBe(false);
    }
  });
});

describe("lookupOffer", () => {
  const now = new Date("2026-12-02T00:00:00Z");
  const billing = { offers: [
    { code: "live", active: true, kind: "trial", trialDays: 30, title: "t", detail: "d", audience: "a", expires: null },
    { code: "off", active: false, kind: "trial", trialDays: 30, title: "t", detail: "d", audience: "a", expires: null },
    { code: "old", active: true, kind: "percent", percentOff: 10, months: 1, title: "t", detail: "d", audience: "a", expires: "2026-12-01T00:00:00Z" },
  ] as const };
  it("honours only active, unexpired codes, ignoring case and spaces", () => {
    expect(lookupOffer(" LIVE ", now, { offers: [...billing.offers] }).status).toBe("ok");
    expect(lookupOffer("off", now, { offers: [...billing.offers] }).status).toBe("inactive");
    expect(lookupOffer("old", now, { offers: [...billing.offers] }).status).toBe("expired");
    expect(lookupOffer("missing", now, { offers: [...billing.offers] }).status).toBe("unknown");
    expect(lookupOffer(42, now, { offers: [...billing.offers] }).status).toBe("unknown");
  });
});

describe("checkoutForm", () => {
  const base = { priceId: "price_1", customer: "cus_1", userId: "u1", successUrl: "s", cancelUrl: "c" };
  it("starts the standard trial with a code box", () => {
    const f = checkoutForm(base);
    expect(f["subscription_data[trial_period_days]"]).toBe("14");
    expect(f.allow_promotion_codes).toBe("true");
    expect(f["discounts[0][coupon]"]).toBeUndefined();
  });
  it("never sends discounts together with allow_promotion_codes", () => {
    const founder = BILLING.offers.find((o) => o.code === "founder")!;
    const f = checkoutForm({ ...base, applied: { code: "founder", kind: "offer", offer: founder } });
    expect(f["discounts[0][coupon]"]).toBe("nekko-founder");
    expect(f.allow_promotion_codes).toBeUndefined();
  });
  it("gives a referred account the referral trial", () => {
    expect(checkoutForm({ ...base, applied: { code: "r-abc", kind: "referral" } })["subscription_data[trial_period_days]"]).toBe("30");
    expect(trialDays()).toBe(14);
  });
});
