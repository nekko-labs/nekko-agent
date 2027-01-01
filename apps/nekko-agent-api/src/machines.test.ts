import { createECDH, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { FlyDriver, MemoryDriver } from "./fly.js";
import { DEFAULT_SCOPE, MACHINE_LIMIT, UNUSED_DAYS, deleteUnusedMachines, egressHosts, parseScope, sweepMachineHours } from "./machines.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

let db: Db;
let driver: MemoryDriver;
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  await db.query("insert into feature_flags (key, state) values ('cloud-machines', 'on')");
  driver = new MemoryDriver();
});
afterEach(() => db.close());

const RELAY = "wss://relay.test";
const app = () => buildServer({ db, allowedOrigins: [], machines: { driver, relayUrl: RELAY, image: "ghcr.io/nekko-labs/nekko-agent@sha256:abc" } });
type App = ReturnType<typeof app>;

async function user(plan: "free" | "pro" | "team" = "pro") {
  const { rows } = await db.query<{ id: string }>("insert into users (email, plan) values ($1, $2) returning id", [`${randomBytes(4).toString("hex")}@example.com`, plan]);
  return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
}
const call = (a: App, token: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  a.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

describe("the scope: what the phone lets the cloud see", () => {
  it("is minimal by default and checked field by field", () => {
    expect(parseScope(undefined)).toEqual(DEFAULT_SCOPE);
    expect(parseScope({ repos: ["nekko-labs/nekko-agent", "nekko-labs/nekko-agent"], privacyShield: false })).toEqual({ repos: ["nekko-labs/nekko-agent"], privacyShield: false, memory: false, syncBack: true });
    expect(() => parseScope({ repos: ["../etc"] })).toThrow("owner/repo");
    expect(() => parseScope({ repos: "x" })).toThrow();
    expect(() => parseScope({ memory: "yes" })).toThrow("memory");
    expect(() => parseScope({ shell: true })).toThrow("unknown scope field shell");
    expect(() => parseScope({ repos: Array.from({ length: 21 }, (_, i) => `o/r${i}`) })).toThrow("at most 20");
    expect(egressHosts(DEFAULT_SCOPE, ["api.anthropic.com"])).toEqual(["api.anthropic.com"]);
    expect(egressHosts({ ...DEFAULT_SCOPE, repos: ["o/r"] })).toEqual(["api.github.com", "codeload.github.com", "github.com"]);
  });
});

describe("machines", () => {
  it("needs Pro or Enterprise to make one, and hands the phone the pairing link once", async () => {
    const a = app();
    const free = await user("free");
    expect((await call(a, free.token, "POST", "/v1/machines", {})).statusCode).toBe(402);
    expect((await call(a, free.token, "GET", "/v1/machines")).statusCode).toBe(200);
    expect((await a.inject({ method: "GET", url: "/v1/machines" })).statusCode).toBe(401);

    const pro = await user("pro");
    const made = await call(a, pro.token, "POST", "/v1/machines", { name: "Tokyo box", region: "nrt", scope: { repos: ["nekko-labs/nekko-agent"] } });
    expect(made.statusCode).toBe(201);
    const body = made.json();
    expect(body.machine.state).toBe("running");
    expect(body.machine.scope).toEqual({ ...DEFAULT_SCOPE, repos: ["nekko-labs/nekko-agent"] });
    expect(body.machine.egress).toContain("github.com");
    expect(body.pairingLink).toMatch(/^nekko-agent-pair:\?relay=wss%3A%2F%2Frelay\.test&room=[a-z0-9]{20}&key=[0-9a-f]{32}&host=[A-Za-z0-9%]+&pair=[A-Z2-9]{8}$/);
    // The machine got the same room, key and code in its environment, and the scope.
    const [, spec] = [...driver.machines.values()].map((m) => [m.state, m.spec] as const)[0];
    expect(spec.env.NEKKO_ROOM).toBe(body.machine.room);
    expect(body.pairingLink).toContain(`key=${spec.env.NEKKO_PAIR_KEY}`);
    // The link pins the key the machine holds, and the two are one key pair.
    const pinned = Buffer.from(decodeURIComponent(/host=([^&]+)/.exec(body.pairingLink)![1]), "base64");
    const secret = Buffer.from(spec.env.NEKKO_HOST_KEY, "base64");
    expect(secret).toHaveLength(32);
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(secret);
    expect(ecdh.getPublicKey().equals(pinned)).toBe(true);
    expect(spec.env.NEKKO_PAIR_CODE).toBe(body.pairingCode);
    expect(JSON.parse(spec.env.NEKKO_CLOUD_SCOPE)).toEqual(body.machine.scope);
    expect(spec.env.NEKKO_SANDBOX).toBe("workspace-jail");
    expect(spec.image).toContain("@sha256:");
    // Only the key's hash is stored: the list never shows it, and the row holds no key.
    const list = (await call(a, pro.token, "GET", "/v1/machines")).json();
    expect(list.machines).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(spec.env.NEKKO_PAIR_KEY);
    const { rows } = await db.query<{ key_hash: Uint8Array }>("select key_hash from cloud_machines");
    expect(Buffer.from(rows[0].key_hash).toString("base64url")).not.toBe(spec.env.NEKKO_PAIR_KEY);
  });

  it("refuses a bad region or scope, and caps machines per account", async () => {
    const a = app();
    const pro = await user("pro");
    expect((await call(a, pro.token, "POST", "/v1/machines", { region: "mars" })).statusCode).toBe(400);
    expect((await call(a, pro.token, "POST", "/v1/machines", { scope: { repos: ["bad repo"] } })).statusCode).toBe(400);
    for (let i = 0; i < MACHINE_LIMIT; i++) expect((await call(a, pro.token, "POST", "/v1/machines", {})).statusCode).toBe(201);
    expect((await call(a, pro.token, "POST", "/v1/machines", {})).statusCode).toBe(409);
  });

  it("keeps the cap when many creates arrive at once", async () => {
    // Queries that take a moment, as over a network, so the requests interleave.
    const pause = () => new Promise((r) => setTimeout(r, 5));
    const slow: Db = { ...db, query: async (text, params) => { await pause(); const r = await db.query(text, params); await pause(); return r as never; } };
    const a = buildServer({ db: slow, allowedOrigins: [], machines: { driver, relayUrl: RELAY, image: "img" } });
    const pro = await user("pro");
    const codes = (await Promise.all(Array.from({ length: 10 }, () => call(a, pro.token, "POST", "/v1/machines", {})))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(MACHINE_LIMIT);
    expect(codes.filter((c) => c === 409)).toHaveLength(10 - MACHINE_LIMIT);
    expect(driver.machines.size).toBe(MACHINE_LIMIT);
  });

  it("limits how often one device may create or start, and nothing else", async () => {
    const a = app();
    const pro = await user("pro");
    for (let i = 0; i < 20; i++) expect((await call(a, pro.token, "POST", "/v1/machines", { region: "mars" })).statusCode).toBe(400);
    expect((await call(a, pro.token, "POST", "/v1/machines", {})).statusCode).toBe(429);
    expect((await call(a, pro.token, "GET", "/v1/machines")).statusCode).toBe(200);
    expect((await call(a, (await user("pro")).token, "POST", "/v1/machines", {})).statusCode).toBe(201);
  });

  it("answers 404 to create, start and scope while the switch is off, and still lets a machine be wound down", async () => {
    const pro = await user("pro");
    const id = (await call(app(), pro.token, "POST", "/v1/machines", {})).json().machine.id;
    await db.query("update feature_flags set state = 'off' where key = 'cloud-machines'");
    const a = app(); // a fresh one: switches are remembered for a few seconds
    expect((await call(a, pro.token, "POST", "/v1/machines", {})).statusCode).toBe(404);
    expect((await call(a, pro.token, "POST", `/v1/machines/${id}/start`)).statusCode).toBe(404);
    expect((await call(a, pro.token, "PUT", `/v1/machines/${id}/scope`, { memory: true })).statusCode).toBe(404);
    expect((await call(a, pro.token, "GET", "/v1/machines")).json().machines).toHaveLength(1);
    expect((await call(a, pro.token, "POST", `/v1/machines/${id}/stop`)).statusCode).toBe(200);
    expect((await call(a, pro.token, "DELETE", `/v1/machines/${id}`)).statusCode).toBe(204);
  });

  it("stops, starts, rescopes and deletes a machine, metering its hours", async () => {
    const a = app();
    const pro = await user("pro");
    const other = await user("pro");
    const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
    expect((await call(a, other.token, "GET", `/v1/machines/${id}`)).statusCode).toBe(404);
    const stopped = (await call(a, pro.token, "POST", `/v1/machines/${id}/stop`)).json().machine;
    expect(stopped.state).toBe("stopped");
    expect([...driver.machines.values()][0].state).toBe("stopped");
    const rescoped = (await call(a, pro.token, "PUT", `/v1/machines/${id}/scope`, { privacyShield: false, repos: ["o/r"] })).json();
    expect(rescoped.machine.scope).toEqual({ repos: ["o/r"], privacyShield: false, memory: false, syncBack: true });
    expect(rescoped.appliesOn).toBe("next start");
    expect((await call(a, pro.token, "PUT", `/v1/machines/${id}/scope`, { repos: "x" })).statusCode).toBe(400);
    const started = (await call(a, pro.token, "POST", `/v1/machines/${id}/start`)).json().machine;
    expect(started.state).toBe("running");
    // A machine that stopped itself when idle reads as stopped on the next look.
    await driver.stop([...driver.machines.keys()][0]);
    expect((await call(a, pro.token, "GET", `/v1/machines/${id}`)).json().machine.state).toBe("stopped");
    expect((await call(a, pro.token, "DELETE", `/v1/machines/${id}`)).statusCode).toBe(204);
    expect((await call(a, pro.token, "GET", `/v1/machines/${id}`)).statusCode).toBe(404);
    expect((await call(a, pro.token, "GET", "/v1/machines")).json().machines).toHaveLength(0);
    expect([...driver.machines.values()][0].state).toBe("gone");
  });

  describe("plan hours per account per month", () => {
    /** Pretend the machine has been running for `hours`. */
    const ranFor = (id: string, hours: number) =>
      db.query(`update cloud_machines set started_at = now() - make_interval(secs => $2::double precision) where id = $1`, [id, hours * 3600]);
    const month = async (userId: string) =>
      Number((await db.query<{ s: string }>("select coalesce(sum(seconds), 0)::text as s from machine_usage where user_id = $1", [userId])).rows[0].s) / 3600;

    it("counts a machine that stopped itself, seen on refresh", async () => {
      const a = app();
      const pro = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(id, 10);
      await driver.stop([...driver.machines.keys()][0]);
      expect((await call(a, pro.token, "GET", `/v1/machines/${id}`)).json().machine.state).toBe("stopped");
      expect(await month(pro.id)).toBeCloseTo(10, 1);
    });

    it("counts the time before a restart, and refuses a start past the plan's hours", async () => {
      const a = app();
      const pro = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(id, 30);
      expect((await call(a, pro.token, "POST", `/v1/machines/${id}/start`)).statusCode).toBe(200);
      expect(await month(pro.id)).toBeCloseTo(30, 1);
      await ranFor(id, 15);
      expect((await call(a, pro.token, "POST", `/v1/machines/${id}/start`)).statusCode).toBe(402);
      expect(await month(pro.id)).toBeCloseTo(45, 1);
    });

    it("keeps a deleted machine's hours, so delete and create does not reset them", async () => {
      const a = app();
      const pro = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(id, 41);
      expect((await call(a, pro.token, "DELETE", `/v1/machines/${id}`)).statusCode).toBe(204);
      expect(await month(pro.id)).toBeCloseTo(41, 1);
      const again = await call(a, pro.token, "POST", "/v1/machines", {});
      expect(again.statusCode).toBe(402);
      expect(again.json().error).toBe("hours-used");
      expect((await call(a, pro.token, "GET", "/v1/machines")).json().hoursUsed).toBeCloseTo(41, 0);
    });

    it("counts every machine of the account together", async () => {
      const a = app();
      const pro = await user("pro");
      const one = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      const two = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(one, 25);
      await ranFor(two, 25);
      expect((await call(a, pro.token, "POST", "/v1/machines", {})).statusCode).toBe(402);
      await call(a, pro.token, "POST", `/v1/machines/${one}/stop`);
      expect((await call(a, pro.token, "POST", `/v1/machines/${one}/start`)).statusCode).toBe(402);
    });

    it("the sweep counts running machines and stops an account's machines past its hours", async () => {
      const a = app();
      const pro = await user("pro");
      const light = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      const ok = (await call(a, light.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(id, 50);
      await ranFor(ok, 2);
      expect(await sweepMachineHours(db, driver)).toBe(1);
      expect([...driver.machines.values()].map((m) => m.state)).toEqual(["stopped", "running"]);
      expect((await call(a, pro.token, "GET", `/v1/machines/${id}`)).json().machine.state).toBe("stopped");
      expect((await call(a, light.token, "GET", `/v1/machines/${ok}`)).json().machine.state).toBe("running");
      expect(await month(pro.id)).toBeCloseTo(50, 1);
      expect(await month(light.id)).toBeCloseTo(2, 1);
      // A second sweep adds only the seconds since the first.
      await sweepMachineHours(db, driver);
      expect(await month(light.id)).toBeCloseTo(2, 1);
    });

    it("the sweep catches a machine that stopped itself and counts its time only up to the stop", async () => {
      const a = app();
      const pro = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await ranFor(id, 3);
      // It went idle and stopped itself an hour ago; nobody has looked since.
      Object.assign([...driver.machines.values()][0], { state: "stopped", stoppedAt: new Date(Date.now() - 3600_000) });
      expect(await sweepMachineHours(db, driver)).toBe(0);
      expect(await month(pro.id)).toBeCloseTo(2, 1);
      const machine = (await call(a, pro.token, "GET", `/v1/machines/${id}`)).json().machine;
      expect(machine.state).toBe("stopped");
      expect(Date.now() - new Date(machine.lastUsedAt).getTime()).toBeGreaterThan(3500_000);
      // Stopped machines are not counted again.
      await sweepMachineHours(db, driver);
      expect(await month(pro.id)).toBeCloseTo(2, 1);
    });
  });

  describe("deleting machines nobody uses", () => {
    const idleFor = (id: string, days: number) =>
      db.query("update cloud_machines set last_used_at = now() - make_interval(days => $2) where id = $1", [id, days]);

    it(`deletes a stopped machine unused for ${UNUSED_DAYS} days, and keeps the rest`, async () => {
      const a = app();
      const pro = await user("pro");
      const old = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      const recent = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      const busy = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await call(a, pro.token, "POST", `/v1/machines/${old}/stop`);
      await call(a, pro.token, "POST", `/v1/machines/${recent}/stop`);
      await idleFor(old, UNUSED_DAYS + 1);
      await idleFor(recent, UNUSED_DAYS - 1);
      // Running counts as in use, however long ago it last enrolled.
      await idleFor(busy, UNUSED_DAYS + 1);
      expect(await deleteUnusedMachines(db, driver)).toBe(1);
      expect((await call(a, pro.token, "GET", "/v1/machines")).json().machines.map((m: { id: string }) => m.id)).toEqual([recent, busy]);
      expect([...driver.machines.values()].map((m) => m.state)).toEqual(["gone", "stopped", "running"]);
    });

    it("keeps a machine the host would not destroy, to try again", async () => {
      const a = app();
      const pro = await user("pro");
      const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
      await call(a, pro.token, "POST", `/v1/machines/${id}/stop`);
      await idleFor(id, UNUSED_DAYS + 1);
      driver.destroy = async () => { throw new Error("Fly DELETE: 500"); };
      expect(await deleteUnusedMachines(db, driver)).toBe(0);
      expect((await call(a, pro.token, "GET", "/v1/machines")).json().machines).toHaveLength(1);
    });
  });

  it("lets the relay admit only a live machine's access token", async () => {
    const a = app();
    const pro = await user("pro");
    const id = (await call(a, pro.token, "POST", "/v1/machines", {})).json().machine.id;
    const access = [...driver.machines.values()][0].spec.env.NEKKO_RELAY_ACCESS;
    const authorize = (token: string) => a.inject({ method: "POST", url: "/v1/relay/authorize", headers: { authorization: `Bearer ${token}` } });
    expect((await authorize(access)).json()).toEqual({ ok: true });
    expect((await authorize("nkm_" + "x".repeat(43))).statusCode).toBe(403);
    expect((await authorize("nk_notamachine")).statusCode).toBe(401);
    await call(a, pro.token, "DELETE", `/v1/machines/${id}`);
    expect((await authorize(access)).statusCode).toBe(403);
  });
});

describe("the Fly driver", () => {
  it("speaks the Machines API with the token, never in a URL", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === "POST" && url.endsWith("/volumes")) return new Response(JSON.stringify({ id: "vol_1" }), { status: 200 });
      if (init.method === "POST" && url.endsWith("/machines")) return new Response(JSON.stringify({ id: "m-1" }), { status: 200 });
      if (init.method === "GET" && url.endsWith("/m-idle"))
        return new Response(JSON.stringify({ state: "stopped", events: [{ type: "start", timestamp: 3000 }, { type: "exit", timestamp: 2000 }, { type: "stop", timestamp: 1000 }] }), { status: 200 });
      if (init.method === "GET") return new Response(JSON.stringify({ state: "started" }), { status: 200 });
      if (init.method === "DELETE") return new Response(null, { status: url.includes("/m-gone") || url.includes("/vol_gone") ? 404 : url.includes("/m-ok") || url.includes("/vol_1") ? 200 : 500 });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const fly = new FlyDriver({ token: "fo1_secret", app: "nekko-cloud-machines", api: "https://fly.test", fetch: fetchImpl });
    const { ref } = await fly.create({ name: "n", region: "nrt", image: "img", size: "small", env: { NEKKO_ROOM: "r" } });
    expect(ref).toBe("m-1~vol_1");
    // Its own encrypted volume first, mounted at /data: Fly rebuilds the root filesystem on every start.
    expect(calls[0].url).toBe("https://fly.test/v1/apps/nekko-cloud-machines/volumes");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ name: "n", region: "nrt", size_gb: 20, encrypted: true });
    expect(calls[1].url).toBe("https://fly.test/v1/apps/nekko-cloud-machines/machines");
    const sent = JSON.parse(String(calls[1].init.body));
    expect(sent.config.mounts).toEqual([{ volume: "vol_1", path: "/data" }]);
    expect(sent.config.guest).toEqual({ cpu_kind: "shared", cpus: 2, memory_mb: 4096 });
    expect(sent.config.services).toEqual([]);
    expect(sent.config.auto_destroy).toBe(false);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer fo1_secret");
    expect(calls.every((c) => !c.url.includes("fo1_secret"))).toBe(true);
    expect(await fly.state(ref)).toEqual({ state: "running" });
    // A stopped machine says when: its newest exit or stop event.
    expect(await fly.state("m-idle")).toEqual({ state: "stopped", stoppedAt: new Date(2000) });
    // Already gone counts as destroyed (account deletion relies on it); any other failure surfaces.
    await expect(fly.destroy("m-gone")).resolves.toBeUndefined();
    await expect(fly.destroy("m-1")).rejects.toThrow("500");
    // Destroy takes the machine, then its volume; either already gone counts as done.
    calls.length = 0;
    await fly.destroy("m-ok~vol_1");
    expect(calls.map((c) => `${c.init.method} ${c.url.replace("https://fly.test/v1/apps/nekko-cloud-machines", "")}`)).toEqual([
      "DELETE /machines/m-ok?force=true",
      "GET /machines/m-ok/wait?state=destroyed&timeout=25",
      "DELETE /volumes/vol_1",
    ]);
    await expect(fly.destroy("m-gone~vol_gone")).resolves.toBeUndefined();
  });

  it("removes the volume when the machine can't be made", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url.replace("https://fly.test/v1/apps/a", "")}`);
      if (url.endsWith("/volumes")) return new Response(JSON.stringify({ id: "vol_2" }), { status: 200 });
      if (url.endsWith("/machines")) return new Response("no capacity", { status: 412 });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const fly = new FlyDriver({ token: "t", app: "a", api: "https://fly.test", fetch: fetchImpl });
    await expect(fly.create({ name: "n", region: "nrt", image: "img", size: "small", env: {} })).rejects.toThrow("412");
    expect(calls).toEqual(["POST /volumes", "POST /machines", "DELETE /volumes/vol_2"]);
  });
});
