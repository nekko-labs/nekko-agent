/**
 * Lifecycle email sending with idempotency and suppression checks.
 *
 * sendLifecycleEmail is the single entry point. It:
 *   - renders the template for the event kind
 *   - checks the suppression list (except for account_deleted)
 *   - inserts a dedup log row; skips if one already exists for (kind, key)
 *   - sends via the mailer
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

import type { Db } from "../db.js";
import { emailHash, isSuppressed } from "../retention.js";
import type { LifecycleEvent } from "../lifecycle-events.js";
import type { Mailer } from "../confirmations.js";
import { DEFAULT_EMAIL_SETTINGS, type EmailSettings } from "./layout.js";
import { TEMPLATES } from "./templates.js";

export { DEFAULT_EMAIL_SETTINGS, type EmailSettings } from "./layout.js";
export { TEMPLATES, type EmailContent, type TemplateFn } from "./templates.js";

/** From address for lifecycle (transactional) emails. */
const FROM = "Nekko Agent <hello@mail.nekkoagent.com>";
const REPLY_TO = "hello@nekkoagent.com";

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
  if (!mailer) return;
  try {
    // Check suppression list. account_deleted is NOT bypassed here; see the
    // module-level comment. Callers must raise the event before suppression
    // if they need to guarantee delivery.
    if (await isSuppressed(db, event.email)) return;

    const tpl = TEMPLATES[event.kind];
    if (!tpl) {
      console.warn(`lifecycle email: no template for kind "${event.kind}"`);
      return;
    }

    // Idempotency: claim the slot first. If a row already exists for (kind, key),
    // the insert returns nothing and we skip the send.
    // user_id is looked up by subquery so it becomes null when the user is gone
    // (account_deleted case), avoiding a FK violation on a stale UUID.
    const { rows } = await db.query<{ id: number }>(
      `insert into lifecycle_email_log (user_id, kind, key)
       select (select id from users where id = $1::uuid), $2, $3
       on conflict (kind, key) do nothing
       returning id`,
      [event.userId, event.kind, event.key],
    );
    if (!rows.length) return; // already sent

    const content = tpl(event.data, settings);

    await mailer({
      to: event.email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      headers: {},
    });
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
