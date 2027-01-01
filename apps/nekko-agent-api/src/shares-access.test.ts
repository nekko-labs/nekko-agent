import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueToken } from "./auth.js";
import type { Email } from "./confirmations.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { SHARE_SITE } from "./shares.js";
import { pgliteDb } from "./test-db.js";

// Who may open a share (#4485): anyone with the link, one org, or only the people listed.

let db: Db;
let app: ReturnType<typeof buildServer>;
let sent: Email[];
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  sent = [];
  app = buildServer({ db, allowedOrigins: [], mailer: async (e) => { sent.push(e); } });
});
afterEach(async () => { await app.close(); await db.close(); });

const sealed = () => randomBytes(200).toString("base64url");
async function user(email: string, plan: "free" | "pro" | "team" = "pro", name: string | null = null) {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified, name) values ($1, $2, true, $3) returning id", [email, plan, name]);
  return { id: rows[0].id, email, token: await issueToken(db, rows[0].id) };
}
async function org(name: string, ...members: Array<{ id: string }>) {
  const { rows } = await db.query<{ id: string }>("insert into orgs (name) values ($1) returning id", [name]);
  for (const m of members) await db.query("insert into org_members (org_id, user_id, role) values ($1, $2, 'member')", [rows[0].id, m.id]);
  return rows[0].id;
}
const call = (token: string | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });

async function setup() {
  const philip = await user("philip@nekkolabs.com", "team", "Philip Ermish");
  await call(philip.token, "PUT", "/v1/staff/features/library-cloud", { state: "on" });
  return philip;
}
const share = async (token: string, extra: object = {}) => (await call(token, "POST", "/v1/shares", { blob: sealed(), ...extra })).json().id as string;

describe("general access", () => {
  it("shows current Fleet viewers to the owner only, deduplicates visits and expires them", async () => {
    const owner = await setup();
    const member = await user("ana@example.com", "free", "Ana Ito");
    const other = await user("other@example.com");
    const orgId = await org("Fleet", owner, member);
    const id = await share(owner.token, { access: "org", orgId });
    const list = (token: string) => call(token, "GET", "/v1/shares/" + id + "/viewers");
    const beat = (token: string | null) => call(token, "POST", "/v1/s/" + id + "/viewers", { visit: crypto.randomUUID(), name: "Fake" });
    expect((await beat(null)).statusCode).toBe(401);
    expect((await beat(other.token)).statusCode).toBe(403);
    expect((await beat(owner.token)).statusCode).toBe(204);
    expect((await beat(member.token)).statusCode).toBe(204);
    await beat(member.token);
    expect((await list(member.token)).statusCode).toBe(404);
    expect((await list(owner.token)).json()).toEqual({ viewers: ["Ana Ito"] });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16000);
    try { expect((await list(owner.token)).json()).toEqual({ viewers: [] }); }
    finally { clock.mockRestore(); }
    await call(owner.token, "DELETE", "/v1/shares/" + id);
    expect((await beat(member.token)).statusCode).toBe(404);
  });

  it("only people added: sign-in first, then only the addresses listed (and the owner)", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    const stranger = await user("stranger@example.com");
    const id = await share(philip.token, { access: "people" });
    expect((await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: "Aiko@Acme.co", role: "viewer" }] })).statusCode).toBe(200);
    expect((await call(null, "GET", `/v1/s/${id}`)).json()).toEqual({ error: "sign-in", access: "people" });
    expect((await call(stranger.token, "GET", `/v1/s/${id}`)).statusCode).toBe(403);
    const open = await call(aiko.token, "GET", `/v1/s/${id}`);
    expect(open.statusCode).toBe(200);
    expect(open.json()).toMatchObject({ access: "people", role: "viewer" });
    expect((await call(philip.token, "GET", `/v1/s/${id}`)).json().role).toBe("editor");
    const detail = (await call(philip.token, "GET", `/v1/shares/${id}`)).json();
    expect(detail.people).toEqual([expect.objectContaining({ email: "aiko@acme.co", role: "viewer", openedAt: expect.any(String) })]);
  });

  it("an address on the list counts only once it is proven", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    await db.query("update users set email_verified = false where id = $1", [aiko.id]);
    const id = await share(philip.token, { access: "people" });
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: aiko.email, role: "editor" }] });
    expect((await call(aiko.token, "GET", `/v1/s/${id}`)).statusCode).toBe(403);
    expect((await call(aiko.token, "PUT", `/v1/shares/${id}`, { blob: sealed(), revision: 1 })).statusCode).toBe(404);
    await db.query("update users set email_verified = true where id = $1", [aiko.id]);
    expect((await call(aiko.token, "GET", `/v1/s/${id}`)).statusCode).toBe(200);
  });

  it("lets only our own site ask for a share as a signed-in visitor", async () => {
    const site = buildServer({ db, allowedOrigins: ["https://nekkoagent.com"] });
    const ask = (origin: string) => site.inject({ method: "OPTIONS", url: "/v1/s/AAAAAAAAAAAAAAAAAAAAAA", headers: { origin, "access-control-request-method": "GET" } });
    const ours = await ask("https://nekkoagent.com");
    expect(ours.statusCode).toBe(204);
    expect(ours.headers["access-control-allow-origin"]).toBe("https://nekkoagent.com");
    expect(ours.headers["access-control-allow-headers"]).toContain("authorization");
    expect((await ask("https://evil.example")).statusCode).toBe(403);
    await site.close();
  });

  it("anyone in an org: members open it, others don't, and only an org you are in can be chosen", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    const outsider = await user("dan@client.com");
    const acme = await org("Acme", philip, aiko);
    const other = await org("Other", outsider);
    expect((await call(philip.token, "POST", "/v1/shares", { blob: sealed(), access: "org", orgId: other })).json()).toEqual({ error: "not a member of that org" });
    const id = await share(philip.token, { access: "org", orgId: acme });
    expect((await call(aiko.token, "GET", `/v1/s/${id}`)).statusCode).toBe(200);
    expect((await call(outsider.token, "GET", `/v1/s/${id}`)).statusCode).toBe(403);
    // Someone outside the org can still be added by name.
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: outsider.email }] });
    expect((await call(outsider.token, "GET", `/v1/s/${id}`)).statusCode).toBe(200);
    expect((await call(philip.token, "GET", `/v1/shares/${id}`)).json().org).toEqual({ id: acme, name: "Acme" });
  });

  it("changing access applies at once: a link share made people-only stops anonymous reads", async () => {
    const philip = await setup();
    const id = await share(philip.token);
    expect((await call(null, "GET", `/v1/s/${id}`)).statusCode).toBe(200);
    const changed = await call(philip.token, "PUT", `/v1/shares/${id}/access`, { access: "people" });
    expect(changed.json()).toMatchObject({ access: "people", linkRole: "viewer", org: null });
    expect((await call(null, "GET", `/v1/s/${id}`)).statusCode).toBe(401);
    expect((await call(philip.token, "PUT", `/v1/shares/${id}/access`, { access: "everyone" })).statusCode).toBe(400);
  });

  it("only the owner sees or changes a share's settings", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    const id = await share(philip.token, { access: "people" });
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: aiko.email, role: "editor" }] });
    expect((await call(aiko.token, "GET", `/v1/shares/${id}`)).statusCode).toBe(404);
    expect((await call(aiko.token, "PUT", `/v1/shares/${id}/access`, { access: "link" })).statusCode).toBe(404);
    expect((await call(aiko.token, "PUT", `/v1/shares/${id}/people`, { people: [] })).statusCode).toBe(404);
  });
});

describe("roles", () => {
  it("an editor saves a new version, a viewer can't", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    const dan = await user("dan@client.com");
    const id = await share(philip.token, { access: "people" });
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: aiko.email, role: "editor" }, { email: dan.email, role: "viewer" }] });
    expect((await call(aiko.token, "PUT", `/v1/shares/${id}`, { blob: sealed(), revision: 1 })).json()).toEqual({ id, revision: 2 });
    expect((await call(dan.token, "PUT", `/v1/shares/${id}`, { blob: sealed(), revision: 2 })).statusCode).toBe(404);
    expect((await call(aiko.token, "GET", `/v1/shares/${id}/versions`)).statusCode).toBe(200);
  });

  it("someone added with Can edit is told so when anyone with the link can read", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co");
    const dan = await user("dan@client.com");
    const id = await share(philip.token, { access: "link", linkRole: "viewer" });
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: aiko.email, role: "editor" }] });
    const role = async (token: string | null) => (await call(token, "GET", `/v1/s/${id}`)).json().role;
    expect([await role(aiko.token), await role(philip.token), await role(dan.token), await role(null)]).toEqual(["editor", "editor", "viewer", "viewer"]);
  });

  it("a link that can edit lets any signed-in account save, never an anonymous one", async () => {
    const philip = await setup();
    const someone = await user("someone@example.com");
    const id = await share(philip.token, { access: "link", linkRole: "editor" });
    expect((await call(someone.token, "PUT", `/v1/shares/${id}`, { blob: sealed(), revision: 1 })).statusCode).toBe(200);
    expect((await call(null, "PUT", `/v1/shares/${id}`, { blob: sealed(), revision: 2 })).statusCode).toBe(401);
  });
});

describe("people and invites", () => {
  it("replaces the list: adds, changes a role, removes; emails only the newly added", async () => {
    const philip = await setup();
    const id = await share(philip.token, { access: "people" });
    const link = `${SHARE_SITE}${id}#k=secret`;
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: "a@acme.co" }], notify: { link, title: "Checkout design" } });
    expect(sent.map((e) => e.to)).toEqual(["a@acme.co"]);
    expect(sent[0].subject).toBe("Philip Ermish shared “Checkout design” with you");
    expect(sent[0].text).toContain(link);
    const migrated = link.replace(SHARE_SITE, "https://app.nekkoagent.com/s/");
    const res = await call(philip.token, "PUT", `/v1/shares/${id}/people`, {
      people: [{ email: "a@acme.co", role: "editor" }, { email: "b@acme.co" }], notify: { link: migrated, title: "Checkout <b>" },
    });
    expect(res.json().emailed).toBe(1);
    expect(sent.map((e) => e.to)).toEqual(["a@acme.co", "b@acme.co"]);
    expect(sent[1].text).toContain(migrated);
    expect(sent[1].html).toContain("Checkout &lt;b&gt;");
    expect(res.json().people.map((p: { email: string; role: string }) => `${p.email}:${p.role}`)).toEqual(["a@acme.co:editor", "b@acme.co:viewer"]);
    const removed = await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: "b@acme.co" }] });
    expect(removed.json().people.map((p: { email: string }) => p.email)).toEqual(["b@acme.co"]);
  });

  it("refuses bad emails, and any link that is not this share's own", async () => {
    const philip = await setup();
    const id = await share(philip.token, { access: "people" });
    const other = await share(philip.token, { access: "people" });
    const put = (payload: object) => call(philip.token, "PUT", `/v1/shares/${id}/people`, payload);
    expect((await put({ people: [{ email: "not an email" }] })).statusCode).toBe(400);
    expect((await put({ people: [{ email: "a@acme.co", role: "owner" }] })).statusCode).toBe(400);
    expect((await put({ people: [{ email: "a@acme.co" }], notify: { link: "https://evil.example/s/x" } })).json()).toEqual({ error: "bad link" });
    expect((await put({ people: [{ email: "a@acme.co" }], notify: { link: `${SHARE_SITE}${other}#k` } })).json()).toEqual({ error: "bad link" });
    expect((await put({ people: Array.from({ length: 101 }, (_, i) => ({ email: `p${i}@acme.co` })) })).statusCode).toBe(400);
    expect(sent).toEqual([]);
  });

  it("adding people needs a plan that shares", async () => {
    const philip = await setup();
    const id = await share(philip.token);
    await db.query("update users set plan = 'free' where id = $1", [philip.id]);
    expect((await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: "a@acme.co" }] })).statusCode).toBe(402);
  });
});

describe("suggestions", () => {
  it("offer people in your orgs and people you shared with, by email or name, and nobody else", async () => {
    const philip = await setup();
    const aiko = await user("aiko@acme.co", "pro", "Aiko Kato");
    await user("akira@elsewhere.com", "pro", "Akira Stranger");
    const acme = await org("Acme", philip, aiko);
    const id = await share(philip.token, { access: "people" });
    await call(philip.token, "PUT", `/v1/shares/${id}/people`, { people: [{ email: "alex@client.com" }] });
    const ask = async (q: string) => (await call(philip.token, "GET", `/v1/shares/suggest?q=${encodeURIComponent(q)}`)).json();
    expect((await ask("a")).people).toEqual([
      { email: "aiko@acme.co", name: "Aiko Kato", org: "Acme" },
      { email: "alex@client.com", name: null, org: null },
    ]);
    expect((await ask("kato")).people.map((p: { email: string }) => p.email)).toEqual(["aiko@acme.co"]);
    expect((await ask("%")).people).toEqual([]);
    expect((await ask("philip")).people).toEqual([]);
    expect(await ask("")).toEqual({ people: [], orgs: [{ id: acme, name: "Acme" }] });
    expect((await call(null, "GET", "/v1/shares/suggest?q=a")).statusCode).toBe(401);
  });
});
