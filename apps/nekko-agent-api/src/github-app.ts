/**
 * GitHub App token broker (phase 3 of nekko-agent mentions, decision 0140).
 *
 * POST /v1/github/app-token asks Cloud to mint a narrowed GitHub installation
 * token so that automation replies post as `nekko-agent[bot]` rather than the
 * connected GitHub user.
 *
 * Privacy boundary: the caller's GitHub token is forwarded to api.github.com
 * only to identify the user (GET /user) and to check that the token itself can
 * write to the repo (GET /repos/{owner}/{repo}). It is never stored, never
 * logged, and never forwarded anywhere else.
 */
import { createHash, createSign } from "node:crypto";
import type { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { authenticate } from "./auth.js";
import { clientIp } from "./client-ip.js";
import type { Db } from "./db.js";
import { type Features, featuresFor } from "./features.js";

const GITHUB_API = "https://api.github.com";
/** owner/name, each part up to 100 characters of the GitHub-allowed set. */
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** A repo GitHub could have: owner/name, neither part `.` or `..` (which would walk the API path). */
export function validRepo(repo: string): boolean {
  if (!REPO_RE.test(repo)) return false;
  return repo.split("/").every((part) => part !== "." && part !== "..");
}

export interface GitHubAppConfig {
  /** The App's client ID, used as JWT `iss`. GitHub accepts this for App JWTs. */
  clientId: string;
  /** RSA private key PEM. */
  privateKey: string;
}

/**
 * Reads the GitHub App config from environment variables and validates the
 * private key (throws at startup if the key is malformed). Returns `undefined`
 * when the variables are absent, making the route unavailable.
 */
export function githubAppConfigFromEnv(env: NodeJS.ProcessEnv): GitHubAppConfig | undefined {
  const clientId = env.NEKKO_GITHUB_APP_CLIENT_ID?.trim();
  const rawKey = env.NEKKO_GITHUB_APP_PRIVATE_KEY;
  if (!clientId || !rawKey) return undefined;
  const privateKey = rawKey.replace(/\\n/g, "\n").trim();
  // Validate at startup: a bad key fails here rather than on the first request.
  createSign("RSA-SHA256").update("startup-check").sign(privateKey);
  return { clientId, privateKey };
}

/** Build a 10-minute GitHub App JWT for the given App client ID and private key. */
function makeAppJwt(clientId: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: clientId })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url");
  return `${unsigned}.${sig}`;
}

type FetchFn = typeof fetch;

/** `scopes` is GitHub's `X-OAuth-Scopes`: null for tokens that have no scopes (fine-grained and App user tokens). */
interface GhAnswer { ok: boolean; status: number; data: unknown; scopes: string[] | null }

/**
 * GET a GitHub API path with the given bearer token. Caps the response body at
 * 512 KB. Never follows redirects.
 */
async function ghGet(
  fetcher: FetchFn,
  path: string,
  token: string,
): Promise<GhAnswer> {
  const res = await fetcher(`${GITHUB_API}${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  return readGhBody(res);
}

/**
 * POST a GitHub API path with the given bearer token and JSON body. Caps the
 * response body at 512 KB. Never follows redirects.
 */
async function ghPost(
  fetcher: FetchFn,
  path: string,
  token: string,
  body: unknown,
): Promise<GhAnswer> {
  const res = await fetcher(`${GITHUB_API}${path}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return readGhBody(res);
}

async function readGhBody(res: Response): Promise<GhAnswer> {
  const scopes = res.headers.get("x-oauth-scopes")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
  const reader = res.body?.getReader();
  if (!reader) return { ok: res.ok, status: res.status, data: null, scopes };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512_000) throw new Error("GitHub response too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  let data: unknown = null;
  try {
    data = JSON.parse(buf.toString("utf8"));
  } catch {
    // Non-JSON body: data stays null.
  }
  return { ok: res.ok, status: res.status, data, scopes };
}

/** Roles that count as write access to a repository. */
const WRITE_ROLES = new Set(["admin", "maintain", "write"]);

export type MintResult =
  | { ok: true; token: string; expiresAt: string; login: "nekko-agent[bot]" }
  | { ok: false; error: "not-installed"; installUrl: string }
  | { ok: false; error: "no-write-access" }
  | { ok: false; error: "github-error" };

/**
 * Core token-minting logic, extracted for unit testing with a stand-in fetcher.
 *
 * Steps:
 * 1. Identify the user via their own GitHub token (GET /user, token not stored);
 *    it must be the GitHub account linked to the caller, when one is linked.
 *    Then check that the token itself may write to the repo.
 * 2. Find the App's installation on the repo (GET /repos/{owner}/{repo}/installation).
 * 3. Mint a metadata:read token to check collaborator permission.
 * 4. Confirm the user has write (admin/maintain/write) access.
 * 5. Mint the narrow issues:write + pull_requests:write token for the caller.
 */
export async function mintAppToken(
  config: GitHubAppConfig,
  githubToken: string,
  owner: string,
  repoName: string,
  fetcher: FetchFn = fetch,
  linkedGithubId: number | null = null,
): Promise<MintResult> {
  // Step 1: identify the caller from their own token (never stored or logged).
  const userRes = await ghGet(fetcher, "/user", githubToken);
  if (!userRes.ok) return { ok: false, error: "github-error" };
  const { login: userLogin, id: userId } = (userRes.data ?? {}) as Record<string, unknown>;
  if (typeof userLogin !== "string" || !userLogin) return { ok: false, error: "github-error" };
  if (linkedGithubId !== null && userId !== linkedGithubId) return { ok: false, error: "no-write-access" };

  // The person's role (step 4) says nothing about this token: a token made for
  // sign-in or for another repo must not come back as one that can write here.
  const repoRes = await ghGet(fetcher, `/repos/${owner}/${repoName}`, githubToken);
  if (!repoRes.ok) return { ok: false, error: repoRes.status === 403 || repoRes.status === 404 ? "no-write-access" : "github-error" };
  const repo = repoRes.data as { private?: unknown; permissions?: { push?: unknown } } | null;
  if (repo?.permissions?.push !== true) return { ok: false, error: "no-write-access" };
  // `permissions` is the person's; a token with scopes also needs the one that covers this repo.
  const { scopes } = repoRes;
  if (scopes && !scopes.includes("repo") && !(repo.private === false && scopes.includes("public_repo"))) {
    return { ok: false, error: "no-write-access" };
  }

  const appJwt = makeAppJwt(config.clientId, config.privateKey);

  // Step 2: find the installation.
  const instRes = await ghGet(fetcher, `/repos/${owner}/${repoName}/installation`, appJwt);
  if (!instRes.ok) {
    if (instRes.status === 404) {
      return {
        ok: false,
        error: "not-installed",
        installUrl: "https://github.com/apps/nekko-agent/installations/new",
      };
    }
    return { ok: false, error: "github-error" };
  }
  const installationId = (instRes.data as Record<string, unknown> | null)?.id;
  if (typeof installationId !== "number") return { ok: false, error: "github-error" };

  // Step 3: mint a metadata:read token to check the user's permission level.
  const metaRes = await ghPost(fetcher, `/app/installations/${installationId}/access_tokens`, appJwt, {
    repositories: [repoName],
    permissions: { metadata: "read" },
  });
  if (!metaRes.ok) return { ok: false, error: "github-error" };
  const metaToken = (metaRes.data as Record<string, unknown> | null)?.token;
  if (typeof metaToken !== "string" || !metaToken) return { ok: false, error: "github-error" };

  // Step 4: check write access.
  const permRes = await ghGet(
    fetcher,
    `/repos/${owner}/${repoName}/collaborators/${encodeURIComponent(userLogin)}/permission`,
    metaToken,
  );
  if (!permRes.ok) return { ok: false, error: "no-write-access" };
  const perm = permRes.data as Record<string, unknown> | null;
  const roleName = typeof perm?.role_name === "string" ? perm.role_name : "";
  const permLevel = typeof perm?.permission === "string" ? perm.permission : "";
  if (!WRITE_ROLES.has(roleName) && !WRITE_ROLES.has(permLevel)) {
    return { ok: false, error: "no-write-access" };
  }

  // Step 5: mint the narrow token for the caller.
  const tokenRes = await ghPost(fetcher, `/app/installations/${installationId}/access_tokens`, appJwt, {
    repositories: [repoName],
    permissions: { issues: "write", pull_requests: "write" },
  });
  if (!tokenRes.ok) return { ok: false, error: "github-error" };
  const tokenData = tokenRes.data as Record<string, unknown> | null;
  if (typeof tokenData?.token !== "string" || typeof tokenData?.expires_at !== "string") {
    return { ok: false, error: "github-error" };
  }

  return {
    ok: true,
    token: tokenData.token,
    expiresAt: tokenData.expires_at,
    login: "nekko-agent[bot]",
  };
}

/**
 * Registers `POST /v1/github/app-token` inside the authenticated scope.
 * The route is 404 when the `nekko-app` feature is off for the caller, and
 * entirely absent when `config` is undefined (App key not configured).
 */
export function registerGitHubApp(
  app: FastifyInstance,
  db: Db,
  features: Features,
  config: GitHubAppConfig,
  fetcher: FetchFn = fetch,
): void {
  app.register(async (scope) => {
    // Per caller (a digest of their bearer token, else their address), so one
    // device cannot use up everyone's mints. Devices cache a token for most of
    // its hour, so a working computer asks a few times an hour per repo.
    await scope.register(rateLimit, {
      max: 30,
      timeWindow: "1 minute",
      keyGenerator: (req) => {
        const auth = req.headers.authorization;
        return typeof auth === "string" && auth ? `t:${createHash("sha256").update(auth).digest("hex")}` : `ip:${clientIp(req)}`;
      },
    });

    scope.post("/v1/github/app-token", async (req, reply) => {
      const caller = await authenticate(db, req);
      if (!caller) return reply.code(401).send({ error: "unauthenticated" });

      // Feature gate (decision 0092): nekko-app must be on for this caller.
      // Any plan is accepted (Free included, per decision 0140).
      const { features: feats } = await featuresFor(db, features, caller.userId);
      if (!feats["nekko-app"]) return reply.code(404).send({ error: "not-found" });

      const body = req.body as { repo?: unknown; githubToken?: unknown } | undefined;
      if (typeof body?.repo !== "string" || !validRepo(body.repo)) {
        return reply.code(400).send({ error: "bad-repo", detail: "repo must be owner/name" });
      }
      const rawGithubToken = body.githubToken;
      if (typeof rawGithubToken !== "string" || rawGithubToken.length < 10 || rawGithubToken.length > 500) {
        return reply.code(400).send({ error: "bad-github-token" });
      }

      const slashIdx = body.repo.indexOf("/");
      const owner = body.repo.slice(0, slashIdx);
      const repoName = body.repo.slice(slashIdx + 1);

      const { rows: linked } = await db.query<{ github_user_id: string | number | null }>("select github_user_id from users where id = $1", [caller.userId]);
      const linkedId = linked[0]?.github_user_id;
      const result = await mintAppToken(config, rawGithubToken, owner, repoName, fetcher, linkedId == null ? null : Number(linkedId));

      if (!result.ok) {
        if (result.error === "not-installed") {
          return reply.code(404).send({ error: "not-installed", installUrl: result.installUrl });
        }
        if (result.error === "no-write-access") {
          return reply.code(403).send({ error: "no-write-access" });
        }
        // github-error: upstream problem; don't echo GitHub's response.
        return reply.code(502).send({ error: "github-error" });
      }

      // Audit: one row per mint with no token values.
      try {
        await db.query("insert into github_app_token_mints (user_id, repo) values ($1, $2)", [
          caller.userId,
          body.repo,
        ]);
      } catch {
        req.log.warn("github-app-token: audit insert failed");
      }

      return reply.code(200).send({ token: result.token, expiresAt: result.expiresAt, login: result.login });
    });
  });
}
