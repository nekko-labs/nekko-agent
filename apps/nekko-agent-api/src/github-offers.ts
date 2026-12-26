/**
 * Nekko App routing and offers API (decision 0168, phase 4).
 *
 * Routes for the requester's devices:
 *   GET  /v1/nekko-app/offers          long-poll for new requests
 *   POST /v1/nekko-app/offers/:id/accept
 *   POST /v1/nekko-app/offers/:id/heartbeat
 *   POST /v1/nekko-app/offers/:id/done
 *
 * Routes for account identity:
 *   GET    /v1/account/github           show linked GitHub identity
 *   DELETE /v1/account/github           unlink
 *
 * Resume route:
 *   GET  /v1/nekko-app/resume?r=<token>
 *
 * Routing logic:
 *   - Only devices of the account that linked github_user_id matching the
 *     comment author are offered the request.
 *   - Only the repos they registered (the `repos` query param) are matched.
 *   - Idle devices (idle=1) are preferred; among equals, least recently offered.
 *   - Eyes reaction is posted by the bot when an offer is made (claims the comment).
 *   - Missed accept (15 s) or lapsed lease: re-offer to next waiting device.
 *   - After 3 attempts: state -> failed; daily reply sweep picks it up.
 *
 * NOTE: The in-process waiter map is per API machine. Scaling out would need
 * the waiter map on a shared store (e.g. the relay) or SSE fans. Noted as a
 * known limitation per the brief.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { authenticate } from "./auth.js";
import type { Db } from "./db.js";
import type { Features } from "./features.js";
import { featuresFor } from "./features.js";
import type { GitHubAppConfig } from "./github-app.js";
import { hasEyesReaction, makeInstallationToken, postComment, postEyesReaction, quietMentions } from "./github-app-util.js";
import type { WebhookConfig } from "./github-webhook.js";

export type FetchFn = typeof fetch;

// -------------------------------------------------------------------------
// Resume token (HMAC-SHA256 over JSON, 24 h expiry)
// -------------------------------------------------------------------------

const RESUME_TOKEN_VERSION = "r1";

export interface ResumePayload {
  v: string;
  id: number; // pending request id
  exp: number; // Unix seconds
}

function makeResumeToken(secret: string, requestId: number): string {
  const exp = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const payload: ResumePayload = { v: RESUME_TOKEN_VERSION, id: requestId, exp };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyResumeToken(secret: string, token: string): ResumePayload | null {
  const dot = token.lastIndexOf(".");
  if (dot < 0) return null;
  const data = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(createHmac("sha256", secret).update(data).digest("base64url"));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as ResumePayload;
    if (payload.v !== RESUME_TOKEN_VERSION) return null;
    if (Math.floor(Date.now() / 1000) > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// -------------------------------------------------------------------------
// In-process waiter map (one API machine; noted in the doc comment above)
// -------------------------------------------------------------------------

interface Waiter {
  deviceId: string;
  userId: string;
  repos: Set<string>; // repos this computer watches
  idle: boolean; // no chat replying, no keyboard activity
  since: number; // Date.now() when registered; for LRU
  lastOffered: number; // Date.now() when last given an offer (0 = never)
  resolve: (offerId: number | null) => void;
  /** Ends this wait because the same device started a newer one. */
  replaced: () => void;
}

const waiters = new Map<string, Waiter>(); // key: deviceId

function addWaiter(w: Waiter): void {
  // Replace any prior waiter for the same device, and answer it so its connection ends.
  const prior = waiters.get(w.deviceId);
  waiters.set(w.deviceId, w);
  prior?.replaced();
}

function removeWaiter(deviceId: string): void {
  waiters.delete(deviceId);
}

/** Pick the best waiting device for a request on `repo` belonging to `userId`. */
function pickWaiter(userId: string, repo: string): Waiter | undefined {
  const candidates = [...waiters.values()].filter(
    (w) => w.userId === userId && w.repos.has(repo),
  );
  if (!candidates.length) return undefined;
  // Idle first; among equals least recently offered.
  candidates.sort((a, b) => {
    const idleDiff = Number(b.idle) - Number(a.idle);
    if (idleDiff !== 0) return idleDiff;
    return a.lastOffered - b.lastOffered;
  });
  return candidates[0];
}

// -------------------------------------------------------------------------
// Routing: called after a pending request is inserted (from webhook handler
// and from the resume route).
// -------------------------------------------------------------------------

const OFFER_TIMEOUT_MS = 15_000; // 15 s to accept
const LEASE_MS = 90_000; // 90 s lease
const MAX_ATTEMPTS = 3;

interface PendingRequestRow {
  id: number;
  repo: string;
  comment_id: string;
  github_user_id: number;
  requester_user_id: string | null;
  installation_id: number;
  payload: unknown;
  state: string;
  attempts: number;
  created_at: Date;
}

/**
 * Try to route a pending request to a waiting device.
 * Also called by the missed-accept re-try loop.
 */
export async function routeRequest(
  db: Db,
  appConfig: GitHubAppConfig,
  row: PendingRequestRow,
  fetcher: FetchFn = fetch,
): Promise<void> {
  if (row.attempts >= MAX_ATTEMPTS) {
    // Mark failed; the daily-reply sweep handles it.
    await db.query(
      "update pending_github_requests set state = 'failed', updated_at = now() where id = $1",
      [row.id],
    );
    return;
  }

  if (!row.requester_user_id) return; // no linked account; leave for the daily reply

  const waiter = pickWaiter(row.requester_user_id, row.repo);
  if (!waiter) return; // no waiting device; daily reply handles it

  // Mark offered.
  const offerExpires = new Date(Date.now() + OFFER_TIMEOUT_MS);
  const updated = await db.query(
    `update pending_github_requests
       set state = 'offered', offered_to = $2, offer_expires_at = $3,
           attempts = attempts + 1, updated_at = now()
       where id = $1 and state in ('waiting','offered')
       returning id`,
    [row.id, waiter.deviceId, offerExpires],
  );
  if (!updated.rows.length) return; // raced with another update

  void claimWithEyes(appConfig, row, fetcher);

  // Notify the waiter.
  waiter.lastOffered = Date.now();
  removeWaiter(waiter.deviceId);
  waiter.resolve(row.id);

  // Schedule the missed-accept check.
  setTimeout(async () => {
    const { rows } = await db.query<PendingRequestRow>(
      "select * from pending_github_requests where id = $1",
      [row.id],
    );
    const current = rows[0];
    if (!current || current.state !== "offered") return;
    // Offer was missed; re-offer.
    await db.query(
      "update pending_github_requests set state = 'waiting', offer_expires_at = null, updated_at = now() where id = $1 and state = 'offered'",
      [row.id],
    );
    await routeRequest(db, appConfig, { ...current, state: "waiting" }, fetcher);
  }, OFFER_TIMEOUT_MS + 500);
}

/**
 * Link the GitHub identity Supabase Auth recorded for an account (never one a
 * client sent), then hand that person's waiting requests to the account, so
 * the next poll from one of their computers picks them up. This is how a
 * sign-in "resumes" a request (decision 0168). A GitHub id already linked to
 * another account is left there.
 */
export async function linkGithubIdentity(db: Db, userId: string, github: { id: number; login: string | null }): Promise<void> {
  await db
    .query(
      `update users set github_user_id = $1, github_login = $2, updated_at = now()
         where id = $3 and (github_user_id is null or github_user_id = $1)`,
      [github.id, github.login, userId],
    )
    .catch(() => {}); // unique index: another account holds this GitHub id
  await db.query(
    `update pending_github_requests
        set requester_user_id = $1, state = 'waiting', attempts = 0, updated_at = now()
      where github_user_id = $2
        and requester_user_id is null
        and state in ('waiting', 'failed')
        and created_at > now() - interval '24 hours'
        and exists (select 1 from users where id = $1 and github_user_id = $2)`,
    [userId, github.id],
  );
}

/**
 * The bot's eyes reaction on the request's comment: says it was picked up, and
 * keeps the requester's own polling computer from answering it too.
 * Best-effort; the offer goes ahead either way.
 */
async function claimWithEyes(appConfig: GitHubAppConfig, row: PendingRequestRow, fetcher: FetchFn): Promise<void> {
  try {
    const payload = row.payload as Record<string, unknown>;
    const token = await makeInstallationToken(appConfig, row.installation_id, row.repo, { issues: "write" }, fetcher);
    if (token) await postEyesReaction(token, row.repo, String(payload.commentId ?? row.comment_id), fetcher);
  } catch (e) {
    console.error("github-offers: eyes reaction failed", e instanceof Error ? e.message : e);
  }
}

/** A request someone already picked up: an eyes reaction on its comment, by anyone. */
async function alreadyClaimed(appConfig: GitHubAppConfig, row: PendingRequestRow, fetcher: FetchFn): Promise<boolean> {
  try {
    const token = await makeInstallationToken(appConfig, row.installation_id, row.repo, { issues: "read" }, fetcher);
    if (!token) return false;
    const payload = row.payload as Record<string, unknown>;
    return await hasEyesReaction(token, row.repo, String(payload.commentId ?? row.comment_id), fetcher);
  } catch {
    return false;
  }
}

// -------------------------------------------------------------------------
// Daily-reply sweep (called on a timer from index.ts)
// -------------------------------------------------------------------------

const GRACE_MS = 3 * 60_000; // 3 minutes before we give up and reply

/** The public base URL for the API, for resume links. */
let _publicUrl = "https://nekko-agent-api.fly.dev";
export function setPublicUrl(url: string): void { _publicUrl = url; }

export async function sweepDailyReplies(
  db: Db,
  webhookConfig: WebhookConfig,
  fetcher: FetchFn = fetch,
): Promise<void> {
  // A lease that lapsed (the computer went away mid-run): back to waiting, so
  // the person's next waiting computer picks it up.
  await db.query(
    `update pending_github_requests
       set state = 'waiting', offered_to = null, lease_until = null, updated_at = now()
       where state = 'leased' and lease_until < now()`,
  );

  // Requests nobody picked up within the grace period, not yet replied to.
  const { rows } = await db.query<PendingRequestRow>(
    `select * from pending_github_requests
       where state in ('waiting','failed')
         and hinted_at is null
         and created_at < now() - interval '3 minutes'
         and created_at > now() - interval '24 hours'
       order by created_at
       limit 20`,
  );

  for (const row of rows) {
    const payload = row.payload as Record<string, unknown>;
    const githubUserId = Number(row.github_user_id);
    const issueNumber = Number(payload.number ?? 0);
    if (!issueNumber) continue;
    // Their own polling computer answered it: nothing to say.
    if (await alreadyClaimed(webhookConfig.appConfig, row, fetcher)) {
      await db.query("update pending_github_requests set state = 'done', updated_at = now() where id = $1", [row.id]);
      continue;
    }

    // Check daily reply limit.
    const { rows: replied } = await db.query(
      `select 1 from github_daily_reply_log
         where github_user_id = $1 and replied_at > now() - interval '24 hours'`,
      [githubUserId],
    );
    if (replied.length) {
      // Already told today; don't look at this one again.
      await db.query("update pending_github_requests set hinted_at = now() where id = $1", [row.id]);
      continue;
    }

    // Build the reply.
    const resumeToken = makeResumeToken(webhookConfig.secret, row.id);
    const resumeUrl = `${_publicUrl}/v1/nekko-app/resume?r=${encodeURIComponent(resumeToken)}`;
    const docsUrl = "https://nekkoagent.com/docs/automations#answer-nekko-agent";
    const replyBody = quietMentions(
      `Hi! To have Nekko Agent answer your question, you can:\n\n` +
      `- [Set up Nekko Cloud](${resumeUrl}) and it will route to one of your computers\n` +
      `- [Answer from your own computer](${docsUrl}) by turning on the Answer @​nekko-agent automation in Nekko Agent\n\n` +
      `I'll keep this request for 24 hours.`,
    );

    // Mint an installation token and post the reply.
    try {
      const token = await makeInstallationToken(
        webhookConfig.appConfig,
        row.installation_id,
        row.repo,
        { issues: "write", pull_requests: "write" },
        fetcher,
      );
      if (!token) continue;
      const posted = await postComment(token, row.repo, issueNumber, replyBody, fetcher);
      if (!posted) continue;
    } catch {
      continue;
    }

    // Record the reply.
    await db.query(
      "insert into github_daily_reply_log (github_user_id) values ($1)",
      [githubUserId],
    );

    // Keep it waiting (signing in with GitHub can still send it to a computer
    // within the day), but never reply about it again.
    await db.query(
      "update pending_github_requests set hinted_at = now(), state = 'waiting', updated_at = now() where id = $1",
      [row.id],
    );
  }

  // Also sweep expired leases: move back to waiting so routeRequest retries.
  await db.query(
    `update pending_github_requests
       set state = 'waiting', offer_expires_at = null, offered_to = null, updated_at = now()
       where state = 'offered' and offer_expires_at < now()`,
  );

  // Expire requests older than 24 h.
  await db.query(
    `update pending_github_requests
       set state = 'expired', updated_at = now()
       where state in ('waiting','offered') and created_at < now() - interval '24 hours'`,
  );
}

// -------------------------------------------------------------------------
// Route registration
// -------------------------------------------------------------------------

/** The offer id in the path, or null when it could not be one. */
function offerIdOf(params: unknown): number | null {
  const { id } = params as { id: string };
  return /^[1-9]\d{0,14}$/.test(id) ? Number(id) : null;
}

export function registerGithubOffers(
  app: FastifyInstance,
  db: Db,
  features: Features,
  webhookConfig: WebhookConfig,
  fetcher: FetchFn = fetch,
): void {
  const appConfig = webhookConfig.appConfig;

  // ---- GET /v1/nekko-app/offers ----
  // Long-poll: holds up to `wait` seconds (cap 30). Answers 204 (nothing) or
  // 200 { offerId, acceptBy, request }. The `repos` and `idle` params register
  // the caller as a waiter.
  app.get("/v1/nekko-app/offers", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!caller.deviceId) return reply.code(400).send({ error: "no-device" });

    const { features: feats } = await featuresFor(db, features, caller.userId);
    if (!feats["nekko-app"]) return reply.code(404).send({ error: "not-found" });

    const query = req.query as Record<string, string>;
    const rawWait = Number(query.wait ?? 25);
    const waitSecs = Math.min(Math.max(rawWait, 0), 30);
    const rawRepos = String(query.repos ?? "");
    const repoSet = new Set(rawRepos.split(",").map((r) => r.trim()).filter(Boolean));
    const idle = query.idle === "1";

    // A request of this person's for one of this computer's repos that is
    // already waiting (it came in while no computer was waiting, or the person
    // has just linked GitHub): offer the oldest one now, unless someone
    // (their own polling computer) has picked it up meanwhile.
    const { rows: pending } = await db.query<PendingRequestRow>(
      `select * from pending_github_requests
         where requester_user_id = $1
           and state = 'waiting'
           and repo = any($2::text[])
           and attempts < $3
           and created_at > now() - interval '24 hours'
         order by created_at
         limit 5`,
      [caller.userId, [...repoSet], MAX_ATTEMPTS],
    );
    for (const existing of pending) {
      if (await alreadyClaimed(appConfig, existing, fetcher)) {
        await db.query("update pending_github_requests set state = 'done', updated_at = now() where id = $1 and state = 'waiting'", [existing.id]);
        continue;
      }
      const offerExpires = new Date(Date.now() + OFFER_TIMEOUT_MS);
      const taken = await db.query(
        `update pending_github_requests
           set state = 'offered', offered_to = $2, offer_expires_at = $3,
               attempts = attempts + 1, updated_at = now()
           where id = $1 and state = 'waiting'
           returning id`,
        [existing.id, caller.deviceId, offerExpires],
      );
      if (!taken.rows.length) continue; // another computer of theirs got it first
      void claimWithEyes(appConfig, existing, fetcher);
      return reply.code(200).send({ offerId: existing.id, acceptBy: offerExpires.toISOString(), request: existing.payload });
    }

    // No work right now; set up long-poll.
    if (waitSecs <= 0) return reply.code(204).send();

    return new Promise<void>((resolve) => {
      const waiter: Waiter = {
        deviceId: caller.deviceId!,
        userId: caller.userId,
        repos: repoSet,
        idle,
        since: Date.now(),
        lastOffered: 0,
        resolve: (offerId) => {
          if (offerId === null) {
            reply.code(204).send();
          } else {
            // Fetch the offer row.
            db.query<PendingRequestRow>(
              "select * from pending_github_requests where id = $1",
              [offerId],
            ).then(({ rows }) => {
              const offered = rows[0];
              if (!offered) { reply.code(204).send(); return; }
              const acceptBy = new Date(Date.now() + OFFER_TIMEOUT_MS).toISOString();
              reply.code(200).send({
                offerId,
                acceptBy,
                request: offered.payload,
              });
            }).catch(() => reply.code(204).send());
          }
          resolve();
        },
        // An error, not a 204: two clients on one device would otherwise replace each other without pause.
        replaced: () => {
          reply.code(409).send({ error: "replaced" });
          resolve();
        },
      };
      addWaiter(waiter);

      // Timeout: send 204 and clean up.
      setTimeout(() => {
        if (waiters.get(caller.deviceId!)?.resolve === waiter.resolve) {
          removeWaiter(caller.deviceId!);
          reply.code(204).send();
          resolve();
        }
      }, waitSecs * 1000);
    });
  });

  // ---- POST /v1/nekko-app/offers/:id/accept ----
  app.post("/v1/nekko-app/offers/:id/accept", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!caller.deviceId) return reply.code(400).send({ error: "no-device" });

    const { features: feats } = await featuresFor(db, features, caller.userId);
    if (!feats["nekko-app"]) return reply.code(404).send({ error: "not-found" });

    const id = offerIdOf(req.params);
    if (!id) return reply.code(400).send({ error: "bad-id" });

    const leaseUntil = new Date(Date.now() + LEASE_MS);
    const { rows } = await db.query<{ id: number }>(
      `update pending_github_requests
         set state = 'leased', lease_until = $2, updated_at = now()
         where id = $1
           and offered_to = $3
           and state = 'offered'
           and (offer_expires_at is null or offer_expires_at > now())
         returning id`,
      [id, leaseUntil, caller.deviceId],
    );
    if (!rows.length) return reply.code(409).send({ error: "offer-expired-or-not-yours" });

    return reply.code(200).send({ leaseUntil: leaseUntil.toISOString() });
  });

  // ---- POST /v1/nekko-app/offers/:id/heartbeat ----
  app.post("/v1/nekko-app/offers/:id/heartbeat", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!caller.deviceId) return reply.code(400).send({ error: "no-device" });

    const id = offerIdOf(req.params);
    if (!id) return reply.code(400).send({ error: "bad-id" });
    const leaseUntil = new Date(Date.now() + LEASE_MS);
    const { rows } = await db.query<{ id: number }>(
      `update pending_github_requests
         set lease_until = $2, updated_at = now()
         where id = $1 and offered_to = $3 and state = 'leased'
         returning id`,
      [id, leaseUntil, caller.deviceId],
    );
    if (!rows.length) return reply.code(409).send({ error: "not-leased" });

    return reply.code(200).send({ leaseUntil: leaseUntil.toISOString() });
  });

  // ---- POST /v1/nekko-app/offers/:id/done ----
  app.post("/v1/nekko-app/offers/:id/done", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    if (!caller.deviceId) return reply.code(400).send({ error: "no-device" });

    const id = offerIdOf(req.params);
    if (!id) return reply.code(400).send({ error: "bad-id" });
    const body = (req.body ?? {}) as { status?: unknown; error?: unknown };
    const status = String(body.status ?? "answered");
    const finalState = status === "failed" ? "failed" : "done";

    await db.query(
      `update pending_github_requests
         set state = $2, updated_at = now()
         where id = $1 and offered_to = $3 and state in ('leased','offered')`,
      [id, finalState, caller.deviceId],
    );

    return reply.code(200).send({ ok: true });
  });

  // ---- GET /v1/nekko-app/resume?r=<token> ----
  // The "Set up Nekko Cloud" link in the daily reply. It links nothing and
  // routes nothing: the reply is public, so anyone can open it. Signing in to
  // Nekko Agent with GitHub links the person's own, Supabase-verified GitHub
  // identity, and that hands their waiting requests to their computers
  // (`linkGithubIdentity`). This page only says how, and what is waiting.
  app.get("/v1/nekko-app/resume", async (req, reply) => {
    const query = req.query as Record<string, string>;
    const payload = verifyResumeToken(webhookConfig.secret, query.r ?? "");
    const page = (title: string, body: string) => reply.code(200).type("text/html; charset=utf-8").send(htmlPage(title, body));
    if (!payload) {
      return reply.code(400).type("text/html; charset=utf-8").send(
        htmlPage("Link expired", "<p>This link has expired. A request is kept for 24 hours from when it was made; mention @&#8203;nekko-agent again to ask again.</p>"),
      );
    }
    const { rows } = await db.query<PendingRequestRow>("select * from pending_github_requests where id = $1", [payload.id]);
    const pending = rows[0];
    if (!pending || !["waiting", "failed", "offered", "leased"].includes(pending.state)) {
      return page("Already handled", "<p>This request was already answered or has expired.</p>");
    }
    const repo = escapeHtml(pending.repo);
    return page(
      "Answer from your computers",
      `<p>Your request on <b>${repo}</b> is waiting for one of your computers, for up to 24 hours.</p>` +
        "<ol>" +
        `<li><a href="https://nekkoagent.com/download">Install Nekko Agent</a> on a computer that has a clone of ${repo}.</li>` +
        "<li>Sign in to Nekko Cloud there with <b>GitHub</b> (Settings, then Sync). That links your GitHub account, and nobody else can.</li>" +
        `<li>Turn on <b>Answer @&#8203;nekko-agent</b> for ${repo} (Automations, then New scheduled task).</li>` +
        "</ol>" +
        "<p>As soon as that computer is on, it picks this request up and answers on GitHub.</p>",
    );
  });

  // ---- GET /v1/account/github ----
  app.get("/v1/account/github", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });

    const { rows } = await db.query<{ github_user_id: number | null; github_login: string | null }>(
      "select github_user_id, github_login from users where id = $1",
      [caller.userId],
    );
    const row = rows[0];
    if (!row?.github_user_id) return reply.code(200).send({ linked: false });
    return reply.code(200).send({
      linked: true,
      githubUserId: row.github_user_id,
      githubLogin: row.github_login,
    });
  });

  // ---- DELETE /v1/account/github ----
  app.delete("/v1/account/github", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });

    await db.query(
      "update users set github_user_id = null, github_login = null, updated_at = now() where id = $1",
      [caller.userId],
    );
    return reply.code(204).send();
  });
}

// -------------------------------------------------------------------------
// Route that handles incoming requests from the webhook and routes them
// (called after the webhook handler inserts the row).
// -------------------------------------------------------------------------

/**
 * Called from server.ts after a pending request is inserted by the webhook.
 * Looks up the pending request by repo+comment_id and tries to route it.
 */
export async function tryRouteNewRequest(
  db: Db,
  appConfig: GitHubAppConfig,
  repo: string,
  commentId: string,
  fetcher: FetchFn = fetch,
): Promise<void> {
  const { rows } = await db.query<PendingRequestRow>(
    "select * from pending_github_requests where repo = $1 and comment_id = $2",
    [repo, commentId],
  );
  const row = rows[0];
  if (!row || row.state !== "waiting") return;
  await routeRequest(db, appConfig, row, fetcher);
}

// -------------------------------------------------------------------------
// Simple HTML page helpers (for the resume flow)
// -------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title} - Nekko Cloud</title>
<style>body{font-family:system-ui,sans-serif;max-width:500px;margin:4rem auto;padding:0 1rem}a{color:#2563eb}</style>
</head>
<body><h1>${title}</h1>${body}</body>
</html>`;
}

// Export the token helpers for tests.
export { makeResumeToken };
