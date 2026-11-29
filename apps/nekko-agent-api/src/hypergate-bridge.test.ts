import { PGlite } from "@electric-sql/pglite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { BridgeHub, CallTimeoutError, OfflineError } from "./hypergate-bridge-hub.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { supabaseVerifier } from "./supabase.js";
import { pgliteDb } from "./test-db.js";

const URL_ = "https://proj.supabase.co";
let db: Db;
let app: ReturnType<typeof buildServer>;
let jwt: string;

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  const pair = await generateKeyPair("ES256");
  const jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }] };
  const fetchUser = async () => ({ id: "auth-user-1", email: "ada@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
  app = buildServer({ db, allowedOrigins: [], signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) } });
  jwt = await new SignJWT({ sub: "auth-user-1", email: "ada@example.com", role: "authenticated", is_anonymous: false, amr: [{ method: "otp" }] })
    .setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(`${URL_}/auth/v1`).setAudience("authenticated").setIssuedAt().setExpirationTime("1h").sign(pair.privateKey);
});
afterEach(async () => { await app.close(); await db.close(); });

const session = (purpose?: unknown) => app.inject({ method: "POST", url: "/v1/auth/session", payload: { accessToken: jwt, purpose } });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

it("a purposed token is refused by ordinary routes", async () => {
  const { rows } = await db.query<{ id: string }>("insert into users (email, email_verified) values ('a@unit.test', true) returning id");
  const token = await issueToken(db, rows[0].id, null, "hypergate-bridge");
  expect((await app.inject({ method: "GET", url: "/v1/hypergate/setup", headers: bearer(token) })).statusCode).toBe(401);
  expect((await app.inject({ method: "GET", url: "/v1/auth/me", headers: bearer(await issueToken(db, rows[0].id)) })).statusCode).toBe(200);
});

it("session accepts purpose", async () => {
  const res = await session("hypergate-mcp");
  expect(res.statusCode).toBe(201);
  const { rows } = await db.query<{ purpose: string | null }>("select purpose from api_tokens");
  expect(rows).toEqual([{ purpose: "hypergate-mcp" }]);
});

it("bad purpose is 400", async () => {
  const res = await session("admin");
  expect(res.statusCode).toBe(400);
  expect(res.json()).toEqual({ error: "bad purpose" });
});

it("DELETE /v1/auth/session revokes a purposed token", async () => {
  const token = (await session("hypergate-bridge")).json().token as string;
  expect((await app.inject({ method: "DELETE", url: "/v1/auth/session", headers: bearer(token) })).statusCode).toBe(204);
  const { rows } = await db.query<{ revoked_at: Date | null }>("select revoked_at from api_tokens");
  expect(rows[0].revoked_at).not.toBeNull();
});

describe("bridge on the mcp host", () => {
  const HOST = "mcp.test";
  let bridge: ReturnType<typeof buildServer>;
  let hub: BridgeHub;
  let port: number;
  const sockets: WebSocket[] = [];

  const start = async (timeoutMs?: number) => {
    hub = new BridgeHub({ timeoutMs });
    bridge = buildServer({ db, allowedOrigins: [], hypergateBridge: { host: HOST, baseUrl: `https://${HOST}`, oauthSecret: "test-secret", hub } });
    await bridge.listen({ host: "127.0.0.1", port: 0 });
    port = (bridge.server.address() as AddressInfo).port;
  };
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.terminate();
    await bridge?.close();
  });

  const user = async (email: string) => (await db.query<{ id: string }>("insert into users (email, email_verified) values ($1, true) returning id", [email])).rows[0].id;
  const connect = () => {
    const s = new WebSocket(`ws://127.0.0.1:${port}/v1/hypergate/bridge`, { headers: { host: HOST } });
    sockets.push(s);
    return s;
  };
  const closeCode = (s: WebSocket) => new Promise<number>((r) => s.once("close", (code) => r(code)));
  const frame = (s: WebSocket) => new Promise<Record<string, any>>((r) => s.once("message", (d) => r(JSON.parse(String(d)))));
  const opened = (s: WebSocket) => new Promise((r) => s.once("open", r));
  /** A signed-in Mac: socket open, hello received. */
  const mac = async (userId: string, machine = "Ada's Mac") => {
    const s = connect();
    await opened(s);
    const hello = frame(s);
    s.send(JSON.stringify({ t: "auth", token: await issueToken(db, userId, null, "hypergate-bridge"), machine }));
    return { s, hello: await hello };
  };

  it("serves the icon only on the mcp host", async () => {
    await start();
    const icon = await bridge.inject({ method: "GET", url: "/favicon.svg", headers: { host: HOST } });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers["content-type"]).toBe("image/svg+xml");
    expect(icon.headers["cache-control"]).toMatch(/max-age=\d{6,}/);
    expect((await bridge.inject({ method: "GET", url: "/icon-512.png", headers: { host: HOST } })).headers["content-type"]).toBe("image/png");
    expect((await bridge.inject({ method: "GET", url: "/favicon.ico", headers: { host: HOST } })).statusCode).toBe(200);
    const home = await bridge.inject({ method: "GET", url: "/", headers: { host: HOST } });
    expect(home.body).toContain("<title>Hypergate</title>");
    expect(home.body).toContain('href="/favicon.svg"');
    expect(home.body).toContain("https://hypergate.app");
    expect((await bridge.inject({ method: "GET", url: "/favicon.svg" })).statusCode).toBe(404);
    expect((await bridge.inject({ method: "GET", url: "/" })).statusCode).toBe(404);
    // Without hypergateBridge nothing is there at all.
    expect((await app.inject({ method: "GET", url: "/favicon.svg", headers: { host: HOST } })).statusCode).toBe(404);
  });

  it("socket without auth closes 4401", async () => {
    await start();
    const wrong = connect();
    await opened(wrong);
    const code = closeCode(wrong);
    wrong.send(JSON.stringify({ t: "result", id: "x", status: 200, body: "" }));
    expect(await code).toBe(4401);
    // Silent: closed once the 5 s for the auth frame are up.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const silent = connect();
      await opened(silent);
      const silentCode = closeCode(silent);
      vi.advanceTimersByTime(5000);
      expect(await silentCode).toBe(4401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ordinary nk_ token closes 4401", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    const s = connect();
    await opened(s);
    const code = closeCode(s);
    s.send(JSON.stringify({ t: "auth", token: await issueToken(db, id), machine: "m" }));
    expect(await code).toBe(4401);
  });

  it("non-staff closes 4403", async () => {
    await start();
    const id = await user("a@unit.test");
    const s = connect();
    await opened(s);
    const code = closeCode(s);
    s.send(JSON.stringify({ t: "auth", token: await issueToken(db, id, null, "hypergate-bridge"), machine: "m" }));
    expect(await code).toBe(4403);
  });

  it("staff gets hello with email", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    const { hello } = await mac(id);
    expect(hello).toEqual({ t: "hello", email: "sam@nekkolabs.com" });
    expect(hub.online(id)).toEqual({ machine: "Ada's Mac" });
  });

  it("replaces the older socket", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    const first = await mac(id, "old");
    const code = closeCode(first.s);
    await mac(id, "new");
    expect(await code).toBe(4409);
    expect(hub.online(id)).toEqual({ machine: "new" });
  });

  it("call round-trips a result", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    const { s } = await mac(id);
    s.on("message", (d) => {
      const f = JSON.parse(String(d));
      if (f.t === "call") s.send(JSON.stringify({ t: "result", id: f.id, status: 200, body: `echo:${f.app.key}:${f.protocol}:${f.body}` }));
    });
    expect(await hub.call(id, { key: "https://claude.ai", name: "Claude" }, "2025-06-18", '{"jsonrpc":"2.0"}'))
      .toEqual({ status: 200, body: 'echo:https://claude.ai:2025-06-18:{"jsonrpc":"2.0"}' });
  });

  it("call to an offline account throws OfflineError", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    await expect(hub.call(id, { key: "k", name: "n" }, null, "{}")).rejects.toBeInstanceOf(OfflineError);
    // A socket that drops mid-call fails the call the same way.
    const { s } = await mac(id);
    const call = hub.call(id, { key: "k", name: "n" }, null, "{}");
    s.terminate();
    await expect(call).rejects.toBeInstanceOf(OfflineError);
  });

  it("call times out", async () => {
    await start(50);
    const id = await user("sam@nekkolabs.com");
    await mac(id);
    await expect(hub.call(id, { key: "k", name: "n" }, null, "{}")).rejects.toBeInstanceOf(CallTimeoutError);
  });

  it("revoke frame calls onRevoke and revoked tells the Mac", async () => {
    await start();
    const id = await user("sam@nekkolabs.com");
    const { s } = await mac(id);
    const revoked = new Promise<[string, string]>((r) => { hub.onRevoke = async (u, k) => r([u, k]); });
    s.send(JSON.stringify({ t: "revoke", app: { key: "https://claude.ai" } }));
    expect(await revoked).toEqual([id, "https://claude.ai"]);
    const next = frame(s);
    hub.revoked(id, "https://chatgpt.com");
    expect(await next).toEqual({ t: "revoked", app: { key: "https://chatgpt.com" } });
  });
});
