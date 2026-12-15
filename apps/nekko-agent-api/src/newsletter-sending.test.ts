/** Sending newsletters for real: consent, unsubscribing, scheduling, retries and double sends. */
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isRetryable, MailError, resendMailer, type Email, type Mailer } from "./confirmations.js";
import type { Db } from "./db.js";
import { sendTransactional } from "./emails/index.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { processNewsletterBatch } from "./team-dashboard.js";
import { pgliteDb } from "./test-db.js";

const PUBLIC = "https://api.test";
let db: Db;
let sent: Email[];
const capture: Mailer = async (email) => { sent.push(email); };

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  sent = [];
});
afterEach(() => db.close());

const server = (mailer: Mailer | undefined = capture) => buildServer({ db, allowedOrigins: [], mailer, publicUrl: PUBLIC });
const tick = (mailer: Mailer = capture) => processNewsletterBatch(db, mailer, PUBLIC, "Nekko Labs LLC");

async function account(email: string, admin = false): Promise<{ headers: Record<string, string>; userId: string }> {
  const { rows } = await db.query<{ id: string }>("insert into users (email, email_verified) values ($1, true) returning id", [email]);
  const userId = rows[0].id;
  if (admin) await db.query("insert into staff_members (user_id, role) values ($1, 'admin')", [userId]);
  const token = `nk_${createHash("sha256").update(userId).digest("base64url")}`;
  await db.query("insert into api_tokens (user_id, token_hash, expires_at) values ($1, $2, now() + interval '7 days')",
    [userId, createHash("sha256").update(token).digest()]);
  return { headers: { authorization: `Bearer ${token}` }, userId };
}
const optIn = (email: string) =>
  db.query("insert into signups (email, status, marketing_opt_in) values ($1, 'confirmed', true)", [email]);

async function send(app: ReturnType<typeof server>, headers: Record<string, string>, payload: Record<string, unknown> = {}) {
  const { rows } = await db.query<{ id: string }>("insert into newsletter_sends (subject, body_md) values ('News', 'Hello') returning id", []);
  const res = await app.inject({ method: "POST", url: `/v1/staff/newsletters/${rows[0].id}/send`, headers, payload });
  return { id: rows[0].id, res };
}
const newsletter = async (id: string) =>
  (await db.query<{ status: string; sent_count: number; failed_count: number }>("select status, sent_count, failed_count from newsletter_sends where id = $1", [id])).rows[0];
const items = async (id: string) =>
  (await db.query<{ email: string; status: string }>("select email, status from newsletter_send_items where send_id = $1 order by email", [id])).rows;
const unsubscribePath = (email: Email) => email.headers["List-Unsubscribe"].slice(1, -1).replace(PUBLIC, "");
const oneClick = (app: ReturnType<typeof server>, url: string) => app.inject({
  method: "POST", url, payload: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" },
});

describe("newsletter unsubscribe", () => {
  it("a beta signup who unsubscribes is not mailed again, and keeps their beta place", async () => {
    const app = server();
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("Ada@example.com");
    await send(app, headers);
    await tick();
    expect(sent.map((e) => e.to)).toEqual(["ada@example.com"]);
    expect((await oneClick(app, unsubscribePath(sent[0]))).statusCode).toBe(200);

    const next = await send(app, headers);
    await tick();
    expect(next.res.json().total_count).toBe(0);
    expect(sent).toHaveLength(1);
    expect((await db.query("select status, marketing_opt_in from signups", [])).rows).toEqual([{ status: "confirmed", marketing_opt_in: false }]);
  });

  it("records an account's withdrawal in its consent history", async () => {
    const app = server();
    const { headers } = await account("admin@nekkolabs.com", true);
    const user = await account("user@example.com");
    await db.query("update users set marketing_consent = true where id = $1", [user.userId]);
    await send(app, headers);
    await tick();
    await oneClick(app, unsubscribePath(sent[0]));
    await oneClick(app, unsubscribePath(sent[0]));
    expect((await db.query("select marketing_consent from users where id = $1", [user.userId])).rows).toEqual([{ marketing_consent: false }]);
    expect((await db.query("select kind, value from consent_history where user_id = $1", [user.userId])).rows).toEqual([{ kind: "marketing", value: false }]);
  });

  it("someone who unsubscribes between scheduling and sending is skipped", async () => {
    const app = server();
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    await optIn("b@example.com");
    const { id } = await send(app, headers);
    await db.query("update signups set marketing_opt_in = false where email = 'a@example.com'", []);
    await tick();
    expect(sent.map((e) => e.to)).toEqual(["b@example.com"]);
    expect(await items(id)).toEqual([{ email: "a@example.com", status: "skipped" }, { email: "b@example.com", status: "sent" }]);
    expect((await newsletter(id)).status).toBe("sent");
  });

  it("turning marketing off in the account also covers the same address's beta signup", async () => {
    const app = server();
    const { headers } = await account("admin@nekkolabs.com", true);
    const user = await account("user@example.com");
    await optIn("User@example.com");
    const res = await app.inject({ method: "PUT", url: "/v1/account/profile", headers: user.headers, payload: { marketing: false } });
    expect(res.statusCode).toBe(200);
    expect((await send(app, headers)).res.json().total_count).toBe(0);
  });
});

describe("newsletter worker", () => {
  it("sends a scheduled newsletter once its time comes, not before", async () => {
    const app = server();
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    const { id, res } = await send(app, headers, { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(res.json().status).toBe("scheduled");
    await tick();
    expect(sent).toHaveLength(0);
    await db.query("update newsletter_sends set scheduled_at = now() - interval '1 minute' where id = $1", [id]);
    await tick();
    expect(sent).toHaveLength(1);
    expect(await newsletter(id)).toMatchObject({ status: "sent", sent_count: 1 });
  });

  it("refuses a schedule time it can't read", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    const { res } = await send(server(), headers, { scheduledAt: "next tuesday" });
    expect(res.statusCode).toBe(400);
  });

  it("finishes a newsletter that has nobody to go to", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    const { id } = await send(server(), headers);
    await tick();
    expect((await newsletter(id)).status).toBe("sent");
  });

  it("overlapping ticks never mail anyone twice", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    await send(server(), headers);
    const slow: Mailer = async (email) => { await new Promise((r) => setTimeout(r, 50)); sent.push(email); };
    await Promise.all([tick(slow), tick(slow)]);
    expect(sent).toHaveLength(1);
  });

  it("an address with a backslash doesn't break the send for everyone", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a\\b@example.com");
    await optIn("ok@example.com");
    expect((await send(server(), headers)).res.statusCode).toBe(202);
  });
});

describe("newsletter test send", () => {
  it("says so when the email did not go out", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    const { rows } = await db.query<{ id: string }>("insert into newsletter_sends (subject, body_md) values ('s', 'b') returning id", []);
    const url = `/v1/staff/newsletters/${rows[0].id}/test-send`;
    const broken = server(async () => { throw new Error("Resend answered 403"); });
    expect((await broken.inject({ method: "POST", url, headers })).statusCode).toBe(502);
    const unset = buildServer({ db, allowedOrigins: [], publicUrl: PUBLIC });
    expect((await unset.inject({ method: "POST", url, headers })).statusCode).toBe(503);
  });
});

describe("when Resend refuses", () => {
  const resend = (answer: () => Response, requests: RequestInit[] = []) =>
    resendMailer("re_test", (async (_url: string, init: RequestInit) => { requests.push(init); return answer(); }) as unknown as typeof fetch);

  it("keeps everyone pending on a rate limit, then sends on a later tick", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    await optIn("b@example.com");
    const { id } = await send(server(), headers);
    const requests: RequestInit[] = [];
    await expect(tick(resend(() => new Response("{}", { status: 429 }), requests))).rejects.toThrow("429");
    expect(requests).toHaveLength(1);
    expect((await items(id)).map((i) => i.status)).toEqual(["pending", "pending"]);
    await tick();
    expect(await newsletter(id)).toMatchObject({ status: "sent", sent_count: 2, failed_count: 0 });
  });

  it("gives up on one refused address and carries on", async () => {
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    await optIn("b@example.com");
    const { id } = await send(server(), headers);
    let n = 0;
    await tick(resend(() => new Response("{}", { status: n++ ? 200 : 422 })));
    expect(await newsletter(id)).toMatchObject({ status: "sent", sent_count: 1, failed_count: 1 });
  });

  it("sends the idempotency key as a request header, not an email header", async () => {
    const requests: RequestInit[] = [];
    const { headers } = await account("admin@nekkolabs.com", true);
    await optIn("a@example.com");
    await send(server(), headers);
    await tick(resend(() => new Response("{}"), requests));
    expect((requests[0].headers as Record<string, string>)["idempotency-key"]).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(JSON.parse(String(requests[0].body)).headers)).toEqual(["List-Unsubscribe", "List-Unsubscribe-Post"]);
  });

  it("a key reused with another body is not retried for ever", () => {
    expect(isRetryable(new MailError("Resend answered 409: invalid_idempotent_request", 409))).toBe(false);
    expect(isRetryable(new MailError("Resend answered 409: concurrent_idempotent_requests", 409))).toBe(true);
    expect(isRetryable(new TypeError("fetch failed"))).toBe(true);
  });
});

describe("sendTransactional", () => {
  const email = { to: "a@example.com", kind: "team_invite", key: "invite-1", subject: "s", html: "<p>h</p>", text: "t" };

  it("sends once per kind and key", async () => {
    expect(await sendTransactional(db, capture, email)).toBe("sent");
    expect(await sendTransactional(db, capture, email)).toBe("duplicate");
    expect(await sendTransactional(db, capture, { ...email, key: "invite-2" })).toBe("sent");
    expect(sent).toHaveLength(2);
  });

  it("throws on a failed send and lets the next try through", async () => {
    await expect(sendTransactional(db, async () => { throw new Error("down"); }, email)).rejects.toThrow("down");
    expect(await sendTransactional(db, capture, email)).toBe("sent");
  });

  it("never writes to a suppressed address, and is off without a mailer", async () => {
    await db.query("insert into email_suppressions (email_hash) values ($1)", [createHash("sha256").update(email.to).digest("hex")]);
    expect(await sendTransactional(db, capture, email)).toBe("suppressed");
    expect(await sendTransactional(db, undefined, email)).toBe("off");
    expect(sent).toHaveLength(0);
  });
});

it("the Nekko Cloud waitlist confirmation says waitlist, not beta", async () => {
  const res = await server().inject({ method: "POST", url: "/v1/signups", payload: { email: "a@example.com", list: "cloud" } });
  expect(res.statusCode).toBe(202);
  expect(sent[0].subject).toBe("Confirm your place on the Nekko Cloud waitlist");
  expect(sent[0].text).not.toContain("beta");
});
