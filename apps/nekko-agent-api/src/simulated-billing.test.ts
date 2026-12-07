/**
 * Tests for the simulated billing provider.
 * Covers: trial flow, payment methods, billing details, plan changes,
 * cancel/resume, invoices, tax, reverse charge, invoice numbering,
 * decline path, account deletion keeping invoices, the billing gate.
 */
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import { SimulatedBillingProvider, simSettingsFromEnv } from "./simulated-billing.js";
import type { SimCatalog } from "./simulated-billing.js";
import { computeTax } from "./tax.js";
import { renderInvoiceHtml, renderInvoicePdf } from "./invoice-renderer.js";

// Catalog with test amounts (not real prices; placeholder values only).
const TEST_CATALOG: SimCatalog = {
  pro: { monthlyCents: 100, yearlyCents: 1000, trialDays: 7, currency: "usd" },
  trial: { earlyCardBonusDays: 3 },
  tax: { collectingIn: ["EU", "GB", "JP", "AU"], consumerPricesIncludeTaxIn: ["AU", "GB"] },
  offers: { "launch": { title: "Launch offer", detail: "30 days free", trialDays: 30 } },
};

const SIM_SETTINGS = simSettingsFromEnv({}, TEST_CATALOG);
const PROVIDER = new SimulatedBillingProvider(SIM_SETTINGS);

let db: Db;
let app: ReturnType<typeof buildServer>;

async function user(email: string, opts: { verified?: boolean; plan?: string } = {}) {
  const { rows } = await db.query<{ id: string }>(
    "insert into users (email, plan, email_verified) values ($1, $2, $3) returning id",
    [email, opts.plan ?? "free", opts.verified ?? true],
  );
  return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
}

function call(token: string | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) {
  return app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
}
const setBilling = async (token: string, state: string) => call(token, "PUT", "/v1/staff/features/billing", { state });

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  app = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", billingProvider: PROVIDER });
});
afterEach(async () => { await app.close(); await db.close(); });

// --- Gate ---
describe("billing gate", () => {
  it("returns 404 on all billing routes when billing is off", async () => {
    const u = await user("u@test.com");
    for (const [method, url] of [
      ["GET", "/v1/billing/account"],
      ["POST", "/v1/billing/trial"],
      ["POST", "/v1/billing/payment-method"],
      ["DELETE", "/v1/billing/payment-method"],
      ["PUT", "/v1/billing/details"],
      ["GET", "/v1/billing/invoices"],
    ] as const) {
      expect((await call(u.token, method, url)).statusCode).toBe(404);
    }
  });

  it("requires auth on billing routes", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    expect((await call(null, "GET", "/v1/billing/account")).statusCode).toBe(401);
    expect((await call(null, "POST", "/v1/billing/trial")).statusCode).toBe(401);
  });

  it("shows billing as available when simulated provider is configured", async () => {
    const u = await user("u@test.com");
    const me = await call(u.token, "GET", "/v1/auth/me");
    // billing is in available but off until switched on
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const me2 = await call(u.token, "GET", "/v1/auth/me");
    expect(me2.json().account.features.billing).toBe(true);
  });
});

// --- Plans ---
describe("plans", () => {
  it("returns simulated prices from the catalog", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const plans = await call(null, "GET", "/v1/billing/plans");
    expect(plans.statusCode).toBe(200);
    expect(plans.json()).toMatchObject({
      mode: "simulated",
      plans: [
        { id: "pro", amount: 100, currency: "usd", interval: "month" },
        { id: "pro", amount: 1000, currency: "usd", interval: "year" },
      ],
      trialDays: 7,
    });
  });
});

// --- Trial ---
describe("trial", () => {
  async function turnOn() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
  }

  it("starts a trial for a free verified account", async () => {
    await turnOn();
    const u = await user("tester@example.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.trialDays).toBe(7);
    expect(body.interval).toBe("month");
    expect(body.trialEndsAt).toBeTruthy();

    // User plan should be pro now.
    const { rows } = await db.query<{ plan: string }>("select plan from users where id = $1", [u.id]);
    expect(rows[0].plan).toBe("pro");

    // Account endpoint should reflect trialing status.
    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json()).toMatchObject({ status: "trialing", plan: "pro", interval: "month" });
  });

  it("refuses a second trial for the same email", async () => {
    await turnOn();
    const u = await user("tester@example.com");
    expect((await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true })).statusCode).toBe(201);
    expect((await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true })).statusCode).toBe(409);

    // Simulate: delete user and re-sign-up with same email.
    await db.query("delete from users where id = $1", [u.id]);
    const { rows } = await db.query<{ id: string }>(
      "insert into users (email, email_verified, plan) values ('tester@example.com', true, 'free') returning id",
    );
    const newToken = await issueToken(db, rows[0].id);
    const r = await call(newToken, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("trial-already-used");
  });

  it("refuses trial for unverified email", async () => {
    await turnOn();
    const u = await user("unverified@example.com", { verified: false });
    expect((await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true })).statusCode).toBe(403);
  });

  it("refuses trial for a user already on a paid plan", async () => {
    await turnOn();
    const u = await user("pro@example.com", { plan: "pro" });
    expect((await call(u.token, "POST", "/v1/billing/trial")).statusCode).toBe(409);
  });

  it("supports yearly interval", async () => {
    await turnOn();
    const u = await user("yearly@example.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", { interval: "year", ageConfirmed: true });
    expect(r.statusCode).toBe(201);
    expect(r.json().interval).toBe("year");
  });
});

// --- Age confirmation ---
describe("age confirmation", () => {
  it("returns 422 when ageConfirmed is missing", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("age-test@example.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", { interval: "month" });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("age-confirmation-required");
  });

  it("returns 422 when ageConfirmed is false", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("age-false@example.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: false });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("age-confirmation-required");
  });
});

// --- Withdrawal waiver (EU/EEA/GB) ---
describe("withdrawal waiver", () => {
  async function euUser(email: string) {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user(email);
    // Set an EU billing country before starting a trial.
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    // Now save EU billing details.
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "DE", isCompany: false });
    return u;
  }

  it("requiresWithdrawalWaiver is true for EU non-company accounts", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("eu-waiver@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "DE", isCompany: false });
    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().requiresWithdrawalWaiver).toBe(true);
  });

  it("requiresWithdrawalWaiver is false for EU company accounts", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("eu-co@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "DE", isCompany: true });
    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().requiresWithdrawalWaiver).toBe(false);
  });

  it("requiresWithdrawalWaiver is false for non-EU accounts", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("us-user@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "US" });
    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().requiresWithdrawalWaiver).toBe(false);
  });

  it("plan change requires waiver for EU non-company buyer", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("eu-change@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "FR", isCompany: false });

    // Without waiver -> 422.
    const noWaiver = await call(u.token, "POST", "/v1/billing/change", { interval: "year" });
    expect(noWaiver.statusCode).toBe(422);
    expect(noWaiver.json().error).toBe("withdrawal-waiver-required");

    // With waiver -> 200.
    const withWaiver = await call(u.token, "POST", "/v1/billing/change", { interval: "year", withdrawalWaiver: true });
    expect(withWaiver.statusCode).toBe(200);
  });

  it("stores withdrawal waiver timestamp and terms version", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("eu-waiver-stored@example.com");
    await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true, withdrawalWaiver: true, termsVersion: "2026-01", interval: "month",
    });

    const { rows } = await db.query<{ age_confirmed_at: string | null; withdrawal_waiver_at: string | null; withdrawal_waiver_terms: string | null }>(
      "select age_confirmed_at, withdrawal_waiver_at, withdrawal_waiver_terms from sim_subscriptions where user_id = $1 and canceled_at is null",
      [u.id],
    );
    expect(rows[0].age_confirmed_at).not.toBeNull();
    expect(rows[0].withdrawal_waiver_at).not.toBeNull();
    expect(rows[0].withdrawal_waiver_terms).toBe("2026-01");
  });
});

// --- Payment method ---
describe("payment methods", () => {
  async function withTrial() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("pm-tester@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    return u;
  }

  it("only accepts named test methods", async () => {
    const u = await withTrial();
    const bad = await call(u.token, "POST", "/v1/billing/payment-method", { test: "real-card-4242424242424242" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("bad-test-method");

    const good = await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    expect(good.statusCode).toBe(200);
    expect(good.json()).toMatchObject({ brand: "Visa", last4: "4242" });
  });

  it("grants early-card bonus days when added during trial", async () => {
    const u = await withTrial();
    const r = await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    expect(r.json().bonusDaysGranted).toBe(3);

    // Check trial end is extended.
    const { rows } = await db.query<{ trial_ends_at: string; early_card_bonus_granted: boolean }>(
      "select trial_ends_at, early_card_bonus_granted from sim_subscriptions where user_id = $1 and canceled_at is null",
      [u.id],
    );
    expect(rows[0].early_card_bonus_granted).toBe(true);

    // Adding another card does not grant bonus again.
    const r2 = await call(u.token, "POST", "/v1/billing/payment-method", { test: "mastercard-success" });
    expect(r2.json().bonusDaysGranted).toBe(0);
  });

  it("deletes the payment method", async () => {
    const u = await withTrial();
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    const acc1 = await call(u.token, "GET", "/v1/billing/account");
    expect(acc1.json().paymentMethod).not.toBeNull();

    await call(u.token, "DELETE", "/v1/billing/payment-method");
    const acc2 = await call(u.token, "GET", "/v1/billing/account");
    expect(acc2.json().paymentMethod).toBeNull();
  });
});

// --- Billing details ---
describe("billing details", () => {
  async function withTrial() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("details@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    return u;
  }

  it("saves and returns billing details", async () => {
    const u = await withTrial();
    const r = await call(u.token, "PUT", "/v1/billing/details", {
      invoiceName: "Jane Smith", isCompany: true, companyName: "Acme Corp",
      taxIdType: "eu_vat", taxIdValue: "DE123456789",
      addressLine1: "123 Main St", addressCity: "Berlin",
      addressCountry: "DE",
    });
    expect(r.statusCode).toBe(200);

    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().billingDetails).toMatchObject({
      invoiceName: "Jane Smith", isCompany: true, companyName: "Acme Corp",
      addressCountry: "DE",
    });
  });

  it("validates tax ID format", async () => {
    const u = await withTrial();
    const bad = await call(u.token, "PUT", "/v1/billing/details", {
      // "123" has no 2-letter alpha prefix so it fails the EU VAT regex.
      taxIdType: "eu_vat", taxIdValue: "123",
      addressCountry: "DE",
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("bad-tax-id");
  });

  it("validates country code format", async () => {
    const u = await withTrial();
    const bad = await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "United Kingdom" });
    expect(bad.statusCode).toBe(400);
  });
});

// --- Cancel and resume ---
describe("cancel and resume", () => {
  async function withActiveSubscription() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("cancel@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    return u;
  }

  it("sets cancel_at_period_end and clears it on resume", async () => {
    const u = await withActiveSubscription();
    const cancel = await call(u.token, "POST", "/v1/billing/cancel", { reason: "not-using-it" });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().cancelAtPeriodEnd).toBe(true);

    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().cancelAtPeriodEnd).toBe(true);

    const resume = await call(u.token, "POST", "/v1/billing/resume");
    expect(resume.statusCode).toBe(200);
    expect(resume.json().cancelAtPeriodEnd).toBe(false);
  });

  it("refuses double-cancel", async () => {
    const u = await withActiveSubscription();
    await call(u.token, "POST", "/v1/billing/cancel");
    expect((await call(u.token, "POST", "/v1/billing/cancel")).statusCode).toBe(409);
  });

  it("refuses resume when not canceling", async () => {
    const u = await withActiveSubscription();
    expect((await call(u.token, "POST", "/v1/billing/resume")).statusCode).toBe(409);
  });
});

// --- Plan change ---
describe("plan change", () => {
  async function withActiveSubscription() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("change@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    return u;
  }

  it("previews a month-to-year upgrade", async () => {
    const u = await withActiveSubscription();
    const r = await call(u.token, "POST", "/v1/billing/change/preview", { interval: "year" });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.fromInterval).toBe("month");
    expect(body.toInterval).toBe("year");
    expect(body.effectiveAt).toBeNull();
  });

  it("preview proratedCreditMinor is positive (not negative) so the UI shows it", async () => {
    const u = await withActiveSubscription();
    const r = await call(u.token, "POST", "/v1/billing/change/preview", { interval: "year" });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    // Credit for unused days must be a positive number so the UI shows it when > 0.
    expect(body.proratedCreditMinor).toBeGreaterThanOrEqual(0);
    // For a fresh trial there are days remaining, so the credit must be > 0.
    expect(body.proratedCreditMinor).toBeGreaterThan(0);
    // Note must be plain words with no date or currency amount embedded.
    expect(body.note).not.toMatch(/\d{4}-\d{2}-\d{2}/); // no ISO date
    expect(body.note).not.toMatch(/[A-Z]{3}\s+[\d.]+/);  // no "USD 12.34"
  });

  it("changes interval and returns effective date", async () => {
    const u = await withActiveSubscription();
    const r = await call(u.token, "POST", "/v1/billing/change", { interval: "year" });
    expect(r.statusCode).toBe(200);
    expect(r.json().toInterval).toBe("year");

    const acc = await call(u.token, "GET", "/v1/billing/account");
    expect(acc.json().interval).toBe("year");
  });

  it("refuses same-interval change", async () => {
    const u = await withActiveSubscription();
    expect((await call(u.token, "POST", "/v1/billing/change", { interval: "month" })).statusCode).toBe(409);
  });
});

// --- Trial job ---
describe("trial job", () => {
  it("converts a trial that ended with a payment method", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("convert@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });

    // Backdate the trial end to now.
    await db.query(
      "update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1",
      [u.id],
    );

    const events: { kind: string }[] = [];
    await PROVIDER.runTrialJob(db, async (ev) => { events.push(ev); }, new Date());

    const { rows } = await db.query<{ plan: string; status?: string }>(
      "select u.plan, s.status from users u left join sim_subscriptions s on s.user_id = u.id and s.canceled_at is null where u.id = $1",
      [u.id],
    );
    expect(rows[0].plan).toBe("pro");
    expect(rows[0].status).toBe("active");
    expect(events.some((e) => e.kind === "trial_converted")).toBe(true);
    expect(events.some((e) => e.kind === "invoice_paid")).toBe(true);

    // Invoice was created.
    const { rows: invRows } = await db.query("select * from sim_invoices where user_id = $1", [u.id]);
    expect(invRows).toHaveLength(1);
  });

  it("expires a trial that ended without a payment method", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("expire@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });

    await db.query(
      "update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1",
      [u.id],
    );

    const events: { kind: string }[] = [];
    await PROVIDER.runTrialJob(db, async (ev) => { events.push(ev); }, new Date());

    const { rows } = await db.query<{ plan: string }>("select plan from users where id = $1", [u.id]);
    expect(rows[0].plan).toBe("free");
    expect(events.some((e) => e.kind === "trial_expired")).toBe(true);
  });

  it("fires trial_ending 3 days before the trial ends", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("ending@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });

    // Set trial to end in 2 days (within the 3-day window).
    const twoDays = new Date(Date.now() + 2 * 86400000);
    await db.query(
      "update sim_subscriptions set trial_ends_at = $1 where user_id = $2",
      [twoDays.toISOString(), u.id],
    );

    const events: { kind: string }[] = [];
    await PROVIDER.runTrialJob(db, async (ev) => { events.push(ev); }, new Date());
    expect(events.some((e) => e.kind === "trial_ending")).toBe(true);

    // Second run should not fire it again.
    const events2: { kind: string }[] = [];
    await PROVIDER.runTrialJob(db, async (ev) => { events2.push(ev); }, new Date());
    expect(events2.some((e) => e.kind === "trial_ending")).toBe(false);
  });

  it("sets up decline flow when payment method declines", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("decline@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-declines" });

    await db.query(
      "update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1",
      [u.id],
    );

    const events: { kind: string }[] = [];
    await PROVIDER.runTrialJob(db, async (ev) => { events.push(ev); }, new Date());

    // With a declining card, subscription goes past_due (access continues) and payment_failed fires.
    const { rows: subRows } = await db.query<{ status: string }>("select status from sim_subscriptions where user_id = $1", [u.id]);
    expect(subRows[0].status).toBe("past_due");
    expect(events.some((e) => e.kind === "payment_failed")).toBe(true);
  });
});

// --- Invoices ---
describe("invoices", () => {
  async function withPaidInvoice() {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("inv@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    await db.query("update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1", [u.id]);
    await PROVIDER.runTrialJob(db, async () => {}, new Date());
    return u;
  }

  it("lists invoices for the user", async () => {
    const u = await withPaidInvoice();
    const r = await call(u.token, "GET", "/v1/billing/invoices");
    expect(r.statusCode).toBe(200);
    const list = r.json().invoices;
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("paid");
    expect(list[0].number).toMatch(/^NL-\d{4}-\d{6}$/);
  });

  it("gets a single invoice with line items", async () => {
    const u = await withPaidInvoice();
    const list = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const r = await call(u.token, "GET", `/v1/billing/invoices/${list[0].id}`);
    expect(r.statusCode).toBe(200);
    const inv = r.json();
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0].kind).toBe("plan");
  });

  it("invoice numbers are sequential", async () => {
    const u = await withPaidInvoice();
    // Create a second invoice via the job (needs a second user to have a new trial).
    const u2 = await user("inv2@example.com");
    const staff2 = await user("philip2@nekkolabs.com");
    await call(u2.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });
    await call(u2.token, "POST", "/v1/billing/payment-method", { test: "visa-success" });
    await db.query("update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1", [u2.id]);
    await PROVIDER.runTrialJob(db, async () => {}, new Date());

    const list1 = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const list2 = (await call(u2.token, "GET", "/v1/billing/invoices")).json().invoices;
    const nums = [list1[0].number, list2[0].number].sort();
    expect(nums[0]).toMatch(/^NL-\d{4}-000001$/);
    expect(nums[1]).toMatch(/^NL-\d{4}-000002$/);
  });

  it("generates a download link and serves HTML", async () => {
    const u = await withPaidInvoice();
    const list = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const id = list[0].id;

    const link = await call(u.token, "POST", `/v1/billing/invoices/${id}/link`);
    expect(link.statusCode).toBe(200);
    const { url } = link.json();
    expect(url).toContain("/download?token=");

    // Extract the token from the URL and test the download endpoint.
    const tokenMatch = url.match(/token=([^&]+)/);
    const token = tokenMatch?.[1];
    expect(token).toBeTruthy();
    const download = await call(null, "GET", `/v1/billing/invoices/${id}/download?token=${token}&format=html`);
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-type"]).toContain("text/html");
    expect(download.payload).toContain("Invoice");
    expect(download.payload).toContain("Test mode");
  });

  it("serves PDF download", async () => {
    const u = await withPaidInvoice();
    const list = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const id = list[0].id;
    const link = await call(u.token, "POST", `/v1/billing/invoices/${id}/link`);
    const { url } = link.json();
    const tokenMatch = url.match(/token=([^&]+)/);
    const token = tokenMatch?.[1];
    const download = await call(null, "GET", `/v1/billing/invoices/${id}/download?token=${token}&format=pdf`);
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-type"]).toBe("application/pdf");
    expect(download.rawPayload.toString("latin1")).toContain("%PDF-1.4");
  });

  it("expired download link returns 410", async () => {
    const u = await withPaidInvoice();
    const list = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const id = list[0].id;
    const link = await call(u.token, "POST", `/v1/billing/invoices/${id}/link`);
    const { url } = link.json();
    const tokenMatch = url.match(/token=([^&]+)/);
    const token = tokenMatch?.[1];

    // Expire the token manually.
    await db.query("update invoice_download_tokens set expires_at = now() - interval '1 minute' where token = $1", [token]);
    const download = await call(null, "GET", `/v1/billing/invoices/${id}/download?token=${token}&format=html`);
    expect(download.statusCode).toBe(410);
  });

  it("invoices survive account deletion (user_id becomes null)", async () => {
    const u = await withPaidInvoice();
    const list = (await call(u.token, "GET", "/v1/billing/invoices")).json().invoices;
    const invId = list[0].id;

    // Delete the account.
    await db.query("delete from api_tokens where user_id = $1", [u.id]);
    // Cancel billing (simulates what cancelBillingNow does).
    await PROVIDER.cancelBillingNow(u.id, db);
    await db.query("delete from users where id = $1", [u.id]);

    // Invoice still exists with user_id = null.
    const { rows } = await db.query<{ id: string; user_id: string | null }>(
      "select id, user_id from sim_invoices where id = $1",
      [invId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBeNull();
  });
});

// --- Tax ---
describe("tax computation", () => {
  it("adds EU VAT on top for non-business buyer", () => {
    const result = computeTax({
      buyerCountry: "DE",
      collectingIn: ["EU"],
      consumerPricesIncludeTaxIn: [],
      sellerCountry: "NL",
      displayedPriceMinor: 1000,
    });
    expect(result.taxMinor).toBeGreaterThan(0);
    expect(result.rate).toBeCloseTo(0.19);
    expect(result.totalMinor).toBe(result.subtotalMinor + result.taxMinor);
    expect(result.reverseChargeWording).toBeNull();
  });

  it("applies reverse charge for EU B2B buyer outside seller country (requires VIES verified)", () => {
    // Reverse charge now requires taxIdVerified === true (VIES-confirmed).
    // pending or null means standard VAT applies conservatively.
    const result = computeTax({
      buyerCountry: "DE",
      taxIdType: "eu_vat",
      taxIdValue: "DE123456789",
      taxIdVerified: true,
      collectingIn: ["EU"],
      consumerPricesIncludeTaxIn: [],
      sellerCountry: "NL",
      displayedPriceMinor: 1000,
    });
    expect(result.taxMinor).toBe(0);
    expect(result.totalMinor).toBe(1000);
    expect(result.reverseChargeWording).toContain("Reverse charge");
  });

  it("extracts tax from inclusive price (AU GST)", () => {
    const result = computeTax({
      buyerCountry: "AU",
      collectingIn: ["AU"],
      consumerPricesIncludeTaxIn: ["AU"],
      sellerCountry: "NL",
      displayedPriceMinor: 1100,
    });
    expect(result.priceWasInclusive).toBe(true);
    expect(result.totalMinor).toBe(1100);
    expect(result.taxMinor).toBeGreaterThan(0);
    // subtotal + tax = total
    expect(result.subtotalMinor + result.taxMinor).toBe(1100);
  });

  it("charges no tax in countries not in collectingIn", () => {
    const result = computeTax({
      buyerCountry: "US",
      collectingIn: ["EU"],
      consumerPricesIncludeTaxIn: [],
      sellerCountry: "NL",
      displayedPriceMinor: 1000,
    });
    expect(result.taxMinor).toBe(0);
    expect(result.totalMinor).toBe(1000);
    expect(result.jurisdictionName).toBe("");
  });

  it("charges no tax when buyer country is null", () => {
    const result = computeTax({
      buyerCountry: null,
      collectingIn: ["EU"],
      consumerPricesIncludeTaxIn: [],
      sellerCountry: "NL",
      displayedPriceMinor: 1000,
    });
    expect(result.taxMinor).toBe(0);
  });
});

// --- cancelBillingNow ---
describe("cancelBillingNow", () => {
  it("cancels a simulated subscription and sets plan to free", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("cancel-now@example.com");
    await call(u.token, "POST", "/v1/billing/trial", { interval: "month", ageConfirmed: true });

    expect((await db.query<{ plan: string }>("select plan from users where id = $1", [u.id])).rows[0].plan).toBe("pro");
    await PROVIDER.cancelBillingNow(u.id, db);
    expect((await db.query<{ plan: string }>("select plan from users where id = $1", [u.id])).rows[0].plan).toBe("free");
  });
});

// --- Checkout compat route ---
describe("checkout compat (simulated)", () => {
  it("tells the app to use the in-app trial flow", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const u = await user("compat@example.com");
    const r = await call(u.token, "POST", "/v1/billing/checkout", { plan: "pro" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ mode: "simulated", trialRoute: "/v1/billing/trial" });
  });
});

// --- Offer code lookup (simulated) ---
describe("offer codes (simulated)", () => {
  it("resolves an offer from the catalog", async () => {
    const staff = await user("philip@nekkolabs.com");
    await setBilling(staff.token, "on");
    const r = await call(null, "GET", "/v1/offers/launch");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ valid: true, title: "Launch offer" });

    const miss = await call(null, "GET", "/v1/offers/unknown-code");
    expect(miss.statusCode).toBe(404);
  });
});

// --- Invoice renderer unit tests ---
describe("invoice renderer", () => {
  const data = {
    number: "NL-2026-000001", status: "paid", currency: "usd",
    subtotalMinor: 1000, taxMinor: 190, totalMinor: 1190,
    taxRate: 0.19, taxJurisdiction: "EU VAT", taxWording: null,
    periodStart: "2026-01-01T00:00:00Z", periodEnd: "2026-02-01T00:00:00Z",
    paidAt: "2026-01-01T00:00:00Z",
    paymentMethodBrand: "Visa", paymentMethodLast4: "4242",
    lines: [{ description: "Nekko Cloud Pro (monthly)", amountMinor: 1000 }],
    buyer: { name: "Jane Smith", email: "jane@example.com", company: null, taxId: null, address: null },
    seller: { name: "Nekko Labs LLC", address: { country: "NL" }, taxRegistrations: null },
    mode: "simulated" as const,
  };

  it("renders valid HTML with test banner", () => {
    const html = renderInvoiceHtml(data);
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("NL-2026-000001");
    expect(html).toContain("Test mode");
    expect(html).toContain("EU VAT");
  });

  it("renders a minimal valid PDF", () => {
    const pdf = renderInvoicePdf(data);
    expect(pdf).toBeInstanceOf(Buffer);
    const text = pdf.toString("latin1");
    expect(text).toContain("%PDF-1.4");
    expect(text).toContain("%%EOF");
    expect(text).toContain("NL-2026-000001");
  });
});
