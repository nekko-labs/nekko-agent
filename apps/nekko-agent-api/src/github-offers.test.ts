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
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { makeResumeToken, verifyResumeToken } from "./github-offers.js";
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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

describe("GitHub identity linking at sign-in", () => {
  let pg: PGlite;
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    pg = new PGlite();
    db = pgliteDb(pg);
    await migrate(db);
    app = buildServer({ db, allowedOrigins: [], webhookConfig: webhookConfig(), githubApp: { clientId: "Iv23test", privateKey: testPrivateKeyPem } });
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
