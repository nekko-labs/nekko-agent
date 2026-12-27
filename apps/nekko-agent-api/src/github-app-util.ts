/**
 * Utilities for minting GitHub App installation tokens without requiring a
 * user's GitHub token (unlike mintAppToken in github-app.ts, which needs
 * the user's token for the write-access check).
 *
 * Used by the webhook handler and the offers router to post reactions and
 * comments as `nekko-agent[bot]`.
 */

import { createSign } from "node:crypto";
import type { GitHubAppConfig } from "./github-app.js";

const GITHUB_API = "https://api.github.com";
type FetchFn = typeof fetch;

/** Build a 10-minute GitHub App JWT (same algorithm as github-app.ts). */
export function makeAppJwt(config: GitHubAppConfig): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: config.clientId })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(config.privateKey, "base64url");
  return `${unsigned}.${sig}`;
}

/**
 * Mint an installation token narrowed to one repo ("owner/name") and the given permissions.
 * Returns the token string, or null on failure.
 */
export async function makeInstallationToken(
  config: GitHubAppConfig,
  installationId: number,
  repo: string,
  permissions: Record<string, string>,
  fetcher: FetchFn = fetch,
): Promise<string | null> {
  const jwt = makeAppJwt(config);
  const res = await fetcher(`${GITHUB_API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ repositories: [repo.slice(repo.indexOf("/") + 1)], permissions }),
  });
  if (!res.ok) return null;
  const data = await res.json() as Record<string, unknown>;
  return typeof data.token === "string" ? data.token : null;
}

/**
 * Post an `eyes` reaction to an issue comment as the bot.
 * Returns true when the reaction was newly created (HTTP 201).
 */
export async function postEyesReaction(
  token: string,
  repo: string,
  commentId: string,
  fetcher: FetchFn = fetch,
): Promise<boolean> {
  const res = await fetcher(
    `${GITHUB_API}/repos/${repo}/issues/comments/${commentId}/reactions`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: "eyes" }),
    },
  );
  return res.status === 201;
}

/**
 * Post a comment to an issue or PR.
 */
/** Whether anyone has put an eyes reaction on the comment (someone picked it up). */
export async function hasEyesReaction(
  token: string,
  repo: string,
  commentId: string,
  fetcher: FetchFn = fetch,
): Promise<boolean> {
  const res = await fetcher(`${GITHUB_API}/repos/${repo}/issues/comments/${commentId}/reactions?content=eyes&per_page=1`, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) return false;
  const list = (await res.json().catch(() => [])) as unknown;
  return Array.isArray(list) && list.length > 0;
}

export async function postComment(
  token: string,
  repo: string,
  issueNumber: number,
  body: string,
  fetcher: FetchFn = fetch,
): Promise<boolean> {
  const res = await fetcher(
    `${GITHUB_API}/repos/${repo}/issues/${issueNumber}/comments`,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ body }),
    },
  );
  return res.ok;
}

/**
 * Zero-width space after `@` to prevent GitHub from notifying mentioned users.
 * Mirrors quiet_mentions in crates/nekko-connectors/src/github.rs.
 */
export function quietMentions(text: string): string {
  let out = "";
  let prev: string | undefined;
  for (const c of text) {
    out += c;
    const startsWord = !prev || !/[\w`]/.test(prev);
    if (c === "@" && startsWord) {
      out += "​";
    }
    prev = c;
  }
  return out;
}
