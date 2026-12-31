import { orgLimitsFromEnv } from "../orgs.js";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { parseList } from "../auth.js";
import { resendMailer, type Mailer } from "../confirmations.js";
import { createLifecycleSink } from "../emails/index.js";
import { migrate } from "../migrate.js";
import { buildServer } from "../server.js";
import { supabaseVerifier } from "../supabase.js";
import { processNewsletterBatch } from "../team-dashboard.js";
import { pgliteDb } from "../test-db.js";
import { fakeGoTrue } from "./fake-gotrue.js";

/**
 * The whole Nekko Cloud API on this machine, for the apps' development and
 * end-to-end tests: Postgres in memory (PGlite, or a folder with
 * `DEV_DATA_DIR`), and a fake Supabase Auth on the same port. Nothing leaves
 * the machine.
 *
 *   npm run dev:local              # http://127.0.0.1:4330
 *   PORT=… DEV_CODE=123456 DEV_PLAN=free npm run dev:local
 *
 * Emails are printed here instead of sent. With RESEND_API_KEY set they really
 * go out through Resend, so use its test address (delivered@resend.dev) or your own.
 *
 * Accounts start on DEV_PLAN (default pro, so sync can be tried at once).
 */
const port = Number(process.env.PORT ?? 4330);
const base = `http://127.0.0.1:${port}`;
const db = pgliteDb(new PGlite(process.env.DEV_DATA_DIR));
await migrate(db, undefined, { lock: false });

const plan = process.env.DEV_PLAN ?? "pro";
if (!["free", "pro", "team"].includes(plan)) throw new Error("DEV_PLAN must be free, pro or team");
await db.query(`alter table users alter column plan set default '${plan}'`);

// Team dashboard admins (newsletters): nothing adds the first one, so seed them here. Sign in with the same address.
const admins = parseList(process.env.NEKKO_ADMIN_EMAILS);
for (const email of admins) {
  await db.query(
    `with u as (insert into users (email, email_verified) values ($1, true) on conflict (lower(email)) do update set email_verified = true returning id)
     insert into staff_members (user_id, role) select id, 'admin' from u on conflict (user_id) do nothing`,
    [email],
  );
}

const printMail: Mailer = async (email) => {
  console.log(`\n--- email to ${email.to}: ${email.subject}\n${email.text}\n---`);
};
const resendKey = process.env.RESEND_API_KEY;
const mailer = resendKey ? resendMailer(resendKey) : printMail;

let jwks: { keys: unknown[] } = { keys: [] };
const app = buildServer({
  db,
  fleetEnabled: process.env.NEKKO_FLEET_ENABLED === "1",
  // Organizations are always on locally; NEKKO_ORGS_ALLOWED_EMAILS can still narrow them.
  orgsEnabled: true,
  orgLimits: orgLimitsFromEnv(),
  orgsAllowedEmails: (process.env.NEKKO_ORGS_ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  // Invite-only gate, to try the apps' message: NEKKO_ACCOUNTS_ALLOWED_DOMAINS=nekkolabs.com
  accountsAllowedDomains: parseList(process.env.NEKKO_ACCOUNTS_ALLOWED_DOMAINS),
  accountsAllowedEmails: parseList(process.env.NEKKO_ACCOUNTS_ALLOWED_EMAILS),
  // Team accounts that may switch unreleased features (the Library itest signs in as one); unset keeps the usual team.
  staffEmails: process.env.NEKKO_STAFF_EMAILS ? parseList(process.env.NEKKO_STAFF_EMAILS) : undefined,
  privacyReviewers: parseList(process.env.NEKKO_PRIVACY_REVIEWER_SUBJECTS),
  allowedOrigins: [],
  mailer,
  publicUrl: base,
  lifecycleSink: createLifecycleSink(db, mailer),
  // Who may send newsletters from the team dashboard.
  teamDashboard: { adminEmails: admins },
  logger: false,
  hypergateBridge: { host: new URL(base).host, baseUrl: base, oauthSecret: "dev" },
  // The console below runs its own scripts and styles.
  ...(process.env.DEV_WEB_CONSOLE === "1" ? { pagePolicy: "frame-ancestors 'none'" } : {}),
  // Tests sign several devices in from one address.
  syncRateLimit: { max: 100_000, windowMs: 60_000 },
  authRateLimit: { max: 10_000, windowMs: 60_000 },
  signIn: { supabaseUrl: base, supabaseAnonKey: "dev-anon-key", verify: (t) => supabaseVerifier({ url: base, jwks })(t) },
});
({ jwks } = await fakeGoTrue(app, { baseUrl: () => base, code: process.env.DEV_CODE }));

// Explicit file list: the local console never serves .env files or directory listings.
if (process.env.DEV_WEB_CONSOLE === "1") {
  const site = new URL("../../../website/", import.meta.url);
  const files = ["console.html", "console/app.js", "console/ui.js", "console/organizations.js", "console/session.js", "console/cases.js", "console/hypergate.js", "console/console.css", "ds/tokens.css", "logo.svg", "favicon.svg", "fonts.css", "fonts/geist-latin-wght-normal.woff2", "privacy.html", ...["connections", "remote", "automations", "ci-runners"].map(n => "docs/" + n + ".html")];
  const types: Record<string,string> = {html:"text/html", js:"text/javascript", css:"text/css", svg:"image/svg+xml",woff2:"font/woff2"};
  for (const name of files) app.get("/"+name.replace(/\.html$/, ""), async (_req,reply) => reply.type(types[name.split(".").pop()!]).send(await readFile(new URL(name,site))));
}
// Opt-in, loopback-only benchmark. Never log a URL, id, header, account or body.
// JSON body bytes exclude HTTP headers, TLS and transport compression.
if (process.env.DEV_PREVIEW_METRICS === "1") {
  app.addHook("onSend", async (req, reply, payload) => {
    const route = req.routeOptions.url;
    if (route !== "/v1/sync/previews" && route !== "/v1/sync/push" && route !== "/v1/sync/pull") return;
    if (reply.statusCode !== 200 || typeof payload !== "string") return;
    const upload = route === "/v1/sync/push";
    const records = (upload ? req.body : JSON.parse(payload))?.objects;
    if (!Array.isArray(records)) return;
    const previews = records.filter(row => row.collection === "library-preview");
    const originals = records.filter(row => row.collection === "library").length;
    const batch = route === "/v1/sync/previews";
    if (!batch && !originals && !previews.length) return;
    console.log(JSON.stringify({
      operation: upload ? "push" : batch ? "batch" : "pull", originals,
      previews: previews.length, markers: previews.filter(row => !row.blob).length,
      requestBytes: Number(req.headers["content-length"] ?? 0), responseBytes: Buffer.byteLength(payload),
    }));
  });
}
await app.listen({ host: "127.0.0.1", port });
setInterval(() => processNewsletterBatch(db, mailer, base, "Nekko Labs LLC").catch((e) => console.error("newsletter send batch failed", e)), 2_000).unref();
console.log(`Nekko Cloud (local dev) on ${base} · plan ${plan} · fake Supabase Auth on the same port · email: ${resendKey ? "sent through Resend" : "printed here"}`);
