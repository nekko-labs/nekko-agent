import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { clientIp } from "./client-ip.js";

/**
 * The token exchange for connectors whose OAuth app needs a client secret (Atlassian). The desktop calls
 * it before any Nekko Cloud sign-in, so it takes no account; it is limited per IP instead. The secret
 * lives only here, and nothing is stored or logged: not the body, the code, the tokens or the secret.
 */

const ATLASSIAN_TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const REDIRECT_URI = "https://nekkoagent.com/auth/connect";
/** Codes and refresh tokens are opaque; these are generous ceilings, not formats. */
const MAX_CODE = 2048;
const MAX_REFRESH = 4096;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export interface ConnectorOAuthOptions {
  /** NEKKO_ATLASSIAN_CLIENT_ID */
  atlassianClientId?: string;
  /** NEKKO_ATLASSIAN_CLIENT_SECRET */
  atlassianClientSecret?: string;
  rateLimit?: { max: number; windowMs: number };
  fetch?: typeof fetch;
}

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

export async function registerConnectorOAuth(app: FastifyInstance, opts: ConnectorOAuthOptions = {}): Promise<void> {
  const limit = opts.rateLimit ?? { max: 30, windowMs: 60_000 };
  const doFetch = opts.fetch ?? fetch;
  await app.register(rateLimit, { global: false, keyGenerator: clientIp });

  // logLevel silent: the request log would record the IP, and nothing here is worth a line.
  app.post("/v1/connector-oauth/atlassian/token", { logLevel: "silent", config: { rateLimit: { max: limit.max, timeWindow: limit.windowMs } } }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const id = opts.atlassianClientId?.trim();
    const secret = opts.atlassianClientSecret?.trim();
    if (!id || !secret) return reply.code(503).send({ error: "Atlassian sign-in is not set up on this server." });

    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    let fields: Record<string, string>;
    if (b.grant_type === "authorization_code" && text(b.code, MAX_CODE) && b.redirect_uri === REDIRECT_URI) {
      fields = { grant_type: "authorization_code", code: b.code, redirect_uri: REDIRECT_URI };
      if (b.code_verifier !== undefined) {
        if (typeof b.code_verifier !== "string" || !VERIFIER.test(b.code_verifier)) return reply.code(400).send({ error: "Bad request." });
        fields.code_verifier = b.code_verifier;
      }
    } else if (b.grant_type === "refresh_token" && text(b.refresh_token, MAX_REFRESH)) {
      fields = { grant_type: "refresh_token", refresh_token: b.refresh_token };
    } else {
      return reply.code(400).send({ error: "Bad request." });
    }

    let upstream: Response;
    let body: string;
    try {
      upstream = await doFetch(ATLASSIAN_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ...fields, client_id: id, client_secret: secret }),
        signal: AbortSignal.timeout(10_000),
      });
      body = await upstream.text();
    } catch {
      return reply.code(502).send({ error: "Atlassian could not be reached. Try again in a minute." });
    }
    return reply.code(upstream.status).type(upstream.headers.get("content-type") ?? "application/json").send(body);
  });
}
