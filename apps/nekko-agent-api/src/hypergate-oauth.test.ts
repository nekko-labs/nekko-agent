import { PGlite } from "@electric-sql/pglite";
import Fastify, { type FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import WebSocket from "ws";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { fakeGoTrue } from "./dev/fake-gotrue.js";
import { BridgeHub } from "./hypergate-bridge-hub.js";
import { appKeyFor, revokeApp } from "./hypergate-oauth.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { supabaseVerifier } from "./supabase.js";
import { pgliteDb } from "./test-db.js";

const HOST = "mcp.test";
const BASE = `https://${HOST}`;
const CB = "https://claude.ai/api/mcp/auth_callback";
const CODE = "123456";
let db: Db;
let gotrue: FastifyInstance;
let app: ReturnType<typeof buildServer>;
let hub: BridgeHub;
let port: number;
let signIn: Parameters<typeof buildServer>[0]["signIn"];
const sockets: WebSocket[] = [];

const start = async (extra: Partial<Parameters<typeof buildServer>[0]> = {}) => {
  hub = new BridgeHub();
  // Sign-up open: most tests sign new people in. The waitlist has its own test.
  const server = buildServer({ db, allowedOrigins: [], cloudSignupMode: "open", signIn, hypergateBridge: { host: HOST, baseUrl: BASE, oauthSecret: "test-secret", hub }, ...extra });
  await server.listen({ host: "127.0.0.1", port: 0 });
  return server;
};

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  gotrue = Fastify();
  let base = "";
  const { jwks } = await fakeGoTrue(gotrue, { baseUrl: () => base, code: CODE, log: () => {} });
  await gotrue.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(gotrue.server.address() as AddressInfo).port}`;
  signIn = { supabaseUrl: base, supabaseAnonKey: "anon", verify: supabaseVerifier({ url: base, jwks }) };
  app = await start();
  port = (app.server.address() as AddressInfo).port;
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await app.close();
  await gotrue.close();
  await db.close();
});

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const hidden = (html: string, name: string) => html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? "";
const post = (url: string, body: Record<string, string>, server = app) =>
  server.inject({ method: "POST", url, headers: { host: HOST, "content-type": "application/x-www-form-urlencoded" }, payload: form(body) });
const register = async (redirect_uris = [CB], client_name = "Claude", extra: Record<string, unknown> = {}) => {
  const res = await app.inject({ method: "POST", url: "/oauth/register", headers: { host: HOST }, payload: { redirect_uris, client_name, token_endpoint_auth_method: "none", ...extra } });
  return res;
};
const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
const authorizeUrl = (clientId: string, challenge: string, redirectUri = CB) =>
  `/oauth/authorize?${form({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state: "st/ate=1&x", scope: "mcp" })}`;

/** Through the pages up to the consent page. */
const consentPage = async (clientId: string, email = "sam@nekkolabs.com", redirectUri = CB, server = app) => {
  const { verifier, challenge } = pkce();
  const first = await server.inject({ method: "GET", url: authorizeUrl(clientId, challenge, redirectUri), headers: { host: HOST } });
  expect(first.statusCode).toBe(200);
  const req = hidden(first.body, "req");
  const sent = await post("/oauth/authorize/email", { req, email }, server);
  expect(sent.statusCode).toBe(200);
  const consent = await post("/oauth/authorize/code", { req, email, code: CODE }, server);
  return { consent, verifier, first };
};
/** The whole browser flow, Allow pressed: the code and verifier. */
const authorize = async (clientId: string, redirectUri = CB) => {
  const { consent, verifier } = await consentPage(clientId, "sam@nekkolabs.com", redirectUri);
  const done = await post("/oauth/authorize/consent", { consent: hidden(consent.body, "consent"), decision: "allow" });
  expect(done.statusCode).toBe(302);
  const to = new URL(String(done.headers.location));
  return { code: to.searchParams.get("code")!, verifier, to, consent };
};
const token = (body: Record<string, string>, json = false) =>
  json
    ? app.inject({ method: "POST", url: "/oauth/token", headers: { host: HOST }, payload: body })
    : post("/oauth/token", body);
const exchange = async (clientId: string) => {
  const { code, verifier } = await authorize(clientId);
  return (await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: CB })).json();
};
const mcp = (accessToken: string, server = app) =>
  server.inject({ method: "POST", url: "/mcp", headers: { host: HOST, "content-type": "application/json", authorization: `Bearer ${accessToken}` }, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }) });
const mac = async (userId: string, machine = "Ada's Mac") => {
  const s = new WebSocket(`ws://127.0.0.1:${port}/v1/hypergate/bridge`, { headers: { host: HOST } });
  sockets.push(s);
  await new Promise((r) => s.once("open", r));
  const hello = new Promise((r) => s.once("message", r));
  s.send(JSON.stringify({ t: "auth", token: await issueToken(db, userId, null, "hypergate-bridge"), machine }));
  await hello;
  return s;
};
const userId = async (email = "sam@nekkolabs.com") =>
  (await db.query<{ id: string }>("insert into users (email, email_verified) values ($1, true) on conflict do nothing returning id", [email])).rows[0]?.id
    ?? (await db.query<{ id: string }>("select id from users where email = $1", [email])).rows[0].id;

it("metadata documents point at baseUrl", async () => {
  const resource = { resource: `${BASE}/mcp`, authorization_servers: [BASE], bearer_methods_supported: ["header"], resource_name: "Hypergate" };
  for (const url of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    expect((await app.inject({ method: "GET", url, headers: { host: HOST } })).json()).toEqual(resource);
  }
  expect((await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server", headers: { host: HOST } })).json()).toEqual({
    issuer: BASE,
    authorization_endpoint: `${BASE}/oauth/authorize`,
    token_endpoint: `${BASE}/oauth/token`,
    registration_endpoint: `${BASE}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: ["mcp"],
  });
  // Only on the mcp host.
  expect((await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" })).statusCode).toBe(404);
});

it("register rejects mixed-origin redirect_uris", async () => {
  const mixed = await register(["https://claude.ai/cb", "https://evil.example/cb"]);
  expect(mixed.statusCode).toBe(400);
  expect(mixed.json()).toEqual({ error: "invalid_redirect_uri" });
  expect((await register(["http://evil.example/cb"])).json()).toEqual({ error: "invalid_redirect_uri" });
  expect((await register([])).json()).toEqual({ error: "invalid_redirect_uri" });
  expect((await register([CB], "Claude", { token_endpoint_auth_method: "client_secret_basic" })).json()).toEqual({ error: "invalid_client_metadata" });
  expect(appKeyFor(["https://claude.ai/a", "https://claude.ai/b?x=1"])).toBe("https://claude.ai");
  expect(appKeyFor(["http://localhost:6274/cb", "http://127.0.0.1:1/cb"])).toBeNull();
  expect(appKeyFor(["http://localhost:6274/cb"])).toBe("http://localhost:6274");
  expect(appKeyFor(["cursor://cb"])).toBeNull();
  expect(appKeyFor([])).toBeNull();

  const ok = await register([CB], "  My\n  App ".padEnd(100, "x"));
  expect(ok.statusCode).toBe(201);
  const body = ok.json();
  expect(body.client_name).toBe("My App ".padEnd(60, "x"));
  expect(body.redirect_uris).toEqual([CB]);
  expect(body.token_endpoint_auth_method).toBe("none");
  expect(body.client_secret).toBeUndefined();
  // Zero-width and bidi format characters are dropped.
  expect((await register([CB], "Cl\u200baude\u202e\u2066")).json().client_name).toBe("Claude");
  expect((await db.query<{ client_name: string }>("select client_name from hypergate_oauth_clients where client_name like 'Cl%'")).rows).toEqual([{ client_name: "Claude" }]);
  const confidential = (await register([CB], "", { token_endpoint_auth_method: "client_secret_post" })).json();
  expect(confidential.client_name).toBe("claude.ai");
  expect(confidential.client_secret).toMatch(/^.{40,}$/);
});

it("same redirect origin gives the same app key", async () => {
  const a = (await register(["https://claude.ai/one"])).json().client_id;
  const b = (await register(["https://claude.ai/two"], "Claude two")).json().client_id;
  const { consent } = await authorize(a, "https://claude.ai/one");
  expect(consent.body).toContain("Your Mac is offline right now; you can still connect.");
  await authorize(b, "https://claude.ai/two");
  const { rows } = await db.query<{ app_key: string; app_name: string }>("select app_key, app_name from hypergate_oauth_grants");
  expect(rows).toEqual([{ app_key: "https://claude.ai", app_name: "Claude two" }]);
});

it("full flow: register → authorize → email → code → consent → token → POST /mcp initialize with the access token", async () => {
  await mac(await userId(), "Ada's Mac");
  const reg = await register([CB], "Claude <b>");
  expect(reg.statusCode).toBe(201);
  const clientId = reg.json().client_id;
  const { first } = await consentPage(clientId);
  expect(first.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' https://claude.ai; frame-ancestors 'none'");
  const { code, verifier, to, consent } = await authorize(clientId);
  expect(consent.body).toContain("Claude &lt;b&gt; wants to use Hypergate on Ada&#39;s Mac");
  // The name is the app's own claim; the redirect host is what decides where the code goes.
  expect(consent.body).toContain("You'll be sent back to <strong>claude.ai</strong>");
  expect(`${to.origin}${to.pathname}`).toBe(CB);
  expect(to.searchParams.get("state")).toBe("st/ate=1&x");
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);

  const res = await token({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: CB });
  expect(res.statusCode).toBe(200);
  const t = res.json();
  expect(t).toEqual({ access_token: expect.stringMatching(/^hga_[A-Za-z0-9_-]{43}$/), token_type: "Bearer", expires_in: 3600, refresh_token: expect.stringMatching(/^hgr_[A-Za-z0-9_-]{43}$/), scope: "mcp" });
  // Only hashes are stored.
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from hypergate_oauth_tokens where token_hash = $1", [Buffer.from(t.access_token)]);
  expect(rows[0].n).toBe(0);

  const init = await mcp(t.access_token);
  expect(init.statusCode).toBe(200);
  expect(init.json().result.serverInfo.name).toBe("hypergate-gateway");
});

it("unregistered redirect_uri renders an error page and never redirects", async () => {
  const clientId = (await register()).json().client_id;
  const { challenge } = pkce();
  for (const url of [authorizeUrl(clientId, challenge, "https://claude.ai/api/mcp/other"), authorizeUrl("nope", challenge)]) {
    const res = await app.inject({ method: "GET", url, headers: { host: HOST } });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
  }
  // A good client and URI with a bad response_type or no PKCE renders the error too: no redirect without the user.
  const bad = [
    { response_type: "code", client_id: clientId, redirect_uri: CB, state: "s" },
    { response_type: "token", client_id: clientId, redirect_uri: CB, state: "s", code_challenge: challenge, code_challenge_method: "S256" },
    { response_type: "code", client_id: clientId, redirect_uri: CB, state: "s", code_challenge: challenge, code_challenge_method: "plain" },
  ];
  for (const q of bad) {
    const res = await app.inject({ method: "GET", url: `/oauth/authorize?${form(q)}`, headers: { host: HOST } });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
  }
});

it("wrong code_verifier is invalid_grant", async () => {
  const clientId = (await register()).json().client_id;
  const { code } = await authorize(clientId);
  const res = await token({ grant_type: "authorization_code", code, code_verifier: pkce().verifier, client_id: clientId, redirect_uri: CB });
  expect(res.statusCode).toBe(400);
  expect(res.json()).toEqual({ error: "invalid_grant" });
});

it("code reuse is invalid_grant", async () => {
  const clientId = (await register()).json().client_id;
  const { code, verifier } = await authorize(clientId);
  const body = { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: CB };
  expect((await token(body)).statusCode).toBe(200);
  const again = await token(body);
  expect(again.statusCode).toBe(400);
  expect(again.json()).toEqual({ error: "invalid_grant" });
});

it("refresh rotates and the old refresh token fails", async () => {
  const clientId = (await register()).json().client_id;
  const first = await exchange(clientId);
  const res = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: clientId }, true);
  expect(res.statusCode).toBe(200);
  const second = res.json();
  expect(second.refresh_token).not.toBe(first.refresh_token);
  expect((await mcp(second.access_token)).statusCode).toBe(200);
  const reused = await token({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: clientId }, true);
  expect(reused.statusCode).toBe(400);
  expect(reused.json()).toEqual({ error: "invalid_grant" });
  expect((await token({ grant_type: "password" })).json()).toEqual({ error: "unsupported_grant_type" });
});

it("a confidential client must send its secret", async () => {
  const reg = (await register([CB], "Claude", { token_endpoint_auth_method: "client_secret_post" })).json();
  const { code, verifier } = await authorize(reg.client_id);
  const body = { grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: CB };
  expect((await token({ ...body, client_secret: "wrong" })).json()).toEqual({ error: "invalid_client" });
  expect((await token({ ...body, client_secret: reg.client_secret })).statusCode).toBe(200);
});

it("deny redirects with access_denied", async () => {
  const clientId = (await register()).json().client_id;
  const { consent } = await consentPage(clientId);
  const res = await post("/oauth/authorize/consent", { consent: hidden(consent.body, "consent"), decision: "deny" });
  expect(res.statusCode).toBe(302);
  const to = new URL(String(res.headers.location));
  expect(to.searchParams.get("error")).toBe("access_denied");
  expect(to.searchParams.get("state")).toBe("st/ate=1&x");
  expect(to.searchParams.get("code")).toBeNull();
  expect((await db.query("select 1 from hypergate_oauth_grants")).rows).toHaveLength(0);
});

it("tampered req blob renders the expired page", async () => {
  const clientId = (await register()).json().client_id;
  const first = await app.inject({ method: "GET", url: authorizeUrl(clientId, pkce().challenge), headers: { host: HOST } });
  const [payload, sig] = hidden(first.body, "req").split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), redirect_uri: "https://evil.example/cb" })).toString("base64url");
  for (const req of [`${forged}.${sig}`, "garbage", ""]) {
    const res = await post("/oauth/authorize/email", { req, email: "sam@nekkolabs.com" });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("This sign-in expired. Start again from the app.");
  }
  // A req blob is not a consent blob.
  const res = await post("/oauth/authorize/consent", { consent: hidden(first.body, "req"), decision: "allow" });
  expect(res.body).toContain("This sign-in expired. Start again from the app.");
});

it("non-staff email stops at consent with coming soon", async () => {
  const clientId = (await register()).json().client_id;
  const { consent } = await consentPage(clientId, "a@unit.test");
  expect(consent.statusCode).toBe(403);
  expect(consent.body).toContain("coming soon");
  expect(hidden(consent.body, "consent")).toBe("");
});

it("a wrong email code shows the code form again", async () => {
  const clientId = (await register()).json().client_id;
  const first = await app.inject({ method: "GET", url: authorizeUrl(clientId, pkce().challenge), headers: { host: HOST } });
  const req = hidden(first.body, "req");
  await post("/oauth/authorize/email", { req, email: "sam@nekkolabs.com" });
  const res = await post("/oauth/authorize/code", { req, email: "sam@nekkolabs.com", code: "000000" });
  expect(res.statusCode).toBe(400);
  expect(hidden(res.body, "req")).toBe(req);
  expect(hidden(res.body, "consent")).toBe("");
});

it("the account gate stops sign-in at authorize and refuses hga_ tokens on /mcp", async () => {
  const clientId = (await register()).json().client_id;
  const t = await exchange(clientId);
  const gated = await start({ accountsAllowedEmails: ["someone@else.test"] });
  try {
    const res = await mcp(t.access_token, gated);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    const { consent } = await consentPage(clientId, "sam@nekkolabs.com", CB, gated);
    expect(consent.statusCode).toBe(403);
    expect(hidden(consent.body, "consent")).toBe("");
  } finally {
    await gated.close();
  }
});

it("revokeApp makes the access token 401 and sends revoked to the socket", async () => {
  const id = await userId();
  const s = await mac(id);
  const clientId = (await register()).json().client_id;
  const t = await exchange(clientId);
  expect((await mcp(t.access_token)).statusCode).toBe(200);
  const frame = new Promise((r) => s.once("message", (d) => r(JSON.parse(String(d)))));
  await revokeApp(db, id, "https://claude.ai", hub);
  expect(await frame).toEqual({ t: "revoked", app: { key: "https://claude.ai" } });
  expect((await mcp(t.access_token)).statusCode).toBe(401);
  expect((await token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: clientId })).json()).toEqual({ error: "invalid_grant" });
  expect((await db.query("select 1 from hypergate_oauth_tokens")).rows).toHaveLength(0);

  // The iPhone app has no grant: its hypergate-mcp tokens go instead.
  const ios = await issueToken(db, id, null, "hypergate-mcp");
  expect((await mcp(ios)).statusCode).toBe(200);
  await revokeApp(db, id, "nekko-agent-ios");
  expect((await mcp(ios)).statusCode).toBe(401);
});

it("revoke frame from the Mac revokes the grant", async () => {
  const id = await userId();
  const s = await mac(id);
  const clientId = (await register()).json().client_id;
  const t = await exchange(clientId);
  s.send(JSON.stringify({ t: "revoke", app: { key: "https://claude.ai" } }));
  for (let i = 0; i < 50 && (await mcp(t.access_token)).statusCode === 200; i++) await new Promise((r) => setTimeout(r, 20));
  expect((await mcp(t.access_token)).statusCode).toBe(401);
  const { rows } = await db.query<{ revoked_at: Date | null }>("select revoked_at from hypergate_oauth_grants");
  expect(rows[0].revoked_at).not.toBeNull();
});

it("makes no account for an address the waitlist hasn't let in", async () => {
  const closed = await start({ cloudSignupMode: "waitlist" });
  try {
    const { client_id } = (await register()).json();
    const { consent } = await consentPage(client_id, "stranger@example.com", CB, closed);
    expect(consent.statusCode).toBe(403);
    expect(consent.body).toContain("invite-only");
    expect((await db.query("select 1 from users")).rows).toHaveLength(0);
    // Invited from the dashboard: the same page lets them in.
    await db.query("insert into invite_allow_list (email) values ('stranger@example.com')");
    await consentPage(client_id, "stranger@example.com", CB, closed);
    expect((await db.query("select 1 from users where email = 'stranger@example.com'")).rows).toHaveLength(1);
  } finally {
    await closed.close();
  }
});
