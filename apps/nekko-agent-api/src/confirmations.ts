import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.js";
import { action, ART, nightEmail, para, signOff } from "./emails/night.js";
import { emailHash, isSuppressed } from "./retention.js";

/** Always the mail. subdomain, so complaints about app mail never hurt the Google mail on nekkoagent.com. It is its own verified domain in Resend. */
export const CONFIRM_FROM = "Nekko Agent <hello@mail.nekkoagent.com>";
export const CONFIRM_REPLY_TO = "hello@nekkoagent.com";
export const CONFIRM_SUBJECT = "Confirm you want to join the Nekko Agent beta";

/** What the confirmation says per list: the website's beta form, or the app's setup wizard. */
const COPY: Record<string, { subject: string; line: string; button: string; ignore: string; why: string }> = {
  beta: {
    subject: CONFIRM_SUBJECT,
    line: "Someone signed up for the Nekko Agent beta with this email address. If that was you, press the button and you're on the list.",
    button: "Yes, that's me",
    ignore: "If it wasn't you, you can ignore this and we won't add you.",
    why: "You're getting this because this address was entered on our beta form.",
  },
  app: {
    subject: "Confirm your email for Nekko Agent updates",
    line: "Someone asked for Nekko Agent updates at this email address: at most one email a month about new features and important fixes. If that was you, press the button and you're on the list.",
    button: "Yes, that's me",
    ignore: "If it wasn't you, you can ignore this and we won't send you any.",
    why: "You're getting this because this address was entered in the Nekko Agent app.",
  },
  cloud: {
    subject: "Confirm your place on the Nekko Cloud waitlist",
    line: "Someone joined the Nekko Cloud waitlist with this email address. If that was you, press the button and you're on the list.",
    button: "Yes, that's me",
    ignore: "If it wasn't you, you can ignore this and we won't add you.",
    why: "You're getting this because this address was entered on our Nekko Cloud waitlist.",
  },
};
const copyFor = (list: string) => COPY[list] ?? COPY.beta;
const LINK_DAYS = 7;

export interface Email {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Same key within 24 hours: Resend sends the email once, however often it is asked. At most 256 characters. */
  idempotencyKey?: string;
}

/**
 * A send that Resend refused. `retryable` means the trouble is the service, the
 * account or the rate (429, 5xx, a bad key, an unverified domain), so the same
 * email can go out later; otherwise this one email was refused for good.
 */
export class MailError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "MailError"; }
  get retryable(): boolean {
    // A 409 is the idempotency key: worth retrying only while another request with it is still running.
    if (this.status === 409) return this.message.includes("concurrent_idempotent_requests");
    return this.status === 429 || this.status >= 500 || this.status === 401 || this.status === 403;
  }
}

/** Whether the same email is worth sending again later. No answer at all (network, timeout) is. */
export const isRetryable = (e: unknown): boolean => !(e instanceof MailError) || e.retryable;

/** Sends one email; throws on failure. */
export type Mailer = (email: Email) => Promise<void>;

const SEND_TIMEOUT_MS = 15_000;

/**
 * Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 * The idempotency key is a header of the request, not of the email
 * (https://resend.com/docs/dashboard/emails/idempotency-keys).
 */
export function resendMailer(apiKey: string, fetchImpl: typeof fetch = fetch): Mailer {
  return async (email) => {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        ...(email.idempotencyKey ? { "idempotency-key": email.idempotencyKey } : {}),
      },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: JSON.stringify({
        from: CONFIRM_FROM,
        reply_to: CONFIRM_REPLY_TO,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: email.headers,
      }),
    });
    if (!res.ok) throw new MailError(`Resend answered ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
  };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Sends the confirmation email for a pending signup, unless one went out in
 * the last day. Claims the send in the database first (one statement), so two
 * signups at once can't both send. A failed send releases the claim and
 * records when sending first failed, for the retry job (`retryConfirmations`).
 * Returns whether an email was sent.
 */
export async function sendConfirmation(
  db: Db,
  signupId: string,
  mailer: Mailer | undefined,
  publicUrl: string,
  log: (msg: string) => void = console.log,
): Promise<boolean> {
  if (!mailer) {
    log("RESEND_API_KEY not set: signup saved, confirmation email skipped.");
    return false;
  }
  const token = randomBytes(32).toString("base64url");
  // Never email an address that unsubscribed. A failed check throws, so it
  // sends nothing rather than risk it.
  const target = await db.query<{ email: string }>("select email from signups where id = $1", [signupId]);
  if (!target.rows[0] || (await isSuppressed(db, target.rows[0].email))) return false;
  const { rows } = await db.query<{ email: string; list: string; unsubscribe_token: string; prev: string | null }>(
    `update signups s set
       confirm_token_hash = $2,
       confirm_expires_at = now() + make_interval(days => ${LINK_DAYS}),
       confirmation_sent_at = now()
     from (select confirmation_sent_at as prev from signups where id = $1) old
     where s.id = $1 and s.status = 'pending'
       and (s.confirmation_sent_at is null or s.confirmation_sent_at < now() - interval '1 day')
     returning s.email, s.list, s.unsubscribe_token, old.prev`,
    [signupId, hashToken(token)],
  );
  const row = rows[0];
  if (!row) return false;
  const base = publicUrl.replace(/\/$/, "");
  const confirm = `${base}/v1/signups/confirm?token=${token}`;
  const unsubscribe = `${base}/v1/signups/unsubscribe?token=${row.unsubscribe_token}`;
  try {
    const copy = copyFor(row.list);
    await mailer({ to: row.email, subject: copy.subject, ...confirmationBody(row.list, confirm, unsubscribe), headers: unsubscribeHeaders(unsubscribe) });
    return true;
  } catch (e) {
    await db.query(
      `update signups set confirm_token_hash = null, confirm_expires_at = null, confirmation_sent_at = $2,
         confirmation_failed_at = case when $2::timestamptz is null then coalesce(confirmation_failed_at, now()) else confirmation_failed_at end
       where id = $1`,
      [signupId, row.prev],
    );
    throw e;
  }
}

/** Pending signups never emailed are retried this many at a time. */
const RETRY_BATCH = 50;

/**
 * Sends the confirmation email to pending signups that were never emailed:
 * one whose email failed (Resend down or refusing it), or saved while there
 * was no Resend key. Runs hourly. Each send claims its row first, so a
 * signup arriving at the same moment can't double it. Returns how many went out.
 */
export async function retryConfirmations(
  db: Db,
  mailer: Mailer | undefined,
  publicUrl: string,
  log: (msg: string) => void = console.log,
): Promise<number> {
  if (!mailer) return 0;
  const { rows } = await db.query<{ id: string }>(
    `select id from signups where status = 'pending' and confirmation_sent_at is null
     order by confirmation_failed_at nulls first, created_at limit ${RETRY_BATCH}`,
    [],
  );
  let sent = 0;
  for (const { id } of rows) {
    try {
      if (await sendConfirmation(db, id, mailer, publicUrl, log)) sent++;
    } catch (e) {
      log(`confirmation retry failed for signup ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return sent;
}

/** RFC 8058 one-click unsubscribe, so mail apps can show their own Unsubscribe button. */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/**
 * The email carries no text the sender chose: anyone can sign up any address,
 * so a name typed into the form would be words of their choosing delivered
 * from our domain to someone else's inbox.
 */
export function confirmationBody(list: string, confirm: string, unsubscribe: string): { html: string; text: string } {
  const copy = copyFor(list);
  return nightEmail({
    preview: "Press the button and you're on the list.",
    art: ART.watching,
    title: "Confirm your email",
    body: [
      para("Hi there,"),
      para(copy.line),
      action(copy.button, confirm),
      para(`The link lasts ${LINK_DAYS} days. ${copy.ignore}`),
      signOff("Thanks,", "The Nekko Agent team"),
    ],
    why: copy.why,
    unsubscribe: { url: unsubscribe },
    address: process.env.NEKKO_POSTAL_ADDRESS,
  });
}

/** Whether a confirm link would still work, without using it. */
export async function confirmTokenValid(db: Db, token: string): Promise<boolean> {
  if (!token || token.length > 100) return false;
  const { rows } = await db.query(
    "select 1 from signups where confirm_token_hash = $1 and confirm_expires_at > now() and status = 'pending'",
    [hashToken(token)],
  );
  return rows.length > 0;
}

/** Whether a confirm link already did its job, so opening it again says so instead of "expired". */
export async function alreadyConfirmed(db: Db, token: string): Promise<boolean> {
  if (!token || token.length > 100) return false;
  const { rows } = await db.query(
    "select 1 from signups where confirm_token_hash = $1 and status in ('confirmed', 'invited', 'joined')",
    [hashToken(token)],
  );
  return rows.length > 0;
}

/** Whether an unsubscribe link belongs to a signup, or was already used. */
export async function unsubscribeTokenKnown(db: Db, token: string): Promise<boolean> {
  if (!token || token.length > 100) return false;
  const live = await db.query("select 1 from signups where unsubscribe_token = $1", [token]);
  if (live.rows.length) return true;
  return (await db.query("select 1 from used_unsubscribe_tokens where token_hash = $1", [hashToken(token)])).rows.length > 0;
}

export interface ConfirmedSignup { id: string; email: string; list: string; unsubscribeToken: string }

/** Uses a confirm token once. Null for an expired, used or unknown token. The hash stays, for `alreadyConfirmed`. */
export async function confirmSignup(db: Db, token: string): Promise<ConfirmedSignup | null> {
  if (!token || token.length > 100) return null;
  const { rows } = await db.query<{ id: string; email: string; list: string; unsubscribe_token: string }>(
    `update signups set status = 'confirmed', confirmed_at = now(), updated_at = now()
     where confirm_token_hash = $1 and confirm_expires_at > now() and status = 'pending'
     returning id, email, list, unsubscribe_token`,
    [hashToken(token)],
  );
  const row = rows[0];
  return row ? { id: row.id, email: row.email, list: row.list, unsubscribeToken: row.unsubscribe_token } : null;
}

/**
 * Unsubscribes the address the token belongs to: puts it on the suppression
 * list and deletes its signup row, in one transaction (both or neither).
 * Idempotent: an already-used token answers true. False for an unknown token.
 */
export async function unsubscribe(db: Db, token: string): Promise<boolean> {
  if (!token || token.length > 100) return false;
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ email: string }>("select email from signups where unsubscribe_token = $1", [token]);
    if (!rows.length) {
      const used = await tx.query("select 1 from used_unsubscribe_tokens where token_hash = $1", [hashToken(token)]);
      return used.rows.length > 0;
    }
    await tx.query("insert into email_suppressions (email_hash) values ($1) on conflict do nothing", [emailHash(rows[0].email)]);
    await tx.query("insert into used_unsubscribe_tokens (token_hash) values ($1) on conflict do nothing", [hashToken(token)]);
    // Every list row for the address goes: they asked not to hear from us.
    await tx.query("delete from signups where lower(email) = lower($1)", [rows[0].email]);
    return true;
  });
}

/**
 * Presses the page's button once a person is looking at it: a visible tab, not
 * a prerendered or automated one. The button shows if that takes over 4 seconds.
 */
const AUTO_SUBMIT = `(() => {
  const form = document.querySelector("form"), button = form.querySelector("button");
  if (navigator.webdriver) return;
  button.hidden = true;
  setTimeout(() => { button.hidden = false; }, 4000);
  let sent = false;
  const go = () => {
    if (sent || document.prerendering || document.visibilityState !== "visible") return;
    sent = true;
    form.submit();
  };
  document.addEventListener("visibilitychange", go);
  document.addEventListener("prerenderingchange", go);
  go();
})();`;

/** The CSP source that lets that one script run, and no other. */
export const AUTO_SUBMIT_SOURCE = `'sha256-${createHash("sha256").update(AUTO_SUBMIT).digest("base64")}'`;

/**
 * Where the confirm link lands. It confirms by itself, so the click in the
 * email is the only one. The link still never acts on a plain request: mail
 * security scanners open every link in a message, and most don't run the page.
 * Without scripts, the button does it.
 */
export function confirmPage(action: string): string {
  return page("Confirming your email", `<p>This only takes a moment.</p><form method="post" action="${escape(action)}"><button type="submit">Confirm my email</button></form><script>${AUTO_SUBMIT}</script>`);
}

/**
 * A page whose one button posts back to `action`. The unsubscribe link lands
 * here instead of acting on open: mail security scanners open every link in a
 * message, and would otherwise unsubscribe people who never asked.
 */
export function buttonPage(title: string, text: string, action: string, button: string): string {
  return page(title, `<p>${escape(text)}</p><form method="post" action="${escape(action)}"><button type="submit">${escape(button)}</button></form>`);
}

/** The small branded page the confirm and unsubscribe links land on. */
export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · Nekko Agent</title>
<style>
:root{--ink:#000000;--muted:#52525e;--bg:#fbf6f8;--accent:#5a2352}
@media (prefers-color-scheme:dark){:root{--ink:#ffffff;--muted:#a3a1b0;--bg:#0c0c11;--accent:#c99bb3}}
body{margin:0;background:var(--bg);color:var(--ink);font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif;display:grid;place-items:center;min-height:100vh}
main{max-width:460px;padding:32px 20px;text-align:center}
h1{font-size:28px;margin:0 0 12px;background:linear-gradient(110deg,#5a2352,#c084b5);-webkit-background-clip:text;background-clip:text;color:transparent}
@media (prefers-color-scheme:dark){h1{background-image:linear-gradient(110deg,#854f6c,#e6d0dc)}}
p{color:var(--muted);line-height:1.5}a{color:var(--accent)}
button{margin:12px 0 4px;font:inherit;font-weight:600;color:#fff;background:linear-gradient(115deg,#190019,#3a1438);border:0;border-radius:999px;padding:12px 22px;cursor:pointer}
button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
</style></head><body><main><h1>${escape(title)}</h1>${body}<p><a href="https://nekkoagent.com">nekkoagent.com</a></p></main></body></html>`;
}
