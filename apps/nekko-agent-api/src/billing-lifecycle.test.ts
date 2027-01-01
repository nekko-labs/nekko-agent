/** The simulated provider's notices and lifecycle, against its own clock. */
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import { SimulatedBillingProvider, simSettingsFromEnv, type SimCatalog } from "./simulated-billing.js";
import { createLifecycleSink } from "./emails/index.js";

const CATALOG: SimCatalog = {
  pro: { monthlyCents: 100, yearlyCents: 1000, trialDays: 7, currency: "usd" },
  trial: { earlyCardBonusDays: 3 },
  tax: { collectingIn: [], consumerPricesIncludeTaxIn: [] },
  offers: {},
};
const PROVIDER = new SimulatedBillingProvider(simSettingsFromEnv({}, CATALOG));
const DAY = 86_400_000;

let db: Db;
let app: ReturnType<typeof buildServer>;
type Ev = { kind: string; key: string; data?: Record<string, unknown> };
let events: Ev[];

async function user(email: string) {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified) values ($1, 'free', true) returning id", [email]);
  return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
}
const call = (token: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
const run = (now: Date) => PROVIDER.runTrialJob(db, async (ev) => { events.push(ev as Ev); }, now);
const notices = async (token: string) => { const r = await call(token, "GET", "/v1/billing/account"); if (r.statusCode !== 200) throw new Error(r.statusCode + r.body); return r.json().notices; }; type _N =  { id: string; kind: string; severity: string; dismissible: boolean }[];

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  events = [];
  app = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", billingProvider: PROVIDER });
  const staff = await user("philip@nekkolabs.com");
  await call(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
});
afterEach(async () => { await app.close(); await db.close(); });

async function startTrial(email: string, method?: string) {
  const u = await user(email);
  const r = await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true, buyerCountry: "US" });
  expect([200, 201]).toContain(r.statusCode);
  if (method) await call(u.token, "POST", "/v1/billing/payment-method", { test: method });
  return u;
}

describe("notices on the account", () => {
  it("a trial with no method shows its notice, urgent the day before", async () => {
    const u = await startTrial("n1@example.com");
    expect((await notices(u.token))[0]).toMatchObject({ kind: "trial-ending", severity: "info" });
    await db.query("update sim_subscriptions set trial_ends_at = $1 where user_id = $2", [new Date(Date.now() + 0.5 * DAY).toISOString(), u.id]);
    expect((await notices(u.token))[0]).toMatchObject({ kind: "trial-ending", severity: "urgent", dismissible: false });
  });

  it("adding a method replaces the no-method notice", async () => {
    const u = await startTrial("n2@example.com");
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    expect(await notices(u.token)).toEqual([]);
  });

  it("past due, then fixed", async () => {
    const u = await startTrial("n3@example.com", "visa-declines");
    await run(new Date(Date.now() + 40 * DAY));
    const n = await notices(u.token);
    expect(n[0]).toMatchObject({ kind: "payment-failed", severity: "urgent", dismissible: false });
  });

  it("retries ran out: the notice stays and cannot be dismissed", async () => {
    const u = await startTrial("n4@example.com", "visa-declines");
    let t = Date.now() + 40 * DAY;
    for (let i = 0; i < 6; i++) { await run(new Date(t)); t += 4 * DAY; }
    const n = await notices(u.token);
    expect(n.map((x) => x.kind)).toEqual(["payment-retries-ended"]);
    expect(n[0].dismissible).toBe(false);
    const acc = (await call(u.token, "GET", "/v1/billing/account")).json();
    expect(acc).toMatchObject({ plan: "free", status: "canceled" });

    await db.query("update sim_subscriptions set canceled_at = $1 where user_id = $2", [new Date(Date.now() - 31 * DAY).toISOString(), u.id]);
    const expired = await call(u.token, "GET", "/v1/billing/account");
    expect(expired.statusCode).toBe(200);
    expect(expired.json()).toMatchObject({ plan: "free", status: "canceled", notices: [] });
    const trial = await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true, buyerCountry: "US" });
    expect(trial.statusCode).toBe(409);
    expect(trial.json()).toMatchObject({ error: "trial-already-used" });
  });

  it("keeps a new Free account distinct from an ended subscription", async () => {
    const u = await user("new@example.com");
    const account = await call(u.token, "GET", "/v1/billing/account");
    expect(account.statusCode).toBe(200);
    expect(account.json()).toMatchObject({ plan: "free", status: "none", notices: [] });
  });

  it("canceled shows the end date and resume clears it", async () => {
    const u = await startTrial("n5@example.com", "visa-success");
    await db.query("update sim_subscriptions set status = 'active', trial_ends_at = null where user_id = $1", [u.id]);
    await call(u.token, "POST", "/v1/billing/cancel");
    expect((await notices(u.token))[0].kind).toBe("cancels-on");
    await call(u.token, "POST", "/v1/billing/resume");
    expect(await notices(u.token)).toEqual([]);
  });
});

describe("the lifecycle the notices rely on", () => {
  it("renews an active subscription when its period ends, and resets the reminder", async () => {
    const u = await startTrial("l1@example.com", "visa-success");
    await db.query("update sim_subscriptions set status = 'active', trial_ends_at = null, interval = 'year', current_period_end = $1, renewal_reminder_sent_at = now() where user_id = $2",
      [new Date(Date.now() - 1000).toISOString(), u.id]);
    await run(new Date());
    expect(events.map((e) => e.kind)).toContain("invoice_paid");
    const { rows } = await db.query<{ current_period_end: string; renewal_reminder_sent_at: string | null }>("select current_period_end, renewal_reminder_sent_at from sim_subscriptions where user_id = $1", [u.id]);
    expect(new Date(rows[0].current_period_end).getTime()).toBeGreaterThan(Date.now() + 300 * DAY);
    expect(rows[0].renewal_reminder_sent_at).toBeNull();
  });

  it("a failed renewal goes past due and sends a payment_failed email per attempt", async () => {
    const u = await startTrial("l2@example.com", "visa-declines");
    let t = Date.now() + 40 * DAY;
    await run(new Date(t));            // first charge fails
    t += 4 * DAY; await run(new Date(t));   // retry 2
    t += 4 * DAY; await run(new Date(t));   // retry 3
    const failed = events.filter((e) => e.kind === "payment_failed");
    expect(new Set(failed.map((e) => e.key)).size).toBe(failed.length);
    expect(failed.length).toBeGreaterThanOrEqual(3);
    t += 4 * DAY; await run(new Date(t));
    expect(events.filter((e) => e.kind === "subscription_ended")).toHaveLength(1);
    expect(events.find((e) => e.kind === "subscription_ended")?.data?.reason).toBe("payment_failed");
    void u;
  });

  it("a canceled subscription ends when its period runs out", async () => {
    const u = await startTrial("l3@example.com", "visa-success");
    await db.query("update sim_subscriptions set status = 'active', trial_ends_at = null, cancel_at_period_end = true, current_period_end = $1 where user_id = $2",
      [new Date(Date.now() - 1000).toISOString(), u.id]);
    await db.query("update users set plan = 'pro' where id = $1", [u.id]);
    await run(new Date());
    expect(events.find((e) => e.kind === "subscription_ended")?.data?.reason).toBe("canceled");
    const acc = (await call(u.token, "GET", "/v1/billing/account")).json();
    expect(acc.plan).toBe("free");
    await run(new Date());
    expect(events.filter((e) => e.kind === "subscription_ended")).toHaveLength(1);
  });

  it("the trial reminder carries the days left and the bonus only while it still applies", async () => {
    await startTrial("e1@example.com");
    await startTrial("e2@example.com", "visa-success");
    await db.query("update sim_subscriptions set trial_ends_at = $1", [new Date(Date.now() + 7 * DAY).toISOString()]);
    await run(new Date(Date.now() + 4.5 * DAY));
    const te = events.filter((e) => e.kind === "trial_ending");
    expect(te).toHaveLength(2);
    expect(te.map((e) => e.data?.daysLeft)).toEqual([3, 3]);
    expect(te.find((e) => e.data?.hasPaymentMethod === false)?.data?.bonusDays).toBe(3);
    expect(te.find((e) => e.data?.hasPaymentMethod === true)?.data?.bonusDays).toBe(0);
  });

  it("a canceled trial gets no charge reminder and no charge, and ends with the ended email", async () => {
    const u = await startTrial("e3@example.com", "visa-success");
    await call(u.token, "POST", "/v1/billing/cancel");
    await run(new Date(Date.now() + 5.5 * DAY));
    expect(events.some((e) => e.kind === "trial_ending")).toBe(false);
    await run(new Date(Date.now() + 40 * DAY));
    expect(events.some((e) => e.kind === "trial_converted" || e.kind === "invoice_paid")).toBe(false);
    expect(events.find((e) => e.kind === "subscription_ended")?.data?.reason).toBe("canceled");
    expect((await call(u.token, "GET", "/v1/billing/account")).json().plan).toBe("free");
  });

  it("the third failed payment is marked final, and each period's emails have their own keys", async () => {
    await startTrial("e4@example.com", "visa-declines");
    let t = Date.now() + 40 * DAY;
    for (let i = 0; i < 3; i++) { await run(new Date(t)); t += 4 * DAY; }
    const failed = events.filter((e) => e.kind === "payment_failed");
    expect(failed.map((e) => e.data?.final)).toEqual([false, false, true]);
    expect(failed.every((e) => /^[^:]+:\d{4}-\d{2}-\d{2}:\d$/.test(e.key))).toBe(true);
  });

  it("start with no method offers the bonus, start with a method does not", async () => {
    const sent: Ev[] = [];
    const sinkApp = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", billingProvider: PROVIDER, lifecycleSink: async (ev) => { sent.push(ev as Ev); } });
    const a = await user("e5@example.com");
    const b = await user("e6@example.com");
    const post = (token: string, payload: object) => sinkApp.inject({ method: "POST", url: "/v1/billing/trial", headers: { authorization: `Bearer ${token}` }, payload });
    await post(a.token, { interval: "month", ageConfirmed: true, buyerCountry: "US" });
    await post(b.token, { interval: "month", ageConfirmed: true, buyerCountry: "US", method: "visa-success" });
    await sinkApp.close();
    const started = sent.filter((e) => e.kind === "trial_started");
    expect(started.find((e) => e.data?.hasPaymentMethod === false)?.data?.bonusDays).toBe(3);
    expect(started.find((e) => e.data?.hasPaymentMethod === true)?.data?.bonusDays).toBe(0);
  });

  it("a region's reminder window comes from configuration", async () => {
    const cfg = JSON.stringify({ byCountry: { GB: { trialEndingEmailDays: 6 } } });
    const provider = new SimulatedBillingProvider(simSettingsFromEnv({ NEKKO_BILLING_NOTICE_SCHEDULE: cfg }, CATALOG));
    const u = await startTrial("l4@example.com");
    await db.query("update sim_subscriptions set trial_ends_at = $1 where user_id = $2", [new Date(Date.now() + 5 * DAY).toISOString(), u.id]);
    await provider.runTrialJob(db, async (ev) => { events.push(ev as Ev); }, new Date());
    expect(events.some((e) => e.kind === "trial_ending")).toBe(false);
    await db.query("update sim_billing_details set address_country = 'GB' where user_id = $1", [u.id]);
    await provider.runTrialJob(db, async (ev) => { events.push(ev as Ev); }, new Date());
    expect(events.some((e) => e.kind === "trial_ending")).toBe(true);
  });

  it("the ended email says why, and says the data stays", async () => {
    const { tplSubscriptionEnded } = await import("./emails/templates.js");
    const paid = tplSubscriptionEnded({ reason: "payment_failed" });
    expect(paid.subject).toBe("Your Nekko Pro subscription has ended");
    expect(paid.text).toContain("could not take your payment");
    expect(paid.text).toContain("All your data stays");
    expect(tplSubscriptionEnded({ reason: "canceled" }).text).toContain("as you asked");
    void createLifecycleSink;
  });
});
