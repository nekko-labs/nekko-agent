/**
 * Lifecycle email sending with idempotency and suppression checks.
 *
 * sendTransactional sends any one-off email; sendLifecycleEmail is the entry
 * point for the typed account and billing events on top of it. It:
 *   - renders the template for the event kind
 *   - checks the suppression list (except for account_deleted)
 *   - inserts a dedup log row; skips if one already exists for (kind, key)
 *   - sends via the mailer, and gives the log row back if that fails
 *   - never throws into the caller (logs and carries on)
 *   - never logs the email address or message body
 *
 * Privacy note on account_deleted:
 *   The suppression list is written during account deletion, before the caller
 *   has a chance to raise account_deleted. By the time sendLifecycleEmail runs,
 *   the address is already suppressed. Rather than bypass the check at send time
 *   (which would generalize to all callers), the account management code should
 *   raise the account_deleted event BEFORE the final transaction that suppresses
 *   the address. The event data bag carries the address, so it is available even
 *   after the user row is gone. If that ordering is not followed, this function
 *   will silently skip the deletion confirmation - which is a reasonable fail-safe
 *   given GDPR's "right to be forgotten". Callers that need to guarantee the
 *   confirmation is sent must raise the event before suppression.
 */

import { createHash } from "node:crypto";
import type { Db } from "../db.js";
import { isSuppressed } from "../retention.js";
import type { LifecycleEvent } from "../lifecycle-events.js";
import type { Mailer } from "../confirmations.js";
import { DEFAULT_EMAIL_SETTINGS, type EmailSettings } from "./layout.js";
import { NIGHT_KINDS, TEMPLATES } from "./templates.js";
import { updatesUnsubscribeUrl } from "./unsubscribe.js";

export { DEFAULT_EMAIL_SETTINGS, type EmailSettings } from "./layout.js";
export { TEMPLATES, type EmailContent, type TemplateFn } from "./templates.js";

/** One transactional email: something the person did or asked for, never marketing. */
export interface TransactionalEmail {
  to: string;
  /** What the email is, for the log: `team_invite`, `export_ready`. */
  kind: string;
  /** What happened, unique within the kind: an invoice id, an invite id. One email per (kind, key), ever. */
  key: string;
  /** The account it belongs to, if any. */
  userId?: string | null;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export type SendResult = "sent" | "duplicate" | "suppressed" | "off";

/**
 * Sends any transactional email once. Use this for a new kind of email instead
 * of calling the mailer: it skips addresses that asked never to be emailed,
 * sends once per (kind, key), and gives the claim back when the send fails so
 * the caller can try again. Throws when the send fails. Wrap the body in
 * `htmlLayout` / `textLayout` (layout.ts). Marketing goes through newsletters,
 * which check consent and carry an unsubscribe link.
 */
export async function sendTransactional(db: Db, mailer: Mailer | undefined, email: TransactionalEmail): Promise<SendResult> {
  if (!mailer) return "off";
  if (await isSuppressed(db, email.to)) return "suppressed";
  // Claim first, so two callers at once can't both send. user_id is looked up
  // by subquery so it becomes null when the user is gone (account_deleted),
  // avoiding a foreign key violation on a stale id.
  const { rows } = await db.query<{ id: number }>(
    `insert into lifecycle_email_log (user_id, kind, key)
     select (select id from users where id = $1::uuid), $2, $3
     on conflict (kind, key) do nothing
     returning id`,
    [email.userId ?? null, email.kind, email.key],
  );
  if (!rows.length) return "duplicate";
  try {
    await mailer({
      to: email.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: email.headers ?? {},
      // A send that timed out may have gone through: the same key stops a second copy.
      idempotencyKey: createHash("sha256").update(`${email.kind}:${email.key}`).digest("hex"),
    });
  } catch (e) {
    await db.query("delete from lifecycle_email_log where id = $1", [rows[0].id]);
    throw e;
  }
  return "sent";
}

/**
 * Sends a lifecycle email, idempotent per (kind, key).
 *
 * @param db       The database (for the email log and suppression checks).
 * @param mailer   The sending function; if undefined, nothing is sent.
 * @param event    The lifecycle event to send.
 * @param settings Email footer settings (seller name, address, base URL).
 */
export async function sendLifecycleEmail(
  db: Db,
  mailer: Mailer | undefined,
  event: LifecycleEvent,
  settings: EmailSettings = DEFAULT_EMAIL_SETTINGS,
): Promise<void> {
  try {
    const tpl = TEMPLATES[event.kind];
    if (!tpl) {
      console.warn(`lifecycle email: no template for kind "${event.kind}"`);
      return;
    }
    if (mailer && settings.apiUrl && NIGHT_KINDS.has(event.kind)) {
      settings = { ...settings, unsubscribeUrl: await updatesUnsubscribeUrl(db, event.email, settings.apiUrl) };
    }
    // account_deleted does not bypass the suppression check; see the module comment.
    await sendTransactional(db, mailer, { to: event.email, kind: event.kind, key: event.key, userId: event.userId, ...tpl(event.data, settings) });
  } catch (err) {
    // Never throw into the caller. Log the kind only, never the address or body.
    console.error(`lifecycle email failed (kind=${event.kind}, key=${event.key.slice(0, 20)}):`, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Creates a LifecycleSink backed by the database and mailer.
 * Wire this into the server and pass it to billing/account event raisers.
 */
export function createLifecycleSink(
  db: Db,
  mailer: Mailer | undefined,
  settings?: EmailSettings,
): import("../lifecycle-events.js").LifecycleSink {
  return (event) => sendLifecycleEmail(db, mailer, event, settings);
}
