import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, unlink, readdir } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { pipeline, Transform } from "node:stream";
import { promisify } from "node:util";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

const pipe = promisify(pipeline);

/**
 * Object storage for sealed Library files (issue #4434). Keys are
 * "<userId>/<blobId>". The interface follows S3 multipart semantics:
 * numbered parts from 1, a minimum part size except the last, an etag
 * per part, and complete takes the ordered list. No S3 implementation
 * is included in this PR: the vendor is not chosen and creating a bucket
 * needs the owner's approval.
 */
export interface BlobStore {
  /**
   * Start a multipart upload for the given key. Returns an upload id
   * the caller threads through the other calls.
   */
  startUpload(key: string, bytes: number): Promise<string>;

  /**
   * Sign a URL for a client to PUT one part directly to the store.
   * The URL is valid for expiryMs milliseconds. The store will refuse
   * a part whose byte count or MD5 do not match what is signed.
   * @param key the blob key
   * @param uploadId from startUpload
   * @param n 1-indexed part number
   * @param partBytes exact byte count for this part
   * @param md5 hex MD5 the client commits to
   * @param expiryMs lifetime of the signed URL
   */
  signPartUpload(key: string, uploadId: string, n: number, partBytes: number, md5: string, expiryMs: number): Promise<string>;

  /**
   * List which parts have been uploaded. Returns the 1-indexed part numbers
   * that the store has received.
   */
  listParts(key: string, uploadId: string | null): Promise<number[]>;

  /**
   * Complete the upload: validate every part is present, assemble the file,
   * and mark it as ready. parts must be in ascending part order.
   */
  completeUpload(key: string, uploadId: string | null, parts: { n: number; etag: string }[]): Promise<void>;

  /**
   * Abort an in-progress upload and discard any parts already written.
   */
  abortUpload(key: string, uploadId: string | null): Promise<void>;

  /**
   * Sign a URL for a ranged GET from the store.
   * @param key the blob key
   * @param bytes the total file size in bytes
   * @param expiryMs lifetime of the signed URL
   */
  signRead(key: string, bytes: number, expiryMs: number): Promise<string>;

  /**
   * Delete a single key (a completed blob). Key is "<userId>/<blobId>".
   */
  deleteKey(key: string): Promise<void>;

  /**
   * Delete all keys under a prefix (all blobs for one account).
   * Prefix is "<userId>".
   */
  deletePrefix(prefix: string): Promise<void>;
}

// Strict pattern guards for ids used in filesystem paths.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOB_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const MD5_HEX_RE = /^[0-9a-f]{32}$/i;

function safeKeyParts(key: string): [string, string] {
  const slash = key.indexOf("/");
  if (slash < 0) throw new Error(`invalid blob key: ${key}`);
  const userId = key.slice(0, slash);
  const blobId = key.slice(slash + 1);
  if (!UUID_RE.test(userId) || !BLOB_ID_RE.test(blobId)) throw new Error(`invalid blob key: ${key}`);
  return [userId, blobId];
}

function safePrefix(prefix: string): string {
  if (!UUID_RE.test(prefix)) throw new Error(`invalid blob prefix: ${prefix}`);
  return prefix;
}

interface UploadToken {
  type: "upload";
  key: string;
  uploadId: string;
  n: number;
  bytes: number;
  md5: string;
  exp: number;
}

interface ReadToken {
  type: "read";
  key: string;
  bytes: number;
  exp: number;
}

type SignedToken = UploadToken | ReadToken;

function signToken(hmacKey: Buffer, payload: SignedToken): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = createHmac("sha256", hmacKey).update(data).digest();
  return `${data.toString("base64url")}.${sig.toString("base64url")}`;
}

function verifyToken(hmacKey: Buffer, raw: string): SignedToken | null {
  const dot = raw.lastIndexOf(".");
  if (dot < 0) return null;
  const dataPart = raw.slice(0, dot);
  const sigPart = raw.slice(dot + 1);
  const data = Buffer.from(dataPart, "base64url");
  const sig = Buffer.from(sigPart, "base64url");
  const want = createHmac("sha256", hmacKey).update(data).digest();
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  try {
    return JSON.parse(data.toString("utf8")) as SignedToken;
  } catch {
    return null;
  }
}

/**
 * Development and test blob store: sealed parts are written as files under
 * a directory (NEKKO_BLOB_STORE_DIR), "signed links" are routes on the API
 * itself authorised by an HMAC token, and bytes stream between the socket and
 * disk in both directions. A part whose length or checksum is wrong is refused
 * and leaves nothing behind. Restarting the process invalidates outstanding
 * signed URLs, which is acceptable since they are short-lived (15 minutes).
 */
export class FolderBlobStore implements BlobStore {
  private readonly dir: string;
  private readonly hmacKey: Buffer;

  constructor(dir: string) {
    this.dir = resolve(dir);
    this.hmacKey = randomBytes(32);
  }

  /**
   * A path under the store folder. The ids are already checked by safeKeyParts and
   * safePrefix; this is the one place a bad id could reach the disk, so the resolved
   * path must also stay inside the folder (the same check as the artifact server's).
   */
  private inside(...parts: string[]): string {
    const path = resolve(this.dir, ...parts);
    if (!path.startsWith(this.dir + sep)) throw new Error(`blob path outside the store folder: ${path}`);
    return path;
  }

  private blobDir(key: string): string {
    return this.inside(...safeKeyParts(key));
  }

  private partsDir(key: string): string {
    return this.inside(...safeKeyParts(key), "parts");
  }

  private partPath(key: string, n: number): string {
    // n is a positive integer; no path traversal possible.
    if (!Number.isInteger(n) || n < 1) throw new Error(`invalid part number: ${n}`);
    return this.inside(...safeKeyParts(key), "parts", String(n));
  }

  private completePath(key: string): string {
    return this.inside(...safeKeyParts(key), "complete");
  }

  async startUpload(key: string, _bytes: number): Promise<string> {
    safeKeyParts(key); // validate key
    // The upload id is just the key for the folder store; multipart is tracked by files.
    const uploadId = randomBytes(16).toString("hex");
    await mkdir(this.partsDir(key), { recursive: true });
    return uploadId;
  }

  async signPartUpload(key: string, uploadId: string, n: number, partBytes: number, md5: string, expiryMs: number): Promise<string> {
    safeKeyParts(key);
    if (!MD5_HEX_RE.test(md5)) throw new Error("invalid md5");
    const exp = Date.now() + expiryMs;
    const payload: UploadToken = { type: "upload", key, uploadId, n, bytes: partBytes, md5, exp };
    const token = signToken(this.hmacKey, payload);
    return `/v1/store/parts?token=${encodeURIComponent(token)}`;
  }

  async listParts(key: string, _uploadId: string | null): Promise<number[]> {
    safeKeyParts(key);
    const dir = this.partsDir(key);
    try {
      const names = await readdir(dir);
      return names
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isInteger(n) && n >= 1)
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  async completeUpload(key: string, _uploadId: string | null, parts: { n: number; etag: string }[]): Promise<void> {
    safeKeyParts(key);
    const completePath = this.completePath(key);
    const ws = createWriteStream(completePath);
    try {
      for (const p of parts.sort((a, b) => a.n - b.n)) {
        const partPath = this.partPath(key, p.n);
        await pipe(createReadStream(partPath), ws, { end: false });
      }
    } finally {
      ws.end();
      await new Promise<void>((res, rej) => { ws.on("finish", res); ws.on("error", rej); });
    }
    // Clean up parts after a successful concatenation.
    for (const p of parts) {
      try { await unlink(this.partPath(key, p.n)); } catch { /* ignore */ }
    }
  }

  async abortUpload(key: string, _uploadId: string | null): Promise<void> {
    safeKeyParts(key);
    try { await rm(this.blobDir(key), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  async signRead(key: string, bytes: number, expiryMs: number): Promise<string> {
    safeKeyParts(key);
    const exp = Date.now() + expiryMs;
    const payload: ReadToken = { type: "read", key, bytes, exp };
    const token = signToken(this.hmacKey, payload);
    return `/v1/store/read?token=${encodeURIComponent(token)}`;
  }

  async deleteKey(key: string): Promise<void> {
    safeKeyParts(key);
    try { await rm(this.blobDir(key), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  async deletePrefix(prefix: string): Promise<void> {
    const dir = this.inside(safePrefix(prefix));
    try { await rm(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  /**
   * Register the internal store routes on the Fastify app. These routes
   * stream bytes between the socket and disk; they deliberately bypass the
   * memory gate so a large upload does not hold the gate's budget.
   */
  registerRoutes(app: FastifyInstance): void {
    // Parse application/octet-stream as a raw stream, not a buffered body.
    app.addContentTypeParser("application/octet-stream", (req, payload, done) => {
      done(null, payload);
    });

    // PUT /v1/store/parts?token=... - client uploads a sealed part
    app.put("/v1/store/parts", { bodyLimit: 9 * 1024 * 1024, config: { gateAfterAuth: true } }, async (req: FastifyRequest, reply: FastifyReply) => {
      const rawToken = decodeURIComponent(((req.query as Record<string, string>).token) ?? "");
      const payload = verifyToken(this.hmacKey, rawToken);
      if (!payload || payload.type !== "upload") return reply.code(401).send({ error: "invalid-token" });
      if (Date.now() > payload.exp) return reply.code(401).send({ error: "token-expired" });

      const { key, n, bytes: expectedBytes, md5: expectedMd5 } = payload;
      // Guard key against path traversal (already validated in signPartUpload, re-check here).
      try { safeKeyParts(key); } catch { return reply.code(401).send({ error: "invalid-token" }); }

      const partPath = this.partPath(key, n);
      await mkdir(dirname(partPath), { recursive: true });
      // Write to a temp path first; rename on success; delete on failure.
      const tmpPath = `${partPath}.tmp`;

      let actualBytes = 0;
      const md5Hash = createHash("md5");

      // Transform that counts bytes and hashes; streams from socket to disk with no full-body buffer.
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          actualBytes += (chunk as Buffer).length;
          md5Hash.update(chunk as Buffer);
          cb(null, chunk);
        },
      });

      const ws = createWriteStream(tmpPath);
      const bodyStream = req.body as NodeJS.ReadableStream;

      try {
        await pipe(bodyStream, counter, ws);
      } catch (e) {
        try { await unlink(tmpPath); } catch { /* ignore */ }
        throw e;
      }

      const actualMd5 = md5Hash.digest("hex");
      if (actualBytes !== expectedBytes) {
        try { await unlink(tmpPath); } catch { /* ignore */ }
        return reply.code(400).send({ error: "wrong-length", expected: expectedBytes, got: actualBytes });
      }
      if (actualMd5.toLowerCase() !== expectedMd5.toLowerCase()) {
        try { await unlink(tmpPath); } catch { /* ignore */ }
        return reply.code(400).send({ error: "wrong-md5", expected: expectedMd5, got: actualMd5 });
      }

      // Replace any previous upload of this part (resume support).
      try { await unlink(partPath); } catch { /* ignore */ }
      await rename(tmpPath, partPath);

      return { etag: actualMd5 };
    });

    // GET /v1/store/read?token=... - client downloads a sealed file (supports Range)
    app.get("/v1/store/read", { config: { gateAfterAuth: true } }, async (req: FastifyRequest, reply: FastifyReply) => {
      const rawToken = decodeURIComponent(((req.query as Record<string, string>).token) ?? "");
      const payload = verifyToken(this.hmacKey, rawToken);
      if (!payload || payload.type !== "read") return reply.code(401).send({ error: "invalid-token" });
      if (Date.now() > payload.exp) return reply.code(401).send({ error: "token-expired" });

      const { key, bytes: totalBytes } = payload;
      try { safeKeyParts(key); } catch { return reply.code(401).send({ error: "invalid-token" }); }

      const filePath = this.completePath(key);

      // Parse a single Range header: bytes=a-b
      const rangeHeader = req.headers.range;
      reply.header("accept-ranges", "bytes");

      if (!rangeHeader) {
        // No range: serve full file.
        const fileSize = (await stat(filePath)).size;
        reply.header("content-length", String(fileSize));
        reply.header("content-type", "application/octet-stream");
        return reply.send(createReadStream(filePath));
      }

      // Support "bytes=start-end" and "bytes=start-" (open-ended, to end of file).
      const rangeMatchBoth = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      const rangeMatchOpen = /^bytes=(\d+)-$/.exec(rangeHeader);
      if (!rangeMatchBoth && !rangeMatchOpen) {
        reply.header("content-range", `bytes */${totalBytes}`);
        return reply.code(416).send({ error: "invalid-range" });
      }

      let start: number, end: number;
      if (rangeMatchBoth) {
        start = Number(rangeMatchBoth[1]);
        end = Number(rangeMatchBoth[2]);
      } else {
        start = Number(rangeMatchOpen![1]);
        end = totalBytes - 1;
      }

      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= totalBytes) {
        reply.header("content-range", `bytes */${totalBytes}`);
        return reply.code(416).send({ error: "range-not-satisfiable" });
      }

      const length = end - start + 1;
      reply.code(206);
      reply.header("content-range", `bytes ${start}-${end}/${totalBytes}`);
      reply.header("content-length", String(length));
      reply.header("content-type", "application/octet-stream");
      return reply.send(createReadStream(filePath, { start, end }));
    });
  }
}
