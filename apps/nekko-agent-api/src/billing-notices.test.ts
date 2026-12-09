import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOTICE_SCHEDULE, deriveNotices, noticeConfigFromEnv, scheduleFor, type NoticeInput,
} from "./billing-notices.js";

const NOW = new Date("2027-03-10T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
const base: NoticeInput = {
  status: "none", interval: null, trialEndsAt: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  method: null, retryCount: 0, nextRetryAt: null, endedForPayment: null,
  earlyCardBonusAvailable: false, earlyCardBonusDays: 0,
};
const card = { label: "Visa ending in 4242", expMonth: 12, expYear: 2029 };

describe("billing notices", () => {
  it("says nothing for a free account", () => {
    expect(deriveNotices(base, NOW)).toEqual([]);
  });

  it("trial without a method: info, then warning, then urgent the day before", () => {
    const t = (n: number) => deriveNotices({ ...base, status: "trialing", interval: "month", trialEndsAt: day(n) }, NOW)[0];
    expect(t(6).severity).toBe("info");
    expect(t(3).severity).toBe("warning");
    expect(t(1).severity).toBe("urgent");
    expect(t(6).action).toBe("add-payment-method");
    expect(t(1).dismissible).toBe(false);
    expect(t(6).dismissible).toBe(true);
    expect(t(6).text).toContain("Without one you move to the Free plan and your data is kept.");
  });

  it("names the early-card bonus only when it is on offer", () => {
    const withBonus = deriveNotices({ ...base, status: "trialing", interval: "month", trialEndsAt: day(5), earlyCardBonusAvailable: true, earlyCardBonusDays: 3 }, NOW)[0];
    expect(withBonus.text).toContain("get 3 extra days");
    const without = deriveNotices({ ...base, status: "trialing", interval: "month", trialEndsAt: day(5) }, NOW)[0];
    expect(without.text).not.toContain("extra days");
  });

  it("trial with a method: an info notice in the last week, nothing before", () => {
    const input = { ...base, status: "trialing" as const, interval: "month" as const, method: card };
    expect(deriveNotices({ ...input, trialEndsAt: day(20) }, NOW)).toEqual([]);
    const [n] = deriveNotices({ ...input, trialEndsAt: day(5) }, NOW);
    expect(n).toMatchObject({ kind: "trial-ending", severity: "info", action: "view-plan" });
    expect(n.text).toContain("Your Visa ending in 4242 is charged then.");
  });

  it("past due: urgent, names the retry date, never dismissible", () => {
    const [n] = deriveNotices({ ...base, status: "past_due", interval: "month", currentPeriodEnd: day(30), retryCount: 1, nextRetryAt: day(3), method: card }, NOW);
    expect(n).toMatchObject({ kind: "payment-failed", severity: "urgent", action: "update-payment-method", dismissible: false });
    expect(n.text).toContain("We try again on 13 March 2027.");
  });

  it("past due on the last retry says when the account moves to Free", () => {
    const [n] = deriveNotices({ ...base, status: "past_due", interval: "month", currentPeriodEnd: day(30), retryCount: 3, nextRetryAt: day(3), method: card }, NOW);
    expect(n.text).toContain("moves to the Free plan");
  });

  it("retries ran out: urgent and not dismissible, for 30 days", () => {
    const input = { ...base, endedForPayment: { canceledAt: day(-2) } };
    const [n] = deriveNotices(input, NOW);
    expect(n).toMatchObject({ kind: "payment-retries-ended", severity: "urgent", dismissible: false });
    expect(deriveNotices({ ...base, endedForPayment: { canceledAt: day(-40) } }, NOW)).toEqual([]);
  });

  it("cancels on a date, with resume", () => {
    const [n] = deriveNotices({ ...base, status: "active", interval: "month", currentPeriodEnd: day(12), cancelAtPeriodEnd: true, method: card }, NOW);
    expect(n).toMatchObject({ kind: "cancels-on", action: "resume", severity: "info" });
    expect(n.text).toBe("Your subscription ends on 22 March 2027. You keep Pro until then.");
  });

  it("yearly renewal inside the reminder window only, and not when canceling", () => {
    const input = { ...base, status: "active" as const, interval: "year" as const, method: card };
    expect(deriveNotices({ ...input, currentPeriodEnd: day(60) }, NOW)).toEqual([]);
    expect(deriveNotices({ ...input, currentPeriodEnd: day(20) }, NOW)[0].kind).toBe("renewal-coming");
    expect(deriveNotices({ ...input, currentPeriodEnd: day(20), cancelAtPeriodEnd: true }, NOW).map((n) => n.kind)).toEqual(["cancels-on"]);
    expect(deriveNotices({ ...input, interval: "month", currentPeriodEnd: day(20) }, NOW)).toEqual([]);
  });

  it("flags a card that expires before the next charge", () => {
    const expiring = { label: "Visa ending in 4242", expMonth: 3, expYear: 2027 };
    const n = deriveNotices({ ...base, status: "active", interval: "month", currentPeriodEnd: day(25), method: expiring }, NOW);
    expect(n[0]).toMatchObject({ kind: "method-expiring", severity: "warning", action: "update-payment-method" });
    expect(n[0].text).toContain("expires on 31 March 2027");
  });

  it("is derived: same state and clock give the same ids", () => {
    const input = { ...base, status: "past_due" as const, interval: "month" as const, currentPeriodEnd: day(30), retryCount: 1, nextRetryAt: day(3) };
    expect(deriveNotices(input, NOW)).toEqual(deriveNotices(input, new Date(NOW.getTime() + 3600_000)));
  });

  it("carries no amount and always a neutral phone sentence", () => {
    const all = [
      ...deriveNotices({ ...base, status: "past_due", interval: "year", currentPeriodEnd: day(30), retryCount: 1, nextRetryAt: day(3), method: card }, NOW),
      ...deriveNotices({ ...base, status: "trialing", interval: "month", trialEndsAt: day(2) }, NOW),
    ];
    for (const n of all) {
      expect(n.text).not.toMatch(/[$€£]|\d+\.\d\d/);
      expect(n.neutralText).toBe("Your account needs attention. Manage your account at nekkoagent.com.");
    }
  });

  it("orders the most urgent first", () => {
    const n = deriveNotices({ ...base, status: "trialing", interval: "month", trialEndsAt: day(5), method: { ...card, expMonth: 3, expYear: 2027 } }, NOW);
    expect(n.map((x) => x.severity)).toEqual(["warning", "info"]);
  });
});

describe("notice schedule", () => {
  it("has the defaults and reads overrides by country from configuration", () => {
    expect(scheduleFor(noticeConfigFromEnv(undefined), "GB")).toEqual(DEFAULT_NOTICE_SCHEDULE);
    const cfg = noticeConfigFromEnv(JSON.stringify({ byCountry: { gb: { renewalReminderDays: 45, trialEndingEmailDays: 5 } } }));
    expect(scheduleFor(cfg, "GB")).toMatchObject({ renewalReminderDays: 45, trialEndingEmailDays: 5, trialEndingNoticeDays: 7 });
    expect(scheduleFor(cfg, "US")).toEqual(DEFAULT_NOTICE_SCHEDULE);
  });

  it("ignores a bad value", () => {
    expect(noticeConfigFromEnv("not json").default).toEqual(DEFAULT_NOTICE_SCHEDULE);
    expect(noticeConfigFromEnv(JSON.stringify({ default: { renewalReminderDays: -3 } })).default).toEqual(DEFAULT_NOTICE_SCHEDULE);
  });

  it("changes when a notice shows", () => {
    const cfg = noticeConfigFromEnv(JSON.stringify({ byCountry: { GB: { renewalReminderDays: 45 } } }));
    const input = { ...base, status: "active" as const, interval: "year" as const, currentPeriodEnd: day(40), method: card };
    expect(deriveNotices(input, NOW, scheduleFor(cfg, "US"))).toEqual([]);
    expect(deriveNotices(input, NOW, scheduleFor(cfg, "GB"))[0].kind).toBe("renewal-coming");
  });
});
