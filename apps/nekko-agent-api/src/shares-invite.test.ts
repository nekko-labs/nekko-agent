import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { InvalidSession, type SupabaseIdentity } from "./supabase.js";
import { pgliteDb } from "./test-db.js";
import { emailHash } from "./retention.js";
import { MAX_INVITE_EMAILS_PER_DAY, purgeLibraryHistory } from "./shares.js";

// Opening an invite without a Nekko Cloud account (decision 0177): choose an account or a one-time look.

let db: Db;
let app: ReturnType<typeof buildServer>;
let deleted: string[];
const TERMS = "2026-12-07_2026-12-10";

/** A stand-in for Supabase: "sub|email" is a verified emailed-code session. */
const verify = async (token: string): Promise<SupabaseIdentity> => {
  const [subject, email] = token.split("|");
  if (!subject || !email) throw new InvalidSession("bad");
  return { subject, email, emailVerified: true };
};

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  deleted = [];
  app = buildServer({
    db, allowedOrigins: [],
    signIn: { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon", verify },
    deleteAuthUser: async (s) => { deleted.push(s); },
  });
});
afterEach(async () => { await app.close(); await db.close(); });

const call = (token: string | null, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });

async function restrictedShare(people: Array<{ email: string; role: "viewer" | "editor" }>, access = "people") {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified) values ('philip@nekkolabs.com', 'team', true) returning id");
  const owner = await issueToken(db, rows[0].id);
  await call(owner, "PUT", "/v1/staff/features/library-cloud", { state: "on" });
  const id = (await call(owner, "POST", "/v1/shares", { blob: randomBytes(200).toString("base64url"), access })).json().id as string;
  await call(owner, "PUT", `/v1/shares/${id}/people`, { people });
  return { id, owner };
}
const open = (id: string, body: object) => call(null, "POST", `/v1/s/${id}/open`, body);
const users = async (email: string) => (await db.query("select id from users where lower(email) = $1", [email])).rows.length;

describe("POST /v1/s/:id/open", () => {
  it("requires proof on hosted public links, keeps the author, and never works as an account", async () => {
    await app.close();
    app = buildServer({ db, allowedOrigins: [], hostedShares: true,
      signIn: { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon", verify } });
    const { id, owner } = await restrictedShare([], "link");
    const url = "/v1/s/" + id;
    const access = "/v1/shares/" + id + "/access";
    expect((await call(null, "GET", url)).statusCode).toBe(401);
    expect((await open(id, { accessToken: "bad" })).statusCode).toBe(401);
    const proof = { accessToken: "guest-id|ana@example.com" };
    const { token } = (await open(id, { ...proof, name: "Ana", email: "wrong@example.com" })).json();
    expect(token).toMatch(/^visitor_/);
    expect((await call(token, "GET", url)).statusCode).toBe(200);
    expect((await call(token, "PUT", access, {feedback:true})).statusCode).toBe(401);
    expect((await call(null, 'POST', url + '/handoff')).statusCode).toBe(403);
    const { ticket } = (await call(token, 'POST', url + '/handoff')).json();
    expect(ticket).toMatch(/^[\w-]{43}$/);
    const redeem = () => call(null, 'POST', url + '/redeem', { ticket });
    expect((await call(null, 'POST', '/v1/s/' + 'A'.repeat(22) + '/redeem', { ticket })).statusCode).toBe(401);
    expect((await redeem()).json().role).toBe('viewer');
    expect((await redeem()).statusCode).toBe(401);
    const mark = { revision: 1, after: 0, sealed: "A".repeat(48), author: "Owner" };
    const post = (t: string) => call(t, "POST", url + "/review", mark);
    expect((await post(token)).statusCode).toBe(404);
    expect((await call(owner, "PUT", access, { feedback: true })).json().feedback).toBe(true);
    const result = await post(token);
    expect(result.json().marks[0].author).toMatch(/^Ana .guest./);
    expect(result.body).not.toContain("example.com");
    const again = await open(id, proof);
    expect((await post(again.json().token)).json().marks[1].author).toBe(result.json().marks[0].author);
    expect((await db.query("select email, name, product_updates_at from library_guests")).rows).toEqual([{ email: "ana@example.com", name: "Ana", product_updates_at: null }]);
    const other = (await call(owner, "POST", "/v1/shares", { blob: randomBytes(200).toString("base64url"), access: "link" })).json().id;
    // The same address, already proven, opens another public link without a new code.
    expect((await call(token, "GET", "/v1/s/" + other)).statusCode).toBe(200);
    await call(owner, "PUT", access, { feedback: false });
    expect((await post(token)).statusCode).toBe(404);
    await call(owner, "PUT", access, { access: "people" });
    expect((await call(token, "GET", url)).statusCode).toBe(403);
  });

  describe("remembering this browser", () => {
    beforeEach(async () => {
      await app.close();
      app = buildServer({ db, allowedOrigins: [], hostedShares: true,
        signIn: { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon", verify } });
    });
    const forget = (token: string) => app.inject({ method: "DELETE", url: "/v1/s/visitor", headers: { authorization: `Bearer ${token}` } });

    it("asks someone new for a name after the code, saves nothing until then, and knows them next time", async () => {
      const { id } = await restrictedShare([], "link");
      const proof = { accessToken: "sub-ana|Ana@example.com", remember: true };
      expect((await open(id, proof)).json()).toEqual({ profile: true, email: "ana@example.com" });
      expect((await db.query("select 1 from library_guests")).rows).toHaveLength(0);
      const { token } = (await open(id, { ...proof, name: "Ana" })).json();
      const file = await call(token, "GET", `/v1/s/${id}`);
      expect(file.json()).toMatchObject({ role: "viewer", visitor: { email: "ana@example.com" } });
      // Another browser: the code is enough, the name is known.
      expect((await open(id, proof)).json().token).toMatch(/^visitor_/);
    });

    it("gives an account a visitor token, not a session, and follows what the account may open", async () => {
      const { id, owner } = await restrictedShare([{ email: "aiko@acme.co", role: "editor" }]);
      await db.query("insert into users (email, plan, email_verified, auth_subject) values ('aiko@acme.co', 'pro', true, 'sub-aiko')");
      const { token, account } = (await open(id, { accessToken: "sub-aiko|aiko@acme.co", remember: true })).json();
      expect(token).toMatch(/^visitor_/);
      expect(account).toBeUndefined();
      expect((await db.query("select 1 from api_tokens t join users u on u.id = t.user_id where u.email = 'aiko@acme.co'")).rows).toHaveLength(0);
      expect((await call(token, "GET", `/v1/s/${id}`)).json().role).toBe("viewer");
      expect((await call(token, "GET", "/v1/shares")).statusCode).toBe(401);
      expect((await call(token, "PUT", `/v1/shares/${id}`, { blob: randomBytes(200).toString("base64url"), revision: 1 })).statusCode).toBe(401);
      await call(owner, "PUT", `/v1/shares/${id}/people`, { people: [] });
      expect((await call(token, "GET", `/v1/s/${id}`)).statusCode).toBe(403);
    });

    it("stops at 30 days, when forgotten, and when the account signs out everywhere", async () => {
      const { id } = await restrictedShare([{ email: "aiko@acme.co", role: "viewer" }]);
      const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified, auth_subject) values ('aiko@acme.co', 'pro', true, 'sub-aiko') returning id");
      const remembered = async () => (await open(id, { accessToken: "sub-aiko|aiko@acme.co", remember: true })).json().token as string;
      const status = async (token: string) => (await call(token, "GET", `/v1/s/${id}`)).statusCode;
      const old = await remembered();
      expect(await status(old)).toBe(200);
      await db.query("update share_visitors set expires_at = now() - interval '1 minute'");
      expect(await status(old)).toBe(401);
      await purgeLibraryHistory(db);
      expect((await db.query("select 1 from share_visitors")).rows).toHaveLength(0);
      const [mine, other] = [await remembered(), await remembered()];
      expect((await forget(mine)).statusCode).toBe(204);
      expect([await status(mine), await status(other)]).toEqual([401, 200]);
      await call(await issueToken(db, rows[0].id), "POST", "/v1/account/sessions/revoke-others");
      expect(await status(other)).toBe(401);
    });

    it("a guest's token never opens an organization's file", async () => {
      const { id } = await restrictedShare([], "link");
      const { token } = (await open(id, { accessToken: "sub-ana|ana@example.com", remember: true, name: "Ana" })).json();
      await db.query("update library_shares set access = 'org' where id = $1", [id]);
      expect((await call(token, "GET", `/v1/s/${id}`)).statusCode).toBe(403);
    });
  });

  it("asks someone without an account to choose, and makes nothing until they do", async () => {
    const { id } = await restrictedShare([{ email: "dan@client.com", role: "viewer" }]);
    const res = await open(id, { accessToken: "sub-dan|Dan@Client.com" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ choose: true, email: "dan@client.com" });
    expect(await users("dan@client.com")).toBe(0);
    expect(deleted).toEqual([]);
  });

  it("makes the account past the waitlist, records the Terms accepted, and the token opens the file", async () => {
    const { id, owner } = await restrictedShare([{ email: "dan@client.com", role: "editor" }]);
    expect((await open(id, { accessToken: "sub-dan|dan@client.com", as: "account" })).json()).toEqual({ error: "terms-not-accepted" });
    const res = await open(id, { accessToken: "sub-dan|dan@client.com", as: "account", terms: TERMS });
    expect(res.statusCode).toBe(201);
    const { token, account } = res.json();
    expect(account).toMatchObject({ email: "dan@client.com", plan: "free" });
    const consent = await db.query<{ kind: string; policy_version: string }>("select kind, policy_version from consent_history");
    expect(consent.rows).toEqual([{ kind: "terms", policy_version: TERMS }]);
    const file = await call(token, "GET", `/v1/s/${id}`);
    expect(file.statusCode).toBe(200);
    expect(file.json().role).toBe("editor");
    expect((await call(owner, "GET", `/v1/shares/${id}`)).json().people[0].openedAt).toEqual(expect.any(String));
  });

  it("hands a guest the file once, keeps no account, and forgets their sign-in", async () => {
    const { id, owner } = await restrictedShare([{ email: "dan@client.com", role: "viewer" }]);
    const res = await open(id, { accessToken: "sub-dan|dan@client.com", as: "guest" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, role: "viewer", blob: expect.any(String) });
    expect(res.json().token).toBeUndefined();
    expect(await users("dan@client.com")).toBe(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(deleted).toEqual(["sub-dan"]);
    expect((await call(owner, "GET", `/v1/shares/${id}`)).json().people[0].openedAt).toEqual(expect.any(String));
  });

  it("refuses an address the file wasn't shared with, whatever it asks for", async () => {
    const { id } = await restrictedShare([{ email: "dan@client.com", role: "viewer" }]);
    for (const as of [undefined, "guest", "account"]) {
      const res = await open(id, { accessToken: "sub-eve|eve@example.com", as, terms: TERMS });
      expect(res.statusCode).toBe(403);
    }
    expect(await users("eve@example.com")).toBe(0);
  });

  it("signs in someone who already has an account, without asking", async () => {
    const { id } = await restrictedShare([{ email: "aiko@acme.co", role: "viewer" }]);
    await db.query("insert into users (email, plan, email_verified, auth_subject) values ('aiko@acme.co', 'pro', true, 'sub-aiko')");
    const res = await open(id, { accessToken: "sub-aiko|aiko@acme.co" });
    expect(res.statusCode).toBe(201);
    expect((await call(res.json().token, "GET", `/v1/s/${id}`)).statusCode).toBe(200);
    expect(deleted).toEqual([]);
  });

  it("answers plainly for a bad session, a stopped share and an unknown id", async () => {
    const { id, owner } = await restrictedShare([{ email: "dan@client.com", role: "viewer" }]);
    expect((await open(id, { accessToken: "nonsense" })).statusCode).toBe(401);
    expect((await open(id, { accessToken: "sub-dan|dan@client.com", as: "everything" })).statusCode).toBe(400);
    expect((await open("AAAAAAAAAAAAAAAAAAAAAA", { accessToken: "sub-dan|dan@client.com" })).statusCode).toBe(404);
    await call(owner, "DELETE" as "PUT", `/v1/shares/${id}`);
    expect((await open(id, { accessToken: "sub-dan|dan@client.com" })).statusCode).toBe(410);
  });

  it("is off without sign-in configured", async () => {
    const bare = buildServer({ db, allowedOrigins: [] });
    const res = await bare.inject({ method: "POST", url: "/v1/s/AAAAAAAAAAAAAAAAAAAAAA/open", payload: { accessToken: "a|b@c.co" } });
    expect(res.statusCode).toBe(503);
    await bare.close();
  });
});

describe("invite emails", () => {
  let sent: string[];
  let fail: boolean;
  beforeEach(async () => {
    await app.close();
    sent = [];
    fail = false;
    app = buildServer({ db, allowedOrigins: [], mailer: async (e) => { if (fail) throw new Error("refused"); sent.push(e.to); } });
  });
  const invite = (owner: string, id: string, emails: string[], extra: object = {}) =>
    call(owner, "PUT", `/v1/shares/${id}/people`, { people: emails.map((email) => ({ email })), notify: { link: `https://nekkoagent.com/s/${id}#k=x`, title: "README.md", ...extra } });

  it("go to an address once a day per share, however often it is removed and added again", async () => {
    const { id, owner } = await restrictedShare([]);
    expect((await invite(owner, id, ["dan@client.com"])).json().emailed).toBe(1);
    await invite(owner, id, []);
    const again = (await invite(owner, id, ["dan@client.com"])).json();
    expect(again.emailed).toBe(0);
    expect(again.people).toHaveLength(1);
    expect(sent).toEqual(["dan@client.com"]);
    await db.query("update share_invite_emails set sent_at = now() - interval '25 hours'");
    await invite(owner, id, []);
    expect((await invite(owner, id, ["dan@client.com"])).json().emailed).toBe(1);
    await purgeLibraryHistory(db);
    expect((await db.query("select 1 from share_invite_emails")).rows).toHaveLength(1);
  });

  it("never go to an address that opted out, which is still added", async () => {
    const { id, owner } = await restrictedShare([]);
    await db.query("insert into email_suppressions (email_hash) values ($1)", [emailHash("dan@client.com")]);
    const res = (await invite(owner, id, ["Dan@Client.com"])).json();
    expect([res.emailed, res.people.length, sent.length]).toEqual([0, 1, 0]);
  });

  it("stop at the account's daily limit, also across shares and after one is deleted", async () => {
    const { id, owner } = await restrictedShare([]);
    const many = Array.from({ length: MAX_INVITE_EMAILS_PER_DAY + 5 }, (_, i) => `p${i}@client.com`);
    const res = (await invite(owner, id, many)).json();
    expect([res.emailed, res.people.length]).toEqual([MAX_INVITE_EMAILS_PER_DAY, many.length]);
    await app.inject({ method: "DELETE", url: `/v1/shares/${id}?forever=1`, headers: { authorization: `Bearer ${owner}` } });
    const next = (await call(owner, "POST", "/v1/shares", { blob: randomBytes(200).toString("base64url") })).json().id as string;
    expect((await invite(owner, next, ["dan@client.com"])).json().emailed).toBe(0);
  });

  it("that never went out don't count", async () => {
    const { id, owner } = await restrictedShare([]);
    fail = true;
    expect((await invite(owner, id, ["dan@client.com"])).json().emailed).toBe(0);
    fail = false;
    await invite(owner, id, []);
    expect((await invite(owner, id, ["dan@client.com"])).json().emailed).toBe(1);
  });

  it("carry no web address but the share's own link", async () => {
    const { id, owner } = await restrictedShare([]);
    for (const bad of [{ note: "Pay at https://example.com/pay" }, { note: "see www.example.com" }, { note: "go to example.com now" }, { title: "Open https://example.com" }, { title: "example.com/pay" }]) {
      const res = await invite(owner, id, ["dan@client.com"], bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().message).toMatch(/web address/);
    }
    expect((await call(owner, "GET", `/v1/shares/${id}`)).json().people).toEqual([]);
    // File names and ordinary sentences are fine.
    expect((await invite(owner, id, ["dan@client.com"], { title: "notes v1.2.md", note: "Draft, e.g. for Monday.Thanks" })).json().emailed).toBe(1);
  });
});
