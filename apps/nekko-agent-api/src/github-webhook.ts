/**
 * Nekko App webhook inbox (decision 0168, phase 4).
 *
 * POST /hooks/github receives GitHub App `issue_comment` events:
 *   - HMAC-SHA256 over the raw body with NEKKO_GITHUB_APP_WEBHOOK_SECRET,
 *     compared in constant time.
 *   - 256 KB body cap (enforced before HMAC).
 *   - X-GitHub-Delivery UUID dedupe (table: github_webhook_deliveries).
 *   - `issue_comment.created` only; bots and edit events are ignored.
 *   - Parse with the TS port of parse_mention (same cases as the Rust tests).
 *   - Look the author up by github_user_id.
 *   - Write a row in pending_github_requests.
 *
 * The route is absent when NEKKO_GITHUB_APP_WEBHOOK_SECRET is not set.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "./db.js";
import type { GitHubAppConfig } from "./github-app.js";
import { makeInstallationToken } from "./github-app-util.js";

export interface WebhookConfig {
  /** Raw webhook secret from NEKKO_GITHUB_APP_WEBHOOK_SECRET. */
  secret: string;
  /** GitHub App config for minting installation tokens (eyes reaction). */
  appConfig: GitHubAppConfig;
}

/** Maximum webhook body size in bytes. */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;

/** GitHub delivery UUID format. */
const DELIVERY_RE = /^[0-9a-f-]{36}$/i;

// -------------------------------------------------------------------------
// parse_mention: TS port of crates/nekko-connectors/src/github.rs
// Same logic and test cases. Keep in sync with the Rust source.
// -------------------------------------------------------------------------

const MENTION_HANDLE = "nekko-agent";
const MENTION_COMMANDS = new Set(["review", "approve", "fix", "update", "help"]);
const MAX_MENTION_CHARS = 4_000;

export interface MentionRequest {
  command: string;
  text: string;
}

function capChars(s: string): string {
  if (s.length <= MAX_MENTION_CHARS) return s.trim();
  // Count Unicode code points, not UTF-16 units.
  const chars = [...s.trim()];
  return chars.length <= MAX_MENTION_CHARS ? s.trim() : chars.slice(0, MAX_MENTION_CHARS).join("");
}

/** `line` after a leading `@nekko-agent` or `@nekko-agent[bot]`, when the handle is a whole word. */
function stripHandle(line: string): string | undefined {
  if (!line.startsWith("@")) return undefined;
  const rest = line.slice(1);
  if (rest.length < MENTION_HANDLE.length) return undefined;
  if (rest.slice(0, MENTION_HANDLE.length).toLowerCase() !== MENTION_HANDLE) return undefined;
  let after = rest.slice(MENTION_HANDLE.length);
  if (after.startsWith("[bot]")) after = after.slice("[bot]".length);
  if (after.length === 0) return after;
  const first = after[0];
  if (first === " " || first === "\t" || first === "," || first === ":") return after;
  return undefined;
}

/** The first whitespace-delimited word and the trimmed remainder. */
function splitFirstWord(s: string): [string, string] {
  const t = s.trimStart();
  const ws = t.search(/\s/);
  if (ws < 0) return [t, ""];
  return [t.slice(0, ws), t.slice(ws).trim()];
}

/** Strip a leading `word` followed by whitespace or end of string. */
function stripWord(s: string, word: string): string | undefined {
  if (!s.startsWith(word)) return undefined;
  const after = s.slice(word.length);
  if (after.length === 0 || /\s/.test(after[0])) return after;
  return undefined;
}

/**
 * The request in a comment body, or undefined when it is not a request.
 * Mirrors the Rust parse_mention exactly.
 */
export function parseMention(body: string): MentionRequest | undefined {
  const lines = body.split("\n");
  const trimmed = body.trimStart();

  // /nekko <command> at the very start of the comment.
  const afterNekko = stripWord(trimmed, "/nekko");
  if (afterNekko !== undefined) {
    const [word, arg] = splitFirstWord(afterNekko);
    const command = word.toLowerCase();
    return MENTION_COMMANDS.has(command)
      ? { command, text: capChars(arg) }
      : { command: "help", text: "" };
  }

  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trimStart();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (fenced || t.startsWith(">")) continue;

    const after = stripHandle(t);
    if (after === undefined) continue;

    const firstLine = after.replace(/^[,:\s]+/, "").trimStart();
    // After stripping punctuation, split first word.
    const [word, arg] = splitFirstWord(firstLine);
    const command = word.toLowerCase();
    if (MENTION_COMMANDS.has(command)) {
      return { command, text: capChars(arg) };
    }

    // Question: the first line's text plus all remaining lines.
    const questionParts = [firstLine, ...lines.slice(i + 1)];
    const question = questionParts.join("\n").trim();
    return question
      ? { command: "ask", text: capChars(question) }
      : { command: "help", text: "" };
  }
  return undefined;
}

// -------------------------------------------------------------------------
// HMAC verification
// -------------------------------------------------------------------------

/** Constant-time HMAC-SHA256 verification of a GitHub webhook signature. */
export function verifySignature(secret: string, rawBody: Buffer, sigHeader: string): boolean {
  if (!sigHeader.startsWith("sha256=")) return false;
  const received = Buffer.from(sigHeader.slice("sha256=".length), "hex");
  if (received.length !== 32) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(received, expected);
}

// -------------------------------------------------------------------------
// Author associations that count as write access (mirrors the Rust side).
// -------------------------------------------------------------------------
const WRITE_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

// -------------------------------------------------------------------------
// Webhook route registration
// -------------------------------------------------------------------------

type FetchFn = typeof fetch;

export function registerWebhook(
  app: FastifyInstance,
  db: Db,
  config: WebhookConfig,
  fetcher: FetchFn = fetch,
): void {
  // Register in its own scope so the Buffer parser does not affect other routes.
  app.register(async (scope) => {
    // Parse the body as a raw Buffer so we can HMAC the original bytes.
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

    // A delivery counts as seen only once it was answered with success, so one
    // that failed can be redelivered. Handling one twice is harmless: the
    // request row is unique per repo and comment.
    scope.addHook("onSend", async (req, reply) => {
      const delivery = String(req.headers["x-github-delivery"] ?? "");
      if (reply.statusCode !== 200 || !DELIVERY_RE.test(delivery)) return;
      await db.query("insert into github_webhook_deliveries (delivery_id) values ($1) on conflict do nothing", [delivery]);
    });

    scope.post("/hooks/github", {
      // 256 KB hard cap per the spec; Fastify's bodyLimit applies before the handler.
      bodyLimit: WEBHOOK_BODY_LIMIT,
    }, async (req: FastifyRequest, reply: FastifyReply) => {
    // 1. HMAC verification over the raw bytes.
    const sig = String(req.headers["x-hub-signature-256"] ?? "");
    const rawBody = req.body as Buffer;
    if (!rawBody || !verifySignature(config.secret, rawBody, sig)) {
      return reply.code(401).send({ error: "invalid-signature" });
    }

    // 2. Delivery dedupe.
    const delivery = String(req.headers["x-github-delivery"] ?? "");
    if (!DELIVERY_RE.test(delivery)) {
      return reply.code(400).send({ error: "missing-delivery-id" });
    }
    const { rows: seen } = await db.query("select 1 from github_webhook_deliveries where delivery_id = $1", [delivery]);
    if (seen.length) {
      return reply.code(200).send({ ok: true, skipped: "duplicate" });
    }

    // 3. Parse the event.
    const event = String(req.headers["x-github-event"] ?? "");
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      return reply.code(400).send({ error: "bad-json" });
    }

    // Only handle issue_comment.created.
    if (event !== "issue_comment" || (payload.action as string) !== "created") {
      return reply.code(200).send({ ok: true, skipped: "event-not-handled" });
    }

    // Extract fields.
    const comment = (payload.comment ?? {}) as Record<string, unknown>;
    const issue = (payload.issue ?? {}) as Record<string, unknown>;
    const sender = (payload.sender ?? {}) as Record<string, unknown>;
    const installation = (payload.installation ?? {}) as Record<string, unknown>;
    const repo = (payload.repository ?? {}) as Record<string, unknown>;

    // 4. Ignore bots.
    if ((comment.user as Record<string, unknown> | null)?.type === "Bot") {
      return reply.code(200).send({ ok: true, skipped: "bot" });
    }
    if (sender.type === "Bot") {
      return reply.code(200).send({ ok: true, skipped: "bot" });
    }

    // 5. Write access check via author association.
    const association = String((comment.author_association ?? "") as string);
    if (!WRITE_ASSOCIATIONS.has(association)) {
      return reply.code(200).send({ ok: true, skipped: "no-write-access" });
    }

    // 6. Parse the mention.
    const body = String(comment.body ?? "");
    const mention = parseMention(body);
    if (!mention) {
      return reply.code(200).send({ ok: true, skipped: "no-mention" });
    }

    // 7. Extract identifiers.
    const commentUser = (comment.user ?? {}) as Record<string, unknown>;
    const authorId = Number(commentUser.id ?? 0);
    const authorLogin = String(commentUser.login ?? "");
    const commentId = String(comment.id ?? "");
    const htmlUrl = String(comment.html_url ?? "");
    const repoFullName = String(repo.full_name ?? "");
    const installationId = Number(installation.id ?? 0);

    if (!authorId || !commentId || !repoFullName || !installationId) {
      req.log.warn({ delivery }, "webhook: missing required fields");
      return reply.code(200).send({ ok: true, skipped: "missing-fields" });
    }

    // Extract issue/PR number.
    const issueNumber = Number(issue.number ?? 0);
    // GitHub issues and PRs share the same comment list; check pull_request field.
    const isPr = !!(issue.pull_request);

    // Build request payload (the contract defined in the brief).
    const requestPayload: Record<string, unknown> = {
      repo: repoFullName,
      number: issueNumber,
      isPr,
      commentId,
      command: mention.command,
      text: mention.text,
      author: authorLogin,
      authorId,
      authorAssociation: association,
      htmlUrl,
      isFork: false, // filled below for PRs
    };

    // 8. For PRs, fetch PR details (fork? sha? title? branch? base?).
    // We do this with the App JWT (no user token needed here).
    if (isPr) {
      try {
        const prDetails = await fetchPrDetails(
          config.appConfig,
          installationId,
          repoFullName,
          issueNumber,
          fetcher,
        );
        // GitHub did not say: treat it as a fork, so none of its code is checked out.
        if (prDetails) Object.assign(requestPayload, prDetails);
        else requestPayload.isFork = true;
      } catch (e) {
        req.log.warn({ err: e }, "webhook: could not fetch PR details; treating as fork");
        requestPayload.isFork = true;
      }
    }

    // 9. Look up the account by github_user_id.
    const { rows: users } = await db.query<{ id: string }>(
      "select id from users where github_user_id = $1",
      [authorId],
    );
    const requesterUserId = users[0]?.id ?? null;

    // 10. Upsert the pending request (idempotent: skip on duplicate comment_id+repo).
    try {
      await db.query(
        `insert into pending_github_requests
           (repo, comment_id, github_user_id, requester_user_id, installation_id, payload)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (repo, comment_id) do nothing`,
        [repoFullName, commentId, authorId, requesterUserId, installationId, JSON.stringify(requestPayload)],
      );
    } catch (e) {
      req.log.error({ err: e }, "webhook: failed to insert pending request");
      return reply.code(500).send({ error: "internal" });
    }

    return reply.code(200).send({ ok: true });
    }); // end scope.post
  }); // end app.register
}

// -------------------------------------------------------------------------
// PR details fetch (using App installation token)
// -------------------------------------------------------------------------

interface PrDetails {
  isFork: boolean;
  prAuthorAssociation: string;
  title?: string;
  sha?: string;
  branch?: string;
  base?: string;
}

async function fetchPrDetails(
  appConfig: GitHubAppConfig,
  installationId: number,
  repo: string,
  prNumber: number,
  fetcher: FetchFn,
): Promise<PrDetails | undefined> {
  const token = await makeInstallationToken(appConfig, installationId, repo, {
    pull_requests: "read",
    metadata: "read",
  }, fetcher);
  if (!token) return undefined;

  const res = await fetcher(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) return undefined;
  const pr = await res.json() as Record<string, unknown>;
  const baseRepoFull = (((pr.base as Record<string, unknown>)?.repo as Record<string, unknown>)?.full_name as string) ?? null;
  const headRepoFull = (((pr.head as Record<string, unknown>)?.repo as Record<string, unknown>)?.full_name as string) ?? null;
  return {
    isFork: headRepoFull === null || headRepoFull !== baseRepoFull,
    prAuthorAssociation: String(pr.author_association ?? ""),
    title: String(pr.title ?? ""),
    sha: String(((pr.head as Record<string, unknown>)?.sha as string) ?? ""),
    branch: String(((pr.head as Record<string, unknown>)?.ref as string) ?? ""),
    base: String(((pr.base as Record<string, unknown>)?.ref as string) ?? ""),
  };
}
