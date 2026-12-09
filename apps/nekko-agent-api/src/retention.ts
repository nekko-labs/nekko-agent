import { createHash } from "node:crypto";
import type { BlobStore } from "./blob-store.js";
import type { Db } from "./db.js";

export const UNCONFIRMED_DAYS = 30;

/** The suppression key for an address: SHA-256 of it trimmed and lowercased. */
export const emailHash = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

/** True when the address asked never to be emailed again. */
export async function isSuppressed(db: Db, email: string): Promise<boolean> {
  const { rows } = await db.query("select 1 from email_suppressions where email_hash = $1", [emailHash(email)]);
  return rows.length > 0;
}

/**
 * Deletes what the privacy policy says we don't keep, in one transaction:
 * - pending signups not confirmed within 30 days of their last confirmation
 *   email;
 * - pending signups never emailed because sending kept failing for 30 days
 *   after the first failure (the hourly retry gives up on them);
 * - any row for an address on the suppression list (saved before signups of
 *   unsubscribed addresses were refused);
 * - any signup marked unsubscribed (its address goes on the suppression list
 *   first, so it is never emailed again).
 * A pending signup never tried (no Resend key yet) is kept for the retry job.
 * Confirmed, invited and joined rows are never touched.
 */
export async function purgeSignups(db: Db): Promise<{ unconfirmed: number; undeliverable: number; suppressed: number; unsubscribed: number }> {
  return db.transaction(async (tx) => {
    const unsub = await tx.query<{ email: string }>("select email from signups where status = 'unsubscribed'", []);
    for (const { email } of unsub.rows) {
      await tx.query("insert into email_suppressions (email_hash) values ($1) on conflict do nothing", [emailHash(email)]);
    }
    const u = await tx.query("delete from signups where status = 'unsubscribed' returning id", []);
    // Suppression holds hashes only, so the match is made here, not in SQL.
    // Only rows never confirmed can carry a suppressed address (unsubscribing
    // deletes every row for it), and those are few.
    const open = await tx.query<{ id: string; email: string }>("select id, email from signups where status = 'pending'", []);
    const hashes = new Set((await tx.query<{ email_hash: string }>("select email_hash from email_suppressions", [])).rows.map((r) => r.email_hash));
    const gone = open.rows.filter((r) => hashes.has(emailHash(r.email))).map((r) => r.id);
    const s = gone.length ? await tx.query("delete from signups where id = any($1::uuid[]) returning id", [gone]) : { rows: [] };
    const p = await tx.query(
      `delete from signups
       where status = 'pending' and confirmed_at is null
         and confirmation_sent_at < now() - make_interval(days => ${UNCONFIRMED_DAYS})
       returning id`,
      [],
    );
    const f = await tx.query(
      `delete from signups
       where status = 'pending' and confirmation_sent_at is null
         and confirmation_failed_at < now() - make_interval(days => ${UNCONFIRMED_DAYS})
       returning id`,
      [],
    );
    return { unconfirmed: p.rows.length, undeliverable: f.rows.length, suppressed: s.rows.length, unsubscribed: u.rows.length };
  });
}

export const FEEDBACK_SCREENSHOT_DAYS = 90;

/**
 * Cleans up sealed files for the blob store (issue #4434). Meant for the
 * six-hourly purge alongside purgeSignups; not scheduled yet, because no
 * deployed server configures a store (every blob route answers 503).
 *
 * 1. Abandons upload sessions idle for 7 days: queues their keys for store
 *    deletion, releases their reservation.
 * 2. Removes orphaned blob refs (the revision they pointed at was purged):
 *    queues the blobs for deletion, subtracts from blob_bytes.
 * 3. Deletes ready blobs that no revision has named within 24 hours of
 *    completion (the push that completes an upload is expected within that
 *    window): queues for deletion, subtracts from blob_bytes.
 * 4. Processes the sync_blob_deletes retry queue: calls the store, retries
 *    with exponential backoff up to 5 attempts.
 */
export async function purgeBlobStore(
  db: Db,
  store: BlobStore,
): Promise<{ abandoned: number; orphaned: number; unlinked: number; processed: number; failed: number }> {
  // 1. Abandon uploads idle for 7 days.
  const { rows: staleRows } = await db.query<{ id: string; user_id: string; bytes: string }>(
    `select id, user_id, bytes from sync_blobs
      where state = 'uploading' and touched_at < now() - interval '7 days'
      limit 100`,
    [],
  );
  let abandoned = 0;
  for (const row of staleRows) {
    await db.transaction(async (tx) => {
      await tx.query(
        "insert into sync_blob_deletes (key) values ($1) on conflict (key) do nothing",
        [`${row.user_id}/${row.id}`],
      );
      await tx.query(
        `update sync_usage set reserved_bytes = greatest(reserved_bytes - $2::bigint, 0)
          where user_id = $1`,
        [row.user_id, row.bytes],
      );
      await tx.query("delete from sync_blobs where id = $1 and state = 'uploading'", [row.id]);
    });
    abandoned++;
  }

  // 2. Remove blob refs whose revision is gone from both sync_objects and sync_object_history.
  const { rows: orphanedRefs } = await db.query<{ user_id: string; blob_id: string; collection: string; object_id: string; revision: string }>(
    `select r.user_id, r.blob_id, r.collection, r.object_id, r.revision
       from sync_blob_refs r
       join sync_blobs b on b.id = r.blob_id
      where not exists (
        select 1 from sync_objects o
         where o.user_id = r.user_id and o.collection = r.collection
           and o.object_id = r.object_id and o.revision = r.revision
      )
        and not exists (
        select 1 from sync_object_history h
         where h.user_id = r.user_id and h.collection = r.collection
           and h.object_id = r.object_id and h.revision = r.revision
      )
      limit 100`,
    [],
  );
  let orphaned = 0;
  for (const ref of orphanedRefs) {
    await db.transaction(async (tx) => {
      await tx.query(
        "delete from sync_blob_refs where user_id = $1 and collection = $2 and object_id = $3 and revision = $4",
        [ref.user_id, ref.collection, ref.object_id, Number(ref.revision)],
      );
      // Check if the blob is still referenced anywhere.
      const { rows: remaining } = await tx.query(
        "select 1 from sync_blob_refs where blob_id = $1 limit 1",
        [ref.blob_id],
      );
      if (!remaining.length) {
        const { rows: blobRow } = await tx.query<{ bytes: string }>(
          "select bytes from sync_blobs where id = $1 and state = 'ready'",
          [ref.blob_id],
        );
        if (blobRow[0]) {
          await tx.query(
            "insert into sync_blob_deletes (key) values ($1) on conflict (key) do nothing",
            [`${ref.user_id}/${ref.blob_id}`],
          );
          await tx.query(
            `update sync_usage set blob_bytes = greatest(blob_bytes - $2::bigint, 0)
              where user_id = $1`,
            [ref.user_id, blobRow[0].bytes],
          );
          await tx.query("delete from sync_blobs where id = $1", [ref.blob_id]);
        }
      }
    });
    orphaned++;
  }

  // 3. Remove ready blobs that completed over 24 hours ago and nothing names them.
  const { rows: unlinkedRows } = await db.query<{ id: string; user_id: string; bytes: string }>(
    `select b.id, b.user_id, b.bytes from sync_blobs b
      where b.state = 'ready'
        and b.completed_at < now() - interval '24 hours'
        and not exists (select 1 from sync_blob_refs r where r.blob_id = b.id)
      limit 100`,
    [],
  );
  let unlinked = 0;
  for (const row of unlinkedRows) {
    await db.transaction(async (tx) => {
      await tx.query(
        "insert into sync_blob_deletes (key) values ($1) on conflict (key) do nothing",
        [`${row.user_id}/${row.id}`],
      );
      await tx.query(
        `update sync_usage set blob_bytes = greatest(blob_bytes - $2::bigint, 0)
          where user_id = $1`,
        [row.user_id, row.bytes],
      );
      await tx.query("delete from sync_blobs where id = $1", [row.id]);
    });
    unlinked++;
  }

  // 4. Process the sync_blob_deletes retry queue.
  const { rows: deleteQueue } = await db.query<{ key: string; attempts: number }>(
    `select key, attempts from sync_blob_deletes
      where next_at <= now() and attempts < 5
      order by next_at limit 50`,
    [],
  );
  let processed = 0;
  let failed = 0;
  for (const item of deleteQueue) {
    try {
      // Key is either "userId/blobId" (single blob) or "userId" (prefix).
      if (item.key.includes("/")) {
        await store.deleteKey(item.key);
      } else {
        await store.deletePrefix(item.key);
      }
      await db.query("delete from sync_blob_deletes where key = $1", [item.key]);
      processed++;
    } catch {
      const nextAttempt = item.attempts + 1;
      const backoffMinutes = Math.pow(2, nextAttempt) * 5;
      await db.query(
        `update sync_blob_deletes set attempts = $2, next_at = now() + make_interval(mins => $3)
          where key = $1`,
        [item.key, nextAttempt, backoffMinutes],
      );
      failed++;
    }
  }

  return { abandoned, orphaned, unlinked, processed, failed };
}

/** Deletes Send feedback screenshots 90 days after their note arrived; the note itself stays. */
export async function purgeFeedbackScreenshots(db: Db): Promise<number> {
  const { rows } = await db.query(
    `delete from feedback_screenshots s using feedback f
     where s.feedback_id = f.id and f.received_on < current_date - ${FEEDBACK_SCREENSHOT_DAYS}
     returning s.feedback_id`,
    [],
  );
  return rows.length;
}
