import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { parseSignup } from "./signups.js";
import { pgliteDb } from "./test-db.js";

const ORIGIN = "https://nekkoagent.com";
let pg: PGlite;
let db: Db;

beforeEach(async () => {
  pg = new PGlite();
  db = pgliteDb(pg);
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

function server(rateLimit?: { max: number; windowMs: number }) {
  return buildServer({ db, allowedOrigins: [ORIGIN], rateLimit });
}

function post(app: ReturnType<typeof server>, payload: unknown, origin = ORIGIN) {
  return app.inject({ method: "POST", url: "/v1/signups", headers: { origin }, payload: payload as object });
}

describe("migrations", () => {
  it("creates every table and records itself once", async () => {
    expect(await migrate(db, undefined, { lock: false })).toEqual([]);
    const { rows } = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
      [],
    );
    expect(rows.map((r) => r.table_name)).toEqual([
      "api_failures", "api_leader", "api_tokens", "cloud_machines", "consent_history", "donations", "email_suppressions", "feature_flags", "feedback", "feedback_replies", "feedback_screenshots", "feedback_triage", "fleet_computers", "github_app_token_mints", "github_daily_reply_log", "github_webhook_deliveries", "hypergate_oauth_clients", "hypergate_oauth_grants", "hypergate_oauth_tokens", "hypergate_setups", "invite_allow_list", "invoice_counters", "invoice_download_tokens", "library_guests", "library_review_marks", "library_share_people", "library_share_versions", "library_shares", "lifecycle_email_log", "machine_usage", "newsletter_send_items", "newsletter_sends", "newsletter_unsubscribe_tokens", "org_activity", "org_fleet_computers", "org_invites", "org_members", "orgs", "outreach_contacts", "passkey_challenges", "passkeys", "pending_auth_deletions", "pending_github_requests", "plugin_install_counts", "plugin_install_receipts", "privacy_case_events", "privacy_cases", "referral_credits", "schema_migrations", "share_invite_emails", "share_visitors", "signups", "sim_billing_details", "sim_invoice_lines", "sim_invoices", "sim_payment_methods", "sim_subscriptions", "staff_audit_log", "staff_members", "staff_notification_defaults", "staff_notification_prefs", "staff_push_subscriptions", "sync_blob_deletes", "sync_blob_refs", "sync_blobs", "sync_devices", "sync_key_wraps", "sync_keyrings", "sync_object_history", "sync_objects", "sync_usage", "trial_email_hashes", "used_unsubscribe_tokens", "users",
    ]);
  });

  it("treats emails case-insensitively in users", async () => {
    await db.query("insert into users (email) values ($1)", ["Ada@Example.com"]);
    await expect(db.query("insert into users (email) values ($1)", ["ada@example.com"])).rejects.toThrow();
  });
});

describe("parseSignup", () => {
  it("rejects a bad email and an unknown list", () => {
    expect(parseSignup({ email: "nope" }).ok).toBe(false);
    expect(parseSignup({ email: "a@b.co", list: "Bad List" }).ok).toBe(false);
    expect(parseSignup({ email: "a@b.co", list: "made-up" }).ok).toBe(false);
    expect(parseSignup({ email: "a@b.co", list: "app" }).ok).toBe(true);
    expect(parseSignup({ email: "a@b.co", list: "cloud" }).ok).toBe(true);
  });

  it("keeps only a path for source and only utm_* keys", () => {
    const parsed = parseSignup({
      email: " a@b.co ",
      name: "  Ada   Lovelace ",
      source: "/beta?ref=secret#x",
      utm: { utm_source: "hn", gclid: "drop-me" },
      extra: "ignored",
    });
    expect(parsed).toEqual({
      ok: true,
      value: { email: "a@b.co", name: "Ada Lovelace", list: "beta", source: "/beta", utm: { utm_source: "hn" }, marketing: false, policyVersion: null },
    });
    expect(parseSignup({ email: "a@b.co", source: "https://evil.example/x" })).toMatchObject({
      value: { source: null },
    });
  });
});

describe("POST /v1/signups", () => {
  it("stores a signup on the beta list", async () => {
    const res = await post(server(), { email: "ada@example.com", name: "Ada", source: "/" });
    expect(res.statusCode).toBe(202);
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    const { rows } = await db.query("select email, name, list, status, source from signups", []);
    expect(rows).toEqual([{ email: "ada@example.com", name: "Ada", list: "beta", status: "pending", source: "/" }]);
  });

  it("answers a repeat signup the same way and keeps one row", async () => {
    const app = server();
    await post(app, { email: "ada@example.com" });
    const again = await post(app, { email: "ADA@example.com", name: "Ada" });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ ok: true });
    const { rows } = await db.query("select email, name from signups", []);
    expect(rows).toEqual([{ email: "ada@example.com", name: "Ada" }]);
  });

  it("puts an unsubscribed address back to pending, but leaves invited alone", async () => {
    const app = server();
    await post(app, { email: "u@example.com" });
    await post(app, { email: "i@example.com" });
    await db.query("update signups set status = $1 where email = $2", ["unsubscribed", "u@example.com"]);
    await db.query("update signups set status = $1 where email = $2", ["invited", "i@example.com"]);
    await post(app, { email: "u@example.com" });
    await post(app, { email: "i@example.com" });
    const { rows } = await db.query("select email, status from signups order by email", []);
    expect(rows).toEqual([
      { email: "i@example.com", status: "invited" },
      { email: "u@example.com", status: "pending" },
    ]);
  });

  it("refuses other origins, bad input, and drops honeypot hits", async () => {
    const app = server();
    expect((await post(app, { email: "a@b.co" }, "https://evil.example")).statusCode).toBe(403);
    expect((await post(app, { email: "nope" })).statusCode).toBe(400);
    expect((await post(app, { email: "bot@b.co", website: "spam" })).statusCode).toBe(202);
    const { rows } = await db.query("select count(*)::int as n from signups", []);
    expect(rows).toEqual([{ n: 0 }]);
  });

  it("stores marketing consent and the policy version apart from the beta signup, and a re-signup updates both", async () => {
    const app = server();
    await post(app, { email: "m@example.com", marketing: true, policyVersion: "2026-11-03" });
    await post(app, { email: "b@example.com" });
    const read = async () => (await db.query("select email, marketing_opt_in, policy_version from signups order by email", [])).rows;
    expect(await read()).toEqual([
      { email: "b@example.com", marketing_opt_in: false, policy_version: null },
      { email: "m@example.com", marketing_opt_in: true, policy_version: "2026-11-03" },
    ]);
    await post(app, { email: "M@example.com", marketing: false, policyVersion: "2026-12-01" });
    await post(app, { email: "b@example.com", marketing: true, policyVersion: "2026-12-01" });
    expect(await read()).toEqual([
      { email: "b@example.com", marketing_opt_in: true, policy_version: "2026-12-01" },
      { email: "m@example.com", marketing_opt_in: false, policy_version: "2026-12-01" },
    ]);
  });

  it("refuses a marketing flag that isn't a boolean and a malformed policy version", async () => {
    const app = server();
    expect((await post(app, { email: "a@b.co", marketing: "yes" })).statusCode).toBe(400);
    expect((await post(app, { email: "a@b.co", policyVersion: "x".repeat(33) })).statusCode).toBe(400);
    expect((await post(app, { email: "a@b.co", policyVersion: "<script>" })).statusCode).toBe(400);
    expect((await post(app, { email: "a@b.co", policyVersion: 3 })).statusCode).toBe(400);
  });

  it("answers the CORS preflight only for allowed origins", async () => {
    const app = server();
    const ok = await app.inject({ method: "OPTIONS", url: "/v1/signups", headers: { origin: ORIGIN } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers["access-control-allow-headers"]).toBe("content-type");
    const no = await app.inject({ method: "OPTIONS", url: "/v1/signups", headers: { origin: "https://evil.example" } });
    expect(no.statusCode).toBe(403);
  });

  // The browser saw a 204 while the service answered twice, logged a 500 and emailed an alert.
  // Over a real socket: inject() hides the second answer.
  it("answers a CORS preflight once, with no alert", async () => {
    const alerts: string[] = [];
    const app = buildServer({ db, allowedOrigins: [ORIGIN], alert: (summary) => alerts.push(summary) });
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    try {
      for (const url of ["/v1/signups", "/v1/cloud/availability", "/v1/orgs"]) {
        const res = await fetch(base + url, { method: "OPTIONS", headers: { origin: ORIGIN } });
        expect(res.status, url).toBe(204);
        expect(res.headers.get("access-control-allow-origin"), url).toBe(ORIGIN);
      }
      await new Promise((r) => setTimeout(r, 20)); // the second answer came after the first was out
      expect(alerts).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("rate-limits per IP", async () => {
    const app = server({ max: 2, windowMs: 60_000 });
    expect((await post(app, { email: "a1@b.co" })).statusCode).toBe(202);
    expect((await post(app, { email: "a2@b.co" })).statusCode).toBe(202);
    expect((await post(app, { email: "a3@b.co" })).statusCode).toBe(429);
  });

  it("stores a cloud waitlist signup and validates the source from CLOUD_SOURCES", async () => {
    const app = server();
    const res = await post(app, { email: "cloud@example.com", list: "cloud", source: "pricing", marketing: true, policyVersion: "2026-12-07" });
    expect(res.statusCode).toBe(202);
    const { rows } = await db.query("select email, list, source, early_access from signups", []);
    expect(rows).toEqual([{ email: "cloud@example.com", list: "cloud", source: "pricing", early_access: true }]);
  });

  it("tags cloud waitlist signups early_access when the account gate is set", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], accountsAllowedDomains: ["nekkolabs.com"] });
    await post(app, { email: "early@example.com", list: "cloud" });
    const { rows } = await db.query("select email, early_access from signups where list = 'cloud'", []);
    expect(rows).toEqual([{ email: "early@example.com", early_access: true }]);
  });

  it("tags cloud signups early_access when NEKKO_CLOUD_SIGNUP_MODE=waitlist even without a gate", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "waitlist" });
    await post(app, { email: "ea@example.com", list: "cloud" });
    const { rows } = await db.query("select email, early_access from signups where list = 'cloud'", []);
    expect(rows).toEqual([{ email: "ea@example.com", early_access: true }]);
  });

  it("rejects an unknown source for the cloud list but accepts known ones", async () => {
    const app = server();
    const withBadSource = await post(app, { email: "bad@example.com", list: "cloud", source: "/beta" });
    expect(withBadSource.statusCode).toBe(202);
    const { rows: rows1 } = await db.query("select source from signups where email = 'bad@example.com'", []);
    expect(rows1).toEqual([{ source: null }]);
    const withGoodSource = await post(app, { email: "good@example.com", list: "cloud", source: "account" });
    expect(withGoodSource.statusCode).toBe(202);
    const { rows: rows2 } = await db.query("select source from signups where email = 'good@example.com'", []);
    expect(rows2).toEqual([{ source: "account" }]);
  });
});

describe("GET /v1/cloud/availability", () => {
  it("returns waitlist by default when no gate and no explicit mode (safe deploy default)", async () => {
    const app = server();
    const res = await app.inject({ method: "GET", url: "/v1/cloud/availability" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ signups: "waitlist" });
  });

  it("returns waitlist when the account gate is set", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], accountsAllowedDomains: ["nekkolabs.com"] });
    const res = await app.inject({ method: "GET", url: "/v1/cloud/availability" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ signups: "waitlist" });
  });

  it("honours NEKKO_CLOUD_SIGNUP_MODE=waitlist even without a gate", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "waitlist" });
    const res = await app.inject({ method: "GET", url: "/v1/cloud/availability" });
    expect(res.json()).toEqual({ signups: "waitlist" });
  });

  it("honours NEKKO_CLOUD_SIGNUP_MODE=open even with a gate set", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], accountsAllowedDomains: ["nekkolabs.com"], cloudSignupMode: "open" });
    const res = await app.inject({ method: "GET", url: "/v1/cloud/availability" });
    expect(res.json()).toEqual({ signups: "open" });
  });

  it("returns CORS headers for any origin", async () => {
    const app = server();
    const res = await app.inject({ method: "GET", url: "/v1/cloud/availability", headers: { origin: "https://app.example.com" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("https://app.example.com");
  });
});

describe("response headers", () => {
  it("keep pages out of frames and run only the scripts we ship, and stop type guessing everywhere", async () => {
    const app = buildServer({ db, allowedOrigins: [] });
    for (const url of ["/v1/signups/confirm?token=x", "/v1/signups/unsubscribe?token=x", "/v1/newsletters/unsubscribe?token=x"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.headers["content-type"], url).toContain("text/html");
      expect(res.headers["content-security-policy"], url).toMatch(/default-src 'none'.*form-action 'self'.*frame-ancestors 'none'/);
      expect(res.headers["x-content-type-options"], url).toBe("nosniff");
      // Only our own inline scripts, each allowed by its hash; from elsewhere, only the website's fonts.
      const policy = String(res.headers["content-security-policy"]);
      expect(policy, url).not.toMatch(/script-src[^;]*(unsafe|https?:|\*|'self')/);
      const scripts = res.body.split("<script").slice(1);
      for (const s of scripts) {
        const code = s.slice(1, s.indexOf("</script>"));
        expect(s[0], url).toBe(">");
        expect(policy, url).toContain(`'sha256-${createHash("sha256").update(code).digest("base64")}'`);
      }
      expect(res.body).not.toMatch(/@import/);
      for (const l of res.body.split("<link").slice(1)) expect(l, url).toMatch(/^ rel="preload" as="font" [^>]*href="https:\/\/nekkoagent\.com\/fonts\//);
    }
    const json = await app.inject({ method: "GET", url: "/healthz" });
    expect(json.headers["x-content-type-options"]).toBe("nosniff");
    expect(json.headers["content-security-policy"]).toBeUndefined();
    await app.close();
  });
});
