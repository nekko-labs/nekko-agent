import { PGlite } from "@electric-sql/pglite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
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
