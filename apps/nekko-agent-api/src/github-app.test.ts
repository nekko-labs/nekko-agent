import { generateKeyPairSync } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import type { Db } from "./db.js";
import { type GitHubAppConfig, mintAppToken, registerGitHubApp, validRepo } from "./github-app.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

// Generate a test RSA key pair for all tests.
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const testPrivateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const testConfig: GitHubAppConfig = { clientId: "Iv23lixuL6BVMvNACV4K", privateKey: testPrivateKeyPem };

// --- mintAppToken unit tests (stand-in fetch, no network) ---

/** Build a stand-in fetch that returns scripted responses in order. */
function mockFetch(responses: Array<{ ok: boolean; status: number; body: unknown; scopes?: string }>): typeof fetch {
  let i = 0;
  return async (_url, _init) => {
    const r = responses[i++];
    if (!r) throw new Error("unexpected fetch call");
    const bodyStr = JSON.stringify(r.body);
    return new Response(bodyStr, { status: r.status, headers: { "content-type": "application/json", ...(r.scopes === undefined ? {} : { "x-oauth-scopes": r.scopes }) } });
  };
}

const userOk = { ok: true, status: 200, body: { login: "octocat", id: 1 } };
const repoOk = { ok: true, status: 200, body: { private: true, permissions: { push: true } }, scopes: "read:org, repo" };
const installOk = { ok: true, status: 200, body: { id: 42, app_id: 1 } };
const metaTokenOk = { ok: true, status: 200, body: { token: "ghs_meta_token", expires_at: "2026-12-02T12:00:00Z" } };
const permWriteOk = { ok: true, status: 200, body: { permission: "write", role_name: "write" } };
const permAdminOk = { ok: true, status: 200, body: { permission: "admin", role_name: "admin" } };
const narrowTokenOk = {
  ok: true,
  status: 201,
  body: { token: "ghs_narrow_token", expires_at: "2026-12-02T13:00:00Z" },
};

describe("mintAppToken", () => {
  it("happy path: returns a narrow token with nekko-agent[bot] login", async () => {
    const fetcher = mockFetch([userOk, repoOk, installOk, metaTokenOk, permWriteOk, narrowTokenOk]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({
      ok: true,
      token: "ghs_narrow_token",
      expiresAt: "2026-12-02T13:00:00Z",
      login: "nekko-agent[bot]",
    });
  });

  it("admin role_name also counts as write access", async () => {
    const fetcher = mockFetch([userOk, repoOk, installOk, metaTokenOk, permAdminOk, narrowTokenOk]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result.ok).toBe(true);
  });

  it("not installed: returns not-installed with installUrl when GET installation is 404", async () => {
    const fetcher = mockFetch([userOk, repoOk, { ok: false, status: 404, body: { message: "Not Found" } }]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({
      ok: false,
      error: "not-installed",
      installUrl: "https://github.com/apps/nekko-agent/installations/new",
    });
  });

  it("no-write-access: reader role is refused", async () => {
    const fetcher = mockFetch([
      userOk,
      repoOk,
      installOk,
      metaTokenOk,
      { ok: true, status: 200, body: { permission: "read", role_name: "read" } },
    ]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({ ok: false, error: "no-write-access" });
  });

  it("no-write-access: 404 from collaborator endpoint means no access", async () => {
    const fetcher = mockFetch([
      userOk,
      repoOk,
      installOk,
      metaTokenOk,
      { ok: false, status: 404, body: { message: "Not Found" } },
    ]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({ ok: false, error: "no-write-access" });
  });

  describe("the token itself must be able to write to the repo", () => {
    // Only the calls made with the user's token are answered: a refusal comes before the App's key is used.
    const mint = (repo: (typeof repoOk) | object, linked: number | null = null) =>
      mintAppToken(testConfig, "gho_usertoken", "owner", "repo", mockFetch([userOk, repo as typeof repoOk]), linked);
    const refused = { ok: false, error: "no-write-access" };

    it("refuses a token that cannot see the repo", async () => {
      expect(await mint({ ok: false, status: 404, body: {} })).toEqual(refused);
      expect(await mint({ ok: false, status: 403, body: {} })).toEqual(refused);
    });

    it("refuses a token whose scopes do not cover the repo", async () => {
      expect(await mint({ ...repoOk, scopes: "" })).toEqual(refused);
      expect(await mint({ ...repoOk, scopes: "read:user, public_repo" })).toEqual(refused);
      expect(await mint({ ...repoOk, body: { private: false, permissions: { push: true } }, scopes: "read:user" })).toEqual(refused);
    });

    it("refuses when the repo answer has no push permission", async () => {
      expect(await mint({ ...repoOk, body: { private: true, permissions: { push: false } } })).toEqual(refused);
      expect(await mint({ ...repoOk, body: { private: true } })).toEqual(refused);
    });

    it("refuses a token of another GitHub account than the linked one", async () => {
      expect(await mintAppToken(testConfig, "gho_usertoken", "owner", "repo", mockFetch([userOk]), 2)).toEqual(refused);
    });

    it("a GitHub failure on the repo is github-error", async () => {
      expect(await mint({ ok: false, status: 500, body: {} })).toEqual({ ok: false, error: "github-error" });
    });

    it("takes public_repo on a public repo, a token without scopes, and the linked account", async () => {
      const rest = [installOk, metaTokenOk, permWriteOk, narrowTokenOk];
      const publicRepo = { ...repoOk, body: { private: false, permissions: { push: true } }, scopes: "public_repo" };
      const { scopes: _, ...unscoped } = repoOk;
      for (const repo of [publicRepo, unscoped]) {
        expect((await mintAppToken(testConfig, "gho_usertoken", "owner", "repo", mockFetch([userOk, repo, ...rest]), 1)).ok).toBe(true);
      }
    });
  });

  it("github-error: bad GitHub token (non-ok /user) returns github-error", async () => {
    const fetcher = mockFetch([{ ok: false, status: 401, body: { message: "Bad credentials" } }]);
    const result = await mintAppToken(testConfig, "bad_token", "owner", "repo", fetcher);
    expect(result).toEqual({ ok: false, error: "github-error" });
  });

  it("github-error: GitHub API error on installation lookup (non-404) returns github-error", async () => {
    const fetcher = mockFetch([userOk, repoOk, { ok: false, status: 500, body: { message: "Server error" } }]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({ ok: false, error: "github-error" });
  });

  it("github-error: narrow token POST fails returns github-error", async () => {
    const fetcher = mockFetch([userOk, repoOk, installOk, metaTokenOk, permWriteOk, { ok: false, status: 422, body: {} }]);
    const result = await mintAppToken(testConfig, "ghp_usertoken", "owner", "repo", fetcher);
    expect(result).toEqual({ ok: false, error: "github-error" });
  });
});

// --- Route integration tests ---

describe("POST /v1/github/app-token route", () => {
  let db: Db;
  let app: ReturnType<typeof buildServer>;

  const happyFetcher = mockFetch([userOk, repoOk, installOk, metaTokenOk, permWriteOk, narrowTokenOk]);

  beforeEach(async () => {
    db = pgliteDb(new PGlite());
    await migrate(db, undefined, { lock: false });
    app = buildServer({ db, allowedOrigins: [], githubApp: testConfig });
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function makeUser(email: string, plan = "free") {
    const { rows } = await db.query<{ id: string }>(
      "insert into users (email, plan, email_verified) values ($1, $2, true) returning id",
      [email, plan],
    );
    return { id: rows[0].id, token: await issueToken(db, rows[0].id) };
  }

  const call = (token: string | null, payload: object) =>
    app.inject({
      method: "POST",
      url: "/v1/github/app-token",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload,
    });

  it("404 when feature is off (no staff toggle yet)", async () => {
    const user = await makeUser("alice@example.com");
    const res = await call(user.token, { repo: "owner/repo", githubToken: "ghp_usertoken" });
    expect(res.statusCode).toBe(404);
  });

  it("requires authentication", async () => {
    const res = await call(null, { repo: "owner/repo", githubToken: "ghp_usertoken" });
    expect(res.statusCode).toBe(401);
  });

  it("validates repo format", async () => {
    const user = await makeUser("philip@nekkolabs.com", "pro");
    // Turn the feature on first.
    await app.inject({ method: "PUT", url: "/v1/staff/features/nekko-app", headers: { authorization: `Bearer ${user.token}` }, payload: { state: "on" } });

    for (const badRepo of ["", "noslash", "too/many/slashes", "../etc/passwd", "a".repeat(101) + "/b"]) {
      const res = await call(user.token, { repo: badRepo, githubToken: "ghp_usertoken" });
      expect(res.statusCode).toBe(400);
    }
  });

  it("validates githubToken length", async () => {
    const user = await makeUser("philip@nekkolabs.com", "pro");
    await app.inject({ method: "PUT", url: "/v1/staff/features/nekko-app", headers: { authorization: `Bearer ${user.token}` }, payload: { state: "on" } });

    // Too short
    const res1 = await call(user.token, { repo: "owner/repo", githubToken: "short" });
    expect(res1.statusCode).toBe(400);

    // Missing
    const res2 = await call(user.token, { repo: "owner/repo" });
    expect(res2.statusCode).toBe(400);
  });

  it("happy path: returns token, expiresAt, login after feature is toggled on", async () => {
    const user = await makeUser("philip@nekkolabs.com", "pro");
    await app.inject({ method: "PUT", url: "/v1/staff/features/nekko-app", headers: { authorization: `Bearer ${user.token}` }, payload: { state: "on" } });

    // Build a fresh app with a scripted fetcher for the happy path.
    const happyApp = buildServer({
      db,
      allowedOrigins: [],
      githubApp: testConfig,
      // Pass a custom fetcher through the registrar -- but buildServer doesn't expose that.
      // Instead we test through registerGitHubApp directly.
    });
    await happyApp.close();

    // Test registerGitHubApp directly with scripted fetcher.
    const features = { staff: new Set(["philip@nekkolabs.com"]), available: new Set(["nekko-app" as const]) };
    const testApp2 = (await import("fastify")).default({ logger: false });
    registerGitHubApp(
      testApp2,
      db,
      features,
      testConfig,
      mockFetch([userOk, repoOk, installOk, metaTokenOk, permWriteOk, narrowTokenOk]),
    );
    await testApp2.ready();
    const res = await testApp2.inject({
      method: "POST",
      url: "/v1/github/app-token",
      headers: { authorization: `Bearer ${user.token}` },
      payload: { repo: "owner/repo", githubToken: "ghp_usertoken" },
    });
    await testApp2.close();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ token: "ghs_narrow_token", expiresAt: "2026-12-02T13:00:00Z", login: "nekko-agent[bot]" });
  });

  it("refuses a GitHub token of another account than the one linked to the caller", async () => {
    const user = await makeUser("alice@example.com");
    await db.query("insert into feature_flags (key, state) values ('nekko-app', 'on')");
    const mintAs = async (linked: number) => {
      await db.query("update users set github_user_id = $1 where id = $2", [linked, user.id]);
      const direct = (await import("fastify")).default({ logger: false });
      registerGitHubApp(direct, db, { staff: new Set(), available: new Set(["nekko-app" as const]) }, testConfig,
        mockFetch([userOk, repoOk, installOk, metaTokenOk, permWriteOk, narrowTokenOk]));
      const res = await direct.inject({ method: "POST", url: "/v1/github/app-token", headers: { authorization: `Bearer ${user.token}` }, payload: { repo: "owner/repo", githubToken: "ghp_usertoken" } });
      await direct.close();
      return res.statusCode;
    };
    expect(await mintAs(2)).toBe(403);
    expect(await mintAs(1)).toBe(200);
  });

  it("absent config (no githubApp) means nekko-app is unavailable and route is 404", async () => {
    const user = await makeUser("philip@nekkolabs.com", "pro");
    const noApp = buildServer({ db, allowedOrigins: [] }); // no githubApp
    // Can't turn nekko-app on because it is not in available.
    const r = await noApp.inject({ method: "PUT", url: "/v1/staff/features/nekko-app", headers: { authorization: `Bearer ${user.token}` }, payload: { state: "on" } });
    // The route answers 200 for the toggle, but the feature is not in available.
    // Try the broker anyway -- it should 404.
    const r2 = await noApp.inject({ method: "POST", url: "/v1/github/app-token", headers: { authorization: `Bearer ${user.token}` }, payload: { repo: "owner/repo", githubToken: "ghp_usertoken" } });
    expect(r2.statusCode).toBe(404);
    await noApp.close();
  });
});

describe("validRepo", () => {
  it("takes owner/name and refuses dot parts that would walk the API path", () => {
    expect(validRepo("nekko-labs/nekko-agent")).toBe(true);
    expect(validRepo("o/r.js")).toBe(true);
    expect(validRepo("../x")).toBe(false);
    expect(validRepo("o/..")).toBe(false);
    expect(validRepo("./r")).toBe(false);
    expect(validRepo("o/r/x")).toBe(false);
    expect(validRepo("o")).toBe(false);
  });
});
