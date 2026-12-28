/**
 * Tests for the GitHub offers API (decision 0168): routing, accept, heartbeat,
 * done, missed-accept, lease-lapse, 409 on stale accept, resume token, and
 * GitHub identity linking.
 *
 * Uses PGlite and no network; the GitHub API calls are stand-in fetchers
 * that return success by default.
 */

import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { makeResumeToken, routeRequest, sweepDailyReplies, verifyResumeToken } from "./github-offers.js";
import { githubIdentityOf } from "./supabase.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import type { WebhookConfig } from "./github-webhook.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const testPrivateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const WEBHOOK_SECRET = "test-secret-for-offers-aaaabbbbcccc";

function webhookConfig(): WebhookConfig {
  return {
    secret: WEBHOOK_SECRET,
    appConfig: { clientId: "Iv23test", privateKey: testPrivateKeyPem },
  };
}

/** Minimal no-op fetcher that never calls GitHub. */
const noopFetch = async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
  return new Response(JSON.stringify({ token: "ghs_fake", expires_at: "2099-01-01T00:00:00Z" }), {
    status: 201,
    headers: { "content-type": "application/json" },
  });
};

/**
 * A stand-in for api.github.com that records every call. `claimed` says
 * whether the comment already has an eyes reaction.
 */
function stubGithub() {
  const stub = {
    claimed: false,
    calls: [] as string[],
    fetch: (async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const u = String(url);
      const method = init?.method ?? "GET";
      stub.calls.push(`${method} ${u.replace("https://api.github.com", "")}`);
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (u.includes("/access_tokens")) return json(201, { token: "ghs_fake", expires_at: "2099-01-01T00:00:00Z" });
      if (u.includes("/reactions") && method === "GET") return json(200, stub.claimed ? [{ content: "eyes" }] : []);
      if (u.includes("/reactions")) return json(201, { content: "eyes" });
      if (u.includes("/comments") && method === "POST") return json(201, { id: 1 });
      return json(200, {});
    }) as typeof fetch,
  };
  return stub;
}
let gh = stubGithub();
beforeEach(() => { gh = stubGithub(); });

/** Insert a user with the nekko-app feature on (via feature_flags). */
async function setupUser(db: Db, email: string, githubUserId?: number): Promise<{ userId: string; token: string; deviceId: string }> {
  // The nekko-app feature must be "on" (updated_by is nullable).
  await db.query(
    `insert into feature_flags (key, state) values ('nekko-app', 'on')
       on conflict (key) do update set state = 'on'`,
    [],
  );
  const { rows: [user] } = await db.query<{ id: string }>(
    `insert into users (email, github_user_id, github_login)
       values ($1, $2, $3) returning id`,
    [email, githubUserId ?? null, githubUserId ? "testuser" : null],
  );
  // Create a sync device (65-byte EC public key, all zeros for tests).
  const fakeKey = Buffer.alloc(65, 0);
  const { rows: [device] } = await db.query<{ id: string }>(
    "insert into sync_devices (user_id, public_key, label) values ($1, $2, 'test') returning id",
    [user.id, fakeKey],
  );
  const token = await issueToken(db, user.id, "test-device");
  // Bind the token to the device (required for the offers API).
  await db.query("update api_tokens set device_id = $1 where user_id = $2 and revoked_at is null", [device.id, user.id]);
  return { userId: user.id, token, deviceId: device.id };
}

/** Insert a pending request row for a given user. */
async function insertPendingRequest(db: Db, userId: string, repo: string, githubUserId: number): Promise<number> {
  const payload = { repo, number: 1, isPr: false, commentId: "123", command: "review", text: "", author: "testuser", authorId: githubUserId, authorAssociation: "OWNER", htmlUrl: "https://github.com/owner/repo/issues/1#issuecomment-123", isFork: false };
  const { rows } = await db.query<{ id: number }>(
    `insert into pending_github_requests
       (repo, comment_id, github_user_id, requester_user_id, installation_id, payload)
       values ($1, '123', $2, $3, 42, $4) returning id`,
    [repo, githubUserId, userId, JSON.stringify(payload)],
  );
  return rows[0].id;
}

describe("resume token", () => {
  it("roundtrip: sign then verify", () => {
    const token = makeResumeToken(WEBHOOK_SECRET, 42);
    const payload = verifyResumeToken(WEBHOOK_SECRET, token);
    expect(payload).not.toBeNull();
    expect(payload?.id).toBe(42);
  });

  it("wrong secret fails", () => {
    const token = makeResumeToken(WEBHOOK_SECRET, 1);
    expect(verifyResumeToken("wrong-secret", token)).toBeNull();
  });

  it("tampered data fails", () => {
    const token = makeResumeToken(WEBHOOK_SECRET, 1);
    const tampered = token.slice(0, -5) + "XXXXX";
    expect(verifyResumeToken(WEBHOOK_SECRET, tampered)).toBeNull();
  });
});

describe("GET /v1/account/github", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("linked account returns linked=true", async () => {
    const { token } = await setupUser(db, "linked@test.com", 42);
    const res = await app.inject({ method: "GET", url: "/v1/account/github", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body) as Record<string, unknown>;
    expect(data.linked).toBe(true);
    expect(data.githubUserId).toBe(42);
  });

  it("unlinked account returns linked=false", async () => {
    const { token } = await setupUser(db, "unlinked@test.com");
    const res = await app.inject({ method: "GET", url: "/v1/account/github", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ linked: false });
  });
});

describe("DELETE /v1/account/github", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("unlinks the GitHub identity", async () => {
    const { token, userId } = await setupUser(db, "unlink@test.com", 99);
    const res = await app.inject({ method: "DELETE", url: "/v1/account/github", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(204);
    const { rows } = await db.query<{ github_user_id: number | null }>("select github_user_id from users where id = $1", [userId]);
    expect(rows[0]?.github_user_id).toBeNull();
  });
});

describe("POST /v1/nekko-app/offers/:id/accept", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("accept transitions state to leased and returns leaseUntil", async () => {
    const { token, userId, deviceId } = await setupUser(db, "accept@test.com", 1);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 1);
    // Set state to offered, offered_to this device, with a future offer_expires_at.
    await db.query(
      `update pending_github_requests set state = 'offered', offered_to = $1,
         offer_expires_at = now() + interval '30 seconds' where id = $2`,
      [deviceId, reqId],
    );

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/accept`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body) as { leaseUntil: string };
    expect(data.leaseUntil).toBeTruthy();

    const { rows } = await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [reqId]);
    expect(rows[0]?.state).toBe("leased");
  });

  it("accept after offer expires returns 409", async () => {
    const { token, userId, deviceId } = await setupUser(db, "expired@test.com", 2);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 2);
    // Offer already expired.
    await db.query(
      `update pending_github_requests set state = 'offered', offered_to = $1,
         offer_expires_at = now() - interval '1 second' where id = $2`,
      [deviceId, reqId],
    );

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/accept`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(409);
  });

  it("accept by wrong device returns 409", async () => {
    const { userId } = await setupUser(db, "wrongdevice@test.com", 3);
    const { token } = await setupUser(db, "other@test.com", 4);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 3);
    await db.query(
      `update pending_github_requests set state = 'offered', offered_to = 'some-other-device',
         offer_expires_at = now() + interval '30 seconds' where id = $1`,
      [reqId],
    );

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/accept`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(409);
  });
});

describe("POST /v1/nekko-app/offers/:id/heartbeat", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("heartbeat renews the lease", async () => {
    const { token, userId, deviceId } = await setupUser(db, "heartbeat@test.com", 5);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 5);
    await db.query(
      `update pending_github_requests set state = 'leased', offered_to = $1,
         lease_until = now() + interval '30 seconds' where id = $2`,
      [deviceId, reqId],
    );

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/heartbeat`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body) as { leaseUntil: string };
    expect(new Date(data.leaseUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it("heartbeat on wrong state returns 409", async () => {
    const { token, userId, deviceId } = await setupUser(db, "hb2@test.com", 6);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 6);
    // State is 'waiting', not 'leased'.
    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/heartbeat`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(409);
  });
});

describe("POST /v1/nekko-app/offers/:id/done", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("done with answered sets state to done", async () => {
    const { token, userId, deviceId } = await setupUser(db, "done@test.com", 7);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 7);
    await db.query(`update pending_github_requests set state = 'leased', offered_to = $1 where id = $2`, [deviceId, reqId]);

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/done`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload: JSON.stringify({ status: "answered" }),
    });
    expect(res.statusCode).toBe(200);
    const { rows } = await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [reqId]);
    expect(rows[0]?.state).toBe("done");
  });

  it("done with failed sets state to failed", async () => {
    const { token, userId, deviceId } = await setupUser(db, "donefail@test.com", 8);
    const reqId = await insertPendingRequest(db, userId, "owner/repo", 8);
    await db.query(`update pending_github_requests set state = 'leased', offered_to = $1 where id = $2`, [deviceId, reqId]);

    const res = await app.inject({
      method: "POST",
      url: `/v1/nekko-app/offers/${reqId}/done`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload: JSON.stringify({ status: "failed", error: "engine crashed" }),
    });
    expect(res.statusCode).toBe(200);
    const { rows } = await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [reqId]);
    expect(rows[0]?.state).toBe("failed");
  });
});

describe("GET /v1/nekko-app/offers (no-wait)", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("204 when no work and wait=0", async () => {
    const { token } = await setupUser(db, "nowait@test.com", 10);
    const res = await app.inject({
      method: "GET",
      url: "/v1/nekko-app/offers?wait=0&repos=owner/repo",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(204);
  });

  it("200 with offer when matching pending request exists", async () => {
    const { token, userId } = await setupUser(db, "withwork@test.com", 11);
    await insertPendingRequest(db, userId, "owner/repo", 11);
    const res = await app.inject({
      method: "GET",
      url: "/v1/nekko-app/offers?wait=0&repos=owner/repo",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body) as { offerId: number; request: unknown };
    expect(data.offerId).toBeTruthy();
    expect(data.request).toBeTruthy();
  });

  it("404 when nekko-app feature is off", async () => {
    // Don't set up the feature flag -> defaults to off.
    const { rows: [user] } = await db.query<{ id: string }>(
      "insert into users (email) values ('nofeature@test.com') returning id",
      [],
    );
    const fakeKey = Buffer.alloc(65, 0);
    const { rows: [device] } = await db.query<{ id: string }>(
      "insert into sync_devices (user_id, public_key, label) values ($1, $2, 'test') returning id",
      [user.id, fakeKey],
    );
    const token = await issueToken(db, user.id, "test");
    await db.query("update api_tokens set device_id = $1 where user_id = $2 and revoked_at is null", [device.id, user.id]);

    const res = await app.inject({
      method: "GET",
      url: "/v1/nekko-app/offers?wait=0&repos=owner/repo",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("offers: replaced polls and bad ids", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let alerts: string[];

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    alerts = [];
    app = buildServer({ db, allowedOrigins: [], alert: (summary) => alerts.push(summary), webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("hands a request that arrives mid-wait to the waiting poll", async () => {
    const { token, userId } = await setupUser(db, "midwait@test.com", 23);
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      const base = await app.listen({ port: 0, host: "127.0.0.1" }); // inject() hides an answer sent twice
      const poll = fetch(`${base}/v1/nekko-app/offers?wait=30&repos=owner/repo`, { headers: { authorization: `Bearer ${token}` } });
      await new Promise((r) => setTimeout(r, 300)); // waiting by now
      const id = await insertPendingRequest(db, userId, "owner/repo", 23);
      const { rows: [row] } = await db.query<Parameters<typeof routeRequest>[2]>("select * from pending_github_requests where id = $1", [id]);
      await routeRequest(db, webhookConfig().appConfig, row, gh.fetch);
      const res = await poll;
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ offerId: id, request: { repo: "owner/repo" } });
      await new Promise((r) => setTimeout(r, 20));
      expect(alerts).toEqual([]);
    } finally {
      // The missed-accept check would run after this test's database is closed.
      for (const { value } of timers.mock.results) clearTimeout(value);
      timers.mockRestore();
    }
  });

  it("answers a waiting poll when the same device starts a newer one", async () => {
    const { token } = await setupUser(db, "twice@test.com", 21);
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const poll = (wait: number) => fetch(`${base}/v1/nekko-app/offers?wait=${wait}&repos=owner/repo`, { headers: { authorization: `Bearer ${token}` } });
    const first = poll(30);
    await new Promise((r) => setTimeout(r, 300)); // the first is waiting by now
    const second = poll(1);
    expect((await first).status).toBe(409);
    expect((await second).status).toBe(204);
    await new Promise((r) => setTimeout(r, 20));
    expect(alerts).toEqual([]);
  });

  it("400 for an id that is not one", async () => {
    const { token } = await setupUser(db, "badid@test.com", 22);
    for (const action of ["accept", "heartbeat", "done"]) {
      for (const id of ["abc", "1.5", "0", "99999999999999999999"]) {
        const res = await app.inject({ method: "POST", url: `/v1/nekko-app/offers/${id}/${action}`, headers: { authorization: `Bearer ${token}` } });
        expect(res.statusCode, `${action} ${id}`).toBe(400);
      }
    }
  });
});

describe("GitHub identity linking at sign-in", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
  });

  afterEach(async () => { await app.close(); await pg.close(); });

  it("linking GitHub identity at sign-in writes github_user_id", async () => {
    const { token, userId } = await setupUser(db, "signinlink@test.com");
    // Directly test the DB-level behavior: a user without github_user_id gets it set.
    await db.query(
      `update users set github_user_id = $1, github_login = $2 where id = $3 and github_user_id is null`,
      [12345, "mylogin", userId],
    );
    const { rows } = await db.query<{ github_user_id: number; github_login: string }>(
      "select github_user_id, github_login from users where id = $1",
      [userId],
    );
    expect(rows[0]?.github_user_id).toBe(12345);
    expect(rows[0]?.github_login).toBe("mylogin");
  });

  it("unique constraint: a second account cannot claim the same github_user_id", async () => {
    await db.query("insert into users (email, github_user_id) values ('first@test.com', 55555)", []);
    // Try to link the same github_user_id to another user.
    await expect(
      db.query("insert into users (email, github_user_id) values ('second@test.com', 55555)", [])
    ).rejects.toThrow();
  });

  it("null github_user_id rows do not violate the unique index", async () => {
    await db.query("insert into users (email, github_user_id) values ('a@test.com', null)", []);
    await db.query("insert into users (email, github_user_id) values ('b@test.com', null)", []);
    const { rows } = await db.query("select count(*) as n from users where github_user_id is null", []);
    expect(Number((rows[0] as Record<string, unknown>).n)).toBeGreaterThanOrEqual(2);
  });
});

/* ------------------------------------------------------------------------ *
 * Decision 0168 safety: identity comes only from Supabase Auth, the public
 * resume link links nothing, and nobody is told to set up what already answered.
 * ------------------------------------------------------------------------ */

/** A waiting request whose author may not have an account yet. */
async function waitingRequest(db: Db, repo: string, githubUserId: number, opts: { userId?: string; commentId?: string; ageMinutes?: number } = {}): Promise<number> {
  const commentId = opts.commentId ?? String(githubUserId);
  const payload = { repo, number: 7, isPr: false, commentId, command: "ask", text: "why?", author: "someone", authorId: githubUserId, authorAssociation: "OWNER", htmlUrl: `https://github.com/${repo}/issues/7#issuecomment-${commentId}`, isFork: false };
  const { rows } = await db.query<{ id: number }>(
    `insert into pending_github_requests (repo, comment_id, github_user_id, requester_user_id, installation_id, payload, created_at)
       values ($1, $2, $3, $4, 42, $5, now() - make_interval(mins => $6)) returning id`,
    [repo, commentId, githubUserId, opts.userId ?? null, JSON.stringify(payload), opts.ageMinutes ?? 0],
  );
  return rows[0].id;
}

describe("decision 0168: who gets linked and routed", () => {
  let pg: PGlite;
  let db: Db;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
  });
  afterEach(async () => { await pg.close(); });

  it("reads the GitHub identity only from Supabase Auth's identities", () => {
    expect(githubIdentityOf({ identities: [{ provider: "github", identity_data: { provider_id: "583231", user_name: "octocat" } }] })).toEqual({ id: 583231, login: "octocat" });
    expect(githubIdentityOf({ identities: [{ provider: "google", identity_data: { provider_id: "583231" } }] })).toBeUndefined();
    expect(githubIdentityOf({ identities: [{ provider: "github", identity_data: { provider_id: "not-a-number" } }] })).toBeUndefined();
    expect(githubIdentityOf(null)).toBeUndefined();
  });

  it("sign-in links the verified GitHub id, ignores one the client sends, and hands over waiting requests", async () => {
    const app = buildServer({
      db, allowedOrigins: [], cloudSignupMode: "open",
      signIn: { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon", verify: async () => ({ subject: "sub-1", email: "me@test.com", emailVerified: true, github: { id: 777, login: "me" } }) },
    });
    await app.ready();
    const mine = await waitingRequest(db, "o/r", 777);
    const someoneElses = await waitingRequest(db, "o/r", 999);
    const res = await app.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: "x.y.z", githubUserId: 999, githubLogin: "victim" } });
    expect([200, 201]).toContain(res.statusCode);
    const { rows: [u] } = await db.query<{ id: string; github_user_id: string; github_login: string }>("select id, github_user_id, github_login from users where email = 'me@test.com'", []);
    expect(Number(u.github_user_id)).toBe(777);
    expect(u.github_login).toBe("me");
    const { rows } = await db.query<{ id: string; requester_user_id: string | null }>("select id, requester_user_id from pending_github_requests order by id", []);
    expect(rows.find((r) => Number(r.id) === mine)?.requester_user_id).toBe(u.id);
    expect(rows.find((r) => Number(r.id) === someoneElses)?.requester_user_id).toBeNull();
    await app.close();
  });

  it("a GitHub id already linked to another account stays there", async () => {
    await db.query("insert into users (email, github_user_id, github_login) values ('owner@test.com', 777, 'me')", []);
    const app = buildServer({
      db, allowedOrigins: [], cloudSignupMode: "open",
      signIn: { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon", verify: async () => ({ subject: "sub-2", email: "other@test.com", emailVerified: true, github: { id: 777, login: "me" } }) },
    });
    await app.ready();
    await waitingRequest(db, "o/r", 777);
    expect([200, 201]).toContain((await app.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: "x.y.z" } })).statusCode);
    const { rows } = await db.query<{ github_user_id: string | null }>("select github_user_id from users where email = 'other@test.com'", []);
    expect(rows[0].github_user_id).toBeNull();
    const { rows: pending } = await db.query<{ requester_user_id: string | null }>("select requester_user_id from pending_github_requests", []);
    expect(pending[0].requester_user_id).toBeNull();
    await app.close();
  });

  it("the public resume link links and routes nothing, even for a signed-in caller", async () => {
    const app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
    const { token, userId } = await setupUser(db, "clicker@test.com");
    const id = await waitingRequest(db, "o/<script>", 4242);
    const res = await app.inject({ method: "GET", url: `/v1/nekko-app/resume?r=${encodeURIComponent(makeResumeToken(WEBHOOK_SECRET, id))}`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Sign in to Nekko Cloud");
    expect(res.body).not.toContain("<script>");
    const { rows: [u] } = await db.query<{ github_user_id: string | null }>("select github_user_id from users where id = $1", [userId]);
    expect(u.github_user_id).toBeNull();
    const { rows: [p] } = await db.query<{ requester_user_id: string | null; state: string }>("select requester_user_id, state from pending_github_requests where id = $1", [id]);
    expect(p).toEqual({ requester_user_id: null, state: "waiting" });
    await app.close();
  });

  it("a waiting request for another repo does not hide one for this computer's repo, and a claimed one is not offered", async () => {
    const app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem }, githubFetch: gh.fetch });
    await app.ready();
    const { token, userId } = await setupUser(db, "fleet@test.com", 31);
    await waitingRequest(db, "o/other", 31, { userId, commentId: "1", ageMinutes: 10 });
    const mine = await waitingRequest(db, "o/mine", 31, { userId, commentId: "2", ageMinutes: 5 });
    const res = await app.inject({ method: "GET", url: "/v1/nekko-app/offers?wait=0&repos=o/mine", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().offerId).toBe(mine);

    const claimed = await waitingRequest(db, "o/mine", 31, { userId, commentId: "3" });
    gh.claimed = true;
    const again = await app.inject({ method: "GET", url: "/v1/nekko-app/offers?wait=0&repos=o/mine", headers: { authorization: `Bearer ${token}` } });
    expect(again.statusCode).toBe(204);
    const { rows: [p] } = await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [claimed]);
    expect(p.state).toBe("done");
    await app.close();
  });

  it("the daily reply skips what was already answered, goes out once, and keeps the request waiting", async () => {
    const answered = await waitingRequest(db, "o/r", 501, { commentId: "10", ageMinutes: 5 });
    gh.claimed = true;
    await sweepDailyReplies(db, webhookConfig(), gh.fetch);
    expect(gh.calls.some((c) => c.startsWith("POST /repos/o/r/issues/7/comments"))).toBe(false);
    expect((await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [answered])).rows[0].state).toBe("done");

    gh.claimed = false;
    const fresh = await waitingRequest(db, "o/r", 502, { commentId: "11", ageMinutes: 5 });
    await waitingRequest(db, "o/r", 502, { commentId: "12", ageMinutes: 4 });
    await sweepDailyReplies(db, webhookConfig(), gh.fetch);
    await sweepDailyReplies(db, webhookConfig(), gh.fetch);
    expect(gh.calls.filter((c) => c.startsWith("POST /repos/o/r/issues/7/comments"))).toHaveLength(1);
    const { rows: [p] } = await db.query<{ state: string; hinted_at: Date | null }>("select state, hinted_at from pending_github_requests where id = $1", [fresh]);
    expect(p.state).toBe("waiting");
    expect(p.hinted_at).not.toBeNull();
  });

  it("a lapsed lease goes back to waiting", async () => {
    const id = await waitingRequest(db, "o/r", 601, { commentId: "20" });
    await db.query("update pending_github_requests set state = 'leased', lease_until = now() - interval '1 minute', offered_to = 'dev' where id = $1", [id]);
    await sweepDailyReplies(db, webhookConfig(), gh.fetch);
    expect((await db.query<{ state: string }>("select state from pending_github_requests where id = $1", [id])).rows[0].state).toBe("waiting");
  });
});
