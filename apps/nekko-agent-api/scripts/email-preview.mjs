/**
 * Email preview script.
 * Renders every lifecycle email template and the signup, beta and newsletter emails to HTML files in a temporary folder.
 *
 * Usage:
 *   node apps/nekko-agent-api/scripts/email-preview.mjs [--out /path/to/dir]
 *
 * Run from the worktree root (nekko-agent or the lifecycle-emails worktree).
 * Requires the TypeScript source to be compiled first (npm run build in
 * apps/nekko-agent-api), or use ts-node / tsx if available.
 *
 * The output folder defaults to os.tmpdir()/nekko-email-preview-<timestamp>.
 * Files are named <kind>.html and <kind>.txt.
 * This script never opens a browser window.
 */

import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Resolve the compiled dist or ts source depending on what is available.
// When running from the worktree we prefer the compiled output.
const distDir = resolve(__dirname, "../dist/emails");
const srcDir = resolve(__dirname, "../src/emails");

// We try to import the compiled version; if that fails we bail with a clear message.
let TEMPLATES, DEFAULT_EMAIL_SETTINGS;
try {
  const mod = await import(pathToFileURL(join(distDir, "templates.js")).href);
  TEMPLATES = mod.TEMPLATES;
  DEFAULT_EMAIL_SETTINGS = (await import(pathToFileURL(join(distDir, "layout.js")).href)).DEFAULT_EMAIL_SETTINGS;
} catch {
  console.error(
    "Could not load compiled templates. Run `npm run build` in apps/nekko-agent-api first.\n" +
    `  Tried: ${join(distDir, "templates.js")}`,
  );
  process.exit(1);
}

// Determine output directory from --out flag or a temp folder.
const outIdx = process.argv.indexOf("--out");
const outDir = outIdx !== -1 && process.argv[outIdx + 1]
  ? process.argv[outIdx + 1]
  : join(tmpdir(), `nekko-email-preview-${Date.now()}`);

mkdirSync(outDir, { recursive: true });

// Sample data covering all optional fields so templates show real content.
const sampleData = {
  trialEndsAt: "2026-12-14T00:00:00Z",
  hasPaymentMethod: false,
  bonusDays: 7,
  bonusDaysGranted: 7,
  brand: "Visa",
  last4: "4242",
  invoiceId: "inv_001",
  number: "NL-2026-000001",
  total: 1500,
  currency: "USD",
  nextRetryAt: "2026-12-15T00:00:00Z",
  fromPlan: "free",
  toPlan: "pro",
  fromInterval: "month",
  toInterval: "year",
  effectiveAt: "2026-12-14T00:00:00Z",
  endsAt: "2026-12-31T00:00:00Z",
  deleteAt: "2026-12-21T00:00:00Z",
  interval: "month",
};

const settings = {
  ...DEFAULT_EMAIL_SETTINGS,
  baseUrl: "https://nekkoagent.com",
  unsubscribeUrl: "https://example.com/unsubscribe",
};

let count = 0;
for (const [kind, tplFn] of Object.entries(TEMPLATES)) {
  const result = tplFn(sampleData, settings);
  const htmlPath = join(outDir, `${kind}.html`);
  const txtPath = join(outDir, `${kind}.txt`);
  writeFileSync(htmlPath, result.html, "utf8");
  writeFileSync(txtPath, `Subject: ${result.subject}\n\n${result.text}`, "utf8");
  count++;
}

// Emails sent outside the lifecycle templates. The links are samples.
const load = (file) => import(pathToFileURL(resolve(distDir, "..", file)).href);
const { confirmationBody } = await load("confirmations.js");
const { betaWelcome } = await load("emails/beta-welcome.js");
const { newsletterEmailBody } = await load("team-dashboard.js");
const UNSUBSCRIBE = "https://example.com/unsubscribe";
const NEWS = `Version 0.11 is out, and these are the bits I'd look at first.

## A Git panel
Your pull requests, checks and comments are all in one place now.

## Your computers find each other
Your desktops connect on their own, so there's no pairing to do.

## Your library on your phone
The things you've made sync to iPhone and Android through Nekko Cloud.

## Settings for each model
Pick the engine and draft for a model at the top of its page.

[See everything that's new](https://nekkoagent.com/docs)

If something's not working for you, tell us in the [Nekko Dojo](https://nekkoagent.com/discord) on Discord.

Until next time,  
Nekko`;
const extra = {
  "confirm-beta": confirmationBody("beta", "https://example.com/confirm", UNSUBSCRIBE),
  "confirm-app": confirmationBody("app", "https://example.com/confirm", UNSUBSCRIBE),
  "confirm-cloud": confirmationBody("cloud", "https://example.com/confirm", UNSUBSCRIBE),
  "beta_welcome": betaWelcome(new Date("2026-12-16T00:00:00Z"), UNSUBSCRIBE),
  "newsletter": newsletterEmailBody("What's new", NEWS, UNSUBSCRIBE),
  "payment_failed_final": TEMPLATES.payment_failed({ ...sampleData, final: true }, settings),
};
for (const [name, { html, text }] of Object.entries(extra)) {
  writeFileSync(join(outDir, `${name}.html`), html, "utf8");
  writeFileSync(join(outDir, `${name}.txt`), text, "utf8");
  count++;
}

console.log(`Rendered ${count} templates to ${outDir}`);
console.log("Files:");
for (const kind of [...Object.keys(TEMPLATES), ...Object.keys(extra)]) {
  console.log(`  ${kind}.html`);
  console.log(`  ${kind}.txt`);
}
