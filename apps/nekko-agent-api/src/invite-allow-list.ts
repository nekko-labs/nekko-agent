/**
 * DB-backed invite allowlist (migration 0030). Extends the env-var account gate
 * (NEKKO_ACCOUNTS_ALLOWED_EMAILS) so invited waitlist signups can create an
 * account without the team touching the env var each time.
 *
 * NOTE: the coming-soon branch (nekko-cloud/coming-soon) is adding a parallel
 * `isBetaAllowed(db, email)` function. When that PR merges, consolidate:
 * extend their function to call `inviteDbAllowed` and remove this file, or
 * merge both into one place. Avoid duplicate logic; avoid duplicate tables.
 */

import type { Db } from "./db.js";

/** True when `email` has an unused invite_allow_list row (case-insensitive). */
export async function inviteDbAllowed(db: Db, email: string): Promise<boolean> {
  const { rows } = await db.query(
    "select 1 from invite_allow_list where lower(email) = lower($1) and used_at is null",
    [email],
  );
  return rows.length > 0;
}

/**
 * Marks the matching invite row as used (sets used_at = now()).
 * Called once when the invited user creates their account so the slot is consumed.
 * Idempotent: safe to call when no row exists or the row is already used.
 */
export async function markInviteUsed(db: Db, email: string): Promise<void> {
  await db.query(
    "update invite_allow_list set used_at = now() where lower(email) = lower($1) and used_at is null",
    [email],
  );
}
