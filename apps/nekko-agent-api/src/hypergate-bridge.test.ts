import { PGlite } from "@electric-sql/pglite";
import { createHash, randomBytes } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { bridgeFromEnv } from "./hypergate-bridge.js";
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
  app = buildServer({ db, allowedOrigins: [], cloudSignupMode: "open", signIn: { supabaseUrl: URL_, supabaseAnonKey: "anon", verify: supabaseVerifier({ url: URL_, jwks, fetchUser }) } });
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

  it("sends a ping text frame every 25 s to an attached socket", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    try {
      await start();
      const id = await user("sam@nekkolabs.com");
      const { s } = await mac(id);
      const next = frame(s);
      vi.advanceTimersByTime(25_000);
      expect(await next).toEqual({ t: "ping" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a 9th socket that has not signed in with 1013", async () => {
    await start();
    for (let i = 0; i < 8; i++) await opened(connect());
    const ninth = connect();
    expect(await closeCode(ninth)).toBe(1013);
    // A slot frees once a socket has signed in (or gone).
    const id = await user("sam@nekkolabs.com");
    const signedIn = sockets[0];
    const hello = frame(signedIn);
    signedIn.send(JSON.stringify({ t: "auth", token: await issueToken(db, id, null, "hypergate-bridge"), machine: "m" }));
    await hello;
    await opened(connect());
  });

  it("rate-limits socket upgrades per IP", async () => {
    await start();
    for (let i = 0; i < 30; i++) {
      const s = connect();
      await opened(s);
      const closed = closeCode(s);
      s.close();
      await closed;
    }
    const refused = connect();
    refused.on("error", () => { /* refused upgrade: terminated in afterEach while still connecting */ });
    const status = await new Promise<number>((r) => refused.once("unexpected-response", (_req, res) => r(res.statusCode ?? 0)));
    expect(status).toBe(429);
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
  describe("POST /mcp", () => {
    const OFFLINE = "Your Mac's Hypergate is offline. Open Hypergate on your Mac and try again.";
    const rpc = (method: string, id?: number, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) });
    const post = (token: string | null, body: string, headers: Record<string, string> = {}) =>
      bridge.inject({ method: "POST", url: "/mcp", headers: { host: HOST, "content-type": "application/json", ...(token ? bearer(token) : {}), ...headers }, payload: body });
    const mcpToken = async (email = "sam@nekkolabs.com") => issueToken(db, await user(email), null, "hypergate-mcp");
    /** An OAuth grant for Claude with one live access token, inserted directly. */
    const grant = async (userId: string) => {
      await db.query("insert into hypergate_oauth_clients (client_id, client_name, redirect_uris, app_key) values ('c1', 'Claude', '{https://claude.ai/cb}', 'https://claude.ai')");
      const { rows } = await db.query<{ id: string }>("insert into hypergate_oauth_grants (user_id, app_key, app_name) values ($1, 'https://claude.ai', 'Claude') returning id", [userId]);
      const token = `hga_${randomBytes(32).toString("base64url")}`;
      await db.query("insert into hypergate_oauth_tokens (token_hash, kind, grant_id, client_id, expires_at) values ($1, 'access', $2, 'c1', now() + interval '1 hour')",
        [createHash("sha256").update(token).digest(), rows[0].id]);
      return { token, grantId: rows[0].id };
    };
    /** A Mac that answers every call with `reply` and records the call frames. */
    const answering = async (userId: string, reply = (_f: Record<string, any>) => ({ status: 200, body: `{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}` })) => {
      const { s } = await mac(userId);
      const calls: Record<string, any>[] = [];
      s.on("message", (d) => {
        const f = JSON.parse(String(d));
        if (f.t !== "call") return;
        calls.push(f);
        s.send(JSON.stringify({ t: "result", id: f.id, ...reply(f) }));
      });
      return calls;
    };

    it("no token is 401 with resource_metadata", async () => {
      await start();
      const res = await post(null, rpc("tools/list", 1));
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toBe(`Bearer resource_metadata="https://${HOST}/.well-known/oauth-protected-resource"`);
      expect(res.json()).toEqual({ error: "unauthorized" });
      expect((await post("hga_nope", rpc("tools/list", 1))).statusCode).toBe(401);
    });

    it("ordinary nk_ token is 401", async () => {
      await start();
      const res = await post(await issueToken(db, await user("sam@nekkolabs.com")), rpc("tools/list", 1));
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "unauthorized" });
    });

    it("non-staff is 403 coming-soon", async () => {
      await start();
      const res = await post(await mcpToken("a@unit.test"), rpc("tools/list", 1));
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "coming-soon" });
    });

    it("hypergate-mcp nk_ token is accepted as nekko-agent-ios", async () => {
      await start();
      const id = await user("sam@nekkolabs.com");
      const calls = await answering(id);
      const res = await post(await issueToken(db, id, null, "hypergate-mcp"), rpc("tools/list", 1));
      expect(res.statusCode).toBe(200);
      expect(calls[0].app).toEqual({ key: "nekko-agent-ios", name: "Nekko Agent (iPhone)" });
    });

    it("hga_ access token is accepted as its grant's app, until the grant is revoked", async () => {
      await start();
      const id = await user("sam@nekkolabs.com");
      const calls = await answering(id);
      const { token, grantId } = await grant(id);
      expect((await post(token, rpc("tools/list", 1))).statusCode).toBe(200);
      expect(calls[0].app).toEqual({ key: "https://claude.ai", name: "Claude" });
      const used = (await db.query<{ last_used_at: Date | null }>("select last_used_at from hypergate_oauth_grants where id = $1", [grantId])).rows[0].last_used_at;
      expect(used).not.toBeNull();
      await db.query("update hypergate_oauth_grants set revoked_at = now()");
      expect((await post(token, rpc("tools/list", 1))).statusCode).toBe(401);
    });

    it("initialize answered while offline with negotiated version", async () => {
      await start();
      const token = await mcpToken();
      const res = await post(token, rpc("initialize", 7, { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "1" } }));
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^application\/json/);
      expect(res.json()).toEqual({
        jsonrpc: "2.0", id: 7,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "hypergate-gateway", title: "Hypergate", version: "bridge", websiteUrl: "https://hypergate.app", icons: [{ src: `https://${HOST}/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] }] },
          instructions: "Tools from the Hypergate gateway on your Mac, reached through Nekko Cloud.",
        },
      });
      const other = await post(token, rpc("initialize", 8, { protocolVersion: "1999-01-01" }));
      expect(other.json().result.protocolVersion).toBe("2025-11-25");
      expect((await post(token, rpc("ping", 9))).json()).toEqual({ jsonrpc: "2.0", id: 9, result: {} });
    });

    it("tools/list while offline returns the offline JSON-RPC error", async () => {
      await start();
      const res = await post(await mcpToken(), rpc("tools/list", 3));
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ jsonrpc: "2.0", id: 3, error: { code: -32001, message: OFFLINE } });
    });

    it("tools/list forwards to the socket and returns its body", async () => {
      await start();
      const id = await user("sam@nekkolabs.com");
      const calls = await answering(id, () => ({ status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"x"}]}}' }));
      // Spacing kept: the body goes to the Mac byte for byte.
      const body = '{ "jsonrpc": "2.0",  "id": 1, "method": "tools/list" }';
      const res = await post(await issueToken(db, id, null, "hypergate-mcp"), body, { "mcp-protocol-version": "2025-06-18" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^application\/json/);
      expect(res.body).toBe('{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"x"}]}}');
      expect(calls).toHaveLength(1);
      expect(calls[0].protocol).toBe("2025-06-18");
      expect(calls[0].body).toBe(body);
      // No header: protocol null. A batch goes as is.
      const batch = `[${rpc("tools/list", 1)},${rpc("tools/list", 2)}]`;
      await post(await issueToken(db, id, null, "hypergate-mcp"), batch);
      expect(calls[1].protocol).toBeNull();
      expect(calls[1].body).toBe(batch);
    });

    it("a slow Mac answers the timeout JSON-RPC error", async () => {
      await start(50);
      const id = await user("sam@nekkolabs.com");
      await mac(id);
      const res = await post(await issueToken(db, id, null, "hypergate-mcp"), rpc("tools/call", 4));
      expect(res.json()).toEqual({ jsonrpc: "2.0", id: 4, error: { code: -32002, message: "Your Mac didn't answer in time." } });
    });

    it("notification is 202", async () => {
      await start();
      const id = await user("sam@nekkolabs.com");
      const calls = await answering(id);
      const res = await post(await issueToken(db, id, null, "hypergate-mcp"), rpc("notifications/initialized"));
      expect(res.statusCode).toBe(202);
      expect(res.body).toBe("");
      expect(calls).toHaveLength(0);
    });

    it("GET is 405", async () => {
      await start();
      expect((await bridge.inject({ method: "GET", url: "/mcp", headers: { host: HOST } })).statusCode).toBe(405);
      expect((await bridge.inject({ method: "DELETE", url: "/mcp", headers: { host: HOST } })).statusCode).toBe(405);
    });

    it("5 MB body is 413", async () => {
      await start();
      const res = await post(await mcpToken(), JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { x: "a".repeat(5 * 1024 * 1024) } }));
      expect(res.statusCode).toBe(413);
      // 3 MB fits.
      expect((await post(await mcpToken("b@nekkolabs.com"), JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { x: "a".repeat(3 * 1024 * 1024) } }))).statusCode).toBe(200);
    });

    it("random bearers share the per-IP ceiling", async () => {
      await start();
      for (let i = 0; i < 1200; i++) await post(`hga_${randomBytes(8).toString("hex")}`, rpc("ping", i));
      expect((await post(await mcpToken(), rpc("ping", 1))).statusCode).toBe(429);
    });

    it("rate limit is per bearer, not per IP", async () => {
      await start();
      const token = await mcpToken();
      for (let i = 0; i < 300; i++) await post(token, rpc("ping", i));
      expect((await post(token, rpc("ping", 1))).statusCode).toBe(429);
      expect((await post(await mcpToken("b@nekkolabs.com"), rpc("ping", 1))).statusCode).toBe(200);
    });
  });
});

describe("bridgeFromEnv", () => {
  const s = "s".repeat(32);
  it("is off without a secret and follows the base URL's host, port included", () => {
    expect(bridgeFromEnv({})).toBeUndefined();
    expect(bridgeFromEnv({ HYPERGATE_OAUTH_SECRET: s })?.host).toBe("mcp.hypergate.app");
    expect(bridgeFromEnv({ HYPERGATE_OAUTH_SECRET: s, HYPERGATE_MCP_BASE_URL: "http://127.0.0.1:4330" })?.host).toBe("127.0.0.1:4330");
    expect(bridgeFromEnv({ HYPERGATE_OAUTH_SECRET: s, HYPERGATE_MCP_HOST: "x.test" })?.host).toBe("x.test");
  });

  it("refuses a secret shorter than 32 bytes", () => {
    expect(() => bridgeFromEnv({ HYPERGATE_OAUTH_SECRET: "s".repeat(31) })).toThrow(/HYPERGATE_OAUTH_SECRET must be at least 32 bytes/);
  });
});
