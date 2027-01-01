import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { FastifyInstance } from "fastify";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";
import type { Db } from "./db.js";

const URL_ = "/v1/connector-oauth/atlassian/token";
const REDIRECT = "https://nekkoagent.com/auth/connect";
const SECRET = "shh-atlassian-secret";
let db: Db;
let app: FastifyInstance;
const upstream = vi.fn();

const start = async (connectorOAuth: Parameters<typeof buildServer>[0]["connectorOAuth"]) => {
  app = buildServer({ db, allowedOrigins: [], connectorOAuth: { fetch: upstream as unknown as typeof fetch, ...connectorOAuth } });
  await app.ready();
};
const call = (payload: unknown) => app.inject({ method: "POST", url: URL_, payload: payload as object });
const ok = (status = 200, json: unknown = { access_token: "at", refresh_token: "rt", expires_in: 3600 }) =>
  upstream.mockImplementation(async () => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } }));

beforeEach(async () => {
  upstream.mockReset();
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(async () => {
  await app.close();
  await db.close();
});

it("exchanges a code, adding the client credentials, and returns Atlassian's answer unchanged", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  ok();
  const res = await call({ grant_type: "authorization_code", code: "abc", redirect_uri: REDIRECT });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
  expect(res.body).not.toContain(SECRET);
  const [url, init] = upstream.mock.calls[0];
  expect(url).toBe("https://auth.atlassian.com/oauth/token");
  expect(JSON.parse(init.body)).toEqual({ grant_type: "authorization_code", code: "abc", redirect_uri: REDIRECT, client_id: "cid", client_secret: SECRET });
});

it("renews with a refresh token", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  ok();
  const res = await call({ grant_type: "refresh_token", refresh_token: "rt1" });
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(upstream.mock.calls[0][1].body)).toEqual({ grant_type: "refresh_token", refresh_token: "rt1", client_id: "cid", client_secret: SECRET });
});

it("passes an optional PKCE verifier and rejects a malformed one", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  ok();
  const verifier = "a".repeat(43);
  expect((await call({ grant_type: "authorization_code", code: "abc", redirect_uri: REDIRECT, code_verifier: verifier })).statusCode).toBe(200);
  expect(JSON.parse(upstream.mock.calls[0][1].body).code_verifier).toBe(verifier);
  expect((await call({ grant_type: "authorization_code", code: "abc", redirect_uri: REDIRECT, code_verifier: "short" })).statusCode).toBe(400);
});

it("passes Atlassian's errors through with their status, still without the secret", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  ok(403, { error: "invalid_grant", error_description: "Unknown or invalid refresh token." });
  const res = await call({ grant_type: "refresh_token", refresh_token: "dead" });
  expect(res.statusCode).toBe(403);
  expect(res.json().error).toBe("invalid_grant");
  expect(res.body).not.toContain(SECRET);
});

it("refuses any other redirect_uri, grant, or malformed field without calling Atlassian", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  for (const body of [
    { grant_type: "authorization_code", code: "abc", redirect_uri: "https://evil.example/auth/connect" },
    { grant_type: "authorization_code", code: "abc", redirect_uri: `${REDIRECT}/` },
    { grant_type: "authorization_code", code: "abc" },
    { grant_type: "authorization_code", code: 5, redirect_uri: REDIRECT },
    { grant_type: "authorization_code", code: "x".repeat(5000), redirect_uri: REDIRECT },
    { grant_type: "refresh_token", refresh_token: "" },
    { grant_type: "refresh_token", refresh_token: "y".repeat(5000) },
    { grant_type: "client_credentials" },
    {},
  ]) {
    const res = await call(body);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(SECRET);
  }
  expect(upstream).not.toHaveBeenCalled();
});

it("answers 503 with a plain message while the env vars are unset", async () => {
  await start({});
  const res = await call({ grant_type: "refresh_token", refresh_token: "rt" });
  expect(res.statusCode).toBe(503);
  expect(res.json().error).toMatch(/not set up/);
  expect(upstream).not.toHaveBeenCalled();
});

it("answers 502 when Atlassian is unreachable", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET });
  upstream.mockRejectedValue(new Error(`connect ECONNREFUSED ${SECRET}`));
  const res = await call({ grant_type: "refresh_token", refresh_token: "rt" });
  expect(res.statusCode).toBe(502);
  expect(res.body).not.toContain(SECRET);
});

it("limits each IP, with no account needed", async () => {
  await start({ atlassianClientId: "cid", atlassianClientSecret: SECRET, rateLimit: { max: 2, windowMs: 60_000 } });
  ok();
  const body = { grant_type: "refresh_token", refresh_token: "rt" };
  expect((await call(body)).statusCode).toBe(200);
  expect((await call(body)).statusCode).toBe(200);
  expect((await call(body)).statusCode).toBe(429);
});
