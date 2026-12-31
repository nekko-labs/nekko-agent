import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { registerConnectorOAuth, type ConnectorOAuthOptions } from "./connector-oauth.js";
import { registerAccount, type SignInConfig } from "./account.js";
import { registerAccountManagement, type AccountManagementOptions } from "./account-management.js";
import { registerBilling, StripeProvider, type Stripe } from "./billing.js";
import type { BillingProvider } from "./billing-provider.js";
import { accountGateFrom } from "./auth.js";
import { clientIp } from "./client-ip.js";
import { type PasskeyConfig, registerPasskeys } from "./passkeys.js";
import { DEFAULT_STAFF_EMAILS, type Feature, type Features, registerFeatures } from "./features.js";
import type { Alert } from "./alerts.js";
import type { Db } from "./db.js";
import { registerDonations } from "./donations.js";
import { registerFeedback, type ScreenshotLimit } from "./feedback.js";
import { registerPluginInstalls, type PluginInstallsOptions } from "./plugin-installs.js";
import { registerMachines, type MachinesOptions } from "./machines.js";
import { sendBetaWelcome } from "./emails/beta-welcome.js";
import { alreadyConfirmed, confirmSignup, confirmTokenList, confirmTokenValid, sendConfirmation, unsubscribe, unsubscribeTokenKnown, type Mailer } from "./confirmations.js";
import { PAGE_POLICY } from "./page-policy.js";
import { confirmedPage, confirmingPage, expiredPage, signupPagePolicy, unknownLinkPage, unsubscribedPage, unsubscribePage } from "./signup-pages.js";
import { isSuppressed } from "./retention.js";
import { confirmIfKnown, parseSignup, recordSignup } from "./signups.js";
import type { DeleteAuthUser } from "./supabase.js";
import { registerHypergate } from "./hypergate.js";
import { MAX_FRAME_BYTES as MAX_SOCKET_FRAME, registerHypergateBridge, type HypergateBridgeOptions } from "./hypergate-bridge.js";
import { registerFleet } from "./fleet.js";
import { registerPrivacyCases } from "./privacy-cases.js";
import { type OrgLimits, registerOrgs } from "./orgs.js";
import { registerRelay, type RelayOptions } from "./relay.js";
import { registerRunners, type RunnersOptions } from "./runners.js";
import { registerBlobs } from "./blobs.js";
import { FolderBlobStore } from "./blob-store.js";
import { type Leader, passToLeader } from "./leader.js";
import type { LiveLimits } from "./share-live.js";
import { registerShares } from "./shares.js";
import { Presence, registerPresence } from "./presence.js";
import type { RelayPresence } from "./relay-presence.js";
import { registerSync } from "./sync.js";
import { BusyError, budgetForMachine, MemoryGate, registerMemoryGate } from "./memory-gate.js";
import { type GitHubAppConfig, registerGitHubApp } from "./github-app.js";
import { registerWebhook, type WebhookConfig } from "./github-webhook.js";
import { registerGithubOffers, setPublicUrl } from "./github-offers.js";
import { type LifecycleSink, noLifecycleSink } from "./lifecycle-events.js";
import { registerTeamDashboard, type TeamDashboardOptions } from "./team-dashboard.js";
import type { PushEvent } from "./push.js";

export interface ServerOptions {
  db: Db;
  /** Origins allowed to call the API from a browser, e.g. https://nekkoagent.com. */
  allowedOrigins: string[];
  /** Signups per IP per window before 429. */
  rateLimit?: { max: number; windowMs: number };
  /** Sync requests per IP per window before 429 (token checks included). */
  syncRateLimit?: { max: number; windowMs: number };
  /** Supabase Auth sign-in; without it the /v1/auth routes answer 503. */
  hostedShares?: boolean;
  signIn?: SignInConfig;
  /** Passkeys for the account (#4646); without it the passkey routes are absent and /v1/auth/config says so. */
  passkeys?: PasskeyConfig;
  /** Sign-in exchanges per IP per window before 429. */
  authRateLimit?: { max: number; windowMs: number };
  /** Donations per IP per window before 429. */
  donationRateLimit?: { max: number; windowMs: number };
  /** Feedback notes per IP per window before 429. */
  feedbackRateLimit?: { max: number; windowMs: number };
  /** Plugin install counts (#4931); tests pass the catalog's ids. */
  pluginInstalls?: PluginInstallsOptions;
  /** Feedback notes with screenshots per IP per window, and uploads at once, before 429 or 503. */
  feedbackScreenshotLimit?: ScreenshotLimit;
  /** Nekko Cloud machines (decision 0017); without it the /v1/machines routes are absent. */
  machines?: MachinesOptions;
  /** Experimental user-owned computer discovery. No execution or automatic pairing. */
  fleetEnabled?: boolean;
  /** Organizations and their shared computer fleet (decision 0086); without it the /v1/orgs routes are absent. */
  orgsEnabled?: boolean;
  /** Lower-case emails; when non-empty only these accounts may create orgs, accept invites or use the org fleet. */
  orgsAllowedEmails?: string[];
  /** People and computers one org may hold; 5,000 of each by default. */
  orgLimits?: Partial<OrgLimits>;
  /**
   * Account gate (issue #2932): when either list is non-empty only accounts
   * with a proven email in them may sign in or use a token. Lower-case.
   * Unrelated to staffEmails, which only switches unreleased features on.
   */
  accountsAllowedDomains?: string[];
  accountsAllowedEmails?: string[];
  /**
   * Explicit sign-up mode for Nekko Cloud (Floop #4628). "waitlist" shows
   * Coming soon and collects emails; "open" allows sign-up for any new email.
   * When unset the service defaults to "waitlist" so it is safe to deploy
   * without env-var changes: set NEKKO_CLOUD_SIGNUP_MODE=open to open sign-up.
   */
  cloudSignupMode?: "waitlist" | "open";
  /** Stripe plans and billing (issue #2724); without it the /v1/billing routes are absent. */
  stripe?: Stripe;
  /** Self-serve account management (Floop #4585): closure hook and machine teardown. */
  accountManagement?: AccountManagementOptions;
  /**
   * Simulated billing provider (NEKKO_BILLING_PROVIDER=simulated). Takes precedence over
   * `stripe` when both are set, so tests and development can use simulated mode regardless
   * of whether Stripe keys are present.
   */
  billingProvider?: BillingProvider;
  /** Nekko Cloud Relay tickets (decision 0116); without it the /v1/relay routes are absent. */
  relay?: RelayOptions;
  /** CI runner presence and the Cloud picker (decision 0064); tests pass a clock and keys. */
  runners?: RunnersOptions;
  /** Lower-case emails of Nekko team accounts, who switch unreleased features on. Defaults to DEFAULT_STAFF_EMAILS. */
  staffEmails?: string[];
  privacyReviewers?: string[];
  /** Sends signup confirmation emails; without it signups still save and the email is skipped. */
  mailer?: Mailer;
  /** This service's public origin, for the links in emails. */
  publicUrl?: string;
  /** Deletes the Supabase Auth user when an account is deleted; without it the deletion waits for the retry. */
  deleteAuthUser?: DeleteAuthUser;
  /** Called on every 5xx answer (ALERT_EMAIL); summaries carry no request data. */
  alert?: Alert;
  /**
   * Request queueing by memory (#3342). Defaults to this machine's memory less
   * the idle process; `false` turns it off.
   */
  memoryGate?: MemoryGate | false;
  /** Which of two machines does the work (leader.ts); without it this process does everything. */
  leader?: Leader;
  /** Fleet presence kept in memory (presence.ts); tests pass one with a clock they control. */
  presence?: Presence;
  /** Online computers according to the relay (NEKKO_RELAY_PRESENCE_URL); without it the memory lease alone decides. */
  relayPresence?: RelayPresence | null;
  /** Hypergate's host (mcp.hypergate.app) and the Macs' bridge sockets; without it nothing answers on that host. */
  hypergateBridge?: HypergateBridgeOptions;
  /**
   * GitHub App config for the token broker (decision 0140 phase 3); without it
   * the /v1/github/app-token route is absent and `nekko-app` stays unavailable.
   */
  githubApp?: GitHubAppConfig;
  /**
   * Webhook inbox config (decision 0168 phase 4): HMAC secret and App config
   * for the POST /hooks/github route and the routing engine. Without it the
   * webhook route is absent. Set via NEKKO_GITHUB_APP_WEBHOOK_SECRET.
   */
  webhookConfig?: WebhookConfig;
  /** Tests: GitHub API calls made by the webhook inbox and the offers routes. */
  githubFetch?: typeof fetch;
  /** Client credentials for the connector token exchange (`POST /v1/connector-oauth/atlassian/token`); the route answers 503 without them. */
  connectorOAuth?: ConnectorOAuthOptions;
  /** Lifecycle email sink; without it account events are silently dropped. */
  lifecycleSink?: LifecycleSink;
  /** Team dashboard (staff admin section); merged options. */
  teamDashboard?: TeamDashboardOptions;
  /**
   * Push notification dispatcher for staff (migration 0030). When set, fires events on
   * new signups, feedback and privacy cases. Created in index.ts from VAPID keys.
   */
  pushDispatch?: (event: PushEvent) => void;
  /**
   * Directory for the development blob store (FolderBlobStore). When set, enables sealed-file
   * storage for Library items up to 2 GB (issue #4434). Without it, the blob routes report 503.
   * Set via NEKKO_BLOB_STORE_DIR.
   */
  blobStoreDir?: string;
  /** Tests: shorter timers and smaller limits for editing shared files together. */
  shareLive?: Partial<LiveLimits>;
  /** Fly's proxy is in front (FLY_APP_NAME is set there), so rate limits read the client from its header. */
  behindFly?: boolean;
  /** Development only: the local web console is served from this app and runs scripts. */
  pagePolicy?: string;
  /** Request logging, redacted (see LOG_SERIALIZERS); an object adds pino options such as a stream (tests). */
  logger?: boolean | { stream: { write(line: string): void } };
}

/**
 * What a request log line may hold: method, path, status and timing. No
 * client IP or port, no host, and no query string (the confirm and
 * unsubscribe links carry their tokens there). Errors keep their type,
 * message and stack only, not a driver's extra fields (pg's `detail` quotes
 * row values).
 */
export const LOG_SERIALIZERS = {
  req: (req: { method: string; url: string }) => ({ method: req.method, path: req.url.split("?")[0] }),
  err: (e: Error & { code?: unknown }) => ({ type: e.name, message: e.message, code: e.code, stack: e.stack ?? "" }),
};

/**
 * Postgres never connected, so the request did nothing and is safe to send
 * again: node-postgres' connect and pool timeouts, and the server refusing new
 * connections (57P03 starting up or shutting down, 53300 too many). A
 * connection lost mid-query is not here: that query may have run.
 */
import { connectionFailure, readiness } from "./reliability.js";
export function databaseUnavailable(e: { message?: string; code?: unknown }): boolean {
  return !!connectionFailure(e);
}

export const DEFAULT_PUBLIC_URL ="https://nekko-agent-api.fly.dev";
export const DEFAULT_ORIGINS = ["https://nekkoagent.com", "https://www.nekkoagent.com", "https://app.nekkoagent.com"];

export function buildServer(opts: ServerOptions): FastifyInstance {
  // Fly's proxy is the one hop in front of the service. Rate limits read the client from its own header (client-ip.ts).
  const logger = opts.logger ? { serializers: LOG_SERIALIZERS, ...(typeof opts.logger === "object" ? opts.logger : {}) } : false;
  const app = Fastify({ logger, trustProxy: (_addr: string, hop: number) => hop === 0, bodyLimit: 8 * 1024 });
  if (opts.behindFly ?? !!process.env.FLY_APP_NAME) app.decorate("behindFly", true as const);
  if (opts.leader) passToLeader(app, opts.leader);
  // Nothing served here is meant to run a script, load from another site or sit in a frame.
  // A page that needs its own policy (the OAuth forms) sets it first.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    if (String(reply.getHeader("content-type") ?? "").startsWith("text/html") && !reply.hasHeader("content-security-policy")) {
      reply.header("content-security-policy", opts.pagePolicy ?? PAGE_POLICY);
    }
  });
  const origins = new Set(opts.allowedOrigins);
  const features: Features = {
    staff: new Set((opts.staffEmails ?? DEFAULT_STAFF_EMAILS).map((e) => e.trim().toLowerCase()).filter(Boolean)),
    // nekko-app joins once the GitHub App private key is configured.
    available: new Set<Feature>([...((opts.billingProvider ?? opts.stripe) ? ["billing"] as const : []), "library-cloud", "library-multiplayer", "ci-fleet", ...(opts.relay ? ["cloud-relay"] as const : []), ...(opts.machines ? ["cloud-machines"] as const : []), ...(opts.githubApp ? ["nekko-app"] as const : [])]),
  };
  const gate = accountGateFrom(opts.accountsAllowedDomains, opts.accountsAllowedEmails);
  if (gate) app.decorate("accountGate", gate);
  // Waitlist mode: on by default; only off when NEKKO_CLOUD_SIGNUP_MODE=open.
  // In waitlist mode new accounts are blocked; existing accounts keep working.
  if (opts.cloudSignupMode !== "open") app.decorate("waitlistMode", true as const);
  const { max, windowMs } = opts.rateLimit ?? { max: 5, windowMs: 60 * 60 * 1000 };
  const hits = new Map<string, { count: number; resetAt: number }>();

  // Hypergate signs in explicitly from its loopback manager. Never authorize cookies or other Cloud routes for loopback.
  const canRead = (origin: string, path: string) => origins.has(origin) ||
    (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin) &&
      ["/v1/auth/config", "/v1/auth/session", "/v1/hypergate/setup"].includes(path));
  // The availability route is public: any browser origin may read it (no credentials).
  const isPublic = (path: string) => path.split("?")[0] === "/v1/cloud/availability";
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && (canRead(origin, req.url) || isPublic(req.url))) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
    }
  });

  // One upgrade handler for the whole service: Hypergate's bridge and editing shared files together.
  app.register(websocket, { options: { maxPayload: MAX_SOCKET_FRAME } });

  registerPresence(app, opts.presence);
  app.decorate("relayPresence", opts.relayPresence ?? null);

  // Big bodies and pages wait their turn for memory (src/memory-gate.ts).
  if (opts.memoryGate !== false) registerMemoryGate(app, opts.memoryGate ?? new MemoryGate({ budgetBytes: budgetForMachine() }));

  // Fastify's own 404 logs the full URL, query string included.
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "not-found" }));

  // A 5xx never carries the error's own text: a pg message can name tables or
  // quote values. Only record a fixed category.
  const reasons = new WeakMap<object, string>();
  // Postgres not connecting in time is 503 `unavailable` with a Retry-After,
  // which the apps retry on their own (#3186).
  app.setErrorHandler((error: FastifyError, req, reply) => {
    if ((error.statusCode ?? 500) < 500) return reply.send(error);
    reasons.set(req, error instanceof BusyError ? "memory-busy" : connectionFailure(error) ?? "internal");
    // The memory queue was full or slow: the apps retry `busy` on their own.
    if (error instanceof BusyError) return reply.code(503).header("retry-after", "5").send({ error: "busy" });
    if (databaseUnavailable(error)) return reply.code(503).header("retry-after", "5").send({ error: "unavailable" });
    return reply.code(error.statusCode ?? 500).send({ error: "internal" });
  });

  if (opts.alert) {
    const alert = opts.alert;
    app.addHook("onResponse", async (req, reply) => {
      if (reply.statusCode < 500) return;
      const summary = `${req.method} ${req.routeOptions.url ?? "(no route)"} answered ${reply.statusCode}`;
      const diagnostic = {
        reason: reasons.get(req) ?? "route-response", region: process.env.FLY_REGION,
        machine: process.env.FLY_MACHINE_ID, image: process.env.FLY_IMAGE_REF,
        durationMs: Math.round(reply.elapsedTime), pool: opts.db.stats?.(),
      };
      app.log.error(diagnostic, summary);
      alert(summary, JSON.stringify(diagnostic));
    });
  }

  // Console calls use explicit bearers, never cookies. Only configured web origins may preflight.
  for (const path of ["hypergate/setup", "auth/*", "orgs", "orgs/*", "billing/*", "machines", "privacy/cases", "staff/privacy/cases", "staff/privacy/cases/*", "account/profile", "account/sessions", "account/sessions/*", "account/passkeys", "account/passkeys/*", "account/closure", "account/closure/cancel", "account/export", "s/*"]) {
    app.options("/v1/" + path, async (req, reply) => {
      if (!req.headers.origin || !canRead(req.headers.origin, req.url)) return reply.code(403).send();
      return reply.header("access-control-allow-methods", path === "hypergate/setup" ? "GET,PUT" : "GET,POST,PATCH,DELETE")
        .header("access-control-allow-headers", "authorization,content-type").code(204).send();
    });
  }
  app.options("/v1/signups", async (req, reply) => {
    if (!req.headers.origin || !origins.has(req.headers.origin)) return reply.code(403).send();
    return reply
      .header("access-control-allow-methods", "POST")
      .header("access-control-allow-headers", "content-type")
      .header("access-control-max-age", "86400")
      .code(204)
      .send();
  });

  app.options("/v1/cloud/availability", async (req, reply) => {
    const origin = req.headers.origin;
    // Allow any browser origin for the availability check: it carries no
    // credentials and no sensitive data. Mobile apps hit it directly (no CORS).
    if (!origin) return reply.code(403).send();
    return reply
      .header("access-control-allow-origin", origin)
      .header("vary", "Origin")
      .header("access-control-allow-methods", "GET")
      .header("access-control-max-age", "300")
      .code(204)
      .send();
  });

  // Fly's health check, and what the page calls on load to wake a stopped
  // machine before anyone presses Join. The watchdog (watchdog.ts) asks it too,
  // so it isn't logged: two probes every 30s would bury the request log.
  const ready = readiness(opts.db);
  app.get("/readyz", { logLevel: "silent" }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (await ready()) return { ok: true };
    reasons.set(req, "database-probe-failed");
    return reply.code(503).send({ ok: false });
  });
  app.get("/healthz", { logLevel: "silent" }, async () => ({ ok: true }));

  // Public, non-sensitive: tells apps whether Nekko Cloud sign-up is open or
  // waitlist-only. Defaults to "waitlist" for safe deploys; "open" only when
  // NEKKO_CLOUD_SIGNUP_MODE=open is set explicitly. Used by desktop, Local Web
  // UI, the website, and phones.
  app.get("/v1/cloud/availability", async (_req, reply) => {
    const mode: "waitlist" | "open" = opts.cloudSignupMode === "open" ? "open" : "waitlist";
    return reply.code(200).send({ signups: mode });
  });

  app.post("/v1/signups", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) return reply.code(403).send({ error: "Origin not allowed." });

    const now = Date.now();
    const client = clientIp(req);
    const hit = hits.get(client);
    if (hit && hit.resetAt > now) {
      if (++hit.count > max) return reply.code(429).send({ error: "Too many signups. Try again later." });
    } else {
      hits.set(client, { count: 1, resetAt: now + windowMs });
      if (hits.size > 10_000) for (const [ip, h] of hits) if (h.resetAt <= now) hits.delete(ip);
    }

    const body = req.body as Record<string, unknown> | undefined;
    // Honeypot: a hidden field people never fill. Pretend it worked.
    if (body && typeof body.website === "string" && body.website !== "") return reply.code(202).send({ ok: true });

    const parsed = parseSignup(body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    // An address that unsubscribed is kept only as a hash. Saving it again
    // because someone typed it into a form would undo that, so nothing is
    // stored; the answer is the same as any other signup.
    if (await isSuppressed(opts.db, parsed.value.email)) return reply.code(202).send({ ok: true });
    // Cloud waitlist signups are tagged early_access while in waitlist mode
    // (the default), so they can receive an early-access offer at launch.
    const earlyAccess = parsed.value.list === "cloud" && opts.cloudSignupMode !== "open";
    const { id, created } = await recordSignup(opts.db, { ...parsed.value, earlyAccess });
    // Someone already confirmed for the beta isn't asked again; sendConfirmation only writes to pending rows.
    await confirmIfKnown(opts.db, id);
    // A failed email never fails the signup: the row is saved, and signing up
    // again tomorrow retries.
    await sendConfirmation(opts.db, id, opts.mailer, opts.publicUrl ?? DEFAULT_PUBLIC_URL, (m) => req.log.info(m))
      .catch((e) => req.log.error(e, "confirmation email failed"));
    // Fire push notification for new signups only (not repeat re-signups).
    if (created) opts.pushDispatch?.("waitlist_signup");
    // Same answer for new and repeat signups, so the form can't be used to
    // check whether an address is already on the list.
    return reply.code(202).send({ ok: true });
  });

  // A confirm or unsubscribe link never acts on a plain request, because mail
  // security scanners open every link in a message. The confirm page posts back
  // by itself in a real browser; unsubscribing waits for its button.
  const html = (reply: import("fastify").FastifyReply) =>
    reply.type("text/html; charset=utf-8").header("cache-control", "no-store").header("referrer-policy", "no-referrer")
      .header("content-security-policy", signupPagePolicy(opts.pagePolicy ?? PAGE_POLICY));
  const tokenOf = (req: { query: unknown }) => String((req.query as Record<string, unknown>).token ?? "");

  app.get("/v1/signups/confirm", async (req, reply) => {
    const token = tokenOf(req);
    html(reply);
    const done = await alreadyConfirmed(opts.db, token);
    if (done) return confirmedPage(done, true);
    if (!(await confirmTokenValid(opts.db, token))) return reply.code(400).send(expiredPage(await confirmTokenList(opts.db, token)));
    return confirmingPage(`/v1/signups/confirm?token=${encodeURIComponent(token)}`);
  });
  app.post("/v1/signups/confirm", async (req, reply) => {
    html(reply);
    const token = tokenOf(req);
    const signup = await confirmSignup(opts.db, token);
    if (signup) {
      // Sent after the answer: a slow or failed email must not fail the confirmation.
      void sendBetaWelcome(opts.db, opts.mailer, signup, opts.publicUrl ?? DEFAULT_PUBLIC_URL)
        .catch((e) => req.log.error({ err: String(e) }, "beta welcome email failed"));
      return confirmedPage(signup);
    }
    const done = await alreadyConfirmed(opts.db, token);
    if (done) return confirmedPage(done, true);
    return reply.code(400).send(expiredPage(await confirmTokenList(opts.db, token)));
  });

  app.get("/v1/signups/unsubscribe", async (req, reply) => {
    const token = tokenOf(req);
    html(reply);
    if (!(await unsubscribeTokenKnown(opts.db, token))) return reply.code(404).send(unknownLinkPage());
    return unsubscribePage(`/v1/signups/unsubscribe?token=${encodeURIComponent(token)}`);
  });
  // The page's button, and RFC 8058 one-click from mail apps' own Unsubscribe
  // button (a form body "List-Unsubscribe=One-Click"; the token is in the URL).
  app.post("/v1/signups/unsubscribe", async (req, reply) => {
    html(reply);
    if (await unsubscribe(opts.db, tokenOf(req))) {
      return unsubscribedPage();
    }
    return reply.code(404).send(unknownLinkPage());
  });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, body));

  // In its own scope so the limiter covers the sync routes only. It also
  // slows anyone guessing tokens, since a 401 counts like any other answer.
  const sync = opts.syncRateLimit ?? { max: 600, windowMs: 60 * 1000 };
  // Signing in (trading a Supabase session for a device token) gets a tighter
  // limit of its own; reading the account is as cheap as any sync call.
  const auth = opts.authRateLimit ?? { max: 30, windowMs: 60 * 1000 };
  app.register(async (scope) => {
    await scope.register(rateLimit, { max: sync.max, timeWindow: sync.windowMs, keyGenerator: clientIp });
    registerHypergate(scope, opts.db, features, { max: sync.max, timeWindow: sync.windowMs });
    const reviewers = opts.privacyReviewers ?? [];
    if (reviewers.length) scope.register(async privacy => registerPrivacyCases(privacy, opts.db, reviewers, opts.pushDispatch));
    const blobStore = opts.blobStoreDir ? new FolderBlobStore(opts.blobStoreDir) : null;
    if (blobStore) blobStore.registerRoutes(scope);
    registerSync(scope, opts.db, { hasBlobs: !!blobStore, blobStore: blobStore ?? undefined });
    registerBlobs(scope, opts.db, features, blobStore);
    registerShares(scope, opts.db, features, {
      hosted: opts.hostedShares,
      publicUrl: opts.publicUrl ?? DEFAULT_PUBLIC_URL,
      live: opts.shareLive,
      mailer: opts.mailer,
      invites: opts.signIn ? { verify: opts.signIn.verify, deleteAuthUser: opts.deleteAuthUser, lifecycleSink: opts.lifecycleSink } : undefined,
    });
    if (opts.fleetEnabled) registerFleet(scope, opts.db);
    if (opts.orgsEnabled) registerOrgs(scope, opts.db, { allowedEmails: opts.orgsAllowedEmails, limits: opts.orgLimits });
    // Determine which billing provider to use. billingProvider takes precedence over stripe
    // (lets tests and dev run simulated mode even when Stripe keys are present).
    const activeBillingProvider: BillingProvider | undefined =
      opts.billingProvider ?? (opts.stripe ? new StripeProvider(opts.stripe) : undefined);
    registerAccount(scope, opts.db, opts.signIn && opts.passkeys ? { ...opts.signIn, passkeys: true } : opts.signIn, { max: auth.max, timeWindow: auth.windowMs },
      { driver: opts.machines?.driver, deleteAuthUser: opts.deleteAuthUser, billingProvider: activeBillingProvider }, features, opts.lifecycleSink ?? noLifecycleSink);
    if (opts.passkeys) registerPasskeys(scope, opts.db, opts.passkeys, { max: auth.max, timeWindow: auth.windowMs });
    registerAccountManagement(scope, opts.db, {
      ...opts.accountManagement,
      ...(activeBillingProvider ? { cancelBillingNow: (userId: string) => activeBillingProvider.cancelBillingNow(userId, opts.db) } : {}),
      driver: opts.machines?.driver,
      sink: opts.lifecycleSink ?? opts.accountManagement?.sink,
    });
    registerFeatures(scope, opts.db, features);
    if (activeBillingProvider) activeBillingProvider.registerRoutes(scope, opts.db, features, opts.publicUrl ?? DEFAULT_PUBLIC_URL, opts.lifecycleSink ?? noLifecycleSink);
    if (opts.relay) registerRelay(scope, opts.db, features, opts.relay);
    registerRunners(scope, opts.db, features, opts.runners);
  });
  app.register(async (scope) => { await registerConnectorOAuth(scope, opts.connectorOAuth); });
  registerDonations(app, opts.db, opts.donationRateLimit ?? { max: 20, windowMs: 60 * 60 * 1000 });
  registerFeedback(app, opts.db, opts.feedbackRateLimit ?? { max: 10, windowMs: 60 * 60 * 1000 }, opts.feedbackScreenshotLimit, opts.pushDispatch);
  registerPluginInstalls(app, opts.db, opts.pluginInstalls);
  const machines = opts.machines;
  if (machines) app.register(async (scope) => {
    await scope.register(rateLimit, { global: false, keyGenerator: clientIp });
    registerMachines(scope, opts.db, features, machines);
  });
  const bridge = opts.hypergateBridge;
  if (bridge) app.register(async (scope) => { await registerHypergateBridge(scope, opts.db, features, bridge, opts.signIn); });
  if (opts.githubApp) registerGitHubApp(app, opts.db, features, opts.githubApp);
  if (opts.webhookConfig) {
    if (opts.publicUrl) setPublicUrl(opts.publicUrl);
    registerWebhook(app, opts.db, opts.webhookConfig, opts.githubFetch);
    registerGithubOffers(app, opts.db, features, opts.webhookConfig, opts.githubFetch);
  }
  // Team dashboard: staff-only admin section (migration 0030, decision 0153).
  registerTeamDashboard(app, opts.db, {
    mailer: opts.mailer,
    publicUrl: opts.publicUrl ?? DEFAULT_PUBLIC_URL,
    ...(opts.teamDashboard ?? {}),
  });

  return app;
}
