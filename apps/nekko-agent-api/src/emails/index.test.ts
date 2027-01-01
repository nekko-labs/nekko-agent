/**
 * Tests for lifecycle email sending, idempotency, suppression, templates
 * and the welcome-on-first-sign-in wire.
 */
import { PGlite } from "@electric-sql/pglite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db.js";
import { migrate } from "../migrate.js";
import { pgliteDb } from "../test-db.js";
import { buildServer } from "../server.js";
import { supabaseVerifier } from "../supabase.js";
import type { Email, Mailer } from "../confirmations.js";
import { sendLifecycleEmail, createLifecycleSink } from "./index.js";
import { TEMPLATES } from "./templates.js";
import type { LifecycleEventKind, LifecycleEvent } from "../lifecycle-events.js";
import { emailHash } from "../retention.js";

const URL_ = "https://proj.supabase.co";
const ISSUER = `${URL_}/auth/v1`;
let privateKey: CryptoKey;
let jwks: { keys: unknown[] };

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] };
});

let db: Db;
let sent: Email[];
const capture: Mailer = async (email) => { sent.push(email); };

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  sent = [];
});
afterEach(() => db.close());

function jwt(sub = "auth-1", email = "user@example.com") {
  return new SignJWT({ sub, email, role: "authenticated", is_anonymous: false, amr: [{ method: "otp" }] })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

function server(lifecycleSink?: import("../lifecycle-events.js").LifecycleSink) {
  return buildServer({
    db,
    allowedOrigins: [],
    cloudSignupMode: "open",
    signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon", verify: supabaseVerifier({ url: URL_, jwks }) },
    mailer: capture,
    lifecycleSink,
  });
}

const signIn = async (app: ReturnType<typeof server>, sub = "auth-1", email = "user@example.com") =>
  app.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: await jwt(sub, email), label: "MacBook" } });

// ---------------------------------------------------------------------------
// Template rendering: every template renders without throwing
// ---------------------------------------------------------------------------

const kinds: LifecycleEventKind[] = [
  "account_created", "trial_started", "trial_ending", "trial_converted", "trial_expired",
  "payment_method_added", "invoice_paid", "payment_failed", "plan_changed",
  "subscription_canceled", "subscription_resumed", "account_closing", "account_reopened",
  "account_deleted",
];

describe("templates", () => {
  for (const kind of kinds) {
    it(`${kind}: renders with no data`, () => {
      const tpl = TEMPLATES[kind];
      const result = tpl(undefined);
      expect(result.subject).toBeTruthy();
      expect(result.html).toContain("<!doctype html");
      expect(result.text).toBeTruthy();
    });

    it(`${kind}: renders with partial data`, () => {
      const tpl = TEMPLATES[kind];
      const data = {
        trialEndsAt: "2026-12-14T00:00:00Z",
        hasPaymentMethod: false,
        bonusDays: 7,
        bonusDaysGranted: 7,
        brand: "Visa",
        last4: "4242",
        invoiceId: "inv_001",
        number: "NL-2026-000001",
        total: 999,
        currency: "USD",
        nextRetryAt: "2026-12-15T00:00:00Z",
        fromPlan: "free",
        toPlan: "pro",
        fromInterval: "month",
        toInterval: "year",
        effectiveAt: "2026-12-14T00:00:00Z",
        endsAt: "2026-12-31T00:00:00Z",
        deleteAt: "2026-12-21T00:00:00Z",
        interval: "month",
      };
      const result = tpl(data);
      expect(result.subject).toBeTruthy();
      expect(result.html).toContain("<!doctype html");
    });

    it(`${kind}: no em dash in output`, () => {
      const tpl = TEMPLATES[kind];
      const result = tpl({
        trialEndsAt: "2026-12-14T00:00:00Z",
        hasPaymentMethod: true,
        total: 999,
        currency: "USD",
        endsAt: "2026-12-31T00:00:00Z",
        deleteAt: "2026-12-21T00:00:00Z",
      });
      // The em dash character must never appear in any template output.
      expect(result.html).not.toContain("—");
      expect(result.text).not.toContain("—");
      expect(result.subject).not.toContain("—");
    });
  }
});

// ---------------------------------------------------------------------------
// Wallets are named
// ---------------------------------------------------------------------------

describe("wallet names", () => {
  const wallet = { brand: "Visa", last4: "1881", wallet: "apple_pay" };

  it("payment_method_added names the wallet and still names a plain card", () => {
    const t = TEMPLATES.payment_method_added;
    expect(t(wallet).text).toContain("Apple Pay (Visa ending in 1881)");
    expect(t({ brand: "Visa", last4: "4242", wallet: null }).text).toContain("Visa ending in 4242");
    expect(t({ brand: "Visa", last4: "4242", wallet: null }).text).not.toContain("Apple Pay");
  });

  it("trial_started with a method says what is charged and when, and does not ask for a method", () => {
    const out = TEMPLATES.trial_started({ trialEndsAt: "2026-12-21T00:00:00Z", hasPaymentMethod: true, ...wallet });
    expect(out.text).toContain("Apple Pay (Visa ending in 1881) will be charged when the trial ends on 21 December 2026");
    expect(out.text.toLowerCase()).not.toContain("add a payment method");
    const none = TEMPLATES.trial_started({ trialEndsAt: "2026-12-21T00:00:00Z", hasPaymentMethod: false });
    expect(none.text).toContain("Add a payment method");
  });

  it("trial_ending names the wallet that will be charged", () => {
    const out = TEMPLATES.trial_ending({ trialEndsAt: "2026-12-21T00:00:00Z", hasPaymentMethod: true, amountMinor: 100, currency: "usd", ...wallet });
    expect(out.text).toContain("Apple Pay (Visa ending in 1881) will be charged");
  });
});

// ---------------------------------------------------------------------------
// Date and money formatting
// ---------------------------------------------------------------------------

describe("layout helpers", () => {
  it("formats dates as 14 December 2026", async () => {
    const { formatDate } = await import("./layout.js");
    expect(formatDate("2026-12-14T00:00:00Z")).toBe("14 December 2026");
  });

  it("formats money from minor units", async () => {
    const { formatMoney } = await import("./layout.js");
    expect(formatMoney(999, "USD")).toContain("9.99");
    expect(formatMoney(1000, "USD")).toContain("10.00");
  });
});

// ---------------------------------------------------------------------------
// sendLifecycleEmail: idempotency
// ---------------------------------------------------------------------------

describe("sendLifecycleEmail idempotency", () => {
  it("sends once for the same (kind, key)", async () => {
    const event: LifecycleEvent = {
      kind: "trial_started",
      userId: "00000000-0000-0000-0000-000000000001",
      email: "user@example.com",
      key: "trial-key-1",
      data: { trialEndsAt: "2026-12-20T00:00:00Z" },
    };
    await sendLifecycleEmail(db, capture, event);
    await sendLifecycleEmail(db, capture, event);
    expect(sent).toHaveLength(1);
  });

  it("sends for different keys of the same kind", async () => {
    const base: LifecycleEvent = { kind: "invoice_paid", userId: "00000000-0000-0000-0000-000000000001", email: "user@example.com", key: "", data: { total: 999, currency: "USD" } };
    await sendLifecycleEmail(db, capture, { ...base, key: "inv-1" });
    await sendLifecycleEmail(db, capture, { ...base, key: "inv-2" });
    expect(sent).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// sendLifecycleEmail: suppression
// ---------------------------------------------------------------------------

describe("sendLifecycleEmail suppression", () => {
  it("skips a suppressed address", async () => {
    await db.query("insert into email_suppressions (email_hash) values ($1)", [emailHash("user@example.com")]);
    await sendLifecycleEmail(db, capture, {
      kind: "trial_started",
      userId: "00000000-0000-0000-0000-000000000001",
      email: "user@example.com",
      key: "k1",
    });
    expect(sent).toHaveLength(0);
  });

  it("sends to an unsuppressed address", async () => {
    await sendLifecycleEmail(db, capture, {
      kind: "trial_started",
      userId: "00000000-0000-0000-0000-000000000001",
      email: "user@example.com",
      key: "k1",
    });
    expect(sent).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// sendLifecycleEmail: no mailer = silent no-op
// ---------------------------------------------------------------------------

describe("sendLifecycleEmail no mailer", () => {
  it("does nothing when mailer is undefined", async () => {
    await sendLifecycleEmail(db, undefined, {
      kind: "account_created",
      userId: "00000000-0000-0000-0000-000000000001",
      email: "user@example.com",
      key: "k1",
    });
    expect(sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// sendLifecycleEmail: never throws
// ---------------------------------------------------------------------------

describe("sendLifecycleEmail error handling", () => {
  it("does not throw when the mailer throws", async () => {
    const failMailer: Mailer = async () => { throw new Error("SMTP down"); };
    await expect(
      sendLifecycleEmail(db, failMailer, {
        kind: "trial_started",
        userId: "00000000-0000-0000-0000-000000000001",
        email: "user@example.com",
        key: "k1",
      }),
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Welcome email: sent once on first sign-in only
// ---------------------------------------------------------------------------

describe("welcome email on first sign-in", () => {
  it("sends the welcome once when a new user signs in", async () => {
    const events: LifecycleEvent[] = [];
    const sink = createLifecycleSink(db, capture);
    const spy: import("../lifecycle-events.js").LifecycleSink = async (ev) => {
      events.push(ev);
      return sink(ev);
    };
    const app = server(spy);

    // First sign-in: new user created.
    const r1 = await signIn(app);
    expect(r1.statusCode).toBe(201);

    // Let async sink settle
    await new Promise((r) => setTimeout(r, 50));

    const welcomes = events.filter((e) => e.kind === "account_created");
    expect(welcomes).toHaveLength(1);
    expect(sent.some((e) => e.subject.toLowerCase().includes("welcome"))).toBe(true);
  });

  it("does not send the welcome on a second sign-in", async () => {
    const events: LifecycleEvent[] = [];
    const sink = createLifecycleSink(db, capture);
    const spy: import("../lifecycle-events.js").LifecycleSink = async (ev) => {
      events.push(ev);
      return sink(ev);
    };
    const app = server(spy);

    // First sign-in
    await signIn(app);
    await new Promise((r) => setTimeout(r, 50));
    sent.length = 0;
    events.length = 0;

    // Second sign-in with the same subject/email
    await signIn(app);
    await new Promise((r) => setTimeout(r, 50));

    const welcomes = events.filter((e) => e.kind === "account_created");
    expect(welcomes).toHaveLength(0);
  });
});
