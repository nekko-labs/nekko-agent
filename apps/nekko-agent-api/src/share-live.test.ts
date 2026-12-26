import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LiveRefused, LiveShare, type LiveEvent, type LiveTicket } from "../../../packages/shared/src/live-share.js";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import type { LiveLimits } from "./share-live.js";
import { pgliteDb } from "./test-db.js";

let db: Db;
let app: ReturnType<typeof buildServer>;
let port = 0;
const live: LiveShare[] = [];
const sockets: WebSocket[] = [];
/** Every frame the service sent or received, to look for text in. */
let wire: string[] = [];

async function start(limits: Partial<LiveLimits> = {}, at = 0) {
  app = buildServer({ db, allowedOrigins: [], hostedShares: true, publicUrl: "http://nekko.test", syncRateLimit: { max: 10_000, windowMs: 60_000 }, shareLive: { recheckMs: 60_000, ...limits } });
  await app.listen({ port: at, host: "127.0.0.1" });
  port = (app.server.address() as { port: number }).port;
}
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  wire = [];
});
afterEach(async () => {
  for (const l of live.splice(0)) await l.leave();
  for (const s of sockets.splice(0)) s.terminate();
  await app.close();
  await db.close();
});

const user = async (email: string, plan = "pro", name: string | null = null) => {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified, name) values ($1, $2, true, $3) returning id", [email, plan, name]);
  return { id: rows[0].id, email, token: await issueToken(db, rows[0].id) };
};
type Person = Awaited<ReturnType<typeof user>>;
const call = (who: { token: string } | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: who ? { authorization: `Bearer ${who.token}` } : {}, payload });
const KEY = randomBytes(32).toString("base64url");
const blob = () => randomBytes(200).toString("base64url");

let philip: Person, ana: Person, ben: Person;
let id = "";
/** Both switches on; a file shared with Ana (Can edit) and Ben (Can view). */
async function shared(limits: Partial<LiveLimits> = {}, state: "on" | "team" = "on") {
  await start(limits);
  philip = await user("philip@nekkolabs.com");
  ana = await user("ana@example.com", "free", "Ana");
  ben = await user("ben@example.com", "free", "Ben");
  await call(philip, "PUT", "/v1/staff/features/library-cloud", { state });
  await call(philip, "PUT", "/v1/staff/features/library-multiplayer", { state });
  id = (await call(philip, "POST", "/v1/shares", { blob: blob(), access: "people" })).json().id;
  await people({ [ana.email]: "editor", [ben.email]: "viewer" });
}
const people = (roles: Record<string, string>) => call(philip, "PUT", `/v1/shares/${id}/people`, { people: Object.entries(roles).map(([email, role]) => ({ email, role })) });

/** Records what the apps' client puts on the wire and reads from it. */
class Tapped extends globalThis.WebSocket {
  constructor(url: string, protocols: string[]) {
    super(url, protocols);
    this.addEventListener("message", (e) => wire.push(String(e.data)));
  }
  override send(data: string) { wire.push(data); super.send(data); }
}
/** Real conditions for one client: its ticket comes from the service, and its network can be cut. */
function join(who: { token: string }, text = "one\ntwo\nthree\n", base = text, more: { view?: boolean } = {}) {
  const events: LiveEvent[] = [];
  let up = true;
  let last: WebSocket | undefined;
  const client = new LiveShare({
    share: id, key: KEY, text, base, retryMs: 20, batchMs: 5, on: (e) => events.push(e),
    merge: (b, mine, theirs) => (mine === b ? { text: theirs, conflict: false } : { text: theirs + mine.slice(b.length), conflict: false }),
    async connect(resume): Promise<LiveTicket> {
      if (!up) throw new Error("offline");
      const r = await call(who, "POST", `/v1/s/${id}/live`, { resume, ...more });
      if (r.statusCode !== 201) throw new LiveRefused(r.statusCode);
      const t = r.json() as LiveTicket;
      expect(t.url).toBe("ws://nekko.test/v1/live");
      return { ...t, url: `ws://127.0.0.1:${port}/v1/live` };
    },
  });
  live.push(client);
  return {
    client, events,
    cut() { up = false; (client as unknown as { socket: globalThis.WebSocket | null }).socket?.close(); last?.terminate(); },
    back() { up = true; client.retry(); },
  };
}
beforeEach(() => { vi.stubGlobal("WebSocket", Tapped); });
afterEach(() => { vi.unstubAllGlobals(); });
const until = (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 10 });
const inStep = (...all: Array<{ client: LiveShare }>) => until(() => {
  for (const a of all) {
    expect(a.client.status).toBe("live");
    expect(a.client.text).toBe(all[0].client.text);
    if (a.client.role === "editor") expect(a.client.settled).toBe(true);
  }
});

/** A client of our own making, to say what the apps' client never would. */
async function raw(who: { token: string }, body: object = {}) {
  const t = (await call(who, "POST", `/v1/s/${id}/live`, body)).json() as LiveTicket;
  const s = new WebSocket(`ws://127.0.0.1:${port}/v1/live`, [t.protocol, `ticket.${t.ticket}`]);
  sockets.push(s);
  const heard: Array<Record<string, any>> = [];
  s.on("message", (d) => heard.push(JSON.parse(String(d))));
  const closed = new Promise<number>((r) => s.once("close", (code) => r(code)));
  await until(() => expect(heard.some((m) => m.t === "ready") || s.readyState === s.CLOSED).toBe(true));
  return { s, heard, closed, say: (m: object) => s.send(JSON.stringify(m)), ticket: t };
}
const JUNK = randomBytes(60).toString("base64url");

describe("the switch", () => {
  it("off: no ticket, and nothing about live editing in any answer", async () => {
    await shared();
    await call(philip, "PUT", "/v1/staff/features/library-multiplayer", { state: "off" });
    expect((await call(ana, "POST", `/v1/s/${id}/live`)).statusCode).toBe(404);
    expect((await call(ana, "GET", `/v1/s/${id}`)).json()).not.toHaveProperty("live");
    expect((await call(philip, "GET", `/v1/shares/${id}`)).json()).not.toHaveProperty("live");
  });
  it("follows the owner's account, so a team trial works with someone outside the team", async () => {
    await shared({}, "team");
    expect((await call(ana, "GET", `/v1/s/${id}`)).json().live).toBe(true);
    expect((await call(ana, "POST", `/v1/s/${id}/live`)).statusCode).toBe(201);
    await db.query("update users set plan = 'free' where id = $1", [philip.id]);
    expect((await call(ana, "POST", `/v1/s/${id}/live`)).statusCode).toBe(404);
  });
  it("switched off mid-session, everyone is out at the next check", async () => {
    await shared({ recheckMs: 30 });
    const a = join(ana);
    await until(() => expect(a.client.status).toBe("live"));
    await call(philip, "PUT", "/v1/staff/features/library-multiplayer", { state: "off" });
    await until(() => expect(a.client.ended).toBe("off"));
  });
});

describe("getting in", () => {
  it("needs a sign-in that may open the share", async () => {
    await shared();
    const stranger = await user("stranger@example.com");
    expect((await call(null, "POST", `/v1/s/${id}/live`)).statusCode).toBe(401);
    expect((await call({ token: "nk_nope" }, "POST", `/v1/s/${id}/live`)).statusCode).toBe(401);
    expect((await call(stranger, "POST", `/v1/s/${id}/live`)).statusCode).toBe(403);
    expect((await call(ana, "POST", `/v1/s/${id}/live`)).json()).toMatchObject({ role: "editor" });
    expect((await call(ben, "POST", `/v1/s/${id}/live`)).json()).toMatchObject({ role: "viewer" });
  });
  it("takes a ticket once, and none that is missing, spent or old", async () => {
    await shared({ ticketMs: 150 });
    const first = await raw(ana);
    const refused = (protocols: string[]) => new Promise<number>((r) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}/v1/live`, protocols);
      s.on("error", () => {});
      s.on("unexpected-response", (_q, res) => r(res.statusCode ?? 0));
      s.on("open", () => r(101));
    });
    expect(await refused(["nekko-live.v1", `ticket.${first.ticket.ticket}`])).toBe(401);
    expect(await refused(["nekko-live.v1"])).toBe(401);
    const old = (await call(ana, "POST", `/v1/s/${id}/live`)).json();
    await new Promise((r) => setTimeout(r, 200));
    expect(await refused([old.protocol, `ticket.${old.ticket}`])).toBe(401);
  });
  it("checks again when the ticket is used", async () => {
    await shared();
    const t = (await call(ana, "POST", `/v1/s/${id}/live`)).json();
    await people({ [ben.email]: "viewer" });
    const s = new WebSocket(`ws://127.0.0.1:${port}/v1/live`, [t.protocol, `ticket.${t.ticket}`]);
    const heard: string[] = [];
    s.on("message", (d) => heard.push(String(d)));
    expect(await new Promise((r) => s.once("close", r))).toBe(4403);
    expect(heard).toEqual([]);
  });
  it("lets a remembered visitor watch and never write, on a link anyone may edit", async () => {
    await shared();
    await call(philip, "PUT", `/v1/shares/${id}/access`, { access: "link", linkRole: "editor" });
    const { rows } = await db.query<{ id: string }>("insert into library_guests (email, name) values ('guest@example.com', 'Gus') returning id");
    const token = "visitor_" + randomBytes(32).toString("base64url");
    const { createHash } = await import("node:crypto");
    await db.query("insert into share_visitors (token_hash, guest_id, expires_at) values ($1, $2, now() + interval '1 day')", [createHash("sha256").update(token).digest(), rows[0].id]);
    const g = await raw({ token });
    expect(g.heard[0]).toMatchObject({ t: "welcome", role: "viewer" });
    g.say({ t: "seed", id: 1, data: JUNK });
    await until(() => expect(g.heard).toContainEqual({ t: "refused", error: "view-only", id: 1 }));
  });
});

describe("editing together", () => {
  it("brings two people's typing to one text, with names the service gives", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    a.client.edit(a.client.text.replace("one", "ONE"));
    b.client.edit(b.client.text.replace("three", "three!"));
    await until(() => expect(a.client.text).toBe("ONE\ntwo\nthree!\n"));
    await inStep(a, b);
    // The same place at the same moment: both stay, in one order for everyone.
    a.client.edit("A" + a.client.text);
    b.client.edit("B" + b.client.text);
    await inStep(a, b);
    await until(() => expect(a.client.text).toMatch(/^(AB|BA)ONE/));
    expect(b.client.peers.map((p) => p.name).sort()).toEqual(["Ana", "Owner"]);
  });
  it("comes to the same text from many random edits at once", async () => {
    await shared();
    const all = [join(philip), join(ana), join(ana)];
    await inStep(...all);
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 90; i++) {
      const c = all[rnd(3)].client;
      // By character, as a text box does: half a cat is not text.
      const t = [...c.text], at = rnd(t.length + 1);
      if (rnd(3)) t.splice(at, 0, ["x", "né\n", "🐈", "🐕"][rnd(4)]); else t.splice(at, rnd(4));
      c.edit(t.join(""));
      if (i % 9 === 0) await new Promise((r) => setTimeout(r, 4));
    }
    await inStep(...all);
  });
  it("shows where an editor is, following the text, and drops them when they go", async () => {
    await shared();
    const a = join(philip), b = join(ana), v = join(ben);
    await inStep(a, b, v);
    b.client.select(4, 7);
    await until(() => expect(a.client.cursors).toMatchObject([{ peer: { name: "Ana" }, anchor: 4, head: 7 }]));
    a.client.edit("zero\n" + a.client.text);
    expect(a.client.cursors[0]).toMatchObject({ anchor: 9, head: 12 });
    await until(() => expect(v.client.cursors[0]).toMatchObject({ anchor: 9 }));
    // Someone who comes later sees it too.
    const late = join(philip);
    await until(() => expect(late.client.cursors).toMatchObject([{ anchor: 9 }]));
    await b.client.leave();
    await until(() => expect(a.client.cursors).toEqual([]));
  });
  it("undoes only what was typed here", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    a.client.edit("mine " + a.client.text);
    b.client.edit(b.client.text + "theirs");
    await until(() => expect(a.client.text).toBe("mine one\ntwo\nthree\ntheirs"));
    a.client.undo();
    await until(() => expect(b.client.text).toBe("one\ntwo\nthree\ntheirs"));
  });
  it("gives a later editor's unsent changes a place in the room's text", async () => {
    await shared();
    const a = join(philip);
    await until(() => expect(a.client.settled).toBe(true));
    a.client.edit("room\n" + a.client.text);
    const b = join(ana, "one\ntwo\nthree\nfour", "one\ntwo\nthree\n");
    await inStep(a, b);
    await until(() => expect(a.client.text).toBe("room\none\ntwo\nthree\nfour"));
  });
  it("never puts text, a cursor's place or the key in front of the service", async () => {
    await shared();
    const a = join(philip, "the secret plan\n"), b = join(ana, "the secret plan\n");
    await inStep(a, b);
    b.client.edit("the secret plan is lunch\n");
    b.client.select(3, 9);
    await until(() => expect(a.client.cursors.length).toBe(1));
    expect(wire.length).toBeGreaterThan(6);
    const fields = new Set(wire.flatMap((m) => Object.keys(JSON.parse(m))));
    expect([...fields].sort()).toEqual(["data", "epoch", "error", "from", "id", "keeper", "me", "peers", "resumed", "revision", "role", "seq", "t"]);
    for (const m of wire) {
      const decoded = [m, Buffer.from(JSON.parse(m).data ?? "", "base64url").toString("latin1")].join();
      expect(decoded).not.toMatch(/secret|lunch|"a":/);
      expect(m).not.toContain(KEY);
    }
  });
});

describe("view-only people", () => {
  it("watch the text change and can't change it, whatever their app sends", async () => {
    await shared();
    const v = join(ben);
    await until(() => expect(v.client.status).toBe("waiting"));
    const a = join(philip);
    await inStep(a, v);
    a.client.edit("new " + a.client.text);
    await inStep(a, v);
    v.client.edit("hacked");
    expect(v.client.text).toBe(a.client.text);

    const r = await raw(ben);
    const before = wire.length;
    for (const [i, t] of ["seed", "update", "snapshot"].entries()) r.say({ t, id: i, upto: 1, data: JUNK });
    r.say({ t: "cursor", data: JUNK });
    await until(() => expect(r.heard.filter((m) => m.error === "view-only").length).toBe(4));
    expect(wire.slice(before).some((m) => m.includes(JUNK))).toBe(false);
    // Nothing they sent is kept for the next person either.
    const next = await raw(ana);
    expect(next.heard.some((m) => m.data === JUNK)).toBe(false);
  });
  it("asking only to view gives an editor no more than that", async () => {
    await shared();
    const r = await raw(ana, { view: true });
    expect(r.heard[0]).toMatchObject({ role: "viewer", keeper: null });
    r.say({ t: "seed", id: 1, data: JUNK });
    await until(() => expect(r.heard).toContainEqual({ t: "refused", error: "view-only", id: 1 }));
  });
});

describe("access taken away mid-session", () => {
  it("puts someone removed from the people list out before the owner's change answers", async () => {
    await shared();
    const a = join(philip), b = await raw(ana);
    await until(() => expect(a.client.status).toBe("live"));
    const heard = b.heard.length;
    await people({ [ben.email]: "viewer" });
    a.client.edit("after they left\n");
    expect(await b.closed).toBe(4403);
    await until(() => expect(a.client.settled).toBe(true));
    expect(b.heard.slice(heard).filter((m) => m.t === "update")).toEqual([]);
    expect((await call(ana, "POST", `/v1/s/${id}/live`)).statusCode).toBe(403);
  });
  it("turns an editor into a viewer at once, and their next change is refused", async () => {
    await shared();
    const a = join(philip), b = await raw(ana);
    await until(() => expect(a.client.status).toBe("live"));
    await people({ [ana.email]: "viewer" });
    b.say({ t: "update", id: 9, data: JUNK });
    await until(() => expect(b.heard).toContainEqual({ t: "refused", error: "view-only", id: 9 }));
    expect(b.heard).toContainEqual({ t: "role", role: "viewer" });
    expect(a.client.peers.find((p) => p.name === "Ana")?.role).toBe("viewer");
  });
  it("takes an editor's app back to the room's text when their last words were too late", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    // Typed, and still on this side when the role changes.
    (b.client as unknown as { o: { batchMs: number } }).o.batchMs = 60_000;
    b.client.edit("too late " + b.client.text);
    await people({ [ana.email]: "viewer" });
    await until(() => { expect(b.client.role).toBe("viewer"); expect(b.client.text).toBe("one\ntwo\nthree\n"); });
    expect(a.client.text).toBe("one\ntwo\nthree\n");
  });
  it("ends for everyone when the owner stops sharing", async () => {
    await shared();
    const a = join(ana), v = join(ben);
    await inStep(a, v);
    await call(philip, "DELETE", `/v1/shares/${id}`);
    await until(() => { expect(a.client.ended).toBe("gone"); expect(v.client.ended).toBe("gone"); });
  });
  it("notices a sign-out and an access change made elsewhere at the next check", async () => {
    await shared({ recheckMs: 30 });
    const a = join(ana), v = join(ben);
    await inStep(a, v);
    await db.query("update api_tokens set revoked_at = now() where user_id = $1", [ana.id]);
    await db.query("delete from library_share_people where email = $1", [ben.email]);
    await until(() => { expect(a.client.ended).toBe("sign-in"); expect(v.client.ended).toBe("denied"); });
  });
  it("lets nobody stay long when access can't be checked", async () => {
    await shared({ recheckMs: 30 });
    const r = await raw(ana);
    const query = db.query.bind(db);
    db.query = (async () => { throw new Error("database away"); }) as never;
    expect(await r.closed).toBe(1013);
    db.query = query as never;
  });
});

describe("connections that come and go", () => {
  it("keeps what both sides typed while one was away", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    b.cut();
    await until(() => expect(b.client.status).toBe("offline"));
    b.client.edit(b.client.text + "typed offline\n");
    a.client.edit("typed online\n" + a.client.text);
    await until(() => expect(a.client.settled).toBe(true));
    const before = wire.length;
    b.back();
    await inStep(a, b);
    expect(a.client.text).toBe("typed online\none\ntwo\nthree\ntyped offline\n");
    // It picked up where it was instead of reading everything again.
    expect(wire.slice(before).map((m) => JSON.parse(m)).find((m) => m.t === "welcome")).toMatchObject({ resumed: true });
  });
  it("sends again what was never acknowledged, without doubling it", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    b.client.edit("once " + b.client.text);
    await new Promise((r) => setTimeout(r, 7));
    b.cut();
    b.back();
    await inStep(a, b);
    await until(() => expect(a.client.text).toBe("once one\ntwo\nthree\n"));
  });
  it("carries on after the service restarts and forgets the room", async () => {
    await shared();
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    a.client.edit("before\n" + a.client.text);
    await inStep(a, b);
    const at = port;
    await app.close();
    a.client.edit(a.client.text + "a's\n");
    b.client.edit("b's\n" + b.client.text);
    await start({}, at);
    a.client.retry(); b.client.retry();
    await inStep(a, b);
    await until(() => expect(a.client.text).toBe("b's\nbefore\none\ntwo\nthree\na's\n"));
  });
  it("joins a room someone else began afresh after a restart, without doubling the text", async () => {
    await shared();
    const b = join(ana);
    await until(() => expect(b.client.settled).toBe(true));
    b.cut();
    b.client.edit(b.client.text + "mine\n");
    const at = port;
    await app.close();
    await start({}, at);
    const a = join(philip);
    await until(() => expect(a.client.settled).toBe(true));
    b.back();
    await inStep(a, b);
    await until(() => expect(a.client.text).toBe("one\ntwo\nthree\nmine\n"));
  });
  it("lets go of an empty room after a while", async () => {
    await shared({ keepEmptyMs: 20, pingMs: 10 });
    const first = await raw(ana);
    first.say({ t: "seed", id: 1, data: JUNK });
    await until(() => expect(first.heard.some((m) => m.t === "ack")).toBe(true));
    first.s.close();
    await first.closed;
    await new Promise((r) => setTimeout(r, 80));
    const again = await raw(ana);
    expect(again.heard.find((m) => m.t === "ready")).toMatchObject({ seq: 0 });
    expect(again.heard[0].epoch).not.toBe(first.heard[0].epoch);
  });
});

describe("the room's log", () => {
  it("shrinks to a snapshot, and people who come later or come back still get everything", async () => {
    await shared({ compactFrames: 12 });
    const a = join(philip), b = join(ana);
    await inStep(a, b);
    b.cut();
    for (let i = 0; i < 30; i++) {
      a.client.edit(a.client.text + i + "\n");
      await until(() => expect(a.client.settled).toBe(true));
    }
    await until(() => expect(wire.some((m) => JSON.parse(m).t === "snapshot")).toBe(true));
    const late = await raw(ben);
    expect(late.heard.filter((m) => m.t === "update").length).toBeLessThan(20);
    b.client.edit("b\n" + b.client.text);
    b.back();
    await inStep(a, b);
    expect(a.client.text).toBe("b\none\ntwo\nthree\n" + Array.from({ length: 30 }, (_, i) => i + "\n").join(""));
  });
  it("won't take a snapshot that says it covers what hasn't happened", async () => {
    await shared();
    const r = await raw(ana);
    r.say({ t: "seed", id: 1, data: JUNK });
    r.say({ t: "snapshot", id: 2, upto: 50, data: JUNK });
    await until(() => expect(r.heard).toContainEqual({ t: "refused", error: "stale", id: 2 }));
  });
  it("tells everyone about a stored version, and whether it came from this room", async () => {
    await shared();
    const r = await raw(ana);
    const { epoch, me } = r.heard[0];
    await until(() => expect(r.heard.at(-1)).toMatchObject({ t: "peers", keeper: me }));
    expect((await call(ana, "PUT", `/v1/shares/${id}`, { blob: blob(), revision: 1, live: epoch })).json()).toMatchObject({ revision: 2 });
    await call(philip, "PUT", `/v1/shares/${id}`, { blob: blob(), revision: 2 });
    await until(() => expect(r.heard.filter((m) => m.t === "saved")).toEqual([{ t: "saved", revision: 2, live: true }, { t: "saved", revision: 3, live: false }]));
  });
  it("hands saving to the next editor when the one who saves goes", async () => {
    await shared();
    const v = await raw(ben), a = await raw(ana), b = await raw(philip);
    expect(b.heard[0].keeper).toBe(a.heard[0].me);
    a.s.terminate();
    await until(() => expect(b.heard.at(-1)).toMatchObject({ t: "peers", keeper: b.heard[0].me }));
    b.s.terminate();
    await until(() => expect(v.heard.at(-1)).toMatchObject({ t: "peers", keeper: null }));
  });
});

describe("limits", () => {
  it("drop a client that floods, and one that sends what isn't a frame", async () => {
    await shared({ burst: 10, perSecond: 1 });
    const r = await raw(ana);
    for (let i = 0; i < 20; i++) r.say({ t: "cursor", data: JUNK });
    expect(await r.closed).toBe(4429);
    for (const bad of ["nope", "[]", "{}", '{"t":"update","id":1,"data":"<script>"}', JSON.stringify({ t: "cursor", data: "A".repeat(2000) })]) {
      const c = await raw(ana);
      c.s.send(bad);
      expect(await c.closed).toBe(4400);
    }
  });
  it("bound a room's people and its size", async () => {
    await shared({ perRoom: 1, roomBytes: 100 });
    const r = await raw(ana);
    expect((await call(philip, "POST", `/v1/s/${id}/live`)).statusCode).toBe(503);
    r.say({ t: "seed", id: 1, data: JUNK });
    r.say({ t: "update", id: 2, data: JUNK });
    await until(() => expect(r.heard).toContainEqual({ t: "refused", error: "full", id: 2 }));
  });
  it("end a connection that stopped answering", async () => {
    await shared({ pingMs: 20, deadlineMs: 80 });
    const r = await raw(ana);
    r.s.pause();
    const v = await raw(ben);
    await until(() => expect(v.heard.filter((m) => m.t === "peers").at(-1)!.peers).toHaveLength(1));
  });
});
