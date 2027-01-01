import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticate, type Caller, type Plan, SYNC_PLANS } from "./auth.js";
import type { BlobStore } from "./blob-store.js";
import type { Db } from "./db.js";
import { featuresFor, type Features } from "./features.js";
import { answer, type Answer, currentKeyId, isPositiveInt, keyed, LIBRARY_COLLECTION, OBJECT_ID, COLLECTION, sendAnswer, shareBytes } from "./sync.js";

/**
 * Sealed-file storage for Library items up to 2 GB (issue #4434, step 3).
 * When no store is configured the routes answer 503 and the plan limits
 * stay at today's values: this is the safe default for production until a
 * bucket is provisioned.
 *
 * Built, no app uses these yet.
 */

/** Sealed chunk: 4 MiB plaintext + 16-byte GCM tag. */
export const CHUNK_BYTES = 4_194_320;
/** Upload part: two sealed chunks. The last part may be shorter. */
export const PART_BYTES = 8_388_640;
/** Maximum sealed file: 512 chunks (2 GiB plaintext + 8192 bytes of tags). */
export const MAX_FILE_BYTES = 2_147_491_840;
/** Largest file that travels inline in a push (8 MB). */
export const INLINE_BYTES = 8 * 1024 * 1024;

/** How long an upload session lives before it is abandoned by the purge job. */
const UPLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Signed part links are valid for 15 minutes. */
const PART_LINK_TTL_MS = 15 * 60 * 1000;
/** Download links are valid for 10 minutes. */
const DOWNLOAD_LINK_TTL_MS = 10 * 60 * 1000;

/** Quota when a blob store is configured. Enterprise (team) becomes 25 GB so it is never below Pro. */
export const BLOB_QUOTA: Record<Plan, number> = { free: 0, pro: 25 * 2 ** 30, team: 25 * 2 ** 30 };

const HEX_MD5 = /^[0-9a-f]{32}$/i;

export async function blobsUsed(db: Db, userId: string): Promise<{ blobBytes: number; reservedBytes: number }> {
  const { rows } = await db.query<{ blob_bytes: string; reserved_bytes: string }>(
    "select coalesce(blob_bytes, 0) as blob_bytes, coalesce(reserved_bytes, 0) as reserved_bytes from sync_usage where user_id = $1",
    [userId],
  );
  return { blobBytes: Number(rows[0]?.blob_bytes ?? 0), reservedBytes: Number(rows[0]?.reserved_bytes ?? 0) };
}

async function totalUsed(db: Db, userId: string): Promise<number> {
  const { rows } = await db.query<{ bytes: string; blob_bytes: string; reserved_bytes: string }>(
    "select coalesce(bytes, 0) as bytes, coalesce(blob_bytes, 0) as blob_bytes, coalesce(reserved_bytes, 0) as reserved_bytes from sync_usage where user_id = $1",
    [userId],
  );
  const r = rows[0];
  return Number(r?.bytes ?? 0) + Number(r?.blob_bytes ?? 0) + Number(r?.reserved_bytes ?? 0) + await shareBytes(db, userId);
}

async function upsertUsage(db: Db, userId: string, delta: { blob_bytes?: number; reserved_bytes?: number }): Promise<void> {
  const { blob_bytes: db_ = 0, reserved_bytes: rb = 0 } = delta;
  if (db_ === 0 && rb === 0) return;
  await db.query(
    `insert into sync_usage (user_id, bytes, blob_bytes, reserved_bytes)
       values ($1, 0, greatest($2::bigint, 0), greatest($3::bigint, 0))
     on conflict (user_id) do update set
       blob_bytes     = greatest(sync_usage.blob_bytes     + $2::bigint, 0),
       reserved_bytes = greatest(sync_usage.reserved_bytes + $3::bigint, 0)`,
    [userId, db_, rb],
  );
}

function partBytesFor(blobBytes: number, totalParts: number, n: number): number {
  if (n < totalParts) return PART_BYTES;
  return blobBytes - (totalParts - 1) * PART_BYTES;
}

/** Queue a blob key for async deletion via the retry queue. */
async function queueDelete(db: Db, key: string): Promise<void> {
  await db.query(
    `insert into sync_blob_deletes (key) values ($1) on conflict (key) do nothing`,
    [key],
  );
}

export function registerBlobs(app: FastifyInstance, db: Db, f: Features, store: BlobStore | null): void {
  const unavailable = (reply: FastifyReply) => reply.code(503).send({ error: "blob-store-unavailable" });

  async function blobWriteGuard(req: FastifyRequest, reply: FastifyReply): Promise<{ caller: Caller; keyId: number } | null> {
    const caller = await authenticate(db, req);
    if (!caller) { reply.code(401).send({ error: "unauthenticated" }); return null; }
    if (!SYNC_PLANS.has(caller.plan)) { reply.code(402).send({ error: "plan-required", plan: caller.plan, needs: ["pro", "team"] }); return null; }
    if (!(await featuresFor(db, f, caller.userId)).features["library-cloud"]) { reply.code(503).send({ error: "feature-unavailable" }); return null; }
    const keyId = await currentKeyId(db, caller.userId);
    if (keyId === null || !(await keyed(db, caller, keyId))) { reply.code(403).send({ error: "needs-synced-device" }); return null; }
    return { caller, keyId };
  }

  async function blobReadGuard(req: FastifyRequest, reply: FastifyReply): Promise<Caller | null> {
    const caller = await authenticate(db, req);
    if (!caller) { reply.code(401).send({ error: "unauthenticated" }); return null; }
    return caller;
  }

  // POST /v1/sync/blobs - start an upload session
  app.post("/v1/sync/blobs", async (req, reply) => {
    if (!store) return unavailable(reply);
    const guard = await blobWriteGuard(req, reply);
    if (!guard) return;
    const { caller } = guard;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const collection = typeof body.collection === "string" ? body.collection : "";
    const objectId = typeof body.objectId === "string" ? body.objectId : "";
    const size = body.size;

    if (!COLLECTION.test(collection)) return reply.code(400).send({ error: "bad collection" });
    if (!OBJECT_ID.test(objectId)) return reply.code(400).send({ error: "bad objectId" });
    if (!isPositiveInt(size)) return reply.code(400).send({ error: "size must be a positive integer" });
    if ((size as number) > MAX_FILE_BYTES) return reply.code(413).send({ error: "too-large", limit: MAX_FILE_BYTES });

    const sizeN = size as number;

    return db.transaction(async (tx): Promise<Answer> => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`sync:${caller.userId}`]);

      const quota = BLOB_QUOTA[caller.plan];
      let used = await totalUsed(tx, caller.userId);

      if (used + sizeN > quota) {
        // Before refusing: drop this same object's kept revisions' blobs, oldest first.
        const { rows: oldBlobs } = await tx.query<{ blob_id: string; blob_bytes: bigint; revision: string }>(
          `select r.blob_id, b.bytes as blob_bytes, r.revision
             from sync_blob_refs r
             join sync_blobs b on b.id = r.blob_id
            where r.user_id = $1 and r.collection = $2 and r.object_id = $3
              and b.state = 'ready'
              and not exists (
                select 1 from sync_objects o
                 where o.user_id = r.user_id and o.collection = r.collection
                   and o.object_id = r.object_id and o.revision = r.revision
              )
            order by r.revision asc`,
          [caller.userId, collection, objectId],
        );
        for (const old of oldBlobs) {
          if (used + sizeN <= quota) break;
          await queueDelete(tx, `${caller.userId}/${old.blob_id}`);
          await tx.query("delete from sync_blob_refs where user_id = $1 and collection = $2 and object_id = $3 and revision = $4",
            [caller.userId, collection, objectId, Number(old.revision)]);
          await tx.query("delete from sync_blobs where id = $1", [old.blob_id]);
          await upsertUsage(tx, caller.userId, { blob_bytes: -Number(old.blob_bytes) });
          used -= Number(old.blob_bytes);
        }
        if (used + sizeN > quota) {
          return answer(413, { error: "quota", limit: quota, used });
        }
      }

      const id = randomBytes(32).toString("base64url");
      const parts = Math.ceil(sizeN / PART_BYTES);
      const uploadId = await store.startUpload(`${caller.userId}/${id}`, sizeN);

      await tx.query(
        `insert into sync_blobs (id, user_id, collection, object_id, bytes, part_bytes, parts, upload_id, state)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'uploading')`,
        [id, caller.userId, collection, objectId, sizeN, PART_BYTES, parts, uploadId],
      );
      await upsertUsage(tx, caller.userId, { reserved_bytes: sizeN });

      const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS).toISOString();
      return answer(201, { id, partSize: PART_BYTES, parts, expiresAt });
    }).then((a) => sendAnswer(reply, a));
  });

  // POST /v1/sync/blobs/:id/parts - sign part upload URLs
  app.post("/v1/sync/blobs/:id/parts", async (req, reply) => {
    if (!store) return unavailable(reply);
    const guard = await blobWriteGuard(req, reply);
    if (!guard) return;
    const { caller } = guard;
    const { id } = req.params as { id: string };
    if (!OBJECT_ID.test(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const partsReq = Array.isArray(body.parts) ? body.parts : null;
    if (!partsReq || partsReq.length < 1 || partsReq.length > 16) {
      return reply.code(400).send({ error: "parts must be an array of 1 to 16 entries" });
    }

    const { rows: blobRows } = await db.query<{ user_id: string; bytes: string; parts: number; upload_id: string | null; state: string }>(
      "select user_id, bytes, parts, upload_id, state from sync_blobs where id = $1",
      [id],
    );
    const blob = blobRows[0];
    if (!blob || blob.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });
    if (blob.state !== "uploading") return reply.code(409).send({ error: "already-complete" });

    const totalParts = blob.parts;
    const totalBytes = Number(blob.bytes);
    const links: { n: number; url: string; expiresAt: string }[] = [];

    for (const p of partsReq as Record<string, unknown>[]) {
      if (!isPositiveInt(p?.n, totalParts)) return reply.code(400).send({ error: "bad part number", totalParts });
      if (typeof p?.md5 !== "string" || !HEX_MD5.test(p.md5)) return reply.code(400).send({ error: "bad md5" });
      const n = p.n as number;
      const pBytes = partBytesFor(totalBytes, totalParts, n);
      const url = await store.signPartUpload(`${caller.userId}/${id}`, blob.upload_id ?? "", n, pBytes, p.md5 as string, PART_LINK_TTL_MS);
      links.push({ n, url, expiresAt: new Date(Date.now() + PART_LINK_TTL_MS).toISOString() });
    }

    await db.query("update sync_blobs set touched_at = now() where id = $1", [id]);
    return { links };
  });

  // GET /v1/sync/blobs/:id - check upload status (for resume)
  app.get("/v1/sync/blobs/:id", async (req, reply) => {
    if (!store) return unavailable(reply);
    const caller = await blobReadGuard(req, reply);
    if (!caller) return;
    const { id } = req.params as { id: string };
    if (!OBJECT_ID.test(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ user_id: string; bytes: string; parts: number; part_bytes: string; state: string; upload_id: string | null; completed_at: Date | null; touched_at: Date }>(
      "select user_id, bytes, parts, part_bytes, state, upload_id, completed_at, touched_at from sync_blobs where id = $1",
      [id],
    );
    const blob = rows[0];
    if (!blob || blob.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });

    const uploaded = blob.state === "uploading"
      ? await store.listParts(`${caller.userId}/${id}`, blob.upload_id)
      : [];

    const expiresAt = blob.state === "uploading"
      ? new Date(new Date(blob.touched_at).getTime() + UPLOAD_TTL_MS).toISOString()
      : null;

    return {
      id,
      state: blob.state,
      bytes: Number(blob.bytes),
      parts: blob.parts,
      partSize: Number(blob.part_bytes),
      uploaded,
      expiresAt,
      completedAt: blob.completed_at ? new Date(blob.completed_at).toISOString() : null,
    };
  });

  // POST /v1/sync/blobs/:id/complete - finalize the upload
  app.post("/v1/sync/blobs/:id/complete", async (req, reply) => {
    if (!store) return unavailable(reply);
    const guard = await blobWriteGuard(req, reply);
    if (!guard) return;
    const { caller } = guard;
    const { id } = req.params as { id: string };
    if (!OBJECT_ID.test(id)) return reply.code(404).send({ error: "not-found" });

    const body = (req.body ?? {}) as Record<string, unknown>;
    const partsBody = Array.isArray(body.parts) ? body.parts : null;
    if (!partsBody) return reply.code(400).send({ error: "parts required" });

    return db.transaction(async (tx): Promise<Answer> => {
      const { rows } = await tx.query<{ user_id: string; bytes: string; parts: number; upload_id: string | null; state: string }>(
        "select user_id, bytes, parts, upload_id, state from sync_blobs where id = $1 for update",
        [id],
      );
      const blob = rows[0];
      if (!blob || blob.user_id !== caller.userId) return answer(404, { error: "not-found" });

      // Idempotent: already complete is a success.
      if (blob.state === "ready") return answer(200, { id, state: "ready" });

      const totalParts = blob.parts;
      const totalBytes = Number(blob.bytes);

      if (!Array.isArray(partsBody) || partsBody.length !== totalParts) {
        return answer(400, { error: "wrong-part-count", expected: totalParts });
      }
      const parsedParts: { n: number; etag: string }[] = [];
      for (const p of partsBody as Record<string, unknown>[]) {
        if (!isPositiveInt(p?.n, totalParts) || typeof p?.etag !== "string") {
          return answer(400, { error: "bad part entry" });
        }
        parsedParts.push({ n: p.n as number, etag: p.etag as string });
      }
      // Verify all part numbers 1..totalParts are present.
      const nSet = new Set(parsedParts.map((p) => p.n));
      for (let n = 1; n <= totalParts; n++) {
        if (!nSet.has(n)) return answer(400, { error: "missing-part", n });
      }

      await store.completeUpload(`${caller.userId}/${id}`, blob.upload_id, parsedParts);

      await tx.query(
        "update sync_blobs set state = 'ready', completed_at = now(), upload_id = null where id = $1",
        [id],
      );
      await upsertUsage(tx, caller.userId, { reserved_bytes: -totalBytes, blob_bytes: totalBytes });

      return answer(200, { id, state: "ready" });
    }).then((a) => sendAnswer(reply, a));
  });

  // DELETE /v1/sync/blobs/:id - abort or remove a blob
  app.delete("/v1/sync/blobs/:id", async (req, reply) => {
    if (!store) return unavailable(reply);
    const guard = await blobWriteGuard(req, reply);
    if (!guard) return;
    const { caller } = guard;
    const { id } = req.params as { id: string };
    if (!OBJECT_ID.test(id)) return reply.code(404).send({ error: "not-found" });

    return db.transaction(async (tx): Promise<Answer> => {
      const { rows } = await tx.query<{ user_id: string; bytes: string; upload_id: string | null; state: string }>(
        "select user_id, bytes, upload_id, state from sync_blobs where id = $1 for update",
        [id],
      );
      const blob = rows[0];
      if (!blob || blob.user_id !== caller.userId) return answer(404, { error: "not-found" });

      if (blob.state === "ready") {
        // Only delete a ready blob that nothing names.
        const { rows: refs } = await tx.query("select 1 from sync_blob_refs where blob_id = $1 limit 1", [id]);
        if (refs.length) return answer(409, { error: "blob-referenced", message: "Remove the library record revision first." });
        await queueDelete(tx, `${caller.userId}/${id}`);
        await upsertUsage(tx, caller.userId, { blob_bytes: -Number(blob.bytes) });
      } else {
        // Uploading: abort immediately.
        await store.abortUpload(`${caller.userId}/${id}`, blob.upload_id).catch(() => {/* ignore store errors during abort */});
        await upsertUsage(tx, caller.userId, { reserved_bytes: -Number(blob.bytes) });
      }

      await tx.query("delete from sync_blobs where id = $1", [id]);
      return answer(204);
    }).then((a) => sendAnswer(reply, a));
  });

  // POST /v1/sync/blobs/:id/download - get a signed download link
  app.post("/v1/sync/blobs/:id/download", async (req, reply) => {
    if (!store) return unavailable(reply);
    const caller = await blobReadGuard(req, reply);
    if (!caller) return;
    const { id } = req.params as { id: string };
    if (!OBJECT_ID.test(id)) return reply.code(404).send({ error: "not-found" });

    const { rows } = await db.query<{ user_id: string; bytes: string; state: string }>(
      "select user_id, bytes, state from sync_blobs where id = $1",
      [id],
    );
    const blob = rows[0];
    if (!blob || blob.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });
    if (blob.state !== "ready") return reply.code(409).send({ error: "not-ready" });

    // Check that the caller has a revision (current or history) that names this blob.
    const { rows: refs } = await db.query<{ blob_id: string }>(
      `select r.blob_id from sync_blob_refs r
        where r.blob_id = $1 and r.user_id = $2
          and (
            exists (select 1 from sync_objects o
                     where o.user_id = r.user_id and o.collection = r.collection
                       and o.object_id = r.object_id and o.revision = r.revision)
            or
            exists (select 1 from sync_object_history h
                     where h.user_id = r.user_id and h.collection = r.collection
                       and h.object_id = r.object_id and h.revision = r.revision)
          )
        limit 1`,
      [id, caller.userId],
    );
    if (!refs.length) return reply.code(403).send({ error: "not-authorized" });

    const url = await store.signRead(`${caller.userId}/${id}`, Number(blob.bytes), DOWNLOAD_LINK_TTL_MS);
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_LINK_TTL_MS).toISOString() };
  });
}

/**
 * Records that a push named a set of blobs for a library revision.
 * Called inside the push transaction after the object is written.
 */
export async function linkBlobsToRevision(
  tx: Db,
  userId: string,
  collection: string,
  objectId: string,
  revision: number,
  blobIds: string[],
): Promise<Answer | null> {
  for (const blobId of blobIds) {
    const { rows } = await tx.query<{ user_id: string; collection: string; object_id: string; state: string }>(
      "select user_id, collection, object_id, state from sync_blobs where id = $1",
      [blobId],
    );
    const blob = rows[0];
    if (!blob || blob.user_id !== userId) return answer(400, { error: "blob-not-found", blobId });
    if (blob.state !== "ready") return answer(400, { error: "blob-not-ready", blobId });
    if (blob.collection !== collection || blob.object_id !== objectId) {
      return answer(400, { error: "blob-wrong-object", blobId });
    }
    await tx.query(
      `insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id)
         values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [userId, collection, objectId, revision, blobId],
    );
  }
  return null;
}

/** Limits to include in the state response. */
export function blobLimits(hasStore: boolean): {
  inlineBytes: number;
  fileBytes: number;
  chunkBytes: number;
  partBytes: number;
} {
  return {
    inlineBytes: INLINE_BYTES,
    fileBytes: hasStore ? MAX_FILE_BYTES : INLINE_BYTES,
    chunkBytes: CHUNK_BYTES,
    partBytes: PART_BYTES,
  };
}
