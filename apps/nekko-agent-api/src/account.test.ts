import { PGlite } from "@electric-sql/pglite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { supabaseVerifier } from "./supabase.js";
import { pgliteDb } from "./test-db.js";

const URL_ = "https://proj.supabase.co";
const ISSUER = `${URL_}/auth/v1`;
let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwks: { keys: unknown[] };

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("ES256")).privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] };
});

/** Supabase Auth's user records, by subject, as `GET /auth/v1/user` would answer. */
let authUsers: Map<string, { id: string; email: string; email_confirmed_at: string | null }>;
const fetchUser = async (token: string) => {
  const sub = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub as string;
  return authUsers.get(sub) ?? null;
};

let db: Db;
beforeEach(async () => {
  authUsers = new Map();
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

function app(signIn = true) {
  return buildServer({
    db,
    allowedOrigins: [],
    // Explicit "open" so the existing sign-in tests are not affected by the waitlist default.
    cloudSignupMode: "open",
    signIn: signIn ? { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) } : undefined,
  });
}

interface Claims {
  sub?: string;
  amr?: { method: string }[];
  user_metadata?: Record<string, unknown>;
  email?: string;
  role?: string;
  is_anonymous?: boolean;
  iss?: string;
  aud?: string;
  exp?: string | number;
  key?: CryptoKey;
}

function jwt(c: Claims = {}) {
  const { key = privateKey, iss = ISSUER, aud = "authenticated", exp = "1h", ...rest } = c;
  const payload = { sub: "auth-user-1", email: "ada@example.com", role: "authenticated", is_anonymous: false, amr: [{ method: "otp" }], ...rest };
  return new SignJWT(payload).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(key);
}

const signIn = async (a: ReturnType<typeof app>, claims?: Claims, label = "MacBook") =>
  a.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: await jwt(claims), label } });

describe("sign-in with Supabase", () => {
  it("serves the public config, or 503 when sign-in is off", async () => {
    expect((await app().inject({ method: "GET", url: "/v1/auth/config" })).json()).toEqual({ supabaseUrl: URL_, supabaseAnonKey: "anon-public", providers: [], passkeys: false, codeLength: 6 });
    expect((await app(false).inject({ method: "GET", url: "/v1/auth/config" })).statusCode).toBe(503);
    expect((await signIn(app(false))).statusCode).toBe(503);
  });

  it("lists the enabled OAuth providers in the public config, and none when the lookup fails", async () => {
    const withProviders = (providers: () => Promise<("github" | "google" | "apple")[]>) =>
      buildServer({ db, allowedOrigins: [], signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }), providers } });
    expect((await withProviders(async () => ["google"]).inject({ method: "GET", url: "/v1/auth/config" })).json().providers).toEqual(["google"]);
    expect((await withProviders(async () => { throw new Error("down"); }).inject({ method: "GET", url: "/v1/auth/config" })).json().providers).toEqual([]);
  });

  it("creates a free account on first sign-in and issues a device token that sync accepts", async () => {
    const a = app();
    const res = await signIn(a);
    expect(res.statusCode).toBe(201);
    const { token, account } = res.json();
    expect(token).toMatch(/^nk_[A-Za-z0-9_-]{43}$/);
    expect(account).toMatchObject({ email: "ada@example.com", plan: "free", canSync: false });
    const me = await a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } });
    expect(me.json()).toMatchObject({ account: { id: account.id, plan: "free" }, device: null });
    expect((await a.inject({ method: "GET", url: "/v1/sync/state", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    const { rows } = await db.query<{ label: string; expires: boolean }>("select label, expires_at > now() + interval '179 days' as expires from api_tokens", []);
    expect(rows).toEqual([{ label: "MacBook", expires: true }]);
  });

  it("finds the same account again by subject, and follows an email change", async () => {
    const a = app();
    const first = (await signIn(a)).json().account.id;
    expect((await signIn(a)).json().account.id).toBe(first);
    const moved = (await signIn(a, { email: "ada@new.example" })).json().account;
    expect(moved).toMatchObject({ id: first, email: "ada@new.example" });
    expect((await db.query("select count(*)::int as n from users", [])).rows).toEqual([{ n: 1 }]);
  });

  it("links a beta signup's existing user and plan by email, and marks the signup joined", async () => {
    const a = app();
    await db.query("insert into users (email, plan) values ('ADA@example.com', 'pro')", []);
    await db.query("insert into signups (email) values ('ada@example.com')", []);
    const { account } = (await signIn(a)).json();
    expect(account).toMatchObject({ plan: "pro", canSync: true });
    const { rows } = await db.query<{ status: string; linked: boolean }>("select status, user_id is not null as linked from signups", []);
    expect(rows).toEqual([{ status: "joined", linked: true }]);
  });

  it("lets only a proven email claim an existing account", async () => {
    const a = app();
    await db.query("insert into users (email, plan) values ('ada@example.com', 'pro')", []);
    // A password sign-up with email confirmation off would carry no proof of the address.
    const unproven = await signIn(a, { amr: [{ method: "password" }], user_metadata: { email_verified: false } });
    expect(unproven.statusCode).toBe(409);
    // user_metadata is the user's to write: it proves nothing.
    authUsers.set("auth-user-1", { id: "auth-user-1", email: "ada@example.com", email_confirmed_at: null });
    const claimed = await signIn(a, { amr: [{ method: "password" }], user_metadata: { email_verified: true } });
    expect(claimed.statusCode).toBe(409);
    expect((await db.query("select auth_subject from users", [])).rows).toEqual([{ auth_subject: null }]);
    // A record for another address does not prove this one.
    authUsers.set("auth-user-1", { id: "auth-user-1", email: "other@example.com", email_confirmed_at: "2026-10-01T00:00:00Z" });
    expect((await signIn(a, { amr: [{ method: "oauth" }] })).statusCode).toBe(409);
    // Supabase Auth confirmed the address (here, an OAuth provider's verified email).
    authUsers.set("auth-user-1", { id: "auth-user-1", email: "ada@example.com", email_confirmed_at: "2026-10-01T00:00:00Z" });
    const oauth = await signIn(a, { amr: [{ method: "oauth" }] });
    expect(oauth.json().account).toMatchObject({ plan: "pro" });
  });

  it("remembers a proven email, which a Nekko team account needs (#2724)", async () => {
    const a = app();
    const verified = async () => (await db.query<{ email_verified: boolean }>("select email_verified from users", [])).rows[0].email_verified;
    // A new account made with an unproven address is created, but not proven.
    const unproven = await signIn(a, { email: "philip@nekkolabs.com", amr: [{ method: "password" }] });
    expect(unproven.statusCode).toBe(201);
    expect(await verified()).toBe(false);
    const me = await a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${unproven.json().token}` } });
    expect(me.json().account).toMatchObject({ staff: false, features: { billing: false } });
    // The emailed code proves it.
    await signIn(a, { email: "philip@nekkolabs.com" });
    expect(await verified()).toBe(true);
    const again = await a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${unproven.json().token}` } });
    expect(again.json().account).toMatchObject({ staff: true });
  });

  it("refuses an email another sign-in already owns", async () => {
    const a = app();
    await signIn(a);
    const res = await signIn(a, { sub: "auth-user-2" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("account-conflict");
  });

  it("refuses tokens that don't verify or aren't a real user", async () => {
    const a = app();
    for (const bad of [
      { key: otherKey },
      { iss: "https://evil.supabase.co/auth/v1" },
      { aud: "anon" },
      { exp: Math.floor(Date.now() / 1000) - 120 },
      { is_anonymous: true },
      { role: "anon" },
      { email: "" },
    ] as Claims[]) {
      const res = await signIn(a, bad);
      expect(res.statusCode, JSON.stringify(Object.keys(bad))).toBe(401);
      expect(res.json().error).toBe("invalid-session");
    }
    expect((await a.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: "not.a.jwt" } })).statusCode).toBe(401);
    expect((await a.inject({ method: "POST", url: "/v1/auth/session", payload: {} })).statusCode).toBe(400);
    expect((await db.query("select count(*)::int as n from users", [])).rows).toEqual([{ n: 0 }]);
  });

  it("permits only this project's original and opted-in custom issuer", async () => {
    const custom = await jwt({ iss: "https://auth.nekkoagent.com/auth/v1" });
    const config = { url: URL_, jwks, fetchUser };
    await expect(supabaseVerifier(config)(custom)).rejects.toThrow();
    const verify = supabaseVerifier({ ...config, branded: true });
    expect((await verify(custom)).email).toBe("ada@example.com");
    expect((await verify(await jwt())).email).toBe("ada@example.com");
    await expect(verify(await jwt({ iss: "https://auth.nekkoagent.com.example.org/auth/v1" }))).rejects.toThrow();
  });

  it("verifies legacy HS256 projects with the JWT secret", async () => {
    const secret = "legacy-project-jwt-secret-at-least-32-chars";
    const verify = supabaseVerifier({ url: URL_, jwtSecret: secret, fetchUser: async () => null });
    const token = await new SignJWT({ sub: "u", email: "a@b.co", role: "authenticated" })
      .setProtectedHeader({ alg: "HS256" }).setIssuer(ISSUER).setAudience("authenticated").setExpirationTime("1h")
      .sign(new TextEncoder().encode(secret));
    expect(await verify(token)).toEqual({ subject: "u", email: "a@b.co", emailVerified: false });
    await expect(verify(await jwt())).rejects.toThrow();
  });

  it("limits sign-ins tighter than account reads", async () => {
    const a = buildServer({
      db, allowedOrigins: [], authRateLimit: { max: 2, windowMs: 60_000 },
      cloudSignupMode: "open",
      signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) },
    });
    const token = (await signIn(a)).json().token;
    expect((await signIn(a)).statusCode).toBe(201);
    expect((await signIn(a)).statusCode).toBe(429);
    for (let i = 0; i < 5; i++) {
      expect((await a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    }
  });

  it("signs out one device, and refuses expired tokens", async () => {
    const a = app();
    const t1 = (await signIn(a)).json().token;
    const t2 = (await signIn(a, {}, "iPhone")).json().token;
    const h = (t: string) => ({ authorization: `Bearer ${t}` });
    expect((await a.inject({ method: "DELETE", url: "/v1/auth/session", headers: h(t1) })).statusCode).toBe(204);
    expect((await a.inject({ method: "GET", url: "/v1/auth/me", headers: h(t1) })).statusCode).toBe(401);
    expect((await a.inject({ method: "GET", url: "/v1/auth/me", headers: h(t2) })).statusCode).toBe(200);
    await db.query("update api_tokens set expires_at = now() - interval '1 minute'", []);
    expect((await a.inject({ method: "GET", url: "/v1/auth/me", headers: h(t2) })).statusCode).toBe(401);
  });
});

describe("invite-only account gate (#2932)", () => {
  const gated = (gate: { domains?: string[]; emails?: string[] }) =>
    buildServer({
      db,
      allowedOrigins: [],
      accountsAllowedDomains: gate.domains,
      accountsAllowedEmails: gate.emails,
      signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) },
    });
  const me = (a: ReturnType<typeof app>, token: string) => a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } });
  const counts = async () => (await db.query<{ u: number; t: number; s: number }>(
    "select (select count(*)::int from users) as u, (select count(*)::int from api_tokens) as t, (select count(*)::int from signups) as s", [])).rows[0];

  it("lets an allowed domain in, case-insensitively", async () => {
    const a = gated({ domains: ["nekkolabs.com"] });
    const res = await signIn(a, { email: "Philip@NekkoLabs.com" });
    expect(res.statusCode).toBe(201);
    expect((await me(a, res.json().token)).statusCode).toBe(200);
  });

  it("refuses everyone else with 403 account-not-available and creates nothing", async () => {
    const a = gated({ domains: ["nekkolabs.com"] });
    const res = await signIn(a, { email: "ada@example.com" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("account-not-available");
    expect(res.json().message).toMatch(/invite-only/);
    expect(await counts()).toEqual({ u: 0, t: 0, s: 0 });
  });

  it("matches the domain exactly: not a subdomain, not a look-alike", async () => {
    const a = gated({ domains: ["nekkolabs.com"] });
    for (const email of ["x@mail.nekkolabs.com", "x@evilnekkolabs.com", "x@nekkolabs.com.evil.io", "nekkolabs.com@evil.io"]) {
      expect((await signIn(a, { email })).statusCode, email).toBe(403);
    }
  });

  it("allows single emails, and does not link a waiting signup for a refused one", async () => {
    const a = gated({ emails: ["Ada@Example.com"] });
    await db.query("insert into signups (email) values ('bob@example.com')", []);
    expect((await signIn(a, { email: "bob@example.com" })).statusCode).toBe(403);
    expect((await db.query("select status, user_id from signups", [])).rows).toEqual([{ status: "pending", user_id: null }]);
    expect((await signIn(a, { sub: "auth-user-2", email: "ada@example.com" })).statusCode).toBe(201);
  });

  it("needs a proven email, not a claimed one", async () => {
    const a = gated({ domains: ["nekkolabs.com"] });
    const res = await signIn(a, { email: "philip@nekkolabs.com", amr: [{ method: "password" }], user_metadata: { email_verified: true } });
    expect(res.statusCode).toBe(403);
    expect(await counts()).toEqual({ u: 0, t: 0, s: 0 });
  });

  it("cuts off an existing token when the list narrows, and restores it when it widens", async () => {
    const open = app();
    const { token } = (await signIn(open, { email: "ada@example.com" })).json();
    expect((await me(open, token)).statusCode).toBe(200);
    const narrow = gated({ domains: ["nekkolabs.com"] });
    for (const url of ["/v1/auth/me", "/v1/sync/state", "/v1/staff/features"]) {
      expect((await narrow.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } })).statusCode, url).toBe(401);
    }
    expect((await me(gated({ emails: ["ada@example.com"] }), token)).statusCode).toBe(200);
  });

  it("refuses a token whose account email was never proven", async () => {
    const open = app();
    const { token } = (await signIn(open, { email: "philip@nekkolabs.com", amr: [{ method: "password" }] })).json();
    expect((await me(gated({ domains: ["nekkolabs.com"] }), token)).statusCode).toBe(401);
  });

  it("keeps the public routes open", async () => {
    const a = gated({ domains: ["nekkolabs.com"] });
    expect((await a.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/v1/auth/config" })).statusCode).toBe(200);
  });
});

describe("waitlist mode (Floop #4628)", () => {
  // No allow-list env, no explicit mode: the default is waitlist (safe deploy default).
  const waitlisted = () =>
    buildServer({
      db,
      allowedOrigins: [],
      signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) },
    });
  const me = (a: ReturnType<typeof waitlisted>, token: string) =>
    a.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${token}` } });

  it("refuses a brand-new email with 403 account-not-available when no allow-list is set (default waitlist)", async () => {
    const a = waitlisted();
    const res = await signIn(a, { email: "new@example.com" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("account-not-available");
    // No account or token should have been created.
    const { rows } = await db.query<{ u: number; t: number }>(
      "select (select count(*)::int from users) as u, (select count(*)::int from api_tokens) as t", []);
    expect(rows[0]).toEqual({ u: 0, t: 0 });
  });

  it("allows an existing account to sign in when no allow-list is set (beta tester keeps working)", async () => {
    // First sign in with an open server to establish the account.
    const open = buildServer({
      db, allowedOrigins: [],
      cloudSignupMode: "open",
      signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) },
    });
    const { token: _ } = (await signIn(open, { sub: "beta-sub", email: "beta@example.com" })).json();
    // Now the same email on a waitlisted server must still work.
    const a = waitlisted();
    const res = await signIn(a, { sub: "beta-sub", email: "beta@example.com" });
    expect(res.statusCode).toBe(201);
    expect((await me(a, res.json().token)).statusCode).toBe(200);
  });

  it("NEKKO_CLOUD_SIGNUP_MODE=open allows any new account even without an allow-list", async () => {
    const open = buildServer({
      db, allowedOrigins: [],
      cloudSignupMode: "open",
      signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon-public", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) },
    });
    const res = await signIn(open, { email: "anyone@example.com" });
    expect(res.statusCode).toBe(201);
  });

  it("allows an email that was invited via the team dashboard (invite_allow_list table)", async () => {
    // Insert an unused invite row (migration 0030).
    await db.query("insert into invite_allow_list (email) values ($1)", ["invited@example.com"]);
    const a = waitlisted();
    const res = await signIn(a, { email: "invited@example.com" });
    expect(res.statusCode).toBe(201);
    // The invite slot must be consumed.
    const { rows } = await db.query<{ used_at: Date | null }>(
      "select used_at from invite_allow_list where lower(email) = lower($1)", ["invited@example.com"]);
    expect(rows[0]?.used_at).not.toBeNull();
  });

  it("refuses an email that is not invited when waitlist mode is on (not invited -> 403)", async () => {
    const a = waitlisted();
    const res = await signIn(a, { email: "stranger@example.com" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("account-not-available");
  });
});
