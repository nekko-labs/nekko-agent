import { createServer } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import WebSocket from "ws";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { Leader, leaderFromEnv } from "./leader.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

/** Two API machines on real sockets and one database. */

let db: Db;
const ports = new Map<string, number>();
const stops: (() => Promise<unknown>)[] = [];
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  ports.clear();
  await db.close();
});

async function machine(self: string, over: { db?: Db; leaseMs?: number; main?: boolean } = {}) {
  const seen = { led: 0, lost: 0, wanted: 0 };
  const leader = new Leader(over.db ?? db, {
    self, leaseMs: over.leaseMs ?? 5_000, renewMs: 30, onLost: () => { seen.lost++; }, onWanted: () => { seen.wanted++; }, main: over.main, steadyMs: 100,
    address: (m) => ({ host: "127.0.0.1", port: ports.get(m) ?? 1 }),
  });
  await leader.start(() => { seen.led++; });
  const app = buildServer({ db, allowedOrigins: [], leader, syncRateLimit: { max: 10_000, windowMs: 60_000 } });
  // Which machine answered.
  app.get("/who", async (req) => ({ self, host: req.headers.host }));
  app.post("/echo", { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => reply.code(201).header("x-seen", self).send(req.body));
  app.get("/socket", { websocket: true }, (s) => s.send(self));
  await app.listen({ port: 0, host: "127.0.0.1" });
  const port = (app.server.address() as { port: number }).port;
  ports.set(self, port);
  const stop = async () => { await leader.release().catch(() => {}); await app.close(); };
  stops.push(stop);
  return { leader, app, seen, stop, url: `http://127.0.0.1:${port}`, port };
}
async function until(ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out");
}

it("one machine leads and the other passes requests on, whole", async () => {
  const [a, b] = [await machine("a"), await machine("b")];
  expect([a.leader.leading(), b.leader.leading()]).toEqual([true, false]);
  expect([a.seen.led, b.seen.led]).toEqual([1, 0]);
  expect(await (await fetch(`${b.url}/who`)).json()).toEqual({ self: "a", host: `127.0.0.1:${b.port}` });

  // Past the 1 MB a replay could carry.
  const big = { blob: "x".repeat(3 * 1024 * 1024) };
  const sent = await fetch(`${b.url}/echo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(big) });
  expect([sent.status, sent.headers.get("x-seen")]).toEqual([201, "a"]);
  expect(await sent.json()).toEqual(big);
  expect((await fetch(`${b.url}/nowhere`)).status).toBe(404);
});

it("answers a signed-in caller the same through either machine", async () => {
  const [a, b] = [await machine("a"), await machine("b")];
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan, email_verified) values ('p@nekkolabs.com', 'pro', true) returning id");
  const token = await issueToken(db, rows[0].id);
  const call = (url: string) => fetch(`${url}/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } });
  const [one, two] = [await call(a.url), await call(b.url)];
  expect(two.status).toBe(one.status);
  expect(await two.json()).toEqual(await one.json());
});

it("answers its own health check, and hands sockets to Fly's proxy", async () => {
  await machine("a");
  const b = await machine("b");
  expect(await (await fetch(`${b.url}/healthz`)).json()).toEqual({ ok: true });
  const refused = await new Promise<{ status?: number; replay?: unknown }>((r) => {
    const ws = new WebSocket(`ws://127.0.0.1:${b.port}/socket`);
    // The far end closes it: this client only listens.
    ws.on("unexpected-response", (_q, res) => { res.resume(); res.socket!.on("close", () => r({ status: res.statusCode, replay: res.headers["fly-replay"] })); });
    ws.on("error", () => {});
  });
  expect(refused.replay).toBe("instance=a;timeout=5s");
});

it("takes over at once when the leader stops, and after the lease when it vanishes", async () => {
  const a = await machine("a");
  const b = await machine("b");
  await a.stop();
  await until(() => b.leader.leading());
  expect(b.seen.led).toBe(1);
  expect(await (await fetch(`${b.url}/who`)).json()).toMatchObject({ self: "b" });

  // A leader that vanished: its row is there, nobody renews it, nothing answers.
  await db.query("update api_leader set machine = 'gone', until = now() + interval '300 milliseconds'");
  await until(() => b.leader.elsewhere() === "gone");
  const during = await fetch(`${b.url}/who`);
  expect([during.status, during.headers.get("retry-after")]).toEqual([503, "2"]);
  // Fly's proxy tries its own route to it, once.
  expect(during.headers.get("fly-replay")).toBe("instance=gone;timeout=5s;fallback=force_self");
  const back = await fetch(`${b.url}/who`, { headers: { "fly-replay-failed": "instance=gone" } });
  expect([back.status, back.headers.get("fly-replay")]).toEqual([503, null]);
  await until(() => b.leader.leading());
  expect((await fetch(`${b.url}/who`)).status).toBe(200);
});

it("says when it lost the lease, once, and never passes a request on twice", async () => {
  const a = await machine("a");
  await db.query("update api_leader set machine = 'b', until = now() + interval '1 hour'");
  await until(() => a.seen.lost > 0);
  await new Promise((r) => setTimeout(r, 80));
  expect(a.seen.lost).toBe(1);
  expect(a.leader.leading()).toBe(false);
  expect((await fetch(`${a.url}/who`, { headers: { "x-nekko-passed-by": "b" } })).status).toBe(503);
});

it("with the database away, jobs stop when the lease lapses and requests are still served here", async () => {
  let away = false;
  const flaky: Db = { ...db, query: (t, p) => away ? Promise.reject(new Error("away")) : db.query(t, p) };
  const a = await machine("a", { db: flaky, leaseMs: 100 });
  away = true;
  await until(() => !a.leader.leading());
  expect(await (await fetch(`${a.url}/who`)).json()).toMatchObject({ self: "a" });
  expect(a.seen.lost).toBe(0);
  away = false;
  await until(() => a.leader.leading());
});

it("gives the work back to the main region once a machine there is steady, and only then", async () => {
  const far = await machine("far");
  const other = await machine("other");
  await new Promise((r) => setTimeout(r, 250));
  expect(far.seen.wanted).toBe(0);
  const near = await machine("near", { main: true });
  await until(() => far.seen.wanted > 0);
  expect(near.leader.leading()).toBe(false);
  await far.stop();
  // Either may take it first; it ends up near.
  await until(() => near.leader.leading() || other.seen.wanted > 0);
  if (!near.leader.leading()) await other.stop();
  await until(() => near.leader.leading());
  await new Promise((r) => setTimeout(r, 250));
  expect([near.seen.wanted, near.seen.lost, far.seen.wanted]).toEqual([0, 0, 1]);
});

it("does not start until it knows who leads", async () => {
  await machine("a");
  let away = true, up = false;
  const flaky: Db = { ...db, query: (t, p) => away ? Promise.reject(new Error("away")) : db.query(t, p) };
  const b = machine("b", { db: flaky }).then((m) => { up = true; return m; });
  await new Promise((r) => setTimeout(r, 150));
  expect(up).toBe(false);
  away = false;
  expect((await b).leader.elsewhere()).toBe("a");
});

it("does not send a request again that the leader may have run", async () => {
  await machine("a");
  const b = await machine("b");
  const broken = createServer((s) => s.once("data", () => s.destroy()));
  await new Promise<void>((r) => broken.listen(0, "127.0.0.1", r));
  stops.push(async () => broken.close());
  ports.set("a", (broken.address() as { port: number }).port);
  const r = await fetch(`${b.url}/echo`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
  expect([r.status, r.headers.get("fly-replay")]).toEqual([503, null]);
});

it("is only for Fly", () => {
  expect(leaderFromEnv({}, db, 1, { onLost: () => {} })).toBeUndefined();
  expect(leaderFromEnv({ FLY_MACHINE_ID: "m", FLY_APP_NAME: "api" }, db, 8080, { onLost: () => {} })!.address("n")).toEqual({ host: "n.vm.api.internal", port: 8080 });
});
