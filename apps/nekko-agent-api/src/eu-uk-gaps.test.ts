/**
 * Tests for the four EU/UK compliance gaps:
 *   #4636  Tax-inclusive consumer prices (displayPrice + GET /v1/billing/account display field)
 *   #4637  Live VIES check (PUT /v1/billing/details stubbed fetch)
 *   #4638  Statutory withdrawal function (POST /v1/billing/withdraw)
 *   #4639  Covered by subscription-terms.html / terms.html changes (no API test needed)
 *
 * Security note: assertion messages must NOT include VAT numbers, emails, tokens or payloads.
 */
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import { SimulatedBillingProvider, simSettingsFromEnv } from "./simulated-billing.js";
import type { SimCatalog } from "./simulated-billing.js";
import type { LifecycleEvent } from "./lifecycle-events.js";
import { computeTax, displayPrice, EEA_AND_UK } from "./tax.js";

// ---------------------------------------------------------------------------
// Catalog (placeholder amounts only; not real prices).
// ---------------------------------------------------------------------------
const TEST_CATALOG: SimCatalog = {
  pro: { monthlyCents: 1000, yearlyCents: 10000, trialDays: 7, currency: "usd" },
  trial: { earlyCardBonusDays: 3 },
  tax: {
    collectingIn: ["EU", "GB", "JP", "AU"],
    consumerPricesIncludeTaxIn: ["AU", "GB"],
  },
  offers: {},
};

const SIM_SETTINGS = simSettingsFromEnv({}, TEST_CATALOG);
const PROVIDER = new SimulatedBillingProvider(SIM_SETTINGS);

let db: Db;
let app: ReturnType<typeof buildServer>;

async function createUser(email: string, opts: { verified?: boolean; plan?: string } = {}) {
  const { rows } = await db.query<{ id: string }>(
    "insert into users (email, plan, email_verified) values ($1, $2, $3) returning id",
    [email, opts.plan ?? "free", opts.verified ?? true],
  );
  return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
}

function call(token: string | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) {
  return app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
}

// enableBilling: replaced by setupBilling() helper below (uses philip@nekkolabs.com)

/** Enable billing by creating a philip@nekkolabs.com team account and turning billing on. */
async function setupBilling() {
  const staff = await createUser("philip@nekkolabs.com");
  await call(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
}

/** Set billing address country for a user via PUT /v1/billing/details. */
async function setCountry(token: string, country: string) {
  return call(token, "PUT", "/v1/billing/details", { addressCountry: country });
}

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  app = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", billingProvider: PROVIDER });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await db.close();
});

// ---------------------------------------------------------------------------
// #4636: displayPrice() unit tests
// ---------------------------------------------------------------------------
describe("displayPrice (EU Price Indication Directive)", () => {
  const collectingIn = ["EU" as const, "GB", "AU"];
  const inclusiveIn = ["AU", "GB"];

  it("returns catalog price with no label when no country is provided", () => {
    const result = displayPrice(1000, null, collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1000);
    expect(result.taxLabel).toBe("");
    expect(result.taxIncluded).toBe(false);
  });

  it("returns catalog price with no label for a non-collecting country", () => {
    const result = displayPrice(1000, "US", collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1000);
    expect(result.taxLabel).toBe("");
  });

  it("adds tax on top for an EU country where catalog price is exclusive", () => {
    // DE = 19%; catalog 1000 -> displayed 1190
    const result = displayPrice(1000, "DE", collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1190);
    expect(result.taxIncluded).toBe(false);
    expect(result.taxLabel).toContain("EU VAT");
    expect(result.taxLabel).toContain("19%");
  });

  it("returns catalog price as inclusive when country is in inclusiveIn list (GB)", () => {
    const result = displayPrice(1000, "GB", collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1000);
    expect(result.taxIncluded).toBe(true);
    expect(result.taxLabel).toContain("UK VAT");
  });

  it("returns catalog price as inclusive when country is in inclusiveIn list (AU)", () => {
    const result = displayPrice(1000, "AU", collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1000);
    expect(result.taxIncluded).toBe(true);
    expect(result.taxLabel).toContain("GST");
  });

  it("formats non-integer rates correctly without rounding (FI 25.5% not 26%)", () => {
    // FI rate is 0.255; Math.round(0.255 * 100) = 26 (wrong); should be "25.5%"
    const result = displayPrice(1000, "FI", collectingIn, inclusiveIn);
    expect(result.amountMinor).toBe(1255); // 1000 * 1.255 = 1255
    expect(result.taxLabel).toContain("25.5%");
    expect(result.taxLabel).not.toContain("26%");
  });

  it("formats CH VAT at 8.1% correctly", () => {
    const result = displayPrice(1000, "CH", ["EU", "GB", "AU", "CH"], []);
    expect(result.taxLabel).toContain("8.1%");
  });

  it("returns catalog price with no label for a country without a known rate", () => {
    const result = displayPrice(1000, "ZZ", ["ZZ"], []);
    expect(result.amountMinor).toBe(1000);
    expect(result.taxLabel).toBe("");
  });
});

// ---------------------------------------------------------------------------
// #4636: GET /v1/billing/account exposes display field
// ---------------------------------------------------------------------------
describe("GET /v1/billing/account display prices", () => {
  it("returns display: null when no billing country is set (free user, no trial)", async () => {
    await setupBilling();
    const u = await createUser("free-no-country@test.com");
    // No trial started, no country set: display must be null for a free-plan user.
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.display).toBeNull();
  });

  it("returns tax-inclusive display prices for a DE consumer", async () => {
    await setupBilling();
    const u = await createUser("de-user@test.com");
    await setCountry(u.token, "DE");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, withdrawalWaiver: true });
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.display).not.toBeNull();
    // DE = 19%; 1000 * 1.19 = 1190
    expect(body.display.monthly.amountMinor).toBe(1190);
    expect(body.display.monthly.taxLabel).toContain("EU VAT");
    expect(body.display.monthly.taxIncluded).toBe(false);
    // 10000 * 1.19 = 11900
    expect(body.display.yearly.amountMinor).toBe(11900);
  });

  it("returns inclusive price for a GB consumer (catalog price already includes tax)", async () => {
    await setupBilling();
    const u = await createUser("gb-user@test.com");
    await setCountry(u.token, "GB");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, withdrawalWaiver: true });
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.display).not.toBeNull();
    // GB in inclusiveIn so catalog price is returned as-is
    expect(body.display.monthly.amountMinor).toBe(1000);
    expect(body.display.monthly.taxIncluded).toBe(true);
    expect(body.display.monthly.taxLabel).toContain("UK VAT");
  });
});

// ---------------------------------------------------------------------------
// #4637: computeTax VIES-verification guard (reverse charge only on verified)
// ---------------------------------------------------------------------------
describe("computeTax VIES verification guard", () => {
  const base = {
    collectingIn: ["EU" as const],
    consumerPricesIncludeTaxIn: [] as string[],
    displayedPriceMinor: 1000,
    buyerCountry: "DE",
    taxIdType: "eu_vat",
    taxIdValue: "DE123456789",
    sellerCountry: "NL",
  };

  it("applies reverse charge when taxIdVerified is true", () => {
    const result = computeTax({ ...base, taxIdVerified: true });
    expect(result.taxMinor).toBe(0);
    expect(result.reverseChargeWording).not.toBeNull();
  });

  it("applies standard VAT when taxIdVerified is false", () => {
    const result = computeTax({ ...base, taxIdVerified: false });
    expect(result.taxMinor).toBeGreaterThan(0);
    expect(result.reverseChargeWording).toBeNull();
  });

  it("applies standard VAT when taxIdVerified is null (pending VIES check)", () => {
    const result = computeTax({ ...base, taxIdVerified: null });
    expect(result.taxMinor).toBeGreaterThan(0);
    expect(result.reverseChargeWording).toBeNull();
  });

  it("applies standard VAT when taxIdVerified is omitted (not checked)", () => {
    const { taxIdVerified: _, ...rest } = { ...base, taxIdVerified: undefined };
    void _;
    const result = computeTax(rest);
    expect(result.taxMinor).toBeGreaterThan(0);
    expect(result.reverseChargeWording).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// #4637: PUT /v1/billing/details triggers VIES check with stubbed fetch
// ---------------------------------------------------------------------------
describe("PUT /v1/billing/details VIES check", () => {
  let fetchSpy: MockInstance;

  async function setupWithEuTrialing() {
    await setupBilling();
    const u = await createUser("eu-vat-user@test.com");
    await setCountry(u.token, "DE");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, withdrawalWaiver: true });
    return u;
  }

  it("stores viesStatus=verified when VIES confirms the number", async () => {
    const u = await setupWithEuTrialing();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ valid: true, requestIdentifier: "REF-001" }),
    } as Response);

    const r = await call(u.token, "PUT", "/v1/billing/details", {
      taxIdType: "eu_vat",
      taxIdValue: "DE999999999",
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.taxIdViesStatus).toBe("verified");
  });

  it("stores viesStatus=invalid when VIES rejects the number", async () => {
    const u = await setupWithEuTrialing();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ valid: false, requestIdentifier: "REF-002" }),
    } as Response);

    const r = await call(u.token, "PUT", "/v1/billing/details", {
      taxIdType: "eu_vat",
      taxIdValue: "DE000000000",
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.taxIdViesStatus).toBe("invalid");
  });

  it("stores viesStatus=pending when VIES fetch fails (timeout/error)", async () => {
    const u = await setupWithEuTrialing();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("timeout"));

    const r = await call(u.token, "PUT", "/v1/billing/details", {
      taxIdType: "eu_vat",
      taxIdValue: "DE111111111",
    });
    // Must not block saving
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.taxIdViesStatus).toBe("pending");
  });

  it("stores viesStatus=pending when VIES returns a non-OK HTTP status", async () => {
    const u = await setupWithEuTrialing();
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: false,
      status: 503,
    } as Response);

    const r = await call(u.token, "PUT", "/v1/billing/details", {
      taxIdType: "eu_vat",
      taxIdValue: "DE222222222",
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.taxIdViesStatus).toBe("pending");
  });

  it("does not trigger VIES for gb_vat (UK VAT is format-only)", async () => {
    const u = await setupWithEuTrialing();
    fetchSpy = vi.spyOn(globalThis, "fetch");
    await call(u.token, "PUT", "/v1/billing/details", {
      taxIdType: "gb_vat",
      taxIdValue: "GB123456789",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  void fetchSpy!;
});

// ---------------------------------------------------------------------------
// #4638: Withdrawal function - GET /v1/billing/account withdrawal field
// ---------------------------------------------------------------------------
describe("GET /v1/billing/account withdrawal eligibility", () => {
  it("returns withdrawal: null for a non-EU/EEA/GB consumer (US)", async () => {
    await setupBilling();
    const u = await createUser("us-user@test.com");
    await setCountry(u.token, "US");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    expect(r.json().withdrawal).toBeNull();
  });

  it("returns withdrawal: null for a company buyer in EU", async () => {
    await setupBilling();
    const u = await createUser("company-de@test.com");
    await call(u.token, "PUT", "/v1/billing/details", {
      addressCountry: "DE",
      isCompany: true,
      companyName: "Test GmbH",
    });
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    expect(r.json().withdrawal).toBeNull();
  });

  it("returns withdrawal.eligible=true for an EU consumer within 14 days", async () => {
    await setupBilling();
    const u = await createUser("fr-user@test.com");
    await setCountry(u.token, "FR");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, withdrawalWaiver: true });
    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.withdrawal).not.toBeNull();
    expect(body.withdrawal.eligible).toBe(true);
    expect(body.withdrawal.until).toBeTruthy();
  });

  it("returns withdrawal.eligible=false when the 14-day window has passed", async () => {
    await setupBilling();
    const u = await createUser("old-fr-user@test.com");
    await setCountry(u.token, "FR");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, withdrawalWaiver: true });

    // Back-date created_at by 15 days to simulate a lapsed window.
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      "update sim_subscriptions set created_at = $1, last_contract_change_at = $1 where user_id = $2",
      [fifteenDaysAgo, u.id],
    );

    const r = await call(u.token, "GET", "/v1/billing/account");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    // withdrawal object present but not eligible
    expect(body.withdrawal).not.toBeNull();
    expect(body.withdrawal.eligible).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// #4638: POST /v1/billing/withdraw
// ---------------------------------------------------------------------------
describe("POST /v1/billing/withdraw", () => {
  async function setupEuTrialing(email: string, opts: { waiver?: boolean } = {}) {
    await setupBilling();
    const u = await createUser(email);
    await setCountry(u.token, "DE");
    const waiver = opts.waiver ?? true;
    await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      ...(waiver ? { withdrawalWaiver: true } : {}),
    });
    return u;
  }

  it("returns 409 when there is no active subscription", async () => {
    await setupBilling();
    const u = await createUser("no-sub@test.com");
    const r = await call(u.token, "POST", "/v1/billing/withdraw");
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("no-active-subscription");
  });

  it("returns 409 when buyer is not EU/EEA/GB", async () => {
    await setupBilling();
    const u = await createUser("ca-user@test.com");
    await setCountry(u.token, "US");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true });
    const r = await call(u.token, "POST", "/v1/billing/withdraw");
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("not-eligible");
  });

  it("returns 409 when the 14-day window has passed", async () => {
    const u = await setupEuTrialing("expired-window@test.com");
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      "update sim_subscriptions set created_at = $1, last_contract_change_at = $1 where user_id = $2",
      [fifteenDaysAgo, u.id],
    );
    const r = await call(u.token, "POST", "/v1/billing/withdraw");
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("withdrawal-window-closed");
  });

  it("withdraws during trial with refund=0 (no payment taken)", async () => {
    const u = await setupEuTrialing("trialing-de@test.com");
    const r = await call(u.token, "POST", "/v1/billing/withdraw");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.refundMinor).toBe(0);
    expect(body.withdrawnAt).toBeTruthy();
    // A withdrawn trial is ended, not a new Free account.
    const account = await call(u.token, "GET", "/v1/billing/account");
    expect(account.statusCode).toBe(200);
    expect(account.json().status).toBe("canceled");
    expect(account.json().plan).toBe("free");
  });

  it("returns 409 when already withdrawn", async () => {
    const u = await setupEuTrialing("double-withdraw@test.com");
    await call(u.token, "POST", "/v1/billing/withdraw");
    // After withdrawal, subscription is canceled; a second attempt finds no active subscription.
    const r2 = await call(u.token, "POST", "/v1/billing/withdraw");
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error).toBe("no-active-subscription");
  });

  it("fires contract_withdrawn lifecycle event on successful withdrawal", async () => {
    const events: LifecycleEvent[] = [];
    const providerWithSink = new SimulatedBillingProvider(SIM_SETTINGS);
    const appWithSink = buildServer({
      db,
      allowedOrigins: [],
      publicUrl: "https://api.test",
      billingProvider: providerWithSink,
      lifecycleSink: async (evt: LifecycleEvent) => { events.push(evt); },
    });

    const staff2 = await createUser("philip@nekkolabs.com");
    const u2 = await createUser("lifecycle-de@test.com");
    await appWithSink.inject({ method: "PUT", url: "/v1/staff/features/billing", headers: { authorization: `Bearer ${staff2.token}` }, payload: { state: "on" } });
    await appWithSink.inject({ method: "PUT", url: "/v1/billing/details", headers: { authorization: `Bearer ${u2.token}` }, payload: { addressCountry: "DE" } });
    await appWithSink.inject({ method: "POST", url: "/v1/billing/trial", headers: { authorization: `Bearer ${u2.token}` }, payload: { ageConfirmed: true, withdrawalWaiver: true } });
    await appWithSink.inject({ method: "POST", url: "/v1/billing/withdraw", headers: { authorization: `Bearer ${u2.token}` } });
    await appWithSink.close();

    const withdrawn = events.find((e) => e.kind === "contract_withdrawn");
    expect(withdrawn).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// #4640: buyerCountry in POST /v1/billing/trial (EU/UK gap for first-time buyers)
// ---------------------------------------------------------------------------
describe("POST /v1/billing/trial buyerCountry: EU/UK withdrawal waiver for first-time buyers", () => {
  it("returns 422 when EU buyerCountry is given but no waiver consent, and does not consume the trial", async () => {
    await setupBilling();
    const u = await createUser("first-de@test.com");
    // No prior billing details (first-time buyer).
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "DE",
      // withdrawalWaiver intentionally omitted
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("withdrawal-waiver-required");

    // The trial must not have been consumed: the buyer can retry with the waiver.
    const { rows: hashes } = await db.query<{ email_hash: string }>("select email_hash from trial_email_hashes");
    expect(hashes).toHaveLength(0);

    // Retry with the waiver: must succeed.
    const r2 = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "DE",
      withdrawalWaiver: true,
    });
    expect(r2.statusCode).toBe(201);
  });

  it("accepts an EEA country (NO) with the waiver and saves the country to billing details", async () => {
    await setupBilling();
    const u = await createUser("first-no@test.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "NO",
      withdrawalWaiver: true,
    });
    expect(r.statusCode).toBe(201);
    // Country must be persisted so GET /v1/billing/account picks it up.
    const { rows: det } = await db.query<{ address_country: string }>(
      "select address_country from sim_billing_details where user_id = $1",
      [u.id],
    );
    expect(det[0]?.address_country).toBe("NO");
  });

  it("accepts a non-EU/UK country (US) with no waiver and does not persist a country row unless provided", async () => {
    await setupBilling();
    const u = await createUser("first-us@test.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      // No waiver needed for US
    });
    expect(r.statusCode).toBe(201);
    const { rows: det } = await db.query<{ address_country: string }>(
      "select address_country from sim_billing_details where user_id = $1",
      [u.id],
    );
    expect(det[0]?.address_country).toBe("US");
  });

  it("does not overwrite an existing billing address country when buyerCountry is also given", async () => {
    await setupBilling();
    const u = await createUser("existing-country@test.com");
    // User previously set their country to FR.
    await setCountry(u.token, "FR");
    // Now passes buyerCountry=DE in the trial request.
    await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "DE",
      withdrawalWaiver: true,
    });
    const { rows: det } = await db.query<{ address_country: string }>(
      "select address_country from sim_billing_details where user_id = $1",
      [u.id],
    );
    // Existing country (FR) wins; DE is not written.
    expect(det[0]?.address_country).toBe("FR");
  });

  it("visa-de method (card from Germany) overrides buyerCountry=US for the waiver check", async () => {
    await setupBilling();
    const u = await createUser("method-country-de@test.com");
    // Buyer declares US but the payment method (visa-de) is a German card.
    // Where a card was issued is not where the buyer lives, but any in-region signal asks for the waiver.
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      method: "visa-de",
      // withdrawalWaiver intentionally omitted
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("withdrawal-waiver-required");
    // The trial must NOT be consumed on a waiver refusal.
    const { rows: hashes } = await db.query<{ email_hash: string }>("select email_hash from trial_email_hashes");
    expect(hashes).toHaveLength(0);

    // Retry with the waiver provided.
    const r2 = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      method: "visa-de",
      withdrawalWaiver: true,
    });
    expect(r2.statusCode).toBe(201);
  });

  it("visa-de method country (DE) is saved to billing details when only method is provided, not buyerCountry", async () => {
    await setupBilling();
    const u = await createUser("method-only-country@test.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      method: "visa-de",
      withdrawalWaiver: true,
    });
    expect(r.statusCode).toBe(201);
    // The method's country (DE) must be saved because it is the applied country.
    const { rows: det } = await db.query<{ address_country: string }>(
      "select address_country from sim_billing_details where user_id = $1",
      [u.id],
    );
    expect(det[0]?.address_country).toBe("DE");
  });

  it("a card country in the region is saved even when the buyer declared another country", async () => {
    await setupBilling();
    const u = await createUser("both-countries@test.com");
    // Method is from DE (EEA), buyer declares US.
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      method: "visa-de",
      withdrawalWaiver: true,
    });
    expect(r.statusCode).toBe(201);
    // The in-region signal is the one saved, so the consumer rules keep applying.
    const { rows: det } = await db.query<{ address_country: string }>(
      "select address_country from sim_billing_details where user_id = $1",
      [u.id],
    );
    expect(det[0]?.address_country).toBe("DE");
  });

  it("returns 422 billing-country-required when no country at all is available (card-free path)", async () => {
    await setupBilling();
    const u = await createUser("no-country-free@test.com");
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      // No buyerCountry, no method, no prior billing details
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("billing-country-required");
    // The trial must NOT be consumed.
    const { rows: hashes } = await db.query<{ email_hash: string }>("select email_hash from trial_email_hashes");
    expect(hashes).toHaveLength(0);
  });

  it("returns 422 billing-country-required when method has no country and buyerCountry is absent (with-card path)", async () => {
    await setupBilling();
    const u = await createUser("no-country-card@test.com");
    // visa-success has no country attached; buyerCountry also not supplied.
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      method: "visa-success",
      // No buyerCountry
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("billing-country-required");
    const { rows: hashes } = await db.query<{ email_hash: string }>("select email_hash from trial_email_hashes");
    expect(hashes).toHaveLength(0);
  });

  it("existing billing-details country satisfies the country requirement without buyerCountry in the request", async () => {
    await setupBilling();
    const u = await createUser("existing-country-satisfies@test.com");
    // Country already on file from a prior PUT /v1/billing/details.
    await setCountry(u.token, "US");
    const r = await call(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      // No buyerCountry needed since the account already has US on file.
    });
    expect(r.statusCode).toBe(201);
  });
});


describe("POST /v1/billing/trial: any in-region signal asks for the waiver", () => {
  const post = (token: string, payload: object) =>
    call(token, "POST", "/v1/billing/trial", { ageConfirmed: true, ...payload });
  const countryOf = async (userId: string) =>
    (await db.query<{ address_country: string }>("select address_country from sim_billing_details where user_id = $1", [userId])).rows[0]?.address_country;
  const hashes = async () => (await db.query("select 1 from trial_email_hashes")).rows.length;

  it("declared DE with a US-issued card needs the waiver, and DE is saved", async () => {
    await setupBilling();
    const u = await createUser("mix-de-us-card@test.com");
    const no = await post(u.token, { buyerCountry: "DE", method: "visa-us" });
    expect(no.statusCode).toBe(422);
    expect(no.json().error).toBe("withdrawal-waiver-required");
    expect(await hashes()).toBe(0);
    const yes = await post(u.token, { buyerCountry: "DE", method: "visa-us", withdrawalWaiver: true });
    expect(yes.statusCode).toBe(201);
    expect(await countryOf(u.id)).toBe("DE");
    expect((await call(u.token, "GET", "/v1/billing/account")).json().requiresWithdrawalWaiver).toBe(true);
  });

  it("declared US with a German card needs the waiver, and DE is saved", async () => {
    await setupBilling();
    const u = await createUser("mix-us-de-card@test.com");
    expect((await post(u.token, { buyerCountry: "US", method: "visa-de" })).statusCode).toBe(422);
    expect((await post(u.token, { buyerCountry: "US", method: "visa-de", withdrawalWaiver: true })).statusCode).toBe(201);
    expect(await countryOf(u.id)).toBe("DE");
  });

  it("a country on file outside the region does not hide a declared EU country", async () => {
    await setupBilling();
    const u = await createUser("mix-file-us-declared-de@test.com");
    await setCountry(u.token, "US");
    expect((await post(u.token, { buyerCountry: "FR" })).statusCode).toBe(422);
    expect((await post(u.token, { buyerCountry: "FR", withdrawalWaiver: true })).statusCode).toBe(201);
    expect(await countryOf(u.id)).toBe("FR");
  });

  it("a country on file inside the region is not hidden by a declared US country", async () => {
    await setupBilling();
    const u = await createUser("mix-file-de-declared-us@test.com");
    await setCountry(u.token, "DE");
    const r = await post(u.token, { buyerCountry: "US", method: "visa-us" });
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("withdrawal-waiver-required");
  });

  it("two outside-region signals ask for no waiver", async () => {
    await setupBilling();
    const u = await createUser("mix-us-us@test.com");
    expect((await post(u.token, { buyerCountry: "US", method: "visa-us" })).statusCode).toBe(201);
    expect(await countryOf(u.id)).toBe("US");
  });

  it("a company buyer is never asked, whatever the signals", async () => {
    await setupBilling();
    const u = await createUser("mix-company@test.com");
    await call(u.token, "PUT", "/v1/billing/details", { addressCountry: "DE", isCompany: true });
    expect((await post(u.token, { buyerCountry: "DE", method: "visa-de" })).statusCode).toBe(201);
  });

  it("withdrawal right applies after a mixed-signal start", async () => {
    await setupBilling();
    const u = await createUser("mix-withdraw@test.com");
    await post(u.token, { buyerCountry: "US", method: "visa-de", withdrawalWaiver: true });
    expect((await call(u.token, "POST", "/v1/billing/withdraw")).statusCode).toBe(200);
  });
});

describe("the waiver country list", () => {
  it("is the EU 27 plus IS, LI, NO and GB, exactly", () => {
    const expected = [
      "AT","BE","BG","CY","CZ","DE","DK","EE","ES","FI","FR","GR","HR","HU","IE","IT","LT","LU","LV","MT","NL","PL","PT","RO","SE","SI","SK",
      "IS","LI","NO","GB",
    ];
    expect([...EEA_AND_UK].sort()).toEqual([...expected].sort());
    expect(EEA_AND_UK.size).toBe(31);
  });
});

describe("GET /v1/billing/plans?country= (price before the trial starts)", () => {
  it("returns tax-inclusive display prices and the waiver flag for a country, and stores nothing", async () => {
    await setupBilling();
    const r = await call(null, "GET", "/v1/billing/plans?country=de");
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.country).toBe("DE");
    expect(b.requiresWithdrawalWaiver).toBe(true);
    expect(b.display.monthly.taxLabel).toBeTruthy();
    expect(b.display.monthly.amountMinor).toBeGreaterThan(TEST_CATALOG.pro.monthlyCents);
    expect((await db.query("select 1 from sim_billing_details")).rows.length).toBe(0);
  });
  it("adds nothing for no country, an unknown code, or a non-string", async () => {
    await setupBilling();
    for (const q of ["", "?country=ZZ", "?country=Germany", "?country[]=DE"]) {
      const b = (await call(null, "GET", "/v1/billing/plans" + q)).json();
      expect(b.display).toBeUndefined();
    }
  });
  it("says no waiver for a US country", async () => {
    await setupBilling();
    expect((await call(null, "GET", "/v1/billing/plans?country=US")).json().requiresWithdrawalWaiver).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// #4642: buyerCountry strict ISO 3166-1 alpha-2 validation
// ---------------------------------------------------------------------------
describe("POST /v1/billing/trial buyerCountry: strict ISO 3166-1 alpha-2 validation", () => {
  async function tryWithCountry(token: string, buyerCountry: unknown) {
    return call(token, "POST", "/v1/billing/trial", { ageConfirmed: true, buyerCountry } as Record<string, unknown>);
  }

  it("rejects the full country name 'Germany' with 400 bad-country-code", async () => {
    await setupBilling();
    const u = await createUser("val-germany@test.com");
    const r = await tryWithCountry(u.token, "Germany");
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad-country-code");
  });

  it("rejects a single letter 'D' with 400 bad-country-code", async () => {
    await setupBilling();
    const u = await createUser("val-d@test.com");
    const r = await tryWithCountry(u.token, "D");
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad-country-code");
  });

  it("rejects 'ZZ' (two letters but not an assigned country code) with 400 bad-country-code", async () => {
    await setupBilling();
    const u = await createUser("val-zz@test.com");
    const r = await tryWithCountry(u.token, "ZZ");
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad-country-code");
  });

  it("accepts lowercase 'de' (normalised to DE)", async () => {
    await setupBilling();
    const u = await createUser("val-de-lower@test.com");
    const r = await tryWithCountry(u.token, "de");
    // DE is EEA; waiver is required, so 422 withdrawal-waiver-required (not 400).
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("withdrawal-waiver-required");
  });

  it("accepts ' DE ' with leading and trailing spaces (trimmed to DE)", async () => {
    await setupBilling();
    const u = await createUser("val-de-spaces@test.com");
    const r = await tryWithCountry(u.token, " DE ");
    // Same as above: valid country, waiver required.
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe("withdrawal-waiver-required");
  });

  it("rejects a numeric value with 400 bad-country-code", async () => {
    await setupBilling();
    const u = await createUser("val-number@test.com");
    const r = await tryWithCountry(u.token, 49);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad-country-code");
  });

  it("rejects an object with 400 bad-country-code", async () => {
    await setupBilling();
    const u = await createUser("val-object@test.com");
    const r = await tryWithCountry(u.token, { code: "DE" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("bad-country-code");
  });
});

// ---------------------------------------------------------------------------
// #4641: Offer code honoured in POST /v1/billing/trial (simulated path)
// ---------------------------------------------------------------------------
const CATALOG_WITH_OFFERS: SimCatalog = {
  ...TEST_CATALOG,
  offers: {
    "extra-week": { title: "Extra week", detail: "Extra trial days", trialDays: TEST_CATALOG.pro.trialDays + 7 },
    "title-only": { title: "Title only", detail: "No extra days" },
  },
};
const SIM_SETTINGS_WITH_OFFERS = simSettingsFromEnv({}, CATALOG_WITH_OFFERS);
const PROVIDER_WITH_OFFERS = new SimulatedBillingProvider(SIM_SETTINGS_WITH_OFFERS);

describe("POST /v1/billing/trial offer code (simulated catalog)", () => {
  let appOffers: ReturnType<typeof buildServer>;
  beforeEach(() => {
    appOffers = buildServer({ db, allowedOrigins: [], publicUrl: "https://api.test", billingProvider: PROVIDER_WITH_OFFERS });
  });
  afterEach(() => appOffers.close());

  function callOffers(token: string | null, method: "GET" | "POST" | "PUT", url: string, payload?: object) {
    return appOffers.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
  }

  it("applies a valid offer code with extra trial days and saves it to the subscription", async () => {
    const staff = await createUser("philip@nekkolabs.com");
    await callOffers(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
    const u = await createUser("offer-valid@test.com");
    const r = await callOffers(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      code: "extra-week",
    });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.codeStatus).toBe("applied");
    // Offer provides 14 days; standard is 7; expect 14.
    expect(body.trialDays).toBe(TEST_CATALOG.pro.trialDays + 7);
    // Subscription row must carry the offer code.
    const { rows: sub } = await db.query<{ offer_code: string }>(
      "select offer_code from sim_subscriptions where user_id = $1",
      [u.id],
    );
    expect(sub[0]?.offer_code).toBe("extra-week");
  });

  it("proceeds with the standard trial when the offer has no trialDays", async () => {
    const staff = await createUser("philip@nekkolabs.com");
    await callOffers(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
    const u = await createUser("offer-title-only@test.com");
    const r = await callOffers(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      code: "title-only",
    });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.codeStatus).toBe("applied");
    // No extra days from the offer; standard trial applies.
    expect(body.trialDays).toBe(TEST_CATALOG.pro.trialDays);
  });

  it("sets codeStatus=unknown for an unrecognised code and does not block the trial", async () => {
    const staff = await createUser("philip@nekkolabs.com");
    await callOffers(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
    const u = await createUser("offer-unknown@test.com");
    const r = await callOffers(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
      code: "not-a-real-code",
    });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.codeStatus).toBe("unknown");
    // Trial still uses the standard days.
    expect(body.trialDays).toBe(TEST_CATALOG.pro.trialDays);
    // No offer code saved on the subscription.
    const { rows: sub } = await db.query<{ offer_code: string | null }>(
      "select offer_code from sim_subscriptions where user_id = $1",
      [u.id],
    );
    expect(sub[0]?.offer_code).toBeNull();
  });

  it("omits codeStatus from the response when no code is provided", async () => {
    const staff = await createUser("philip@nekkolabs.com");
    await callOffers(staff.token, "PUT", "/v1/staff/features/billing", { state: "on" });
    const u = await createUser("offer-none@test.com");
    const r = await callOffers(u.token, "POST", "/v1/billing/trial", {
      ageConfirmed: true,
      buyerCountry: "US",
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).not.toHaveProperty("codeStatus");
  });
});

// ---------------------------------------------------------------------------
// #lifecycle: payment_failed fires when trial ends with a declining card
// ---------------------------------------------------------------------------
describe("payment_failed lifecycle event", () => {
  it("fires payment_failed and sets past_due when trial ends with a declining card", async () => {
    await setupBilling();
    const u = await createUser("decline-trial@test.com");
    await call(u.token, "POST", "/v1/billing/trial", { ageConfirmed: true, buyerCountry: "US" });
    await call(u.token, "POST", "/v1/billing/payment-method", { test: "visa-declines" });

    // Expire the trial so the job fires.
    await db.query("update sim_subscriptions set trial_ends_at = now() - interval '1 hour' where user_id = $1", [u.id]);

    const events: LifecycleEvent[] = [];
    await PROVIDER.runTrialJob(db, async (evt: LifecycleEvent) => { events.push(evt); }, new Date());

    const { rows: subRows } = await db.query<{ status: string }>("select status from sim_subscriptions where user_id = $1", [u.id]);
    expect(subRows[0].status).toBe("past_due");
    const failedEvt = events.find((e) => e.kind === "payment_failed");
    expect(failedEvt).toBeDefined();
    // event data must include total and currency; never log their values
    expect(failedEvt?.data).toHaveProperty("total");
    expect(failedEvt?.data).toHaveProperty("currency");
    expect(failedEvt?.data).toHaveProperty("nextRetryAt");
  });
});
