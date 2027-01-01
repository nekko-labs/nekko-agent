import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import { issueToken } from "./auth.js";
import { deleteAccount } from "./account.js";
import { sweepClosedAccounts } from "./account-management.js";
import type { MachineDriver } from "./fly.js";
import type { LifecycleEvent } from "./lifecycle-events.js";

const tokenHash = (t: string) => createHash("sha256").update(t).digest();

let db: Db;

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

function server(opts: Parameters<typeof buildServer>[0] = {}) {
  return buildServer({ db, allowedOrigins: [], ...opts });
}

/** Create a user and issue a token for them. Returns { userId, token }. */
async function createUser(email = "ada@example.com"): Promise<{ userId: string; token: string }> {
  const { rows } = await db.query<{ id: string }>(
    "insert into users (email, auth_subject, email_verified) values ($1, $2, true) returning id",
    [email, `sub-${email}`],
  );
  const userId = rows[0].id;
  const token = await issueToken(db, userId, "Test device");
  return { userId, token };
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

// ------------------------------------------------------------------ profile

describe("GET /v1/account/profile", () => {
  it("returns default profile", async () => {
    const { token } = await createUser();
    const app = server();
    const res = await app.inject({ method: "GET", url: "/v1/account/profile", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ displayName: null, marketing: false, productUpdates: false });
    // The app's membership card says how long the person has been a member.
    expect(Date.now() - Date.parse(res.json().createdAt)).toBeLessThan(60_000);
  });

  it("requires auth", async () => {
    expect((await server().inject({ method: "GET", url: "/v1/account/profile" })).statusCode).toBe(401);
  });
});

describe("setup answers on the profile (#4621)", () => {
  const put = (token: string, setup: unknown) => server().inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { setup } });
  const get = async (token: string) => (await server().inject({ method: "GET", url: "/v1/account/profile", headers: auth(token) })).json().setup;

  it("keeps the answers for that account only, and exports and deletes them with it", async () => {
    const ada = await createUser();
    const bob = await createUser("bob@example.com");
    const answers = { name: "Ada", uses: ["code", "design"], firstTimeAI: false, theme: "dark", themePreset: "x-plum-dark", accent: "#a1b2c3", internet: true, reports: false };
    expect(await get(ada.token)).toBeNull();
    expect((await put(ada.token, answers)).json().setup).toEqual(answers);
    expect(await get(ada.token)).toEqual(answers);
    expect(await get(bob.token)).toBeNull();
    const doc = (await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(ada.token) })).json();
    expect(doc.account.setup).toEqual(answers);
    expect((await server().inject({ method: "DELETE", url: "/v1/account", headers: auth(ada.token) })).statusCode).toBe(204);
    expect((await db.query("select 1 from users where setup_answers is not null")).rows).toHaveLength(0);
  });

  it("merges: a missing answer keeps the earlier one, null forgets it, an unknown one is dropped", async () => {
    const { token } = await createUser();
    await put(token, { name: "Ada", uses: ["code"], reports: false });
    await put(token, { name: null, theme: "light", aboutUser: "private note", __proto__x: 1 });
    expect(await get(token)).toEqual({ uses: ["code"], reports: false, theme: "light" });
  });

  it("refuses values that aren't answers, and changes nothing", async () => {
    const { token } = await createUser();
    await put(token, { name: "Ada" });
    for (const bad of [null, "x", [], { name: "x".repeat(61) }, { name: " " }, { uses: "code" }, { uses: Array(17).fill("code") }, { uses: ["<script>"] }, { themePreset: "plugin:theme" }, { theme: "sepia" }, { accent: "red" }, { reports: "no" }]) {
      expect((await put(token, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect(await get(token)).toEqual({ name: "Ada" });
    expect((await server().inject({ method: "PUT", url: "/v1/account/profile", payload: { setup: { name: "Eve" } } })).statusCode).toBe(401);
  });
});

describe("PUT /v1/account/profile", () => {
  it("keeps one look for the profile, numbered, that every device of the account reads", async () => {
    const { token } = await createUser();
    const app = server();
    const put = (look: unknown) => app.inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { look } });
    const read = async (url: string) => (await app.inject({ method: "GET", url, headers: auth(token) })).json();
    expect(await read("/v1/account/profile")).toMatchObject({ look: null, lookRev: 0 });
    const cat = { name: "Personal", color: 3, icon: { kind: "cat", id: "sumi" } };
    expect((await put({ ...cat, extra: "dropped" })).json()).toMatchObject({ look: cat, lookRev: 1 });
    const picture = { name: "Work", color: "#65ad8a", icon: { kind: "image", dataUrl: `data:image/webp;base64,${"A".repeat(60_000)}` } };
    expect((await put(picture)).statusCode).toBe(200);
    expect(await read("/v1/account/profile")).toMatchObject({ look: picture, lookRev: 2 });
    expect((await read("/v1/auth/me")).account.lookRev).toBe(2);
  });

  it("refuses a look that is not one the apps make", async () => {
    const { token } = await createUser();
    const good = { name: "Personal", color: 0, icon: { kind: "cat", id: "sumi" } };
    for (const look of [
      null, {}, { ...good, name: " " }, { ...good, name: "a\nb" }, { ...good, name: "x".repeat(41) }, { ...good, color: 64 }, { ...good, color: "red" },
      { ...good, icon: { kind: "cat", id: "../x" } }, { ...good, icon: { kind: "image", dataUrl: "https://example.com/a.png" } },
      { ...good, icon: { kind: "image", dataUrl: "data:image/svg+xml;base64,AAAA" } }, { ...good, icon: { kind: "image", dataUrl: `data:image/png;base64,${"A".repeat(131_100)}` } },
    ]) expect((await server().inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { look } })).statusCode, JSON.stringify(look)?.slice(0, 80)).toBe(400);
  });

  it("updates display name", async () => {
    const { token } = await createUser();
    const app = server();
    const res = await app.inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { displayName: "Ada Lovelace" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().displayName).toBe("Ada Lovelace");
    // Idempotent read.
    expect((await app.inject({ method: "GET", url: "/v1/account/profile", headers: auth(token) })).json().displayName).toBe("Ada Lovelace");
  });

  it("records consent history on change", async () => {
    const { userId, token } = await createUser();
    const app = server();
    // Opt in to marketing.
    let res = await app.inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { marketing: true, policyVersion: "2026-12" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().marketing).toBe(true);
    // Check consent history row.
    const { rows } = await db.query<{ kind: string; value: boolean; policy_version: string | null }>(
      "select kind, value, policy_version from consent_history where user_id = $1 order by id",
      [userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "marketing", value: true, policy_version: "2026-12" });
    // Opt out.
    res = await app.inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { marketing: false } });
    expect(res.json().marketing).toBe(false);
    const { rows: rows2 } = await db.query("select value from consent_history where user_id = $1 order by id", [userId]);
    expect(rows2).toHaveLength(2);
    expect((rows2[1] as { value: boolean }).value).toBe(false);
  });

  it("does not record consent history when value unchanged", async () => {
    const { userId, token } = await createUser();
    const app = server();
    // marketing is already false; setting it to false again should not add a row.
    await app.inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { marketing: false } });
    const { rows } = await db.query("select count(*)::int as n from consent_history where user_id = $1", [userId]);
    expect((rows[0] as { n: number }).n).toBe(0);
  });

  it("rejects invalid policyVersion", async () => {
    const { token } = await createUser();
    const res = await server().inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: { marketing: true, policyVersion: "bad version!" } });
    expect(res.statusCode).toBe(400);
  });

  it("rejects nothing to update", async () => {
    const { token } = await createUser();
    const res = await server().inject({ method: "PUT", url: "/v1/account/profile", headers: auth(token), payload: {} });
    expect(res.statusCode).toBe(400);
  });
});

// ------------------------------------------------------------------ sessions

describe("GET /v1/account/sessions", () => {
  it("lists active tokens and marks the current one", async () => {
    const { userId, token } = await createUser();
    // Issue another token.
    const otherToken = await issueToken(db, userId, "Other device");
    const app = server();
    const res = await app.inject({ method: "GET", url: "/v1/account/sessions", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const { sessions } = res.json() as { sessions: { id: string; label: string | null; isCurrent: boolean }[] };
    expect(sessions).toHaveLength(2);
    const current = sessions.find((s) => s.isCurrent);
    expect(current).toBeTruthy();
    const other = sessions.find((s) => !s.isCurrent);
    expect(other?.label).toBe("Other device");
    // Revoked tokens don't show.
    await db.query("update api_tokens set revoked_at = now() where token_hash = $1", [tokenHash(otherToken)]);
    const res2 = await app.inject({ method: "GET", url: "/v1/account/sessions", headers: auth(token) });
    expect(res2.json().sessions).toHaveLength(1);
  });

  it("never shows another user's sessions", async () => {
    const { token } = await createUser("ada@example.com");
    await createUser("bob@example.com");
    const res = await server().inject({ method: "GET", url: "/v1/account/sessions", headers: auth(token) });
    expect(res.json().sessions).toHaveLength(1);
  });
});

describe("DELETE /v1/account/sessions/:id", () => {
  it("revokes another token", async () => {
    const { userId, token } = await createUser();
    const otherToken = await issueToken(db, userId, "Other");
    // Find the other token's id.
    const { rows } = await db.query<{ id: string }>(
      "select id from api_tokens where user_id = $1 and label = 'Other'",
      [userId],
    );
    const otherId = rows[0].id;
    const app = server();
    expect((await app.inject({ method: "DELETE", url: `/v1/account/sessions/${otherId}`, headers: auth(token) })).statusCode).toBe(204);
    // Other token no longer works.
    expect((await app.inject({ method: "GET", url: "/v1/account/sessions", headers: auth(otherToken) })).statusCode).toBe(401);
  });

  it("refuses to revoke the current session", async () => {
    const { userId, token } = await createUser();
    const { rows } = await db.query<{ id: string }>("select id from api_tokens where user_id = $1", [userId]);
    const res = await server().inject({ method: "DELETE", url: `/v1/account/sessions/${rows[0].id}`, headers: auth(token) });
    expect(res.statusCode).toBe(409);
  });

  it("404 for another user's token", async () => {
    const { token } = await createUser("ada@example.com");
    const { userId: bobId } = await createUser("bob@example.com");
    const bobToken2 = await issueToken(db, bobId, "Bob other");
    const { rows } = await db.query<{ id: string }>("select id from api_tokens where user_id = $1 and label = 'Bob other'", [bobId]);
    const res = await server().inject({ method: "DELETE", url: `/v1/account/sessions/${rows[0].id}`, headers: auth(token) });
    expect(res.statusCode).toBe(404);
    // Bob's token still works.
    expect((await server().inject({ method: "GET", url: "/v1/account/sessions", headers: auth(bobToken2) })).statusCode).toBe(200);
  });
});

describe("POST /v1/account/sessions/revoke-others", () => {
  it("revokes all but the current token", async () => {
    const { userId, token } = await createUser();
    await issueToken(db, userId, "Device 2");
    await issueToken(db, userId, "Device 3");
    const res = await server().inject({ method: "POST", url: "/v1/account/sessions/revoke-others", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json().revoked).toBe(2);
    // Current token still works.
    expect((await server().inject({ method: "GET", url: "/v1/account/sessions", headers: auth(token) })).statusCode).toBe(200);
  });
});

// ------------------------------------------------------------------ closure

describe("POST /v1/account/closure", () => {
  it("sets delete_at and signs out everywhere", async () => {
    const { userId, token } = await createUser();
    const otherToken = await issueToken(db, userId, "Other");
    const events: LifecycleEvent[] = [];
    const app = server({ accountManagement: { sink: async (e) => { events.push(e); } } });
    const res = await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const { deleteAt } = res.json() as { deleteAt: string };
    expect(new Date(deleteAt).getTime()).toBeGreaterThan(Date.now() + 13 * 24 * 60 * 60 * 1000);
    // delete_at is set.
    const { rows } = await db.query<{ delete_at: Date | null }>("select delete_at from users where id = $1", [userId]);
    expect(rows[0].delete_at).not.toBeNull();
    // All tokens revoked.
    expect((await app.inject({ method: "GET", url: "/v1/auth/me", headers: auth(token) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/auth/me", headers: auth(otherToken) })).statusCode).toBe(401);
    // Lifecycle event raised.
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "account_closing", userId, email: "ada@example.com" });
  });

  it("409 when already closing", async () => {
    const { token } = await createUser();
    const app = server();
    await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(token) });
    // Can't use the original token since it's revoked. Issue a fresh one.
    const { userId } = await db.query<{ id: string }>("select id from users where email = 'ada@example.com'").then((r) => ({ userId: r.rows[0].id }));
    const fresh = await issueToken(db, userId, "new");
    const res2 = await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(fresh) });
    expect(res2.statusCode).toBe(409);
  });

  it("calls cancelBillingNow", async () => {
    const { token } = await createUser();
    let cancelled = false;
    const app = server({ accountManagement: { cancelBillingNow: async () => { cancelled = true; } } });
    await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(token) });
    expect(cancelled).toBe(true);
  });

  it("502 when billing cancellation fails", async () => {
    const { token } = await createUser();
    const app = server({ accountManagement: { cancelBillingNow: async () => { throw new Error("stripe down"); } } });
    const res = await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(token) });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe("billing-cancel-failed");
  });
});

describe("POST /v1/account/closure/cancel", () => {
  it("reopens the account during the grace period", async () => {
    const { userId, token } = await createUser();
    const app = server();
    // Start closure.
    await app.inject({ method: "POST", url: "/v1/account/closure", headers: auth(token) });
    // Manually set delete_at (tokens are all revoked, so we issue a fresh one).
    const fresh = await issueToken(db, userId, "fresh");
    const events: LifecycleEvent[] = [];
    const app2 = server({ accountManagement: { sink: async (e) => { events.push(e); } } });
    const res = await app2.inject({ method: "POST", url: "/v1/account/closure/cancel", headers: auth(fresh) });
    expect(res.statusCode).toBe(204);
    // delete_at cleared.
    const { rows } = await db.query<{ delete_at: Date | null }>("select delete_at from users where id = $1", [userId]);
    expect(rows[0].delete_at).toBeNull();
    // Lifecycle event.
    expect(events[0]?.kind).toBe("account_reopened");
  });

  it("409 when not closing", async () => {
    const { token } = await createUser();
    const res = await server().inject({ method: "POST", url: "/v1/account/closure/cancel", headers: auth(token) });
    expect(res.statusCode).toBe(409);
  });
});

// ------------------------------------------------------------------ /v1/auth/me closing field

describe("/v1/auth/me closing field", () => {
  it("returns closing when delete_at is set", async () => {
    const { userId, token } = await createUser();
    // Set delete_at directly (bypass the route so we keep the token active).
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await db.query("update users set delete_at = $2 where id = $1", [userId, future]);
    const res = await server().inject({ method: "GET", url: "/v1/auth/me", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const { account } = res.json() as { account: { closing?: { deleteAt: string } } };
    expect(account.closing).toBeTruthy();
    expect(new Date(account.closing!.deleteAt).getTime()).toBeCloseTo(future.getTime(), -3);
  });

  it("omits closing when delete_at is null", async () => {
    const { token } = await createUser();
    const { account } = (await server().inject({ method: "GET", url: "/v1/auth/me", headers: auth(token) })).json() as { account: Record<string, unknown> };
    expect(account.closing).toBeUndefined();
  });
});

// ------------------------------------------------------------------ export

describe("GET /v1/account/export", () => {
  it("returns a JSON attachment with account data", async () => {
    const { userId, token } = await createUser();
    // Opt in to marketing so consent history has content.
    await db.query("update users set marketing_consent = true where id = $1", [userId]);
    await db.query("insert into consent_history (user_id, kind, value) values ($1, 'marketing', true)", [userId]);
    const res = await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/attachment/);
    const doc = res.json() as Record<string, unknown>;
    expect(doc.exportedAt).toBeTruthy();
    expect((doc.account as { id: string }).id).toBe(userId);
    expect((doc.consents as { marketing: boolean }).marketing).toBe(true);
    expect((doc.sessions as unknown[]).length).toBeGreaterThan(0);
  });

  it("never touches another account's data", async () => {
    const { token: adaToken } = await createUser("ada@example.com");
    const { userId: bobId } = await createUser("bob@example.com");
    await issueToken(db, bobId, "Bob device");
    const doc = (await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(adaToken) })).json() as Record<string, unknown>;
    expect((doc.account as { email: string }).email).toBe("ada@example.com");
    expect((doc.sessions as unknown[]).length).toBe(1);
  });

  it("includes consent history", async () => {
    const { userId, token } = await createUser();
    await db.query("insert into consent_history (user_id, kind, value, policy_version) values ($1, 'marketing', true, '2026-11')", [userId]);
    const doc = (await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(token) })).json() as { consents: { history: { kind: string; value: boolean }[] } };
    expect(doc.consents.history).toHaveLength(1);
    expect(doc.consents.history[0]).toMatchObject({ kind: "marketing", value: true });
  });

  it("requires auth", async () => {
    expect((await server().inject({ method: "GET", url: "/v1/account/export" })).statusCode).toBe(401);
  });

  it("includes sync device note about end-to-end encryption", async () => {
    const { token } = await createUser();
    const doc = (await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(token) })).json() as { syncDevices: { note: string } };
    expect(doc.syncDevices.note).toMatch(/end-to-end encrypt/);
  });
});

describe("sweepClosedAccounts", () => {
  const due = (id: string) => db.query("update users set delete_at = now() - interval '1 minute' where id = $1", [id]);
  const left = async (id: string) => (await db.query("select 1 from users where id = $1", [id])).rows.length;
  const quiet = [undefined, () => {}] as const;

  it("leaves nothing behind that deleting the account at once would remove", async () => {
    for (const how of ["now", "sweep"]) {
      const email = `${how}@example.com`;
      const { userId } = await createUser(email);
      const admin = await createUser(`admin-${email}`);
      const org = async (name: string) => (await db.query<{ id: string }>("insert into orgs (name) values ($1) returning id", [name])).rows[0].id;
      const [own, other] = [await org("Own"), await org("Other")];
      await db.query("insert into org_members (org_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'admin')", [own, userId, admin.userId]);
      await db.query("insert into org_invites (org_id, email, role) values ($1, $2, 'member')", [other, email]);
      await db.query("insert into library_guests (email, name) values ($1, 'Ada')", [email]);
      if (how === "now") await deleteAccount(db, userId, {});
      else { await due(userId); expect(await sweepClosedAccounts(db, {}, ...quiet)).toBe(1); }
      expect(await left(userId), how).toBe(0);
      expect((await db.query("select 1 from orgs where id = $1", [own])).rows, how).toHaveLength(0);
      expect((await db.query("select 1 from org_invites where email = $1", [email])).rows, how).toHaveLength(0);
      expect((await db.query("select 1 from library_guests where email = $1", [email])).rows, how).toHaveLength(0);
    }
  });

  it("keeps the account and alerts when a machine can't be destroyed, then finishes on a later run", async () => {
    const { userId } = await createUser();
    await db.query("insert into cloud_machines (user_id, name, region, room, key_hash, relay_access_hash, provider_ref) values ($1, 'm', 'iad', 'roomroom1', $2, $2, 'fly-1')", [userId, Buffer.alloc(32)]);
    await due(userId);
    const events: string[] = [];
    const alerts: string[] = [];
    let broken = true;
    const driver = { destroy: async () => { if (broken) throw new Error("fly is down"); } } as unknown as MachineDriver;
    const run = () => sweepClosedAccounts(db, { driver }, async (e) => { events.push(e.kind); }, () => {}, (m) => alerts.push(m));
    expect(await run()).toBe(0);
    expect([await left(userId), events.length, alerts.length]).toEqual([1, 0, 1]);
    broken = false;
    expect(await run()).toBe(1);
    expect([await left(userId), events, alerts.length]).toEqual([0, ["account_deleted"], 1]);
  });

  it("lets reopening win, even while the sweep is running", async () => {
    const { userId } = await createUser();
    await due(userId);
    const reopen = async () => { await db.query("update users set delete_at = null where id = $1", [userId]); };
    expect(await sweepClosedAccounts(db, {}, reopen, () => {})).toBe(0);
    expect(await left(userId)).toBe(1);
  });
});

describe("the export's referral part", () => {
  it("doesn't name the person who referred you", async () => {
    const referrer = await createUser("referrer@example.com");
    const { userId, token } = await createUser();
    await db.query("update users set referred_by = $2, referred_at = now() where id = $1", [userId, referrer.userId]);
    const res = await server().inject({ method: "GET", url: "/v1/account/export", headers: auth(token) });
    expect(res.json().referral.referredAt).toEqual(expect.any(String));
    expect(res.body).not.toContain("referrer@example.com");
  });
});
