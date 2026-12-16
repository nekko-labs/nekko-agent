/**
 * The billing emails against the billing notices: same facts, same dates, the
 * with-method and without-method variants, and no amount the data did not supply.
 */
import { describe, expect, it } from "vitest";
import { TEMPLATES } from "./templates.js";
import { deriveNotices, NEUTRAL_NOTICE_TEXT, type NoticeInput } from "../billing-notices.js";

const END = "2026-12-21T00:00:00Z";
const wallet = { brand: "Visa", last4: "1881", wallet: "apple_pay" };
const CURRENCY_SYMBOL = /[$€£¥]/;

describe("trial_started", () => {
  it("with a method: the charge date, how to cancel, and the reminder promise", () => {
    const out = TEMPLATES.trial_started({ trialEndsAt: END, hasPaymentMethod: true, ...wallet });
    expect(out.subject).toBe("Your Nekko Pro trial has started");
    expect(out.text).toContain("will be charged when the trial ends on 21 December 2026");
    expect(out.text).toContain("Cancel subscription");
    expect(out.text).toContain("We email you before the trial ends.");
    expect(out.html).toContain("will be charged when the trial ends");
  });

  it("without a method: add one before the end date, bonus days only when supplied, Free otherwise", () => {
    const out = TEMPLATES.trial_started({ trialEndsAt: END, hasPaymentMethod: false, bonusDays: 4 });
    expect(out.text).toContain("Add a payment method before the trial ends on 21 December 2026 to keep Pro and get 4 extra days.");
    expect(out.text).toContain("Without one your account moves to the Free plan on 21 December 2026.");
    expect(out.text).toContain("Your data stays and nothing is deleted.");
    expect(out.text).not.toContain("will be charged");
    const plain = TEMPLATES.trial_started({ trialEndsAt: END, hasPaymentMethod: false, bonusDays: 0 });
    expect(plain.text).not.toContain("extra days");
  });

  it("claims only what the plan catalog ships today", () => {
    const out = TEMPLATES.trial_started({ trialEndsAt: END, hasPaymentMethod: true });
    expect(out.text).toContain("once they ship, your Library on every device and sharing artifacts and designs by link");
    expect(out.text).not.toMatch(/zero data retention/i);
  });
});

describe("trial_ending", () => {
  it("the subject follows the days left, never a fixed number", () => {
    expect(TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 3 }).subject).toBe("Your Nekko Pro trial ends in 3 days");
    expect(TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 7 }).subject).toBe("Your Nekko Pro trial ends in 7 days");
    expect(TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 1 }).subject).toBe("Your Nekko Pro trial ends tomorrow");
    expect(TEMPLATES.trial_ending({ trialEndsAt: END }).subject).toBe("Your Nekko Pro trial is ending soon");
  });

  it("with a method: the supplied amount, the date and how to cancel", () => {
    const out = TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 3, hasPaymentMethod: true, amountMinor: 7, currency: "usd", ...wallet });
    expect(out.text).toContain("Apple Pay (Visa ending in 1881) will be charged $0.07 on 21 December 2026.");
    expect(out.text).toContain("Cancel before then and you pay nothing.");
    expect(out.html).toContain("Cancel before then and you pay nothing.");
  });

  it("with a method and no amount supplied: no amount appears", () => {
    const out = TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 3, hasPaymentMethod: true });
    expect(out.text).not.toMatch(CURRENCY_SYMBOL);
    expect(out.html).not.toMatch(CURRENCY_SYMBOL);
    expect(out.text).toContain("Your first charge will occur on 21 December 2026.");
  });

  it("without a method: what happens, the bonus only when supplied, no charge wording", () => {
    const out = TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 3, hasPaymentMethod: false, bonusDays: 3 });
    expect(out.text).toContain("Add a payment method before then to keep Pro.");
    expect(out.text).toContain("Without one your account moves to the Free plan and your data is kept.");
    expect(out.text).toContain("3 extra days of Pro free");
    expect(out.text).not.toContain("charged");
    expect(out.text).not.toMatch(CURRENCY_SYMBOL);
    expect(TEMPLATES.trial_ending({ trialEndsAt: END, hasPaymentMethod: false, bonusDays: 0 }).text).not.toContain("extra days");
  });
});

describe("payment_failed", () => {
  it("a retry that is coming says when", () => {
    const out = TEMPLATES.payment_failed({ total: 5, currency: "usd", nextRetryAt: "2026-12-24T00:00:00Z", final: false });
    expect(out.text).toContain("We'll try again: 24 December 2026");
    expect(out.text).toContain("Amount: $0.05");
  });

  it("the last failure says the account moves to Free, not that we try again", () => {
    const out = TEMPLATES.payment_failed({ total: 5, currency: "usd", nextRetryAt: "2026-12-24T00:00:00Z", final: true });
    expect(out.text).toContain("If it is not fixed by 24 December 2026, your account moves to the Free plan.");
    expect(out.text).not.toContain("try again");
    expect(out.html).not.toContain("try again");
  });
});

describe("renewal_reminder", () => {
  it("states the supplied date and amount and does not hard-code a number of days", () => {
    const out = TEMPLATES.renewal_reminder({ renewalAt: "2027-01-20T00:00:00Z", amountMinor: 9, currency: "usd" });
    expect(out.text).toContain("renews on 20 January 2027");
    expect(out.text).toContain("$0.09");
    expect(out.html).not.toMatch(/\b30 days\b/);
    expect(out.text).not.toMatch(/\b30 days\b/);
    const none = TEMPLATES.renewal_reminder({});
    expect(none.text).not.toMatch(/\b\d+ days\b/);
    expect(none.text).not.toMatch(CURRENCY_SYMBOL);
  });
});

describe("subscription_ended", () => {
  it("says which reason, that the account is on Free and the data stays", () => {
    const paid = TEMPLATES.subscription_ended({ reason: "payment_failed" });
    expect(paid.text).toContain("We could not take your payment after several tries");
    expect(paid.text).toContain("Your account is now on the Free plan. All your data stays.");
    expect(TEMPLATES.subscription_ended({ reason: "canceled" }).text).toContain("as you asked");
  });
});

describe("no amount, price or offer that the data did not supply", () => {
  const bare = ["trial_started", "trial_ending", "trial_converted", "trial_expired", "payment_method_added", "subscription_canceled", "subscription_resumed", "subscription_ended", "plan_changed"] as const;
  for (const kind of bare) {
    it(`${kind}: no currency symbol without amount data`, () => {
      const out = TEMPLATES[kind]({ trialEndsAt: END, hasPaymentMethod: true, ...wallet });
      expect(out.subject).not.toMatch(CURRENCY_SYMBOL);
      expect(out.text).not.toMatch(CURRENCY_SYMBOL);
      expect(out.html).not.toMatch(CURRENCY_SYMBOL);
    });
  }
});

describe("the email says what the matching notice says", () => {
  const base: NoticeInput = {
    status: "trialing", interval: "month", trialEndsAt: END, currentPeriodEnd: END, cancelAtPeriodEnd: false,
    method: null, retryCount: 0, nextRetryAt: null, endedForPayment: null, earlyCardBonusAvailable: true, earlyCardBonusDays: 3,
  };
  const now = new Date("2026-12-19T00:00:00Z");

  it("trial ending without a method: same date, same consequence, same bonus", () => {
    const notice = deriveNotices(base, now)[0];
    const mail = TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 2, hasPaymentMethod: false, bonusDays: 3 }).text;
    expect(notice.text).toContain("21 December 2026");
    expect(mail).toContain("21 December 2026");
    expect(notice.text).toContain("Add a payment method to keep Pro");
    expect(mail).toContain("Add a payment method before then to keep Pro");
    expect(notice.text).toContain("move to the Free plan and your data is kept");
    expect(mail).toContain("moves to the Free plan and your data is kept");
    expect(notice.text).toContain("3 extra days");
    expect(mail).toContain("3 extra days");
  });

  it("trial ending with a method: same date and the same cancel promise", () => {
    const notice = deriveNotices({ ...base, method: { label: "Apple Pay (Visa ending in 1881)", expMonth: 12, expYear: 2030 } }, now)[0];
    const mail = TEMPLATES.trial_ending({ trialEndsAt: END, daysLeft: 2, hasPaymentMethod: true, amountMinor: 100, currency: "usd", ...wallet }).text;
    expect(notice.text).toContain("Cancel before then and you pay nothing.");
    expect(mail).toContain("Cancel before then and you pay nothing.");
    expect(notice.text).toContain("Apple Pay (Visa ending in 1881) is charged then");
    expect(mail).toContain("Apple Pay (Visa ending in 1881) will be charged");
  });

  it("final failed payment: same date, same consequence", () => {
    const notice = deriveNotices({ ...base, status: "past_due", retryCount: 3, nextRetryAt: "2026-12-24T00:00:00Z" }, now).find((n) => n.kind === "payment-failed")!;
    const mail = TEMPLATES.payment_failed({ total: 5, currency: "usd", nextRetryAt: "2026-12-24T00:00:00Z", final: true }).text;
    expect(notice.text).toContain("If it is not fixed by 24 December 2026, your account moves to the Free plan.");
    expect(mail).toContain("If it is not fixed by 24 December 2026, your account moves to the Free plan.");
    expect(notice.neutralText).toBe(NEUTRAL_NOTICE_TEXT);
  });

  it("retries ran out: same facts in the ended email", () => {
    const notice = deriveNotices({ ...base, status: "canceled", endedForPayment: { canceledAt: "2026-12-18T00:00:00Z" } }, now)[0];
    const mail = TEMPLATES.subscription_ended({ reason: "payment_failed" }).text;
    expect(notice.text).toContain("Your data is kept");
    expect(mail).toContain("All your data stays");
    expect(notice.text).toContain("You can start Pro again from your account page.");
    expect(mail).toContain("You can start Pro again from your account page.");
  });

  it("yearly renewal: same date", () => {
    const notice = deriveNotices({ ...base, status: "active", interval: "year", currentPeriodEnd: "2027-01-10T00:00:00Z" }, now).find((n) => n.kind === "renewal-coming")!;
    const mail = TEMPLATES.renewal_reminder({ renewalAt: "2027-01-10T00:00:00Z" }).text;
    expect(notice.text).toContain("10 January 2027");
    expect(mail).toContain("10 January 2027");
  });
});
