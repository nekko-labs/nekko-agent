import { existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Email } from "../confirmations.js";
import type { Db } from "../db.js";
import { migrate } from "../migrate.js";
import { buildServer } from "../server.js";
import { newsletterEmailBody } from "../team-dashboard.js";
import { pgliteDb } from "../test-db.js";
import { BETA_WELCOME_SUBJECT, betaWelcome } from "./beta-welcome.js";
import { COMPANY_ADDRESS } from "./layout.js";
import { sendLifecycleEmail, DEFAULT_EMAIL_SETTINGS } from "./index.js";
import { ART } from "./night.js";

const PUBLIC = "https://api.test";
const ORIGIN = "https://nekkoagent.com";
let db: Db;
let sent: Email[];
let failing: boolean;
const mailer = async (e: Email) => { if (failing) throw new Error("down"); sent.push(e); };

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  sent = [];
  failing = false;
});
afterEach(() => db.close());

const server = () => buildServer({ db, allowedOrigins: [ORIGIN], mailer, publicUrl: PUBLIC, rateLimit: { max: 100, windowMs: 60_000 } });
const post = (app: ReturnType<typeof server>, url: string) =>
  app.inject({ method: "POST", url, payload: "", headers: { "content-type": "application/x-www-form-urlencoded" } });
const pathIn = (e: Email, path: string) => e.text.match(new RegExp(`${PUBLIC}(${path}\\?token=[\\w-]+)`))![1];
const settle = () => new Promise((r) => setTimeout(r, 50));

async function confirm(app: ReturnType<typeof server>, list: string) {
  await app.inject({ method: "POST", url: "/v1/signups", headers: { origin: ORIGIN }, payload: { email: "ada@example.com", name: "Ada <b>", list, marketing: true } });
  const url = pathIn(sent.at(-1)!, "/v1/signups/confirm");
  const res = await post(app, url);
  await settle();
  return { res, url };
}

it("every pose is on the website", () => {
  for (const { file } of Object.values(ART)) expect(existsSync(new URL(`../../../website/email/${file}`, import.meta.url)), file).toBe(true);
});

describe("beta welcome", () => {
  it("goes out once, after confirming, with a working unsubscribe link and no typed name", async () => {
    const app = server();
    const { url } = await confirm(app, "beta");
    await post(app, url);
    await settle();
    expect(sent).toHaveLength(2);
    const welcome = sent[1];
    expect(welcome.subject).toBe(BETA_WELCOME_SUBJECT);
    expect(welcome.html).not.toContain("Ada");
    expect(welcome.text).toContain("No. 0001");
    expect(welcome.text).toContain("Join the Nekko Dojo: https://nekkoagent.com/discord");
    // Confirming is not an invitation, so the account page would turn them away.
    expect(welcome.html).not.toContain("/account");
    expect(welcome.text).toContain(COMPANY_ADDRESS);
    expect(welcome.headers["List-Unsubscribe"]).toContain("/v1/signups/unsubscribe?token=");
    expect((await post(app, pathIn(welcome, "/v1/signups/unsubscribe"))).statusCode).toBe(200);
  });

  it("leaves the number out when there isn't one", () => {
    const { html, text } = betaWelcome(null, "https://u.test");
    expect(html + text).not.toContain("No. ");
    expect(text).not.toMatch(/undefined|null|\n{3}/);
  });

  it("is only for the beta list", async () => {
    await confirm(server(), "app");
    expect(sent).toHaveLength(1);
  });

  it("a failed welcome does not fail the confirmation", async () => {
    const app = server();
    await app.inject({ method: "POST", url: "/v1/signups", headers: { origin: ORIGIN }, payload: { email: "ada@example.com", list: "beta" } });
    failing = true;
    expect((await post(app, pathIn(sent[0], "/v1/signups/confirm"))).statusCode).toBe(200);
    await settle();
  });
});

describe("account emails", () => {
  it("carry a link that stops updates but not account email", async () => {
    const { rows } = await db.query<{ id: string }>("insert into users (email, marketing_consent) values ('ada@example.com', true) returning id", []);
    const send = (key: string) => sendLifecycleEmail(db, mailer, { kind: "payment_failed", userId: rows[0].id, email: "ada@example.com", key, data: { total: 2000, currency: "USD", nextRetryAt: "2026-12-19T00:00:00Z" } }, { ...DEFAULT_EMAIL_SETTINGS, apiUrl: PUBLIC });
    await send("a");
    expect(sent[0].html).toContain("Unsubscribe from updates");
    const opened = await server().inject({ method: "GET", url: pathIn(sent[0], "/v1/newsletters/unsubscribe") });
    expect(opened.body).toContain("Emails about your account still come.");
    expect((await db.query<{ marketing_consent: boolean }>("select marketing_consent from users", [])).rows[0].marketing_consent).toBe(true);
    expect((await post(server(), pathIn(sent[0], "/v1/newsletters/unsubscribe"))).statusCode).toBe(200);
    expect((await db.query<{ marketing_consent: boolean }>("select marketing_consent from users", [])).rows[0].marketing_consent).toBe(false);
    await send("b");
    expect(sent).toHaveLength(2);
  });
});

describe("newsletter", () => {
  const { html, text } = newsletterEmailBody("What's <new>", "Hi\n\n## A & B\n- one\n\n[See it](https://nekkoagent.com/?a=1&b=2)\n\nAsk in the [Dojo](https://nekkoagent.com/discord).", "https://u.test", COMPANY_ADDRESS);
  it("escapes the subject and styles the Markdown", () => {
    expect(html).toContain("What&#39;s &lt;new&gt;</h1>");
    expect(html).toContain("A &amp; B</h2>");
    expect(html).not.toMatch(/<(p|ul|li|h2)>/);
  });
  it("turns a paragraph that is only a link into the button", () => {
    expect(html).toMatch(/bgcolor="#e3b5cf"[^>]*><a href="https:\/\/nekkoagent\.com\/\?a=1&amp;b=2"[^>]*>See it<\/a>/);
    expect(html.match(/bgcolor="#e3b5cf"/g)).toHaveLength(1);
  });
  it("breaks a line that ends in two spaces", () => {
    expect(newsletterEmailBody("s", "Until next time,  \nNekko", "https://u.test", COMPANY_ADDRESS).html).toMatch(/Until next time,\s*<br>\s*Nekko/);
  });
  it("keeps the links in the plain version", () => {
    expect(text).toContain("https://nekkoagent.com/discord");
    expect(text).toContain("Unsubscribe: https://u.test");
  });
});
