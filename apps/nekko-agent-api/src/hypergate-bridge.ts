import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import rateLimit from "@fastify/rate-limit";
import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { SignInConfig } from "./account.js";
import { accountAllowed, authenticate, authenticateToken } from "./auth.js";
import { clientIp } from "./client-ip.js";
import type { Db } from "./db.js";
import type { Features } from "./features.js";
import { BridgeHub, CallTimeoutError, OfflineError } from "./hypergate-bridge-hub.js";
import { accessCaller, registerHypergateOAuth, revokeApp } from "./hypergate-oauth.js";
import { hypergateAllowed } from "./hypergate.js";

export interface HypergateBridgeOptions {
  /** The Host header this module answers on (mcp.hypergate.app); every other host gets 404. */
  host: string;
  /** This host's public origin, https://mcp.hypergate.app. */
  baseUrl: string;
  oauthSecret: string;
  /** Tests pass one with a short call timeout. */
  hub?: BridgeHub;
}

/** Bridge options from the environment, or undefined (bridge off) without an OAuth secret. Fastify matches the full Host header, port included, so the host follows the base URL. */
export function bridgeFromEnv(env: Record<string, string | undefined>): HypergateBridgeOptions | undefined {
  if (!env.HYPERGATE_OAUTH_SECRET) return undefined;
  if (Buffer.byteLength(env.HYPERGATE_OAUTH_SECRET) < 32) throw new Error("HYPERGATE_OAUTH_SECRET must be at least 32 bytes (openssl rand -base64 32).");
  const baseUrl = env.HYPERGATE_MCP_BASE_URL || "https://mcp.hypergate.app";
  return { host: env.HYPERGATE_MCP_HOST || new URL(baseUrl).host, baseUrl, oauthSecret: env.HYPERGATE_OAUTH_SECRET };
}

/** The Mac has this long to send its auth frame. */
const AUTH_MS = 5_000;
/** Liveness, as in the relay: a half-open socket (a sleeping Mac, a dropped network) never closes by itself. */
const PING_MS = 25_000;
const PING_FRAME = JSON.stringify({ t: "ping" });
const DEADLINE_MS = 55_000;
export const MAX_FRAME_BYTES = 5 * 1024 * 1024;
/** Each socket that has not signed in yet can buffer a whole frame, and the memory gate doesn't see sockets. */
const MAX_UNAUTHED = 8;
/** /mcp: per IP before auth (random bearers share it), then per token. */
const MCP_PER_IP = 1200;
const MCP_PER_TOKEN = 300;
const MINUTE = 60_000;
const MCP_BODY_BYTES = 4 * 1024 * 1024;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const OFFLINE = "Your Mac's Hypergate is offline. Open Hypergate on your Mac and try again.";
const IOS_APP = { key: "nekko-agent-ios", name: "Nekko Agent (iPhone)" };

const bearerOf = (req: FastifyRequest) => {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
};

// public/ sits beside src/ (tests) and dist/ (the image) alike.
const ICONS = new URL("../public/hypergate/", import.meta.url);
const ICON_TYPES = { "favicon.svg": "image/svg+xml", "favicon.ico": "image/x-icon", "icon-512.png": "image/png" } as const;

const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hypergate</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"></head>
<body><main><h1>Hypergate</h1><p>Your Mac's connectors, for Claude and ChatGPT. <a href="https://hypergate.app">hypergate.app</a></p></main></body></html>`;

/** The mcp.hypergate.app host: its page and icons, and the socket each Mac's Hypergate keeps open. */
export async function registerHypergateBridge(app: FastifyInstance, db: Db, features: Features, opts: HypergateBridgeOptions, signIn?: SignInConfig): Promise<BridgeHub> {
  const hub = opts.hub ?? new BridgeHub();
  // The Mac asked: no need to tell it back.
  hub.onRevoke = (userId, appKey) => revokeApp(db, userId, appKey);
  const constraints = { host: opts.host };
  await app.register(async (oauth) => registerHypergateOAuth(oauth, db, features, opts, hub, signIn));

  app.get("/", { constraints }, async (_req, reply) => reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(HOME));
  for (const [name, type] of Object.entries(ICON_TYPES)) {
    const bytes = readFileSync(new URL(name, ICONS));
    app.get(`/${name}`, { constraints }, async (_req, reply) => reply.type(type).header("cache-control", "public, max-age=604800").send(bytes));
  }

  /** Fixed one-minute windows per token hash; only tokens that authenticated get an entry, and the sweep drops old ones. */
  const tokenHits = new Map<string, { until: number; n: number }>();
  const overTokenLimit = (key: string) => {
    const now = Date.now();
    let w = tokenHits.get(key);
    if (!w || w.until <= now) tokenHits.set(key, (w = { until: now + MINUTE, n: 0 }));
    return ++w.n > MCP_PER_TOKEN;
  };

  // Its own scope: /mcp reads JSON as text, to forward it byte for byte.
  await app.register(async (mcp) => {
    mcp.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));
    await mcp.register(rateLimit, { global: false, keyGenerator: clientIp });
    mcp.route({ method: ["GET", "DELETE"], url: "/mcp", constraints, handler: async (_req, reply) => reply.code(405).header("allow", "POST").send({ error: "method-not-allowed" }) });
    // A high ceiling per IP: Claude's and OpenAI's egress IPs are shared by everyone, so the real limit is per token, after auth.
    mcp.post("/mcp", { constraints, bodyLimit: MCP_BODY_BYTES, config: { rateLimit: { max: MCP_PER_IP, timeWindow: MINUTE } } }, async (req, reply) => {
      const token = bearerOf(req);
      let caller = token.startsWith("hga_")
        ? await accessCaller(db, token)
        : await authenticate(db, req, "hypergate-mcp").then((c) => c && { userId: c.userId, grantId: null, app: IOS_APP });
      // The deployment's account gate: authenticate checks it for nk_ tokens, this for an OAuth grant's account.
      if (caller?.grantId && req.server.accountGate) {
        const { rows } = await db.query<{ email: string; email_verified: boolean }>("select email, email_verified from users where id = $1", [caller.userId]);
        if (!accountAllowed(req.server.accountGate, rows[0]?.email, rows[0]?.email_verified)) caller = null;
      }
      if (!caller) {
        return reply.code(401).header("www-authenticate", `Bearer resource_metadata="${opts.baseUrl}/.well-known/oauth-protected-resource"`).send({ error: "unauthorized" });
      }
      if (overTokenLimit(createHash("sha256").update(token).digest("hex"))) return reply.code(429).send({ error: "rate-limited" });
      if (!(await hypergateAllowed(db, features, caller.userId))) return reply.code(403).send({ error: "coming-soon" });
      if (caller.grantId) {
        await db.query("update hypergate_oauth_grants set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')", [caller.grantId]);
      }

      const raw = typeof req.body === "string" ? req.body : "";
      // Parsed only to see the method and id; anything else is forwarded as sent.
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(raw);
      } catch { /* the Mac answers the parse error */ }
      const msg = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as { id?: unknown; method?: unknown; params?: { protocolVersion?: unknown } } : null;
      const id = msg?.id ?? null;
      const answer = (status: number, body: string) => {
        req.log.info({ status, app: caller.app.key, bytesIn: Buffer.byteLength(raw), bytesOut: Buffer.byteLength(body) }, "mcp");
        return reply.code(status).type("application/json").send(body);
      };
      const result = (r: unknown) => answer(200, JSON.stringify({ jsonrpc: "2.0", id, result: r }));
      const error = (code: number, message: string) => answer(200, JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));

      if (msg && !("id" in msg)) return answer(202, "");
      if (msg?.method === "ping") return result({});
      if (msg?.method === "initialize") {
        const asked = msg.params?.protocolVersion;
        return result({
          protocolVersion: typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "hypergate-gateway", title: "Hypergate", version: "bridge", websiteUrl: "https://hypergate.app", icons: [{ src: `${opts.baseUrl}/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] }] },
          instructions: "Tools from the Hypergate gateway on your Mac, reached through Nekko Cloud.",
        });
      }
      const protocol = req.headers["mcp-protocol-version"];
      try {
        const r = await hub.call(caller.userId, caller.app, typeof protocol === "string" ? protocol : null, raw);
        return answer(r.status, r.body);
      } catch (e) {
        if (e instanceof OfflineError) return error(-32001, OFFLINE);
        if (e instanceof CallTimeoutError) return error(-32002, "Your Mac didn't answer in time.");
        throw e;
      }
    });
  });

  const beating = new Map<WebSocket, { seen: number; pinged: number }>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [socket, b] of beating) {
      if (now - b.seen > DEADLINE_MS) {
        beating.delete(socket);
        socket.terminate();
      } else if (now - b.pinged >= PING_MS) {
        b.pinged = now;
        try {
          socket.ping();
          // The Mac's browser-style WebSocket never sees protocol pings; this text frame lets it notice a dead socket.
          socket.send(PING_FRAME);
        } catch { /* closing */ }
      }
    }
    for (const [key, w] of tokenHits) if (w.until <= now) tokenHits.delete(key);
  }, PING_MS / 5);
  sweep.unref();
  app.addHook("onClose", async () => clearInterval(sweep));

  let unauthed = 0;
  // Its own scope for the per-IP upgrade limit.
  await app.register(async (bridge) => {
    await bridge.register(rateLimit, { global: false, keyGenerator: clientIp });
    bridge.get("/v1/hypergate/bridge", { websocket: true, constraints, config: { rateLimit: { max: 30, timeWindow: MINUTE } } }, (socket, req) => {
      if (unauthed >= MAX_UNAUTHED) return socket.close(1013, "busy");
      unauthed++;
      let counted = true;
      const settled = () => {
        if (counted) { counted = false; unauthed--; }
      };
      const timer = setTimeout(() => socket.close(4401, "auth required"), AUTH_MS);
      socket.once("close", () => { clearTimeout(timer); settled(); });
      socket.once("message", async (data: Buffer) => {
        clearTimeout(timer);
        try {
          let f: { t?: unknown; token?: unknown; machine?: unknown } | null = null;
          try {
            f = JSON.parse(data.toString());
          } catch { /* not JSON: refused below */ }
          if (f?.t !== "auth" || typeof f.token !== "string") return socket.close(4401, "auth required");
          const caller = await authenticateToken(db, f.token, "hypergate-bridge", req.server.accountGate);
          if (!caller) return socket.close(4401, "unauthorized");
          if (!(await hypergateAllowed(db, features, caller.userId))) return socket.close(4403, "coming-soon");
          // The Mac hung up while it was checked.
          if (socket.readyState !== socket.OPEN) return;
          const machine = typeof f.machine === "string" ? f.machine.slice(0, 100) : "";
          hub.attach(caller.userId, socket, machine);
          const b = { seen: Date.now(), pinged: Date.now() };
          beating.set(socket, b);
          const alive = () => { b.seen = Date.now(); };
          socket.on("pong", alive);
          socket.on("message", alive);
          socket.on("close", () => beating.delete(socket));
          socket.send(JSON.stringify({ t: "hello", email: caller.email }));
        } catch (e) {
          req.log.error({ err: e }, "bridge auth failed");
          socket.close(1011, "unavailable");
        } finally {
          settled();
        }
      });
    });
  });
  return hub;
}
