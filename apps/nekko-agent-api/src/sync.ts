import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticate, type Caller, type Plan, SYNC_PLANS } from "./auth.js";
import { blobLimits, linkBlobsToRevision, BLOB_QUOTA } from "./blobs.js";
import type { BlobStore } from "./blob-store.js";
import type { Db } from "./db.js";
import { bodyWeight, ensureClient, holdMemory, pageWeight } from "./memory-gate.js";

/**
 * End-to-end encrypted sync (docs/SYNC-ENCRYPTION.md). The server stores
 * opaque blobs and the few numbers it needs to order them; it never holds a
 * key that opens one. What it checks is only what it can: sizes, shapes,
 * revisions, plans and ownership.
 */

/** The collection of synced Library files: its replaced revisions are kept (see `HISTORY_DAYS`). */
export const LIBRARY_COLLECTION = "library";
const PREVIEW = "library-preview";
const PREVIEW_BYTES = 16 * 1024;
const PREVIEW_BATCH = 32;
/** How long a replaced revision of a Library record, a deleted share or a share's old version is kept. */
export const HISTORY_DAYS = 30;

/** Stored bytes allowed per account. */
export const SYNC_QUOTA: Record<Plan, number> = { free: 0, pro: 5 * 2 ** 30, team: 20 * 2 ** 30 };
/** One sealed object at most: a chat of up to 16,000,000 bytes seals to just under this (crates/nekko-cloud records.rs). */
export const MAX_OBJECT_BYTES = 16 * 1024 * 1024;
/** Base64 of one object at MAX_OBJECT_BYTES, with room for the JSON around it. */
const PUSH_BODY_BYTES = 24 * 1024 * 1024;
const MAX_PUSH = 200;
const MAX_PULL = 500;
/** Stored bytes per pull page, so a page of big chats stays small on a 256 MB machine. A page always holds at least one object. */
export const PULL_PAGE_BYTES = 8 * 1024 * 1024;
// Exact sizes from crates/nekko-sync: version, ephemeral key, 64-byte keyring, GCM tag. The
// recovery wrap is sealed to the recovery key's public half the same way.
const WRAP_BYTES = 1 + 65 + 64 + 16;
const RECOVERY_BYTES = WRAP_BYTES;
// version, salt, the smallest padded frame (256), tag.
const MIN_OBJECT_BYTES = 1 + 32 + 256 + 16;
// The epoch proof: HKDF-SHA256 of the keyring (crates/nekko-sync epoch_proof).
const PROOF_BYTES = 32;

const B64URL = /^[A-Za-z0-9_-]*$/;
export const COLLECTION = /^[a-z][a-z0-9-]{0,31}$/;
export const OBJECT_ID = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strict base64url (no padding, canonical), or null. */
export function bytes(value: unknown, min: number, max = min): Buffer | null {
  if (typeof value !== "string" || !B64URL.test(value)) return null;
  const buf = Buffer.from(value, "base64url");
  if (buf.toString("base64url") !== value || buf.length < min || buf.length > max) return null;
  return buf;
}

export const isPositiveInt = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

/**
 * base64url of a stored blob without copying it first. pg hands back a Buffer; PGlite (the tests)
 * a plain Uint8Array, which is viewed, not copied, as one.
 */
export const b64url = (b: Uint8Array): string =>
  (Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength)).toString("base64url");

interface ObjectRow {
  collection: string;
  object_id: string;
  revision: string;
  key_id: number;
  blob: Buffer;
  seq: string;
}

const wire = (r: ObjectRow) => ({
  collection: r.collection,
  objectId: r.object_id,
  revision: Number(r.revision),
  keyId: r.key_id,
  blob: b64url(r.blob),
  seq: Number(r.seq),
});

/** A token counts as a fresh sign-in this long after it was issued (deleting everything without keys). */
const FRESH_SIGN_IN_MS = 10 * 60 * 1000;

/**
 * Is the caller a device that holds this epoch's keys? It needs a wrap for the
 * epoch on its live device, and the token must have shown the epoch proof (a
 * value only the keyring yields; the server keeps its hash). The routes that
 * change keys, devices or everything at once need one. This stops someone who
 * can only sign in to the account; the clients' own checks are what stop a
 * malicious server.
 */
export async function keyed(db: Db, caller: Caller, keyId: number): Promise<boolean> {
  if (!caller.deviceId) return false;
  const { rows } = await db.query(
    `select 1 from sync_key_wraps w
       join sync_devices d on d.id = w.device_id
       join sync_keyrings k on k.user_id = w.user_id and k.key_id = w.key_id
       join api_tokens t on t.id = $4 and t.user_id = w.user_id
      where w.user_id = $1 and w.key_id = $2 and w.device_id = $3 and d.revoked_at is null
        and k.proof_hash is not null and t.sync_proven_key_id = w.key_id
         and t.device_id = w.device_id and t.revoked_at is null
         and (t.expires_at is null or t.expires_at > now())`,
    [caller.userId, keyId, caller.deviceId, caller.tokenId],
  );
  return rows.length === 1;
}

const proofHash = (proof: Buffer) => createHash("sha256").update(proof).digest();

/** Does the proof match the epoch's stored hash? A keyring without one matches nothing. */
async function proofMatches(db: Db, userId: string, keyId: number, proof: Buffer): Promise<boolean> {
  const { rows } = await db.query<{ proof_hash: Buffer | null }>(
    "select proof_hash from sync_keyrings where user_id = $1 and key_id = $2",
    [userId, keyId],
  );
  const stored = rows[0]?.proof_hash;
  if (!stored) return false;
  const want = Buffer.from(stored);
  const got = proofHash(proof);
  return want.length === got.length && timingSafeEqual(want, got);
}

async function markProven(db: Db, caller: Caller, keyId: number): Promise<void> {
  await db.query("update api_tokens set sync_proven_key_id = $1 where id = $2", [keyId, caller.tokenId]);
}

export async function currentKeyId(db: Db, userId: string): Promise<number | null> {
  const { rows } = await db.query<{ k: number | null }>("select max(key_id) as k from sync_keyrings where user_id = $1", [userId]);
  return rows[0]?.k ?? null;
}

/**
 * What a transactional route answers, decided inside the transaction and sent after it
 * commits (or rolled back): a client never gets a 2xx for work that then fails to commit.
 */
export interface Answer { code: number; body?: unknown }
export const answer = (code: number, body?: unknown): Answer => ({ code, body });
export const sendAnswer = (reply: FastifyReply, a: Answer) => (a.body === undefined ? reply.code(a.code).send() : reply.code(a.code).send(a.body));

export interface SyncOptions {
  /** True when a BlobStore is configured; exposes the large-file limits and 25 GB quota. */
  hasBlobs?: boolean;
  /** The blob store itself, used for cleanup in DELETE /v1/sync. */
  blobStore?: BlobStore;
}

export function registerSync(app: FastifyInstance, db: Db, opts: SyncOptions = {}): void {
  const { hasBlobs = false } = opts;
  /** Callers a route's preParsing hook already vouched for, so its handler does not look them up again. */
  const vouched = new WeakMap<FastifyRequest, Caller>();
  /** Authenticates, and for writes checks the plan. Replies itself on failure. */
  async function guard(req: FastifyRequest, reply: FastifyReply, write: boolean): Promise<Caller | null> {
    const known = vouched.get(req);
    if (known) return known;
    const caller = await authenticate(db, req);
    if (!caller) {
      reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    if (write && !SYNC_PLANS.has(caller.plan)) {
      reply.code(402).send({ error: "plan-required", plan: caller.plan, needs: ["pro", "team"] });
      return null;
    }
    return caller;
  }

  app.get("/v1/sync/state", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const [devices, usage, keyId, parts] = await Promise.all([
      db.query<{ id: string; label: string; public_key: Buffer; join_tag: Buffer | null; created_at: Date; revoked_at: Date | null }>(
        "select id, label, public_key, join_tag, created_at, revoked_at from sync_devices where user_id = $1 order by created_at",
        [caller.userId],
      ),
      db.query<{ bytes: string }>("select bytes from sync_usage where user_id = $1", [caller.userId]),
      currentKeyId(db, caller.userId),
      storageParts(db, caller.userId),
    ]);
    const quota = hasBlobs ? BLOB_QUOTA[caller.plan] : SYNC_QUOTA[caller.plan];
    return {
      account: caller.userId,
      plan: caller.plan,
      canWrite: SYNC_PLANS.has(caller.plan),
      device: caller.deviceId,
      currentKeyId: keyId,
      devices: devices.rows.map((d) => ({
        id: d.id,
        label: d.label,
        publicKey: Buffer.from(d.public_key).toString("base64url"),
        joinTag: d.join_tag ? Buffer.from(d.join_tag).toString("base64url") : null,
        createdAt: d.created_at,
        revokedAt: d.revoked_at,
      })),
      usage: { bytes: Number(usage.rows[0]?.bytes ?? 0), limit: quota, parts },
      limits: blobLimits(hasBlobs),
    };
  });

  // A device registers its public key; the calling token becomes that
  // device's. Registering the same key again binds a new token to it (after
  // signing in again), and a device asking to join sends its join tag.
  app.post("/v1/sync/devices", async (req, reply) => {
    const caller = await guard(req, reply, true);
    if (!caller) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const publicKey = bytes(body.publicKey, 65);
    const label = typeof body.label === "string" ? body.label.trim().replace(/\s+/g, " ") : "";
    const joinTag = body.joinTag === undefined || body.joinTag === null ? null : bytes(body.joinTag, 32);
    if (!publicKey || publicKey[0] !== 4) return reply.code(400).send({ error: "publicKey must be a 65-byte uncompressed P-256 key" });
    if (!label || label.length > 40) return reply.code(400).send({ error: "label must be 1 to 40 characters" });
    if (body.joinTag !== undefined && body.joinTag !== null && !joinTag) return reply.code(400).send({ error: "joinTag must be 32 bytes" });
    return db.transaction(async (tx) => {
      if (caller.deviceId) {
        const { rows } = await tx.query<{ public_key: Buffer }>("select public_key from sync_devices where id = $1", [caller.deviceId]);
        if (!rows[0] || !Buffer.from(rows[0].public_key).equals(publicKey)) {
          return answer(409, { error: "token-has-device", deviceId: caller.deviceId });
        }
      }
      const { rows } = await tx.query<{ id: string; revoked_at: Date | null }>(
        `insert into sync_devices (user_id, public_key, label, join_tag) values ($1, $2, $3, $4)
         on conflict (user_id, public_key) do update set join_tag = coalesce(excluded.join_tag, sync_devices.join_tag)
         returning id, revoked_at`,
        [caller.userId, publicKey, label, joinTag],
      );
      // A revoked key stays revoked: a device comes back only with a new key.
      if (rows[0].revoked_at) return answer(403, { error: "device-revoked" });
      await tx.query("update api_tokens set device_id = $1 where id = $2", [rows[0].id, caller.tokenId]);
      return answer(caller.deviceId ? 200 : 201, { deviceId: rows[0].id });
    }).then((a) => sendAnswer(reply, a));
  });

  // Revoking a device revokes its tokens and drops its wraps. The devices
  // left should then rotate to a new key epoch (the client does this).
  app.delete("/v1/sync/devices/:id", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return reply.code(404).send({ error: "not-found" });
    const current = await currentKeyId(db, caller.userId);
    // A device still waiting to join (no wrap for the current epoch) may remove
    // itself; removing any other device, or one that holds the keys, needs a
    // token that proved it holds them.
    if (current !== null && !(await keyed(db, caller, current))) {
      const pending = id === caller.deviceId
        && !(await db.query("select 1 from sync_key_wraps where user_id = $1 and key_id = $2 and device_id = $3", [caller.userId, current, id])).rows.length;
      if (!pending) return reply.code(403).send({ error: "needs-synced-device" });
    }
    return db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "update sync_devices set revoked_at = coalesce(revoked_at, now()) where id = $1 and user_id = $2 returning id",
        [id, caller.userId],
      );
      if (!rows.length) return answer(404, { error: "not-found" });
      await tx.query("update api_tokens set revoked_at = coalesce(revoked_at, now()) where device_id = $1", [id]);
      await tx.query("delete from sync_key_wraps where device_id = $1", [id]);
      // A revoked device key cannot enroll again; its advertisement no longer
      // needs a revision guard, and must not consume fleet capacity forever.
      await tx.query("delete from fleet_computers where device_id = $1 and user_id = $2", [id, caller.userId]);
      await tx.query("delete from org_fleet_computers where device_id = $1 and user_id = $2", [id, caller.userId]);
      app.presence.forgetDevice(id);
      return answer(204);
    }).then((a) => sendAnswer(reply, a));
  });

  // A new key epoch: the keyring wrapped to the recovery key and to devices.
  app.put("/v1/sync/keyrings/:keyId", { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const caller = await guard(req, reply, true);
    if (!caller) return;
    const keyId = Number((req.params as { keyId: string }).keyId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const recovery = bytes(body.recoveryWrap, RECOVERY_BYTES);
    const proof = bytes(body.proof, PROOF_BYTES);
    const wraps = Array.isArray(body.wraps) ? body.wraps : null;
    if (!isPositiveInt(keyId, 1_000_000) || !recovery || !proof || !wraps || wraps.length > 100) {
      return reply.code(400).send({ error: "expected recoveryWrap, proof and wraps for a positive keyId" });
    }
    const parsed: { deviceId: string; wrap: Buffer }[] = [];
    for (const w of wraps as Record<string, unknown>[]) {
      const wrap = bytes(w?.wrap, WRAP_BYTES);
      if (typeof w?.deviceId !== "string" || !UUID.test(w.deviceId) || !wrap) return reply.code(400).send({ error: "bad wrap" });
      parsed.push({ deviceId: w.deviceId, wrap });
    }
    return db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`sync:${caller.userId}`]);
      const current = (await currentKeyId(tx, caller.userId)) ?? 0;
      if (keyId !== current + 1) return answer(409, { error: "key-epoch", currentKeyId: current || null });
      // The first epoch comes from a registered device that wraps it to itself;
      // every later one only from a device that holds the current one.
      const allowed = current === 0
        ? !!caller.deviceId && parsed.some((w) => w.deviceId === caller.deviceId)
        : await keyed(tx, caller, current);
      if (!allowed) return answer(403, { error: "needs-synced-device" });
      await tx.query("insert into sync_keyrings (user_id, key_id, recovery_wrap, proof_hash) values ($1, $2, $3, $4)", [
        caller.userId,
        keyId,
        recovery,
        proofHash(proof),
      ]);
      // The device that made the epoch holds it; what fleet beats remembered about the old epoch is dropped.
      await markProven(tx, caller, keyId);
      app.presence.forgetUser(caller.userId);
      for (const w of parsed) {
        const ok = (await insertWrap(tx, caller.userId, keyId, w.deviceId, w.wrap)) === "ok";
        if (!ok) throw Object.assign(new Error("unknown device"), { statusCode: 400 });
      }
      return answer(201, { keyId });
    }).catch((e: { statusCode?: number; message: string }) => {
      if (e.statusCode === 400) return answer(400, { error: "unknown-device" });
      throw e;
    }).then((a) => sendAnswer(reply, a));
  });

  // A device that holds the current epoch adds a wrap for one it approved,
  // or a device that restored with the recovery key wraps the epoch to
  // itself (with the epoch proof, which marks its token proven). Only to the
  // current epoch, and never over an existing wrap.
  app.put("/v1/sync/keyrings/:keyId/wraps/:deviceId", async (req, reply) => {
    const caller = await guard(req, reply, true);
    if (!caller) return;
    const { keyId: rawKey, deviceId } = req.params as { keyId: string; deviceId: string };
    const keyId = Number(rawKey);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const wrap = bytes(body.wrap, WRAP_BYTES);
    // Only a wrap to the caller's own device can bring its proof along.
    const proof = deviceId === caller.deviceId && body.proof !== undefined ? bytes(body.proof, PROOF_BYTES) : null;
    if (!isPositiveInt(keyId, 1_000_000) || !UUID.test(deviceId) || !wrap) return reply.code(400).send({ error: "bad wrap" });
    if (deviceId === caller.deviceId && body.proof !== undefined && !proof) return reply.code(400).send({ error: "expected a 32-byte proof" });
    return db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`sync:${caller.userId}`]);
      const current = await currentKeyId(tx, caller.userId);
      if (current === null || keyId > current) return answer(404, { error: "not-found" });
      if (keyId !== current) return answer(409, { error: "key-epoch", currentKeyId: current });
      const proven = !!proof && (await proofMatches(tx, caller.userId, keyId, proof));
      if (!proven && !(await keyed(tx, caller, keyId))) return answer(403, { error: "needs-synced-device" });
      const result = await insertWrap(tx, caller.userId, keyId, deviceId, wrap);
      if (result === "unknown-device") return answer(400, { error: "unknown-device" });
      if (result === "exists") return answer(409, { error: "wrap-exists" });
      if (proven) await markProven(tx, caller, keyId);
      return answer(204);
    }).then((a) => sendAnswer(reply, a));
  });

  // A token shows it holds the current epoch's keyring (after joining,
  // adopting a new epoch or signing in again). Idempotent.
  app.post("/v1/sync/keyrings/:keyId/proof", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const keyId = Number((req.params as { keyId: string }).keyId);
    const proof = bytes((req.body as Record<string, unknown> | undefined)?.proof, PROOF_BYTES);
    if (!isPositiveInt(keyId, 1_000_000) || !proof) return reply.code(400).send({ error: "expected a 32-byte proof for a positive keyId" });
    return db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`sync:${caller.userId}`]);
      const current = await currentKeyId(tx, caller.userId);
      if (current === null || keyId > current) return answer(404, { error: "not-found" });
      if (keyId !== current) return answer(409, { error: "key-epoch", currentKeyId: current });
      if (!(await proofMatches(tx, caller.userId, keyId, proof))) return answer(403, { error: "bad-proof" });
      await markProven(tx, caller, keyId);
      return answer(204);
    }).then((a) => sendAnswer(reply, a));
  });

  app.get("/v1/sync/keyrings/:keyId", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const keyId = Number((req.params as { keyId: string }).keyId);
    if (!isPositiveInt(keyId, 1_000_000)) return reply.code(404).send({ error: "not-found" });
    const { rows } = await db.query<{ recovery_wrap: Buffer; wrap: Buffer | null }>(
      `select k.recovery_wrap, w.wrap from sync_keyrings k
         left join sync_key_wraps w on w.user_id = k.user_id and w.key_id = k.key_id and w.device_id = $3
        where k.user_id = $1 and k.key_id = $2`,
      [caller.userId, keyId, caller.deviceId],
    );
    if (!rows.length) return reply.code(404).send({ error: "not-found" });
    return {
      keyId,
      recoveryWrap: b64url(rows[0].recovery_wrap),
      wrap: rows[0].wrap ? b64url(rows[0].wrap) : null,
    };
  });

  // Push sealed revisions. Each object's revision must be exactly one past
  // what the server has (1 for a new one); otherwise that object is a
  // conflict and the device pulls, merges and retries. Writes go under the
  // current key epoch only, so a rotation takes effect at once.
  // The body waits for memory only after the caller is known (the rate limit already ran):
  // before its body is read, an anonymous request costs nothing but its headers.
  const pushGate = async (req: FastifyRequest, reply: FastifyReply) => {
    const caller = await guard(req, reply, true);
    if (!caller) return reply;
    vouched.set(req, caller);
    const weight = bodyWeight(req);
    if (weight) await holdMemory(app, req, weight);
  };
  app.post("/v1/sync/push", { bodyLimit: PUSH_BODY_BYTES, config: { gateAfterAuth: true }, preParsing: pushGate }, async (req, reply) => {
    const caller = await guard(req, reply, true);
    if (!caller) return;
    const body = (req.body as Record<string, unknown> | undefined) ?? {};
    const objects = body.objects;
    if (!Array.isArray(objects) || objects.length < 1 || objects.length > MAX_PUSH) {
      return reply.code(400).send({ error: `objects must hold 1 to ${MAX_PUSH} records` });
    }
    // Each object may carry its own blobs array (library collection only, 1-4 ids).
    const parsed: { collection: string; objectId: string; revision: number; keyId: number; blob: Buffer; blobIds?: string[] }[] = [];
    for (const o of objects as Record<string, unknown>[]) {
      const blob = bytes(o?.blob, MIN_OBJECT_BYTES, MAX_OBJECT_BYTES);
      if (typeof o?.collection !== "string" || !COLLECTION.test(o.collection) || typeof o.objectId !== "string" || !OBJECT_ID.test(o.objectId)
        || !isPositiveInt(o.revision) || !isPositiveInt(o.keyId, 1_000_000) || !blob) {
        return reply.code(400).send({ error: "bad object" });
      }
      let blobIds: string[] | undefined;
      if (o.blobs !== undefined) {
        if (o.collection !== LIBRARY_COLLECTION) {
          return reply.code(400).send({ error: "blobs may only be named on library objects" });
        }
        if (!Array.isArray(o.blobs) || (o.blobs as unknown[]).length < 1 || (o.blobs as unknown[]).length > 4) {
          return reply.code(400).send({ error: "blobs must be an array of 1 to 4 ids" });
        }
        for (const bid of o.blobs as unknown[]) {
          if (typeof bid !== "string" || !OBJECT_ID.test(bid)) return reply.code(400).send({ error: "bad blob id" });
        }
        blobIds = o.blobs as string[];
      }
      parsed.push({ collection: o.collection, objectId: o.objectId, revision: o.revision, keyId: o.keyId, blob, blobIds });
    }
    const previews = parsed.filter(o => o.collection === PREVIEW);
    if (previews.length && (previews.length !== parsed.length || previews.length > PREVIEW_BATCH
      || new Set(previews.map(o => o.objectId)).size !== previews.length
      || previews.some((o, i) => o.blob.length > PREVIEW_BYTES || !isPositiveInt(objects[i].fileRevision)))) {
      return reply.code(400).send({ error: "bad preview batch" });
    }
    const quota = hasBlobs ? BLOB_QUOTA[caller.plan] : SYNC_QUOTA[caller.plan];
    return db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`sync:${caller.userId}`]);
      const keyId = await currentKeyId(tx, caller.userId);
      if (keyId === null || !(await keyed(tx, caller, keyId))) {
        throw Object.assign(new Error("needs-synced-device"), { statusCode: 403 });
      }
      // The same lock serializes a file edit and its late capture. Never attach
      // an older picture to a replacement or charge for an orphaned preview.
      if (previews.length) {
        const parents = await tx.query<{ object_id: string; revision: string }>(
          `select object_id, revision from sync_objects where user_id = $1 and collection = $2 and key_id = $3 and object_id = any($4::text[])`,
          [caller.userId, LIBRARY_COLLECTION, keyId, previews.map(o => o.objectId)],
        );
        const current = new Map(parents.rows.map(r => [r.object_id, Number(r.revision)]));
        if (previews.some((o, i) => current.get(o.objectId) !== objects[i].fileRevision)) {
          return reply.code(409).send({ error: "file-changed" });
        }
      }
      const written = await writeObjects(tx, caller.userId, keyId, parsed);
      const { results } = written;
      let delta = written.delta;
      const changed = parsed.filter((o, i) => o.collection === LIBRARY_COLLECTION && results[i].status === "ok");
      if (changed.length) {
        const removed = await tx.query<{ size: number }>(
          `delete from sync_objects where user_id = $1 and collection = $2 and object_id = any($3::text[]) returning octet_length(blob) as size`,
          [caller.userId, PREVIEW, changed.map(o => o.objectId)],
        );
        for (const row of removed.rows) delta -= row.size;
      }
      const { rows: usage } = await tx.query<{ bytes: string; blob_bytes: string; reserved_bytes: string }>(
        `insert into sync_usage (user_id, bytes, blob_bytes, reserved_bytes) values ($1, greatest($2::bigint, 0), 0, 0)
         on conflict (user_id) do update set bytes = greatest(sync_usage.bytes + $2::bigint, 0)
         returning bytes, blob_bytes, reserved_bytes`,
        [caller.userId, delta],
      );
      const totalUsed = Number(usage[0].bytes) + Number(usage[0].blob_bytes ?? 0) + Number(usage[0].reserved_bytes ?? 0) + await shareBytes(tx, caller.userId);
      if (totalUsed > quota) {
        // Roll the whole push back.
        throw Object.assign(new Error("quota"), { statusCode: 413 });
      }
      // Link per-object blobs to their written revisions.
      for (let i = 0; i < parsed.length; i++) {
        const obj = parsed[i];
        if (!obj.blobIds || obj.blobIds.length === 0) continue;
        const written = results[i];
        if (written && (written as Record<string, unknown>).status === "ok") {
          const err = await linkBlobsToRevision(tx, caller.userId, obj.collection, obj.objectId, obj.revision, obj.blobIds);
          if (err) throw Object.assign(new Error(JSON.stringify(err.body)), { statusCode: err.code });
        }
      }
      return { results };
    }).catch((e: { statusCode?: number; message?: string }) => {
      if (e.statusCode === 413) return reply.code(413).send({ error: "quota", limit: quota });
      if (e.statusCode === 403) return reply.code(403).send({ error: "needs-synced-device" });
      if (e.statusCode === 400) {
        try { return reply.code(400).send(JSON.parse(e.message ?? "{}")); } catch { /* ignore */ }
      }
      throw e;
    });
  });

  // One object, out of feed order (a device reads a new epoch's account
  // record before it takes that epoch's keyring).
  app.get("/v1/sync/objects/:collection/:objectId", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const { collection, objectId } = req.params as { collection: string; objectId: string };
    if (!COLLECTION.test(collection) || !OBJECT_ID.test(objectId)) return reply.code(404).send({ error: "not-found" });
    // A trusted device need not publish reach (e.g. a phone or remote access off).
    const nullable = collection === "reach" && (req.query as { missing?: unknown }).missing === "null";
    const missing = () => nullable
      ? reply.code(200).type("application/json").send("null")
      : reply.code(404).send({ error: "not-found" });
    const { rows: size } = await db.query<{ size: number }>(
      "select octet_length(blob) as size from sync_objects where user_id = $1 and collection = $2 and object_id = $3",
      [caller.userId, collection, objectId],
    );
    if (!size.length) return missing();
    await holdMemory(app, req, pageWeight(Number(size[0].size)));
    const { rows } = await db.query<ObjectRow>(
      "select collection, object_id, revision, key_id, blob, seq from sync_objects where user_id = $1 and collection = $2 and object_id = $3",
      [caller.userId, collection, objectId],
    );
    ensureClient(req);
    if (!rows.length) return missing();
    return wire(rows[0]);
  });

  // A preview miss never returns the original, even though the two share an opaque id.
  app.post("/v1/sync/previews", { bodyLimit: 4096 }, async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const ids = (req.body as { objectIds?: unknown } | null)?.objectIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > PREVIEW_BATCH || ids.some(id => typeof id !== "string" || !OBJECT_ID.test(id))) {
      return reply.code(400).send({ error: "bad preview ids" });
    }
    await holdMemory(app, req, pageWeight(ids.length * PREVIEW_BYTES));
    const { rows } = await db.query<ObjectRow>(
      `select collection, object_id, revision, key_id, blob, seq from sync_objects
        where user_id = $1 and collection = $2 and object_id = any($3::text[]) and octet_length(blob) <= $4`,
      [caller.userId, PREVIEW, ids, PREVIEW_BYTES],
    );
    ensureClient(req);
    return { objects: rows.map(wire) };
  });

  // Changes after a sequence number, oldest first.
  app.get("/v1/sync/pull", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const q = req.query as Record<string, string | undefined>;
    const since = q.since === undefined ? 0 : Number(q.since);
    const limit = q.limit === undefined ? MAX_PULL : Number(q.limit);
    if (!Number.isSafeInteger(since) || since < 0 || !isPositiveInt(limit, MAX_PULL)) return reply.code(400).send({ error: "bad since or limit" });
    // Sizes first, then only the blobs that fit the page's byte budget.
    const { rows: sizes } = await db.query<{ seq: string; size: number }>(
      `select seq, octet_length(blob) as size from sync_objects
        where user_id = $1 and seq > $2 order by seq limit $3`,
      [caller.userId, since, limit + 1],
    );
    let take = 0;
    for (let used = 0; take < Math.min(limit, sizes.length); take++) {
      used += Number(sizes[take].size);
      if (take > 0 && used > PULL_PAGE_BYTES) break;
    }
    const more = sizes.length > take;
    const defer = q.previews === "defer";
    const support = defer ? { previewBatches: true } : {};
    if (!take) return { objects: [], next: since, more, ...support };
    // Wait for room before the blobs come into memory (#3342).
    await holdMemory(app, req, pageWeight(sizes.slice(0, take).reduce((n, r) => n + Number(r.size), 0)));
    const { rows } = await db.query<Omit<ObjectRow, "blob"> & { blob: Buffer | null }>(
      `select collection, object_id, revision, key_id,
              case when collection = $4 then null else blob end as blob, seq from sync_objects
        where user_id = $1 and seq > $2 and seq <= $3 order by seq`,
      [caller.userId, since, sizes[take - 1].seq, defer ? PREVIEW : null],
    );
    // A client that gave up (and will retry) is not owed a page: stop before the base64 and JSON copies.
    ensureClient(req);
    const page = rows.map(r => r.blob === null
      ? { collection: r.collection, objectId: r.object_id, revision: Number(r.revision), keyId: r.key_id, seq: Number(r.seq) }
      : wire({ ...r, blob: r.blob }));
    return { objects: page, next: page.length ? page[page.length - 1].seq : since, more, ...support };
  });

  // A synced Library file's earlier revisions, newest first: sealed, so only the
  // owner's devices can open one (under the revision and key it was sealed with).
  app.get("/v1/sync/history/:collection/:objectId", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const { collection, objectId } = req.params as { collection: string; objectId: string };
    if (collection !== LIBRARY_COLLECTION || !OBJECT_ID.test(objectId)) return reply.code(404).send({ error: "not-found" });
    const { rows } = await db.query<{ revision: string; key_id: number; size: number; superseded_at: Date }>(
      `select revision, key_id, octet_length(blob) as size, superseded_at from sync_object_history
        where user_id = $1 and collection = $2 and object_id = $3 order by revision desc`,
      [caller.userId, collection, objectId],
    );
    return { revisions: rows.map((r) => ({ revision: Number(r.revision), keyId: r.key_id, size: r.size, supersededAt: new Date(r.superseded_at).toISOString() })) };
  });

  app.get("/v1/sync/history/:collection/:objectId/:revision", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const { collection, objectId, revision } = req.params as { collection: string; objectId: string; revision: string };
    const rev = Number(revision);
    if (collection !== LIBRARY_COLLECTION || !OBJECT_ID.test(objectId) || !isPositiveInt(rev)) return reply.code(404).send({ error: "not-found" });
    const { rows: size } = await db.query<{ size: number }>(
      "select octet_length(blob) as size from sync_object_history where user_id = $1 and collection = $2 and object_id = $3 and revision = $4",
      [caller.userId, collection, objectId, rev],
    );
    if (!size.length) return reply.code(404).send({ error: "not-found" });
    await holdMemory(app, req, pageWeight(Number(size[0].size)));
    const { rows } = await db.query<{ key_id: number; blob: Buffer }>(
      "select key_id, blob from sync_object_history where user_id = $1 and collection = $2 and object_id = $3 and revision = $4",
      [caller.userId, collection, objectId, rev],
    );
    ensureClient(req);
    if (!rows[0]) return reply.code(404).send({ error: "not-found" });
    return { collection, objectId, revision: rev, keyId: rows[0].key_id, blob: b64url(rows[0].blob) };
  });

  // Delete everything synced: objects, keyrings, wraps and devices. The
  // account itself stays. Works on any plan, from a device that holds the
  // keys, or (someone locked out who wants to start over) right after a
  // fresh sign-in.
  app.delete("/v1/sync", async (req, reply) => {
    const caller = await guard(req, reply, false);
    if (!caller) return;
    const current = await currentKeyId(db, caller.userId);
    if (current !== null && !(await keyed(db, caller, current))) {
      const { rows } = await db.query<{ created_at: Date }>("select created_at from api_tokens where id = $1", [caller.tokenId]);
      if (!rows[0] || Date.now() - new Date(rows[0].created_at).getTime() > FRESH_SIGN_IN_MS) {
        return reply.code(403).send({ error: "needs-fresh-sign-in" });
      }
    }
    await db.transaction(async (tx) => {
      // Queue all sealed files for this account for async deletion before removing the rows.
      await tx.query(
        `insert into sync_blob_deletes (key)
           select user_id::text || '/' || id from sync_blobs where user_id = $1
         on conflict (key) do nothing`,
        [caller.userId],
      );
      await tx.query("delete from sync_blobs where user_id = $1", [caller.userId]);
      await tx.query("delete from org_fleet_computers where user_id = $1", [caller.userId]);
      await tx.query("delete from sync_objects where user_id = $1", [caller.userId]);
      await tx.query("delete from sync_object_history where user_id = $1", [caller.userId]);
      await tx.query("delete from sync_keyrings where user_id = $1", [caller.userId]);
      await tx.query("update api_tokens set device_id = null, sync_proven_key_id = null where user_id = $1", [caller.userId]);
      await tx.query("delete from sync_devices where user_id = $1", [caller.userId]);
      await tx.query("delete from sync_usage where user_id = $1", [caller.userId]);
      app.presence.forgetUser(caller.userId);
    });
    return reply.code(204).send();
  });
}

interface PushObject { collection: string; objectId: string; revision: number; keyId: number; blob: Buffer }
/** Blobs up to this size are written many to a statement; bigger ones one by one (an array parameter of blobs is sent as hex text, twice their size). */
const BATCH_BLOB_BYTES = 256 * 1024;
/** Most bytes of blobs one batched statement carries. */
const BATCH_STATEMENT_BYTES = 1024 * 1024;

const objectKey = (collection: string, objectId: string) => `${collection}\u0000${objectId}`;

/**
 * Apply a push's objects under the epoch's lock: each one's revision must be exactly one past
 * what is stored. One select reads the stored revisions and sizes of all of them, the replaced
 * Library revisions go to history in one insert, and the writes go many to a statement
 * (`unnest`), so 200 objects cost a handful of round trips instead of up to 600. Results keep
 * the request's order, and sequence numbers follow it. A push naming the same object twice
 * takes the one-at-a-time path, where the second sees the first.
 */
async function writeObjects(tx: Db, userId: string, keyId: number, parsed: PushObject[]): Promise<{ results: Record<string, unknown>[]; delta: number }> {
  const results: Record<string, unknown>[] = new Array(parsed.length);
  const live: number[] = [];
  parsed.forEach((o, i) => {
    if (o.keyId !== keyId) results[i] = { objectId: o.objectId, status: "stale-key", currentKeyId: keyId };
    else live.push(i);
  });
  if (!live.length) return { results, delta: 0 };
  const keys = new Set(live.map((i) => objectKey(parsed[i].collection, parsed[i].objectId)));
  const sequential = keys.size !== live.length;

  // What is stored for these objects.
  const stored = new Map<string, { revision: number; size: number }>();
  const readStored = async (list: PushObject[]) => {
    const { rows } = await tx.query<{ collection: string; object_id: string; revision: string; size: number }>(
      `select o.collection, o.object_id, o.revision, octet_length(o.blob) as size
         from sync_objects o join unnest($2::text[], $3::text[]) as c(collection, object_id)
           on o.collection = c.collection and o.object_id = c.object_id
        where o.user_id = $1`,
      [userId, list.map((o) => o.collection), list.map((o) => o.objectId)],
    );
    for (const r of rows) stored.set(objectKey(r.collection, r.object_id), { revision: Number(r.revision), size: Number(r.size) });
  };
  let delta = 0;

  if (sequential) {
    for (const i of live) {
      const o = parsed[i];
      stored.clear();
      await readStored([o]);
      delta += await writeOne(tx, userId, o, stored.get(objectKey(o.collection, o.objectId)), results, i);
    }
    return { results, delta };
  }

  await readStored(live.map((i) => parsed[i]));
  const ok: number[] = [];
  for (const i of live) {
    const o = parsed[i];
    const have = stored.get(objectKey(o.collection, o.objectId));
    if (o.revision !== (have?.revision ?? 0) + 1) {
      results[i] = { objectId: o.objectId, status: "conflict", revision: have?.revision ?? 0 };
      continue;
    }
    ok.push(i);
    // A Library file's replaced revision is kept for HISTORY_DAYS (and still counts toward storage).
    const kept = o.collection === LIBRARY_COLLECTION && !!have;
    delta += o.blob.length - (kept ? 0 : have?.size ?? 0);
    results[i] = { objectId: o.objectId, status: "ok", revision: o.revision };
  }

  // Replaced Library revisions, kept as history.
  const history = ok.map((i) => parsed[i]).filter((o) => o.collection === LIBRARY_COLLECTION && stored.has(objectKey(o.collection, o.objectId)));
  if (history.length) {
    await tx.query(
      `insert into sync_object_history (user_id, collection, object_id, revision, key_id, blob)
       select o.user_id, o.collection, o.object_id, o.revision, o.key_id, o.blob
         from sync_objects o join unnest($2::text[], $3::text[]) as c(collection, object_id)
           on o.collection = c.collection and o.object_id = c.object_id
        where o.user_id = $1
       on conflict do nothing`,
      [userId, history.map((o) => o.collection), history.map((o) => o.objectId)],
    );
  }

  // The writes: small blobs together (in request order, so sequence numbers follow it), big ones alone.
  let batch: PushObject[] = [];
  let batchBytes = 0;
  const flush = async () => {
    if (!batch.length) return;
    await tx.query(
      `insert into sync_objects (user_id, collection, object_id, revision, key_id, blob)
       select $1, c.collection, c.object_id, c.revision, c.key_id, c.blob
         from unnest($2::text[], $3::text[], $4::bigint[], $5::int[], $6::bytea[]) with ordinality as c(collection, object_id, revision, key_id, blob, ord)
        order by c.ord
       on conflict (user_id, collection, object_id) do update set
         revision = excluded.revision, key_id = excluded.key_id, blob = excluded.blob,
         seq = nextval('sync_change_seq'), updated_at = now()`,
      [userId, batch.map((o) => o.collection), batch.map((o) => o.objectId), batch.map((o) => o.revision), batch.map((o) => o.keyId), batch.map((o) => o.blob)],
    );
    batch = [];
    batchBytes = 0;
  };
  for (const i of ok) {
    const o = parsed[i];
    if (o.blob.length > BATCH_BLOB_BYTES) {
      await flush();
      await upsertOne(tx, userId, o);
      continue;
    }
    if (batchBytes + o.blob.length > BATCH_STATEMENT_BYTES) await flush();
    batch.push(o);
    batchBytes += o.blob.length;
  }
  await flush();
  return { results, delta };
}

async function upsertOne(tx: Db, userId: string, o: PushObject): Promise<void> {
  await tx.query(
    `insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, $2, $3, $4, $5, $6)
     on conflict (user_id, collection, object_id) do update set
       revision = excluded.revision, key_id = excluded.key_id, blob = excluded.blob,
       seq = nextval('sync_change_seq'), updated_at = now()`,
    [userId, o.collection, o.objectId, o.revision, o.keyId, o.blob],
  );
}

/** One object, for a push that names the same object more than once. Returns its change in stored bytes. */
async function writeOne(tx: Db, userId: string, o: PushObject, have: { revision: number; size: number } | undefined, results: Record<string, unknown>[], at: number): Promise<number> {
  if (o.revision !== (have?.revision ?? 0) + 1) {
    results[at] = { objectId: o.objectId, status: "conflict", revision: have?.revision ?? 0 };
    return 0;
  }
  const kept = o.collection === LIBRARY_COLLECTION && !!have;
  if (kept) {
    await tx.query(
      `insert into sync_object_history (user_id, collection, object_id, revision, key_id, blob)
       select user_id, collection, object_id, revision, key_id, blob from sync_objects
        where user_id = $1 and collection = $2 and object_id = $3
       on conflict do nothing`,
      [userId, o.collection, o.objectId],
    );
  }
  await upsertOne(tx, userId, o);
  results[at] = { objectId: o.objectId, status: "ok", revision: o.revision };
  return o.blob.length - (kept ? 0 : have?.size ?? 0);
}

/** What the account's storage holds by kind, for Settings → Storage: every collection but Library is a chat's. */
async function storageParts(db: Db, userId: string): Promise<{ chats: number; library: number; revisions: number; shares: number; files: number; versions: number; uploading: number }> {
  const [mainResult, blobResult] = await Promise.all([
    db.query<{ chats: string; library: string; revisions: string }>(
      `select coalesce(sum(octet_length(blob)) filter (where collection not in ($2, $3)), 0) as chats,
              coalesce(sum(octet_length(blob)) filter (where collection in ($2, $3)), 0) as library,
              coalesce((select sum(octet_length(blob)) from sync_object_history where user_id = $1), 0) as revisions
         from sync_objects where user_id = $1`,
      [userId, LIBRARY_COLLECTION, PREVIEW],
    ),
    // files: bytes of ready blobs named by a current revision.
    // versions: bytes of ready blobs named only by history revisions (not current).
    // uploading: reserved_bytes from sync_usage.
    db.query<{ files: string; versions: string; uploading: string }>(
      `with
         current_blobs as (
           select distinct r.blob_id
           from sync_blob_refs r
           where r.user_id = $1
             and exists (
               select 1 from sync_objects o
               where o.user_id = r.user_id and o.collection = r.collection
                 and o.object_id = r.object_id and o.revision = r.revision
             )
         ),
         history_only_blobs as (
           select distinct r.blob_id
           from sync_blob_refs r
           where r.user_id = $1
             and r.blob_id not in (select blob_id from current_blobs)
             and exists (
               select 1 from sync_object_history h
               where h.user_id = r.user_id and h.collection = r.collection
                 and h.object_id = r.object_id and h.revision = r.revision
             )
         )
       select
         coalesce((select sum(b.bytes) from sync_blobs b join current_blobs c on c.blob_id = b.id where b.state = 'ready'), 0) as files,
         coalesce((select sum(b.bytes) from sync_blobs b join history_only_blobs ho on ho.blob_id = b.id where b.state = 'ready'), 0) as versions,
         coalesce((select reserved_bytes from sync_usage where user_id = $1), 0) as uploading`,
      [userId],
    ),
  ]);
  const r = mainResult.rows[0];
  const bp = blobResult.rows[0] ?? { files: "0", versions: "0", uploading: "0" };
  return {
    chats: Number(r?.chats ?? 0),
    library: Number(r?.library ?? 0),
    revisions: Number(r?.revisions ?? 0),
    shares: await shareBytes(db, userId),
    files: Number(bp.files),
    versions: Number(bp.versions),
    uploading: Number(bp.uploading),
  };
}

/** Bytes the account's shared files and their kept versions hold; they count toward the same storage. */
export async function shareBytes(db: Db, userId: string): Promise<number> {
  const { rows } = await db.query<{ bytes: string }>(
    `select coalesce((select sum(octet_length(blob)) from library_shares where user_id = $1), 0)
          + coalesce((select sum(octet_length(v.blob)) from library_share_versions v join library_shares s on s.id = v.share_id where s.user_id = $1), 0) as bytes`,
    [userId],
  );
  return Number(rows[0]?.bytes ?? 0);
}

async function insertWrap(db: Db, userId: string, keyId: number, deviceId: string, wrap: Buffer): Promise<"ok" | "exists" | "unknown-device"> {
  const live = await db.query("select 1 from sync_devices where id = $1 and user_id = $2 and revoked_at is null", [deviceId, userId]);
  if (!live.rows.length) return "unknown-device";
  const { rows } = await db.query(
    `insert into sync_key_wraps (user_id, key_id, device_id, wrap) values ($1, $2, $3, $4)
     on conflict (user_id, key_id, device_id) do nothing
     returning device_id`,
    [userId, keyId, deviceId, wrap],
  );
  return rows.length === 1 ? "ok" : "exists";
}
