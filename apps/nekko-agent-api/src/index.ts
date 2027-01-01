import { orgLimitsFromEnv } from "./orgs.js";
import { purgeInstallReceipts } from "./plugin-installs.js";
import { retryAuthDeletions } from "./account.js";
import { sweepClosedAccounts } from "./account-management.js";
import { parseList } from "./auth.js";
import { failureJournal } from "./reliability.js";
import { type Alert, emailAlerter } from "./alerts.js";
import { createLifecycleSink, DEFAULT_EMAIL_SETTINGS } from "./emails/index.js";
import { createPgDb } from "./db.js";
import { expireDonations } from "./donations.js";
import { migrate } from "./migrate.js";
import { FlyDriver } from "./fly.js";
import { leaderFromEnv } from "./leader.js";
import { deleteUnusedMachines, sweepMachineHours } from "./machines.js";
import { resendMailer, retryConfirmations } from "./confirmations.js";
import { purgeFeedbackScreenshots, purgeSignups } from "./retention.js";
import { purgeLibraryHistory } from "./shares.js";
import { Stripe, StripeProvider } from "./billing.js";
import { settingsFromEnv } from "./offers.js";
import { refuseSimulatedWithLiveStripe } from "./billing-provider.js";
import { SimulatedBillingProvider, simSettingsFromEnv } from "./simulated-billing.js";
import type { SimCatalog } from "./simulated-billing.js";
import { parseSigningKey } from "./relay.js";
import { buildServer, DEFAULT_ORIGINS, DEFAULT_PUBLIC_URL } from "./server.js";
import { bridgeFromEnv } from "./hypergate-bridge.js";
import { RelayPresence } from "./relay-presence.js";
import { budgetForMachine, MemoryGate, memoryReport } from "./memory-gate.js";
import { startWatchdog } from "./watchdog.js";
import { supabaseProviderLookup } from "./auth-providers.js";
import { supabaseAdminDeleter, supabaseVerifier } from "./supabase.js";
import { githubAppConfigFromEnv } from "./github-app.js";
import { sweepDailyReplies } from "./github-offers.js";
import type { WebhookConfig } from "./github-webhook.js";
import { vapidFromEnv, createPushDispatch, sendDailyDigest } from "./push.js";
import { processNewsletterBatch } from "./team-dashboard.js";
import { androidOrigin } from "./passkeys.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (Neon pooled connection string).");
  process.exit(1);
}

const db = createPgDb(url);
// Beta signup confirmation emails go through Resend.
const resendKey = process.env.RESEND_API_KEY;
if (!resendKey) console.warn("RESEND_API_KEY not set: signups save but no confirmation emails are sent.");
const mailer = resendKey ? resendMailer(resendKey) : undefined;
// Error alerting: one email to ALERT_EMAIL per 15 minutes at most, on a 5xx or a failed background job.
const alertTo = process.env.ALERT_EMAIL;
if (alertTo && !mailer) console.warn("ALERT_EMAIL is set but RESEND_API_KEY is not: alerts are off.");
const notify: Alert = alertTo && mailer ? emailAlerter(mailer, alertTo) : () => {};
const journal = failureJournal(db);
setInterval(() => void journal.flush(), 15000).unref();
const alert: Alert = (summary, detail) => {
  if (detail) journal.record(summary, detail);
  notify(summary, detail);
};
const failed = (job: string) => (e: unknown) => {
  console.error(`${job} failed`, e);
  alert(`${job} failed`);
};
// Migrations run on every start; they are idempotent and take an advisory lock.
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);
const port = Number(process.env.PORT ?? 4320);
// Of two machines, one leads (leader.ts). Losing the lease ends the process: Fly starts it again as the standby.
const leader = leaderFromEnv(process.env, db, port, {
  onLost: () => {
    console.error("another machine leads now; restarting as the standby");
    process.exit(1);
  },
  onWanted: () => {
    console.error("a machine in the main region is ready to lead; restarting as the standby");
    void shutdown(1);
  },
});
/** A scheduled job, run only by the machine that leads. */
const every = (ms: number, job: () => unknown) => {
  setInterval(() => { if (leader?.leading() ?? true) job(); }, ms).unref();
};
// Everything after migrate is background work: the service listens first, so a restart is
// not held up by purge jobs (a restart has a short health-check grace). Their first runs go
// one after the other at the end of startup, not all at once on the small connection pool.
const startupJobs: (() => Promise<unknown>)[] = [() => expireDonations(db).catch(failed("expiring donations"))];
every(24 * 60 * 60 * 1000, () => expireDonations(db).catch(failed("expiring donations")));

// Library history (#2750): replaced revisions, old share versions and deleted shares go after 30 days.
const purgeLibrary = () => purgeLibraryHistory(db)
  .then((n) => { if (n.revisions || n.versions || n.shares) console.log(`library history purged: ${n.revisions} revisions, ${n.versions} share versions, ${n.shares} shares`); })
  .catch(failed("purging library history"));
startupJobs.push(purgeLibrary);
every(6 * 60 * 60 * 1000, purgeLibrary);

// Signup retention (privacy policy): unconfirmed after 30 days and
// unsubscribed rows are deleted. A failed run deletes nothing (one
// transaction) and is retried on the next tick.
const purge = () => purgeSignups(db)
  .then((n) => {
    if (n.unconfirmed || n.undeliverable || n.suppressed || n.unsubscribed) {
      console.log(`signups purged: ${n.unconfirmed} unconfirmed, ${n.undeliverable} undeliverable, ${n.suppressed} suppressed, ${n.unsubscribed} unsubscribed`);
    }
  })
  .catch(failed("purging signups"));
startupJobs.push(purge);
every(6 * 60 * 60 * 1000, purge);

// Confirmation emails that failed, or were never tried, are sent again hourly
// (a signup purged above after 30 days of failures is not retried).
const retryConfirmEmails = () => retryConfirmations(db, mailer, process.env.PUBLIC_URL || DEFAULT_PUBLIC_URL)
  .then((n) => { if (n) console.log(`confirmation emails retried: ${n} sent`); })
  .catch(failed("retrying confirmation emails"));
startupJobs.push(retryConfirmEmails);
every(60 * 60 * 1000, retryConfirmEmails);

// Send feedback screenshots are deleted 90 days after their note arrived.
const purgeScreenshots = () => purgeFeedbackScreenshots(db)
  .then((n) => { if (n) console.log(`feedback screenshots purged: ${n}`); })
  .catch(failed("purging feedback screenshots"));
startupJobs.push(purgeScreenshots);
every(6 * 60 * 60 * 1000, purgeScreenshots);

// The ids that stop a plugin install from being counted twice go after 7 days.
const purgeReceipts = () => purgeInstallReceipts(db)
  .then((n) => { if (n) console.log(`plugin install receipts purged: ${n}`); })
  .catch(failed("purging plugin install receipts"));
startupJobs.push(purgeReceipts);
every(24 * 60 * 60 * 1000, purgeReceipts);

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
  : DEFAULT_ORIGINS;
// Sign-in: Supabase Auth proves who the caller is (SUPABASE_URL and its public
// anon / publishable key; SUPABASE_JWT_SECRET only for legacy HS256 projects).
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const branded = process.env.NEKKO_BRANDED_AUTH === "1";
// How many digits Supabase's emailed code has; keep it equal to `mailer_otp_length` (scripts/supabase-auth-config.mjs).
const codeLength = Number(process.env.EMAIL_CODE_LENGTH) || 6;
const signIn = supabaseUrl && supabaseAnonKey
  ? { supabaseUrl: branded ? "https://auth.nekkoagent.com" : supabaseUrl, supabaseAnonKey, verify: supabaseVerifier({ url: supabaseUrl, branded, anonKey: supabaseAnonKey, jwtSecret: process.env.SUPABASE_JWT_SECRET || undefined }), providers: supabaseProviderLookup({ url: supabaseUrl, anonKey: supabaseAnonKey }), codeLength }
  : undefined;
if (!signIn) console.warn("SUPABASE_URL / SUPABASE_ANON_KEY not set: sign-in is off (the /v1/auth routes answer 503).");
// Nekko Cloud machines run on Fly Machines when the app and token are set.
const flyToken = process.env.FLY_API_TOKEN;
const flyApp = process.env.FLY_MACHINES_APP;
const machines = flyToken && flyApp
  ? {
      driver: new FlyDriver({ token: flyToken, app: flyApp }),
      relayUrl: process.env.NEKKO_RELAY_URL ?? "wss://nekko-agent-relay.fly.dev",
      image: process.env.NEKKO_MACHINE_IMAGE ?? "ghcr.io/nekko-labs/nekko-agent:latest",
    }
  : undefined;
// Machine hours are counted on every state change; this also counts long-running machines and stops the ones past their plan hours.
if (machines) every(10 * 60 * 1000, () => sweepMachineHours(db, machines.driver).catch(failed("machine hours sweep")));
if (machines) every(60 * 60 * 1000, () => deleteUnusedMachines(db, machines.driver).catch(failed("unused machine sweep")));
if (!machines) console.warn("FLY_API_TOKEN / FLY_MACHINES_APP not set: Nekko Cloud machines are off (the /v1/machines routes are absent).");
// Account deletion removes the Supabase Auth user with the project's service-role key (server-side only, never sent to an app).
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const deleteAuthUser = supabaseUrl && serviceRoleKey ? supabaseAdminDeleter(supabaseUrl, serviceRoleKey) : undefined;
if (!deleteAuthUser) console.warn("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set: deleted accounts' Supabase users wait in pending_auth_deletions.");
const retryAuth = () => retryAuthDeletions(db, deleteAuthUser).catch(failed("Supabase user deletion retry"));
startupJobs.push(retryAuth);
every(60 * 60 * 1000, retryAuth);

// Organizations are limited to these accounts while they are proven (comma-separated emails); unset allows everyone.
const orgsAllowedEmails = (process.env.NEKKO_ORGS_ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
// Plans and billing (issue #2724); Enterprise (plan `team`) is "talk to us" until seats exist. Even when configured, nothing shows until a team account switches billing on.
refuseSimulatedWithLiveStripe(process.env);
const billingProviderMode = process.env.NEKKO_BILLING_PROVIDER;
let billingProvider: import("./billing-provider.js").BillingProvider | undefined;

if (billingProviderMode === "simulated") {
  // Load an optional private catalog file (NEKKO_BILLING_SIM_CATALOG=path/to/offers.json).
  // Without it, placeholder amounts are used so no price is ever committed.
  let catalog: SimCatalog | undefined;
  const catalogPath = process.env.NEKKO_BILLING_SIM_CATALOG;
  if (catalogPath) {
    try {
      const { readFile } = await import("node:fs/promises");
      catalog = JSON.parse(await readFile(catalogPath, "utf8")) as SimCatalog;
      console.log("simulated billing: catalog loaded from NEKKO_BILLING_SIM_CATALOG.");
    } catch (err) {
      console.error("simulated billing: could not read NEKKO_BILLING_SIM_CATALOG:", (err as NodeJS.ErrnoException)?.code ?? "unknown");
    }
  } else {
    console.warn("NEKKO_BILLING_SIM_CATALOG not set: simulated billing uses placeholder amounts.");
  }
  billingProvider = new SimulatedBillingProvider(simSettingsFromEnv(process.env, catalog));
  console.log("billing: simulated provider active (Test mode — no real charges).");
  // Hourly trial job: convert or expire trials that have ended.
  const simProvider = billingProvider as SimulatedBillingProvider;
  every(60 * 60 * 1000, () => simProvider.runTrialJob(db).catch(failed("simulated billing trial job")));
  startupJobs.push(() => simProvider.runTrialJob(db).catch(failed("simulated billing trial job")));
}

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const stripe = stripeKey && stripeWebhookSecret
  ? new Stripe({ secretKey: stripeKey, webhookSecret: stripeWebhookSecret, prices: { pro: process.env.STRIPE_PRICE_PRO || undefined }, yearly: { pro: process.env.STRIPE_PRICE_PRO_YEARLY || undefined }, settings: settingsFromEnv() })
  : undefined;
if (!billingProvider && !stripe) console.warn("STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not set and NEKKO_BILLING_PROVIDER != simulated: billing is off (the /v1/billing routes are absent).");
// Nekko Cloud Relay (decision 0116): tickets signed with this Ed25519 key; the relay is started with its public half.
const relaySigningKey = process.env.NEKKO_RELAY_SIGNING_KEY;
const relay = relaySigningKey
  ? { signingKey: parseSigningKey(relaySigningKey), url: process.env.NEKKO_RELAY_URL ?? "wss://nekko-agent-relay.fly.dev" }
  : undefined;
// Nothing derived from the signing key is logged; the README shows how to get its public half for the relay.
if (relay) console.log("relay tickets: on");
else console.warn("NEKKO_RELAY_SIGNING_KEY not set: Nekko Cloud Relay is off (the /v1/relay routes are absent).");
// Nekko team accounts (comma-separated); unset uses the four team addresses in features.ts.
const staffEmails = process.env.NEKKO_STAFF_EMAILS ? process.env.NEKKO_STAFF_EMAILS.split(",") : undefined;
const rawSignupMode = process.env.NEKKO_CLOUD_SIGNUP_MODE;
const cloudSignupMode: "waitlist" | "open" | undefined =
  rawSignupMode === "waitlist" || rawSignupMode === "open" ? rawSignupMode : undefined;
if (rawSignupMode && !cloudSignupMode) console.warn(`NEKKO_CLOUD_SIGNUP_MODE="${rawSignupMode}" is not recognised; ignoring (use "waitlist" or "open").`);
// Invite-only (#2932): when either is set, only accounts with a proven email in them may sign in or keep using a token.
const accountsAllowedDomains = parseList(process.env.NEKKO_ACCOUNTS_ALLOWED_DOMAINS);
const accountsAllowedEmails = parseList(process.env.NEKKO_ACCOUNTS_ALLOWED_EMAILS);
if (!accountsAllowedDomains.length && !accountsAllowedEmails.length) {
  if (cloudSignupMode === "open") {
    console.warn("NEKKO_ACCOUNTS_ALLOWED_DOMAINS / _EMAILS not set and NEKKO_CLOUD_SIGNUP_MODE=open: any new account may sign in.");
  } else {
    console.log("Cloud sign-up: waitlist mode (no allow-list set, NEKKO_CLOUD_SIGNUP_MODE not open). Set NEKKO_CLOUD_SIGNUP_MODE=open to allow new accounts.");
  }
}
// Memory (README "Memory"): the heap cap comes from start.sh, the request budget from the machine.
const memoryGate = new MemoryGate({ budgetBytes: budgetForMachine() });
const memory = memoryReport(memoryGate.budgetBytes);
console.log(memory.line);
if (memory.warning) {
  console.warn(memory.warning);
  alert(memory.warning);
}
const relayPresence = RelayPresence.fromEnv();
if (relayPresence) console.log("fleet presence from the relay: on");
// Hypergate on mcp.hypergate.app (the Macs' bridge sockets, later OAuth and /mcp); off until its OAuth secret is set.
const hypergateBridge = bridgeFromEnv(process.env);
if (hypergateBridge) console.log(`hypergate bridge: on (${hypergateBridge.host})`);
else console.warn("HYPERGATE_OAUTH_SECRET not set: the Hypergate bridge is off (nothing answers on its host).");
// GitHub App token broker (decision 0140 phase 3): replies post as nekko-agent[bot].
// Requires NEKKO_GITHUB_APP_CLIENT_ID and NEKKO_GITHUB_APP_PRIVATE_KEY (PEM, \n as literal \n).
let githubApp: ReturnType<typeof githubAppConfigFromEnv>;
try {
  githubApp = githubAppConfigFromEnv(process.env);
  if (githubApp) console.log("github app broker: on");
  else console.warn("NEKKO_GITHUB_APP_CLIENT_ID / NEKKO_GITHUB_APP_PRIVATE_KEY not set: GitHub App token broker is off.");
} catch (err) {
  console.error("NEKKO_GITHUB_APP_PRIVATE_KEY is set but invalid; the broker is off.", err instanceof Error ? err.message : err);
  githubApp = undefined;
}
// GitHub App webhook inbox (decision 0168 phase 4): HMAC-verified webhook + routing.
// Requires NEKKO_GITHUB_APP_WEBHOOK_SECRET plus the App client/key already above.
let webhookConfig: WebhookConfig | undefined;
if (githubApp) {
  const webhookSecret = process.env.NEKKO_GITHUB_APP_WEBHOOK_SECRET?.trim();
  if (webhookSecret) {
    webhookConfig = { secret: webhookSecret, appConfig: githubApp };
    console.log("github webhook inbox: on");
    // Sweep daily replies and expired leases every 5 minutes.
    const sweepReplies = () => sweepDailyReplies(db, webhookConfig!).catch(failed("github daily reply sweep"));
    startupJobs.push(sweepReplies);
    every(5 * 60 * 1000, sweepReplies);
    // Sweep old delivery-dedupe rows weekly (they only need to cover the retry window).
    every(24 * 60 * 60 * 1000, () => db.query("delete from github_webhook_deliveries where received_at < now() - interval '7 days'", []).catch(failed("webhook delivery sweep")));
  } else {
    console.warn("NEKKO_GITHUB_APP_WEBHOOK_SECRET not set: GitHub webhook inbox is off (POST /hooks/github absent).");
  }
}

// Lifecycle emails: account welcome and billing events. Active only when the mailer is configured.
// NEKKO_POSTAL_ADDRESS is the footer address of these and of newsletters.
const lifecycleSink = mailer
  ? createLifecycleSink(db, mailer, { ...DEFAULT_EMAIL_SETTINGS, postalAddress: process.env.NEKKO_POSTAL_ADDRESS || DEFAULT_EMAIL_SETTINGS.postalAddress, apiUrl: process.env.PUBLIC_URL || DEFAULT_PUBLIC_URL })
  : undefined;

// Account closure grace period: hard-delete accounts past their 14-day window.
// Defined after lifecycleSink so the deletion confirmation email can be sent
// before the suppression row is written (see spec/platform/nekko-cloud-emails.md).
const closureDriver = machines?.driver;
const sweepClosed = () => sweepClosedAccounts(db, { driver: closureDriver, deleteAuthUser, billingProvider: billingProvider ?? (stripe ? new StripeProvider(stripe) : undefined) }, lifecycleSink, (msg) => console.log(msg), alert)
  .then((n) => { if (n) console.log(`accounts hard-deleted after grace period: ${n}`); })
  .catch(failed("account closure sweep"));
startupJobs.push(sweepClosed);
every(60 * 60 * 1000, sweepClosed);

// Web Push (migration 0030): staff get push notifications on new signups, feedback and privacy cases.
// Generate keys with: node -e "const { generateKeyPairSync } = require('node:crypto'); const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' }); console.log('public:', kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(27).toString('base64url')); console.log('private:', kp.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(36).toString('base64url'));"
// Fly secret names: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (e.g. mailto:hello@nekkoagent.com)
const vapid = vapidFromEnv(process.env);
if (!vapid) console.warn("VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT not set: staff push notifications are off.");
const pushDispatch = vapid ? createPushDispatch(db, vapid) : undefined;

// Newsletter worker: polls every 15 seconds for pending send items (migration 0030).
// SCREENSHOT_SIGNING_KEY: a random 32-byte hex string for screenshot URL signing.
const screenshotSigningKey = process.env.SCREENSHOT_SIGNING_KEY;
if (!screenshotSigningKey) console.warn("SCREENSHOT_SIGNING_KEY not set: screenshot URLs won't work.");
const postalAddress = process.env.NEKKO_POSTAL_ADDRESS || DEFAULT_EMAIL_SETTINGS.postalAddress;

const newsletterTick = () => processNewsletterBatch(db, mailer, process.env.PUBLIC_URL || DEFAULT_PUBLIC_URL, postalAddress, pushDispatch)
  .catch(failed("newsletter send batch"));
every(15 * 1000, newsletterTick);

// Daily email digest (00:05 UTC): staff who opted in get a summary email.
if (mailer) {
  const digest = () => sendDailyDigest(db, mailer).catch(failed("daily digest email"));
  const msUntilDigest = () => {
    const now = new Date();
    const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0, 0));
    if (target <= now) target.setUTCDate(target.getUTCDate() + 1);
    return target.getTime() - now.getTime();
  };
  setTimeout(function run() { if (leader?.leading() ?? true) void digest(); setTimeout(run, 24 * 60 * 60 * 1000).unref(); }, msUntilDigest()).unref();
}

// Audit log retention: entries older than 1 year are deleted daily.
const purgeAuditLog = () => db.query("delete from staff_audit_log where created_at < now() - interval '1 year'", [])
  .then((r) => { if ((r.rows as unknown[]).length) console.log("audit log entries pruned"); })
  .catch(failed("audit log retention"));
startupJobs.push(purgeAuditLog);
every(24 * 60 * 60 * 1000, purgeAuditLog);

// Passkeys (#4646): on once the relying party id is set. The id is the registrable domain the passkeys belong to and cannot change later.
const passkeyRpId = process.env.PASSKEY_RP_ID?.trim().toLowerCase();
// The Android app's ceremonies carry its own origin, derived from its signing certificate (PASSKEY_ANDROID_CERT_SHA256, comma separated, as in assetlinks.json). Unset until the release certificate is known.
const androidPasskeyOrigins = parseList(process.env.PASSKEY_ANDROID_CERT_SHA256).flatMap((f) => {
  const origin = androidOrigin(f);
  if (!origin) console.warn("PASSKEY_ANDROID_CERT_SHA256 has an entry that is not a SHA-256 fingerprint; ignored");
  return origin ? [origin] : [];
});
const passkeyOrigins = [...(parseList(process.env.PASSKEY_ORIGINS).length ? parseList(process.env.PASSKEY_ORIGINS) : allowedOrigins), ...androidPasskeyOrigins];
const passkeys = passkeyRpId ? { rpId: passkeyRpId, origins: passkeyOrigins } : undefined;
const app = buildServer({ leader, hostedShares: process.env.NEKKO_HOSTED_SHARES === "1", connectorOAuth: { atlassianClientId: process.env.NEKKO_ATLASSIAN_CLIENT_ID, atlassianClientSecret: process.env.NEKKO_ATLASSIAN_CLIENT_SECRET }, db, passkeys, memoryGate, hypergateBridge, relayPresence, relay, accountsAllowedDomains, accountsAllowedEmails, cloudSignupMode, billingProvider, stripe, staffEmails, privacyReviewers: parseList(process.env.NEKKO_PRIVACY_REVIEWER_SUBJECTS), fleetEnabled: process.env.NEKKO_FLEET_ENABLED === "1", orgsEnabled: process.env.NEKKO_ORGS_ENABLED === "1", orgsAllowedEmails, orgLimits: orgLimitsFromEnv(), allowedOrigins, logger: true, signIn, machines, mailer, publicUrl: process.env.PUBLIC_URL || undefined, deleteAuthUser, alert, githubApp, webhookConfig, lifecycleSink, pushDispatch, teamDashboard: { screenshotSigningKey: screenshotSigningKey ?? undefined, vapid, postalAddress, adminEmails: parseList(process.env.NEKKO_ADMIN_EMAILS) } });
const runStartupJobs = async () => {
  for (const job of startupJobs) await job();
};
// Asked for before the first request, so a machine that starts knows whom to pass requests to.
await leader?.start(() => void runStartupJobs());
// On Fly the machines reach each other over IPv6.
// Gate Fly routing on a working pool at startup, not on every watchdog tick.
await db.query("select 1");
await app.listen({ host: leader ? "::" : "0.0.0.0", port });
// A wedged process is killed so Fly restarts it: its health check alone never does (README "Liveness").
if (startWatchdog(port)) console.log("watchdog: on");
if (!leader) void runStartupJobs();

/** Fly starts this machine again after any code but 0. */
async function shutdown(code: number): Promise<void> {
  // An open socket can hold the server; the other machine leads as soon as the lease is given up.
  setTimeout(() => process.exit(code), code === 0 ? 25_000 : 5_000).unref();
  await leader?.release().catch(failed("giving up the lease"));
  await app.close();
  await journal.flush();
  await db.close();
  process.exit(code);
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void shutdown(0));
