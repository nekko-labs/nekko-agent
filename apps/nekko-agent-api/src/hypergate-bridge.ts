import { readFileSync } from "node:fs";
import websocket, { type WebSocket } from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import { authenticateToken } from "./auth.js";
import type { Db } from "./db.js";
import type { Features } from "./features.js";
import { BridgeHub } from "./hypergate-bridge-hub.js";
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

/** The Mac has this long to send its auth frame. */
const AUTH_MS = 5_000;
/** Liveness, as in the relay: a half-open socket (a sleeping Mac, a dropped network) never closes by itself. */
const PING_MS = 25_000;
const DEADLINE_MS = 55_000;
const MAX_FRAME_BYTES = 5 * 1024 * 1024;

// public/ sits beside src/ (tests) and dist/ (the image) alike.
const ICONS = new URL("../public/hypergate/", import.meta.url);
const ICON_TYPES = { "favicon.svg": "image/svg+xml", "favicon.ico": "image/x-icon", "icon-512.png": "image/png" } as const;

const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hypergate</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"></head>
<body><main><h1>Hypergate</h1><p>Your Mac's connectors, for Claude and ChatGPT. <a href="https://hypergate.app">hypergate.app</a></p></main></body></html>`;

/** The mcp.hypergate.app host: its page and icons, and the socket each Mac's Hypergate keeps open. */
export async function registerHypergateBridge(app: FastifyInstance, db: Db, features: Features, opts: HypergateBridgeOptions): Promise<BridgeHub> {
  const hub = opts.hub ?? new BridgeHub();
  const constraints = { host: opts.host };
  await app.register(websocket, { options: { maxPayload: MAX_FRAME_BYTES } });

  app.get("/", { constraints }, async (_req, reply) => reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(HOME));
  for (const [name, type] of Object.entries(ICON_TYPES)) {
    const bytes = readFileSync(new URL(name, ICONS));
    app.get(`/${name}`, { constraints }, async (_req, reply) => reply.type(type).header("cache-control", "public, max-age=604800").send(bytes));
  }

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
        } catch { /* closing */ }
      }
    }
  }, PING_MS / 5);
  sweep.unref();
  app.addHook("onClose", async () => clearInterval(sweep));

  app.get("/v1/hypergate/bridge", { websocket: true, constraints }, (socket, req) => {
    const timer = setTimeout(() => socket.close(4401, "auth required"), AUTH_MS);
    socket.once("close", () => clearTimeout(timer));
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
      }
    });
  });
  return hub;
}
