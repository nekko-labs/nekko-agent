/**
 * Tests for push.ts: VAPID key generation, payload encryption round-trip,
 * 410 cleanup and batching coalescing.
 */

import { createHmac, subtle } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { pgliteDb } from "./test-db.js";
import { createPushDispatch, dispatchPush, generateTestVapidKeys, isPushEndpoint, vapidFromEnv } from "./push.js";

let pg: PGlite;
let db: Db;

beforeEach(async () => {
  pg = new PGlite();
  db = pgliteDb(pg);
  await migrate(db, undefined, { lock: false });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.close();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function insertStaffUser(email: string, role = "staff"): Promise<{ userId: string }> {
  const { rows } = await db.query<{ id: string }>(
    "insert into users (email, email_verified) values ($1, true) returning id",
    [email],
  );
  const userId = rows[0].id;
  await db.query("insert into staff_members (user_id, role) values ($1, $2)", [userId, role]);
  return { userId };
}

// ---------------------------------------------------------------------------
// VAPID config
// ---------------------------------------------------------------------------

describe("vapidFromEnv", () => {
  it("returns undefined when any var is missing", () => {
    expect(vapidFromEnv({})).toBeUndefined();
    expect(vapidFromEnv({ VAPID_PUBLIC_KEY: "pub" })).toBeUndefined();
    expect(vapidFromEnv({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" })).toBeUndefined();
  });

  it("returns config when all three vars are set", () => {
    const env = { VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:a@b.com" };
    expect(vapidFromEnv(env)).toEqual({ publicKey: "pub", privateKey: "priv", subject: "mailto:a@b.com" });
  });
});

describe("generateTestVapidKeys", () => {
  it("generates a full VAPID config with correct key shapes", async () => {
    const vapid = await generateTestVapidKeys();
    expect(vapid.subject).toBe("mailto:test@example.com");
    // Public key: uncompressed P-256 = 65 bytes
    const pub = Buffer.from(vapid.publicKey, "base64url");
    expect(pub.length).toBe(65);
    expect(pub[0]).toBe(0x04);
    // Private key scalar: 32 bytes
    const priv = Buffer.from(vapid.privateKey, "base64url");
    expect(priv.length).toBe(32);
  });
});

// ---------------------------------------------------------------------------
// Payload encryption round-trip (RFC 8291)
// ---------------------------------------------------------------------------

describe("push payload encryption (RFC 8291)", () => {
  it("produces a ciphertext that decrypts to the original plaintext", async () => {
    // Generate a real P-256 key pair for the recipient ("browser")
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubRaw = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey));
    const recipientPubB64 = recipientPubRaw.toString("base64url");

    // 16-byte auth secret (must be 16 bytes for the HKDF context)
    const authBytes = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) authBytes[i] = i + 1;
    const authB64 = authBytes.toString("base64url");

    const vapid = await generateTestVapidKeys();
    const { userId } = await insertStaffUser("push-roundtrip@example.com");
    const endpoint = "https://fcm.googleapis.com/test-123";

    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)",
      [userId, endpoint, recipientPubB64, authB64],
    );

    let capturedBody: Buffer | null = null;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url === endpoint) {
        capturedBody = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
        return new Response(null, { status: 201 });
      }
      return Response.error();
    });

    await dispatchPush(db, "waitlist_signup", vapid, 2);

    expect(capturedBody).not.toBeNull();

    // Verify the aes128gcm header structure (RFC 8291 section 2):
    // salt (16) + rs (4) + keylen (1) + senderPublicKey (65) = 86 bytes header
    const body = capturedBody!;
    expect(body.length).toBeGreaterThan(86);
    const keylen = body[20];
    expect(keylen).toBe(65);
    const senderPubRaw = body.subarray(21, 86);
    expect(senderPubRaw[0]).toBe(0x04); // uncompressed P-256

    const salt = body.subarray(0, 16);
    const ciphertext = body.subarray(86);

    // Manual decryption to verify the content
    function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
      const blocks: Buffer[] = [];
      let prev = Buffer.alloc(0);
      let n = 0;
      while (blocks.reduce((s, b) => s + b.length, 0) < length) {
        n++;
        prev = createHmac("sha256", prk).update(prev).update(info).update(Buffer.from([n])).digest();
        blocks.push(prev);
      }
      return Buffer.concat(blocks).slice(0, length);
    }

    const senderPublicKey = await subtle.importKey("raw", senderPubRaw, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const sharedSecretBits = await subtle.deriveBits({ name: "ECDH", public: senderPublicKey }, recipientPair.privateKey, 256);
    const sharedSecret = Buffer.from(sharedSecretBits);

    const prkKey = createHmac("sha256", authBytes).update(sharedSecret).digest();
    const infoIkm = Buffer.concat([Buffer.from("WebPush: info\x00"), recipientPubRaw, senderPubRaw]);
    const ikm = hkdfExpand(prkKey, infoIkm, 32);

    const prk = createHmac("sha256", salt).update(ikm).digest();
    const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\x00"), 16);
    const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\x00"), 12);

    const cekKey = await subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["decrypt"]);
    const plainPadded = Buffer.from(await subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, cekKey, ciphertext));

    // Strip padding delimiter (\x02)
    expect(plainPadded[plainPadded.length - 1]).toBe(0x02);
    const plain = plainPadded.subarray(0, plainPadded.length - 1);

    const decoded = JSON.parse(plain.toString("utf8")) as { title: string; body: string; url: string; tag: string };
    expect(decoded.title).toBe("Waitlist");
    expect(decoded.body).toContain("2 new waitlist signup");
    expect(decoded.url).toBe("/admin/signups");
    expect(decoded.tag).toBe("waitlist_signup");
  });
});

// ---------------------------------------------------------------------------
// 410 cleanup
// ---------------------------------------------------------------------------

describe("410 cleanup", () => {
  it("removes the subscription row when the endpoint answers 410", async () => {
    const vapid = await generateTestVapidKeys();

    // Generate a real recipient key pair for valid encryption
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubB64 = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey)).toString("base64url");
    const authB64 = Buffer.alloc(16, 7).toString("base64url");

    const { userId } = await insertStaffUser("gone@example.com");
    const endpoint = "https://fcm.googleapis.com/gone-endpoint";

    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)",
      [userId, endpoint, recipientPubB64, authB64],
    );

    const { rows: before } = await db.query<{ n: number }>("select count(*)::int as n from staff_push_subscriptions", []);
    expect(before[0].n).toBe(1);

    vi.stubGlobal("fetch", async () => new Response(null, { status: 410 }));
    await dispatchPush(db, "feedback_received", vapid);

    const { rows: after } = await db.query<{ n: number }>("select count(*)::int as n from staff_push_subscriptions", []);
    expect(after[0].n).toBe(0);
  });

  it("keeps the subscription when endpoint answers 201", async () => {
    const vapid = await generateTestVapidKeys();
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubB64 = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey)).toString("base64url");
    const authB64 = Buffer.alloc(16, 3).toString("base64url");

    const { userId } = await insertStaffUser("alive@example.com");
    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, 'https://fcm.googleapis.com/alive', $2, $3)",
      [userId, recipientPubB64, authB64],
    );

    vi.stubGlobal("fetch", async () => new Response(null, { status: 201 }));
    await dispatchPush(db, "account_created", vapid);

    const { rows } = await db.query<{ n: number }>("select count(*)::int as n from staff_push_subscriptions", []);
    expect(rows[0].n).toBe(1);
  });
});

describe("push endpoints", () => {
  it("are browser push services over https, and nothing else", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
      expect(isPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of ["", "x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://fcm.googleapis.com.example.com/x", "https://notfcm.googleapis.com/x", "https://localhost/x", "https://[fdaa::1]/x"]) {
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
  });

  it("never fetches a stored endpoint that is not one, and never follows a redirect", async () => {
    const vapid = await generateTestVapidKeys();
    const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const pub = Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url");
    const { userId } = await insertStaffUser("hosts@example.com");
    for (const endpoint of ["https://internal.example.com/x", "https://fcm.googleapis.com/known"]) {
      await db.query("insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)", [userId, endpoint, pub, Buffer.alloc(16, 5).toString("base64url")]);
    }
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response(null, { status: 201 }); });
    await dispatchPush(db, "feedback_received", vapid);
    expect(seen.map((s) => s.url)).toEqual(["https://fcm.googleapis.com/known"]);
    expect(seen[0].init.redirect).toBe("error");
    expect(seen[0].init.signal).toBeInstanceOf(AbortSignal);
  });
});

// ---------------------------------------------------------------------------
// Batching coalescing
// ---------------------------------------------------------------------------

describe("createPushDispatch batching", () => {
  it("batched events do not fire immediately (no fetch within tick)", async () => {
    const vapid = await generateTestVapidKeys();
    const fetchCalls: string[] = [];

    vi.stubGlobal("fetch", async (url: string) => {
      fetchCalls.push(url as string);
      return new Response(null, { status: 201 });
    });

    const { userId } = await insertStaffUser("batch@example.com");
    const endpoint = "https://fcm.googleapis.com/batch";
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubB64 = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey)).toString("base64url");
    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)",
      [userId, endpoint, recipientPubB64, Buffer.alloc(16, 1).toString("base64url")],
    );

    const dispatch = createPushDispatch(db, vapid);
    dispatch("waitlist_signup");
    dispatch("waitlist_signup");

    // Immediately after dispatch, fetch should NOT have been called (batched)
    expect(fetchCalls.length).toBe(0);
  });

  it("immediate events (privacy_case_filed) fire in the same microtask loop", async () => {
    const vapid = await generateTestVapidKeys();
    const fetchCalls: string[] = [];

    const { userId } = await insertStaffUser("imm@example.com");
    const endpoint = "https://fcm.googleapis.com/imm";
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubB64 = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey)).toString("base64url");
    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)",
      [userId, endpoint, recipientPubB64, Buffer.alloc(16, 2).toString("base64url")],
    );

    vi.stubGlobal("fetch", async (url: string) => {
      fetchCalls.push(url as string);
      return new Response(null, { status: 201 });
    });

    const dispatch = createPushDispatch(db, vapid);
    dispatch("privacy_case_filed"); // immediate: not batched

    // Let async operations settle
    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    expect(fetchCalls.length).toBeGreaterThanOrEqual(1);
    expect(fetchCalls[0]).toBe(endpoint);
  });
});

// ---------------------------------------------------------------------------
// Notification prefs: opt-out is respected
// ---------------------------------------------------------------------------

describe("notification pref filtering", () => {
  it("does not send to a subscriber who opted out of the event kind", async () => {
    const vapid = await generateTestVapidKeys();
    const fetchCalls: string[] = [];

    const { userId } = await insertStaffUser("opt-out@example.com");
    const endpoint = "https://fcm.googleapis.com/opt-out";
    const recipientPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    const recipientPubB64 = Buffer.from(await subtle.exportKey("raw", recipientPair.publicKey)).toString("base64url");
    await db.query(
      "insert into staff_push_subscriptions (user_id, endpoint, p256dh, auth_key) values ($1, $2, $3, $4)",
      [userId, endpoint, recipientPubB64, Buffer.alloc(16, 5).toString("base64url")],
    );
    // Opt out of feedback_received
    await db.query(
      "insert into staff_notification_prefs (user_id, events) values ($1, $2::jsonb)",
      [userId, JSON.stringify({ waitlist_signup: true, account_created: true, feedback_received: false, privacy_case_filed: true, newsletter_finished: true })],
    );

    vi.stubGlobal("fetch", async (url: string) => {
      fetchCalls.push(url as string);
      return new Response(null, { status: 201 });
    });

    await dispatchPush(db, "feedback_received", vapid);

    expect(fetchCalls.length).toBe(0); // opted out
  });
});
