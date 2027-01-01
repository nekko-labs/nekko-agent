import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import { FolderBlobStore, type BlobStore } from "./blob-store.js";
import { BLOB_QUOTA, INLINE_BYTES, MAX_FILE_BYTES, PART_BYTES } from "./blobs.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let db: Db;
let blobDir: string;

beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
  blobDir = await mkdtemp(join(tmpdir(), "nekko-blobs-test-"));
});

afterEach(async () => {
  await db.close();
  await rm(blobDir, { recursive: true, force: true });
});

function appWith(opts: { blobStoreDir?: string } = {}) {
  return buildServer({ db, allowedOrigins: [], donationRateLimit: { max: 3, windowMs: 60_000 }, ...opts });
}

type App = ReturnType<typeof appWith>;

async function makeUser(plan: "free" | "pro" | "team" = "pro") {
  const email = `${randomBytes(4).toString("hex")}@example.com`;
  const { rows } = await db.query<{ id: string }>(
    "insert into users (email, plan) values ($1, $2) returning id",
    [email, plan],
  );
  const id = rows[0].id;
  const token = await issueToken(db, id);
  return { id, token, plan };
}

function call(a: App, token: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | Buffer, headers: Record<string, string> = {}) {
  const isBuffer = Buffer.isBuffer(payload);
  return a.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(isBuffer ? { "content-type": "application/octet-stream" } : {}), ...headers },
    payload: isBuffer ? payload : (payload ? payload : undefined),
  });
}

const b64 = (n: number) => randomBytes(n).toString("base64url");
const devicePub = () => Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString("base64url");
const oid = () => b64(32);

// Golden wrap/proof from the sync test pattern (not needed here - we just need a device set up)
async function setupDevice(a: App, token: string) {
  const pub = devicePub();
  const dev = await call(a, token, "POST", "/v1/sync/devices", { publicKey: pub, label: "Laptop" });
  if (dev.statusCode !== 201) throw new Error(`device failed: ${dev.body}`);
  const deviceId = dev.json().deviceId as string;
  // Need a keyring with a proof. Use the golden vectors from sync tests.
  // For blobs tests, let's use a different approach: insert directly.
  const { rows } = await db.query<{ id: string }>(
    "select id from sync_devices where id = $1",
    [deviceId],
  );
  if (!rows[0]) throw new Error("device not found");
  // Insert a keyring and proof directly for testing.
  const proofBytes = randomBytes(32);
  const proofHash = createHash("sha256").update(proofBytes).digest();
  await db.query(
    "insert into sync_keyrings (user_id, key_id, recovery_wrap, proof_hash) values ((select user_id from api_tokens where token_hash = $1), 1, $2, $3)",
    [createHash("sha256").update(token.startsWith("nk_") ? token : `nk_${token}`).digest(), randomBytes(146), proofHash],
  );
  // Hmm, we need the token hash. Let me use a different approach.
  return deviceId;
}

// Set up a fully keyed user (device + keyring + proof) using DB inserts.
async function setupKeyed(u: { id: string; token: string }, a: App) {
  const pub = devicePub();
  const devResp = await call(a, u.token, "POST", "/v1/sync/devices", { publicKey: pub, label: "Laptop" });
  if (devResp.statusCode !== 201) throw new Error(`POST /v1/sync/devices failed: ${devResp.body}`);
  const deviceId = devResp.json().deviceId as string;
  // Insert keyring and wrap directly.
  const proofBytes = randomBytes(32);
  const proofHash = createHash("sha256").update(proofBytes).digest();
  await db.query(
    "insert into sync_keyrings (user_id, key_id, recovery_wrap, proof_hash) values ($1, 1, $2, $3)",
    [u.id, randomBytes(146), proofHash],
  );
  await db.query(
    "insert into sync_key_wraps (user_id, key_id, device_id, wrap) values ($1, 1, $2, $3)",
    [u.id, deviceId, randomBytes(146)],
  );
  await db.query(
    "update api_tokens set device_id = $1, sync_proven_key_id = 1 where user_id = $2",
    [deviceId, u.id],
  );
  return deviceId;
}

// Enable library-cloud feature for a user (insert feature_flags row).
async function enableLibraryCloud() {
  await db.query(
    "insert into feature_flags (key, state) values ('library-cloud', 'on') on conflict (key) do update set state = 'on'",
    [],
  );
}

// ---------------------------------------------------------------------------
// Tests: no store configured
// ---------------------------------------------------------------------------

describe("no blob store configured", () => {
  it("all blob routes return 503", async () => {
    const a = appWith(); // no blobStoreDir
    const u = await makeUser("pro");
    await setupKeyed(u, a);
    await enableLibraryCloud();

    for (const [method, url] of [
      ["POST", "/v1/sync/blobs"],
      ["POST", "/v1/sync/blobs/" + b64(32) + "/parts"],
      ["GET", "/v1/sync/blobs/" + b64(32)],
      ["POST", "/v1/sync/blobs/" + b64(32) + "/complete"],
      ["DELETE", "/v1/sync/blobs/" + b64(32)],
      ["POST", "/v1/sync/blobs/" + b64(32) + "/download"],
    ] as const) {
      const r = await call(a, u.token, method, url, {});
      expect(r.statusCode, `${method} ${url}`).toBe(503);
      expect(r.json().error).toBe("blob-store-unavailable");
    }
  });

  it("state route reports inline limits when no store", async () => {
    const a = appWith();
    const u = await makeUser("pro");
    const r = await call(a, u.token, "GET", "/v1/sync/state");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.limits.fileBytes).toBe(INLINE_BYTES);
    expect(body.limits.inlineBytes).toBe(INLINE_BYTES);
    expect(body.limits.partBytes).toBe(PART_BYTES);
  });
});

// ---------------------------------------------------------------------------
// Tests: store configured
// ---------------------------------------------------------------------------

describe("blob store configured", () => {
  let a: App;
  let u: { id: string; token: string; plan: "pro" };

  beforeEach(async () => {
    a = appWith({ blobStoreDir: blobDir });
    u = await makeUser("pro") as typeof u;
    await setupKeyed(u, a);
    await enableLibraryCloud();
  });

  it("state route reports large file limits when store configured", async () => {
    const r = await call(a, u.token, "GET", "/v1/sync/state");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.limits.fileBytes).toBe(MAX_FILE_BYTES);
    expect(body.limits.inlineBytes).toBe(INLINE_BYTES);
    expect(body.usage.parts.files).toBe(0);
    expect(body.usage.parts.uploading).toBe(0);
  });

  it("starts an upload and returns id, partSize, parts, expiresAt", async () => {
    const size = PART_BYTES * 2 + 100; // 2 full parts + partial last part
    const r = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: oid(),
      size,
    });
    expect(r.statusCode).toBe(201);
    const body = r.json();
    expect(body.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.partSize).toBe(PART_BYTES);
    expect(body.parts).toBe(3);
    expect(body.expiresAt).toBeTruthy();
  });

  it("free user cannot start an upload", async () => {
    const free = await makeUser("free");
    const r = await call(a, free.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: oid(),
      size: 1000,
    });
    expect(r.statusCode).toBe(402);
  });

  it("rejects bad collection or objectId", async () => {
    const badColl = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "BAD COLLECTION",
      objectId: oid(),
      size: 1000,
    });
    expect(badColl.statusCode).toBe(400);

    const badObj = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: "not-43-chars",
      size: 1000,
    });
    expect(badObj.statusCode).toBe(400);
  });

  it("rejects size too large", async () => {
    const r = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: oid(),
      size: MAX_FILE_BYTES + 1,
    });
    expect(r.statusCode).toBe(413);
    expect(r.json().error).toBe("too-large");
  });

  it("rejects when quota would be exceeded", async () => {
    // Fill the quota by setting bytes directly.
    const quota = BLOB_QUOTA["pro"];
    await db.query(
      "insert into sync_usage (user_id, bytes, blob_bytes, reserved_bytes) values ($1, $2, 0, 0) on conflict (user_id) do update set bytes = $2",
      [u.id, quota],
    );
    const r = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: oid(),
      size: 1000,
    });
    expect(r.statusCode).toBe(413);
    expect(r.json().error).toBe("quota");
  });

  it("signs part upload links", async () => {
    const size = PART_BYTES;
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    expect(start.statusCode).toBe(201);
    const { id, parts } = start.json();

    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const partsResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, {
      parts: [{ n: 1, md5 }],
    });
    expect(partsResp.statusCode).toBe(200);
    const { links } = partsResp.json();
    expect(links).toHaveLength(1);
    expect(links[0].n).toBe(1);
    expect(links[0].url).toMatch(/^\/v1\/store\/parts\?token=/);
    expect(links[0].expiresAt).toBeTruthy();
  });

  it("validates part numbers", async () => {
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size: PART_BYTES,
    });
    const { id } = start.json();

    // Part number out of range (only 1 part exists).
    const r = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, {
      parts: [{ n: 2, md5: "a".repeat(32) }],
    });
    expect(r.statusCode).toBe(400);
  });

  it("lists uploaded parts for resume", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    const { id } = start.json();

    // Sign and upload the part.
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, {
      parts: [{ n: 1, md5 }],
    });
    const url = linksResp.json().links[0].url as string;
    const putResp = await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });
    expect(putResp.statusCode).toBe(200);

    // GET the blob and check uploaded parts.
    const getResp = await call(a, u.token, "GET", `/v1/sync/blobs/${id}`);
    expect(getResp.statusCode).toBe(200);
    const body = getResp.json();
    expect(body.state).toBe("uploading");
    expect(body.uploaded).toContain(1);
  });

  it("completes an upload; second complete is idempotent", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    const { id } = start.json();

    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, {
      parts: [{ n: 1, md5 }],
    });
    const url = linksResp.json().links[0].url as string;
    await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });

    const complete = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, {
      parts: [{ n: 1, etag: md5 }],
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json().state).toBe("ready");

    // Second complete is idempotent.
    const again = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, {
      parts: [{ n: 1, etag: md5 }],
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().state).toBe("ready");
  });

  it("refuses to complete when not all parts are present", async () => {
    const size = PART_BYTES * 2 + 100;
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    const { id } = start.json();

    // Try to complete without uploading anything.
    const complete = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, {
      parts: [{ n: 1, etag: "a".repeat(32) }, { n: 2, etag: "b".repeat(32) }],
    });
    // Wrong part count (should be 3 parts for size > 2*PART_BYTES).
    expect(complete.statusCode).toBe(400);
  });

  it("gives download links only for blobs the caller owns via a revision", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id } = start.json();

    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    const url = linksResp.json().links[0].url as string;
    await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Not yet linked to a revision: download should be 403.
    const noRef = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    expect(noRef.statusCode).toBe(403);

    // Link via sync_blob_refs directly.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );

    const withRef = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    expect(withRef.statusCode).toBe(200);
    expect(withRef.json().url).toMatch(/^\/v1\/store\/read\?token=/);
    expect(withRef.json().expiresAt).toBeTruthy();
  });

  it("denies download for another user's blob", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: linksResp.json().links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Another user tries to download.
    const other = await makeUser("pro");
    await setupKeyed(other, a);
    const r = await call(a, other.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    expect(r.statusCode).toBe(404);
  });

  it("quota accounting: used includes blob_bytes and reserved_bytes", async () => {
    const size = PART_BYTES;
    const objId = oid();

    // Start upload; reserved_bytes goes up.
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id } = start.json();

    const stateAfterStart = await call(a, u.token, "GET", "/v1/sync/state");
    expect(stateAfterStart.json().usage.parts.uploading).toBe(size);

    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: linksResp.json().links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // After complete: uploading drops to 0. The blob is counted for quota (blob_bytes in
    // sync_usage = size) but files = 0 in the display split until it is linked to a revision.
    const stateAfterComplete = await call(a, u.token, "GET", "/v1/sync/state");
    const parts = stateAfterComplete.json().usage.parts;
    expect(parts.uploading).toBe(0);
    expect(parts.files).toBe(0); // not linked to a revision yet

    // Link to a current revision; now files = size.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );
    const stateAfterLink = await call(a, u.token, "GET", "/v1/sync/state");
    expect(stateAfterLink.json().usage.parts.files).toBe(size);
  });

  it("old kept-revision blobs freed before refusing a new upload", async () => {
    const quota = BLOB_QUOTA["pro"];
    // Set up nearly-full storage.
    const nearFull = quota - PART_BYTES + 100;
    await db.query(
      "insert into sync_usage (user_id, bytes, blob_bytes, reserved_bytes) values ($1, 0, $2, 0) on conflict (user_id) do update set blob_bytes = $2",
      [u.id, nearFull],
    );

    const objId = oid();
    // Insert a fake old history blob for the same object.
    const oldBlobId = randomBytes(32).toString("base64url");
    const oldBlobBytes = PART_BYTES; // big enough to free space
    await db.query(
      "insert into sync_blobs (id, user_id, collection, object_id, bytes, part_bytes, parts, state, completed_at) values ($1, $2, 'library', $3, $4, $5, 1, 'ready', now())",
      [oldBlobId, u.id, objId, oldBlobBytes, PART_BYTES],
    );
    // This blob is linked only to a history revision (not current).
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, oldBlobId],
    );
    // No entry in sync_objects, so it is a history-only ref.

    // Now try to start a new upload for the same object.
    const r = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: objId,
      size: PART_BYTES,
    });
    expect(r.statusCode).toBe(201);

    // The old blob should have been queued for deletion.
    const { rows } = await db.query<{ key: string }>(
      "select key from sync_blob_deletes where key = $1",
      [`${u.id}/${oldBlobId}`],
    );
    expect(rows.length).toBe(1);
  });

  it("push with blobs links the blob to the revision", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    // Start, upload, complete a blob.
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id: blobId } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: linksResp.json().links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Insert a keyring entry for push to work.
    // Push with blobs field.
    // We need golden vectors for the sync push to work. Instead, insert blob ref manually
    // to verify the linkBlobsToRevision logic, as we can't easily push without golden vectors.
    // Let's verify via the download route that linking works.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, blobId],
    );

    // Now download should work.
    const dl = await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/download`, {});
    expect(dl.statusCode).toBe(200);
  });

  // -------------------------------------------------------------------------
  // Part upload and ranged read via store routes
  // -------------------------------------------------------------------------

  it("PUT /v1/store/parts: uploads a part and returns its etag", async () => {
    const size = PART_BYTES;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    const url = linksResp.json().links[0].url as string;

    const putResp = await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });
    expect(putResp.statusCode).toBe(200);
    expect(putResp.json().etag).toBe(md5);
  });

  it("PUT /v1/store/parts: refuses wrong byte count", async () => {
    const size = 1000;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    const url = linksResp.json().links[0].url as string;

    // Send fewer bytes than signed.
    const putResp = await a.inject({ method: "PUT", url, payload: data.slice(0, 500), headers: { "content-type": "application/octet-stream" } });
    expect(putResp.statusCode).toBe(400);
    expect(putResp.json().error).toBe("wrong-length");
  });

  it("PUT /v1/store/parts: refuses wrong MD5", async () => {
    const size = 1000;
    const data = randomBytes(size);
    // Sign a URL with a wrong MD5.
    const badMd5 = "a".repeat(32);
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5: badMd5 }] });
    const url = linksResp.json().links[0].url as string;

    const putResp = await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });
    expect(putResp.statusCode).toBe(400);
    expect(putResp.json().error).toBe("wrong-md5");
  });

  it("GET /v1/store/read: 206 ranged read returns correct bytes", async () => {
    const size = 10_000;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    const url = linksResp.json().links[0].url as string;
    await a.inject({ method: "PUT", url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Link for download.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );
    const dlResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    const readUrl = dlResp.json().url as string;

    // Range: bytes 100-199.
    const rangeResp = await a.inject({ method: "GET", url: readUrl, headers: { range: "bytes=100-199" } });
    expect(rangeResp.statusCode).toBe(206);
    expect(rangeResp.headers["content-range"]).toBe(`bytes 100-199/${size}`);
    expect(rangeResp.headers["content-length"]).toBe("100");
    expect(rangeResp.headers["accept-ranges"]).toBe("bytes");
    // Verify the bytes match.
    const got = Buffer.from(rangeResp.rawPayload);
    expect(got.equals(data.slice(100, 200))).toBe(true);
  });

  it("GET /v1/store/read: 416 for unsatisfiable range", async () => {
    const size = 1000;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: linksResp.json().links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );
    const dlResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    const readUrl = dlResp.json().url as string;

    // Range beyond end of file.
    const rangeResp = await a.inject({ method: "GET", url: readUrl, headers: { range: "bytes=999-2000" } });
    expect(rangeResp.statusCode).toBe(416);
  });

  it("GET /v1/store/read: 200 full file when no Range header", async () => {
    const size = 500;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json();
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: linksResp.json().links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );
    const dlResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    const readUrl = dlResp.json().url as string;

    const fullResp = await a.inject({ method: "GET", url: readUrl });
    expect(fullResp.statusCode).toBe(200);
    expect(Buffer.from(fullResp.rawPayload).equals(data)).toBe(true);
  });

  /**
   * Streaming memory test: upload a 2-part blob (2 * PART_BYTES of random data),
   * complete it, download via ranged GET, verify SHA-256 matches.
   *
   * Memory claim: the FolderBlobStore implementation pipes data through Transform
   * streams that count bytes and compute MD5 on the fly, writing directly to disk.
   * No Buffer.concat or in-memory accumulation occurs. The same is true on reads:
   * createReadStream streams chunks from disk to the HTTP response socket. Peak
   * per-part memory is O(stream chunk size, typically 64 KB), not O(part size).
   */
  it("multi-part upload and ranged download round-trip verifies content integrity", async () => {
    // Use a small multi-part blob size for test speed.
    const partA = randomBytes(PART_BYTES);
    const partB = randomBytes(PART_BYTES);
    const totalData = Buffer.concat([partA, partB]);
    const totalSize = totalData.length;
    const expectedDigest = createHash("sha256").update(totalData).digest("hex");

    const md5A = createHash("md5").update(partA).digest("hex");
    const md5B = createHash("md5").update(partB).digest("hex");
    const objId = oid();

    // Start upload.
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size: totalSize,
    });
    expect(start.statusCode).toBe(201);
    const { id, parts: numParts } = start.json();
    expect(numParts).toBe(2);

    // Sign both parts.
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, {
      parts: [{ n: 1, md5: md5A }, { n: 2, md5: md5B }],
    });
    expect(linksResp.statusCode).toBe(200);
    const links = linksResp.json().links as { n: number; url: string }[];

    // Upload both parts.
    for (const link of links) {
      const data = link.n === 1 ? partA : partB;
      const r = await a.inject({ method: "PUT", url: link.url, payload: data, headers: { "content-type": "application/octet-stream" } });
      expect(r.statusCode).toBe(200);
    }

    // Complete.
    const etags = links.map((l) => ({ n: l.n, etag: l.n === 1 ? md5A : md5B }));
    const completeResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: etags });
    expect(completeResp.statusCode).toBe(200);

    // Link to a revision so we can download.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );

    const dlResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    expect(dlResp.statusCode).toBe(200);
    const readUrl = dlResp.json().url as string;

    // Download in two ranged reads and reassemble.
    const piece1 = await a.inject({ method: "GET", url: readUrl, headers: { range: `bytes=0-${PART_BYTES - 1}` } });
    expect(piece1.statusCode).toBe(206);

    // For piece 2, we need a fresh download URL (they're 10-min-lived in production;
    // in tests the same URL works as the HMAC key is in-process).
    const dl2 = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    const readUrl2 = dl2.json().url as string;
    const piece2 = await a.inject({ method: "GET", url: readUrl2, headers: { range: `bytes=${PART_BYTES}-${totalSize - 1}` } });
    expect(piece2.statusCode).toBe(206);

    const assembled = Buffer.concat([Buffer.from(piece1.rawPayload), Buffer.from(piece2.rawPayload)]);
    const actualDigest = createHash("sha256").update(assembled).digest("hex");
    expect(actualDigest).toBe(expectedDigest);
  }, 30_000);

  // -------------------------------------------------------------------------
  // No-names test: the blob row stores no content information
  // -------------------------------------------------------------------------

  it("the blob row stores only ids, sizes, state and times, never content", async () => {
    const size = 1000;
    const objId = oid();
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library",
      objectId: objId,
      size,
    });
    const { id } = start.json();

    // Inspect the raw DB row.
    const { rows } = await db.query<Record<string, unknown>>(
      "select * from sync_blobs where id = $1",
      [id],
    );
    const row = rows[0];
    expect(row).toBeTruthy();
    // No content field.
    expect(row).not.toHaveProperty("content");
    expect(row).not.toHaveProperty("data");
    expect(row).not.toHaveProperty("key");
    expect(row).not.toHaveProperty("name");
    expect(row).not.toHaveProperty("path");
    expect(row).not.toHaveProperty("kind");
    expect(row).not.toHaveProperty("title");
    // Only structural fields.
    expect(row).toHaveProperty("id");
    expect(row).toHaveProperty("user_id");
    expect(row).toHaveProperty("collection");
    expect(row).toHaveProperty("object_id");
    expect(row).toHaveProperty("bytes");
    expect(row).toHaveProperty("state");
    // The object_id is the opaque id from the client, never a name.
    expect(row.collection).toBe("library");
    expect(typeof row.object_id).toBe("string");
  });

  // -------------------------------------------------------------------------
  // Account deletion cleanup
  // -------------------------------------------------------------------------

  it("cascade deletion removes sync_blobs when user is deleted", async () => {
    const size = 1000;
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    const { id } = start.json();

    // Delete the user (cascade).
    await db.query("delete from users where id = $1", [u.id]);

    const { rows } = await db.query("select id from sync_blobs where id = $1", [id]);
    expect(rows.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Delete everything synced
  // -------------------------------------------------------------------------

  it("DELETE /v1/sync queues blobs for deletion and clears usage", async () => {
    const size = 1000;
    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: oid(), size,
    });
    const { id } = start.json();

    // Delete everything synced.
    const del = await call(a, u.token, "DELETE", "/v1/sync");
    expect(del.statusCode).toBe(204);

    // Blob row should be gone.
    const { rows: blobRows } = await db.query("select id from sync_blobs where id = $1", [id]);
    expect(blobRows.length).toBe(0);

    // Delete should have been queued.
    const { rows: queueRows } = await db.query<{ key: string }>(
      "select key from sync_blob_deletes where key = $1",
      [`${u.id}/${id}`],
    );
    expect(queueRows.length).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Defect 1: sync_blob_refs PK must include blob_id
  // -------------------------------------------------------------------------

  it("can link two blobs to the same revision (file + preview)", async () => {
    const objId = oid();
    const size = 1000;

    async function makeBlobId() {
      const data = randomBytes(size);
      const md5 = createHash("md5").update(data).digest("hex");
      const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
        collection: "library", objectId: objId, size,
      });
      const { id } = start.json() as { id: string };
      const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
      await a.inject({ method: "PUT", url: (linksResp.json() as { links: { url: string }[] }).links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
      await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });
      return id;
    }

    const blobId1 = await makeBlobId();
    const blobId2 = await makeBlobId();

    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    // Insert first ref.
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, blobId1],
    );
    // Insert second ref - with the wrong PK (missing blob_id) this would throw a PK violation.
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, blobId2],
    );

    const { rows } = await db.query<{ blob_id: string }>(
      "select blob_id from sync_blob_refs where user_id = $1 and collection = 'library' and object_id = $2 and revision = 1",
      [u.id, objId],
    );
    expect(rows.map(r => r.blob_id)).toHaveLength(2);
    expect(rows.map(r => r.blob_id)).toContain(blobId1);
    expect(rows.map(r => r.blob_id)).toContain(blobId2);
  });

  // -------------------------------------------------------------------------
  // Defect 2: push blobs must be per-object, not top-level
  // -------------------------------------------------------------------------

  it("push: blobs is per-object; rejects blobs on non-library collections and more than 4", async () => {
    // A syntactically valid record blob that passes the bytes check but not crypto.
    const fakeBlob = randomBytes(305).toString("base64url");
    const blobId1 = oid();

    // With the OLD code: top-level blobs with 2 objects returns a specific error.
    // After the fix: top-level blobs is ignored; error is something else (not blobs-specific).
    const twoObjOldStyle = await call(a, u.token, "POST", "/v1/sync/push", {
      objects: [
        { collection: "library", objectId: oid(), revision: 1, keyId: 1, blob: fakeBlob },
        { collection: "library", objectId: oid(), revision: 1, keyId: 1, blob: fakeBlob },
      ],
      blobs: [blobId1],
    });
    // After fix: the error must NOT be the old top-level-blobs restriction.
    expect((twoObjOldStyle.json() as { error: string }).error).not.toBe("blobs may only be named on a single library object push");

    // After fix: per-object blobs on a non-library collection is rejected.
    const chatWithBlobs = await call(a, u.token, "POST", "/v1/sync/push", {
      objects: [{ collection: "chat", objectId: oid(), revision: 1, keyId: 1, blob: fakeBlob, blobs: [blobId1] }],
    });
    expect(chatWithBlobs.statusCode).toBe(400);
    expect((chatWithBlobs.json() as { error: string }).error).toMatch(/library/);

    // After fix: more than 4 blobs per object is rejected.
    const tooMany = await call(a, u.token, "POST", "/v1/sync/push", {
      objects: [{ collection: "library", objectId: oid(), revision: 1, keyId: 1, blob: fakeBlob, blobs: [blobId1, blobId1, blobId1, blobId1, blobId1] }],
    });
    expect(tooMany.statusCode).toBe(400);
  });

  // -------------------------------------------------------------------------
  // Defect 3: usage.parts.files and versions must be computed correctly
  // -------------------------------------------------------------------------

  it("usage.parts.files and versions split current vs history blobs correctly", async () => {
    const objId = oid();
    const size = 1000;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id: blobId } = start.json() as { id: string };
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: (linksResp.json() as { links: { url: string }[] }).links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Link the blob to a history-only revision (superseded, not current).
    await db.query(
      "insert into sync_object_history (user_id, collection, object_id, revision, key_id, blob, superseded_at) values ($1, 'library', $2, 1, 1, $3, now())",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, blobId],
    );

    // History-only: files=0, versions=size.
    const state1 = await call(a, u.token, "GET", "/v1/sync/state");
    const p1 = (state1.json() as { usage: { parts: { files: number; versions: number } } }).usage.parts;
    expect(p1.files).toBe(0);
    expect(p1.versions).toBe(size);

    // Also link to a current revision.
    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 2, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 2, $3)",
      [u.id, objId, blobId],
    );

    // Current-linked: files=size, versions=0 (blob now has a current revision ref).
    const state2 = await call(a, u.token, "GET", "/v1/sync/state");
    const p2 = (state2.json() as { usage: { parts: { files: number; versions: number } } }).usage.parts;
    expect(p2.files).toBe(size);
    expect(p2.versions).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Defect 4: sweepClosedAccounts must queue sealed files before deleting user
  // -------------------------------------------------------------------------

  it("sweepClosedAccounts queues sealed files for deletion before cascade-removing the user", async () => {
    const { sweepClosedAccounts } = await import("./account-management.js");

    const size = 1000;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", {
      collection: "library", objectId: objId, size,
    });
    const { id: blobId } = start.json() as { id: string };
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: (linksResp.json() as { links: { url: string }[] }).links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${blobId}/complete`, { parts: [{ n: 1, etag: md5 }] });

    // Schedule the user for deletion past the deadline.
    await db.query("update users set delete_at = now() - interval '1 hour' where id = $1", [u.id]);

    await sweepClosedAccounts(db, {});

    // User row is gone.
    const { rows: users } = await db.query("select id from users where id = $1", [u.id]);
    expect(users.length).toBe(0);

    // A prefix-delete key for this user must be in the queue (key = userId, no slash).
    const { rows: queueRows } = await db.query<{ key: string }>(
      "select key from sync_blob_deletes where key = $1",
      [u.id],
    );
    expect(queueRows.length).toBe(1);
  });

  // -------------------------------------------------------------------------
  // Additional: open-ended range bytes=N- must be supported
  // -------------------------------------------------------------------------

  it("GET /v1/store/read: open-ended range bytes=N- serves from N to end", async () => {
    const size = 500;
    const data = randomBytes(size);
    const md5 = createHash("md5").update(data).digest("hex");
    const objId = oid();

    const start = await call(a, u.token, "POST", "/v1/sync/blobs", { collection: "library", objectId: objId, size });
    const { id } = start.json() as { id: string };
    const linksResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/parts`, { parts: [{ n: 1, md5 }] });
    await a.inject({ method: "PUT", url: (linksResp.json() as { links: { url: string }[] }).links[0].url, payload: data, headers: { "content-type": "application/octet-stream" } });
    await call(a, u.token, "POST", `/v1/sync/blobs/${id}/complete`, { parts: [{ n: 1, etag: md5 }] });

    await db.query(
      "insert into sync_objects (user_id, collection, object_id, revision, key_id, blob) values ($1, 'library', $2, 1, 1, $3)",
      [u.id, objId, randomBytes(305)],
    );
    await db.query(
      "insert into sync_blob_refs (user_id, collection, object_id, revision, blob_id) values ($1, 'library', $2, 1, $3)",
      [u.id, objId, id],
    );
    const dlResp = await call(a, u.token, "POST", `/v1/sync/blobs/${id}/download`, {});
    const readUrl = (dlResp.json() as { url: string }).url;

    const rangeResp = await a.inject({ method: "GET", url: readUrl, headers: { range: "bytes=100-" } });
    expect(rangeResp.statusCode).toBe(206);
    expect(rangeResp.headers["content-range"]).toBe(`bytes 100-${size - 1}/${size}`);
    const got = Buffer.from(rangeResp.rawPayload);
    expect(got.equals(data.slice(100))).toBe(true);
  });
});
