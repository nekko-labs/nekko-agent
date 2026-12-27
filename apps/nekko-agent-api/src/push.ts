/**
 * Web Push notifications for staff (RFC 8030/8291/8292).
 *
 * Implements VAPID (RFC 8292) for application server identification and
 * RFC 8291 for payload encryption using node:crypto SubtleCrypto. This avoids
 * adding a third-party web-push library while keeping full control over the
 * cryptographic implementation.
 *
 * VAPID keys are P-256 EC. Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (both
 * base64url-encoded raw keys) and VAPID_SUBJECT (mailto: or https: URI).
 * Generate a pair once with:
 *   node -e "
 *     const { generateKeyPairSync } = require('node:crypto');
 *     const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
 *     console.log('public:', publicKey.export({ type: 'spki', format: 'der' }).toString('base64url').slice(24));
 *     console.log('private:', privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url').slice(36));
 *   "
 *
 * Events are batched per spec: waitlist_signup, account_created and
 * feedback_received coalesce within a 60-second window; privacy_case_filed and
 * newsletter_finished fire immediately.
 *
 * Push subscriptions that answer 404 or 410 are removed automatically.
 */

import { createHmac, randomBytes, subtle } from "node:crypto";
import { SignJWT, importJWK } from "jose";
import type { Db } from "./db.js";
import type { Mailer } from "./confirmations.js";
import { escape } from "./confirmations.js";

export type PushEventKind = "waitlist_signup" | "account_created" | "feedback_received" | "privacy_case_filed" | "newsletter_finished";

export interface PushNewsletterDetail {
  kind: "newsletter_finished";
  sendId: string;
  count: number;
}
export type PushEvent = PushEventKind | PushNewsletterDetail;

/** VAPID configuration loaded from env vars; undefined when not configured. */
export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** Loads VAPID config from env; returns undefined when any required var is missing. */
export function vapidFromEnv(env: NodeJS.ProcessEnv = process.env): VapidConfig | undefined {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) return undefined;
  return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY, subject: VAPID_SUBJECT };
}

/** Generates a throwaway VAPID key pair for tests (synchronous). */
export async function generateTestVapidKeys(): Promise<VapidConfig> {
  const keyPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
  const pub = Buffer.from(await subtle.exportKey("raw", keyPair.publicKey)).toString("base64url");
  const privJwk = await subtle.exportKey("jwk", keyPair.privateKey);
  if (!privJwk.d) throw new Error("missing private key scalar");
  return { publicKey: pub, privateKey: privJwk.d, subject: "mailto:test@example.com" };
}

/** VAPID JWT signed with the sender's private key (ES256). */
async function vapidJwt(audience: string, vapid: VapidConfig): Promise<string> {
  // Import the raw private key scalar as a JWK
  const jwk = { kty: "EC", crv: "P-256", d: vapid.privateKey, x: "", y: "" };
  // We need x and y from the public key
  const pubBytes = Buffer.from(vapid.publicKey, "base64url");
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) throw new Error("VAPID_PUBLIC_KEY must be uncompressed P-256 (65 bytes starting 0x04)");
  jwk.x = pubBytes.slice(1, 33).toString("base64url");
  jwk.y = pubBytes.slice(33, 65).toString("base64url");
  const privateKey = await importJWK({ ...jwk, key_ops: ["sign"] }, "ES256");
  const origin = new URL(audience).origin;
  return new SignJWT({ aud: origin })
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .setSubject(vapid.subject)
    .sign(privateKey);
}

/**
 * RFC 8291 content encryption for a Web Push payload.
 * Returns the encrypted body ready to POST to the push endpoint.
 * Uses: ECDH-P256 + HKDF-SHA-256 + AES-128-GCM (aes128gcm content encoding).
 */
async function encryptPayload(
  plaintext: Buffer,
  recipientPublicKeyBase64url: string,
  recipientAuthBase64url: string,
): Promise<{ body: Buffer; salt: Buffer; senderPublicKey: Buffer }> {
  // Recipient keys
  const recipientRaw = Buffer.from(recipientPublicKeyBase64url, "base64url");
  const auth = Buffer.from(recipientAuthBase64url, "base64url");

  // Import recipient's public key
  const recipientPublicKey = await subtle.importKey(
    "raw",
    recipientRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  // Generate sender ephemeral key pair
  const senderPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const senderPublicRaw = Buffer.from(await subtle.exportKey("raw", senderPair.publicKey));

  // Derive IKM via ECDH
  const sharedSecretBits = await subtle.deriveBits(
    { name: "ECDH", public: recipientPublicKey },
    senderPair.privateKey,
    256,
  );
  const sharedSecret = Buffer.from(sharedSecretBits);

  // PRK_key = HKDF-Extract(salt=auth, IKM=sharedSecret)
  const prkKey = createHmac("sha256", auth).update(sharedSecret).digest();

  // IKM = HKDF-Expand(PRK_key, info="WebPush: info\x00" + recipientPublicKey + senderPublicKey, 32)
  const infoIkm = Buffer.concat([
    Buffer.from("WebPush: info\x00"),
    recipientRaw,
    senderPublicRaw,
  ]);
  const ikm = hkdfExpand(prkKey, infoIkm, 32);

  // salt is 16 random bytes
  const salt = randomBytes(16);

  // PRK = HKDF-Extract(salt=salt, IKM=ikm)
  const prk = createHmac("sha256", salt).update(ikm).digest();

  // CEK = HKDF-Expand(PRK, "Content-Encoding: aes128gcm\x00", 16)
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\x00"), 16);

  // nonce = HKDF-Expand(PRK, "Content-Encoding: nonce\x00", 12)
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\x00"), 12);

  // Encrypt with AES-128-GCM
  const cekKey = await subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // Pad plaintext: append \x02 for the padding delimiter (record size = plaintext + 2 + 16 for GCM tag)
  const paddedPlain = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const encrypted = Buffer.from(await subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, cekKey, paddedPlain));

  // Build the aes128gcm ciphertext: header (salt 16 + rs 4 + keylen 1 + senderPublicKey 65) + ciphertext
  const rs = paddedPlain.length + 16; // record size (without header)
  const rsBuf = Buffer.allocUnsafe(4);
  rsBuf.writeUInt32BE(rs, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([65]), senderPublicRaw]);
  const body = Buffer.concat([header, encrypted]);

  return { body, salt, senderPublicKey: senderPublicRaw };
}

/** HKDF-Expand (single-step, L <= 255 * hash_len). */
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

/** The push services browsers use (Chrome and Edge on Android, Firefox, Safari, Edge on Windows). */
const PUSH_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

/** Whether an endpoint is a browser push service over https; a subscription is client input, so nothing else is fetched. */
export function isPushEndpoint(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username, password } = new URL(endpoint);
  if (protocol !== "https:" || port || username || password) return false;
  return PUSH_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
}

/** Sends one push notification to one endpoint. Throws on network errors; returns false on 404/410 (subscription gone). */
async function sendPushRaw(
  endpoint: string,
  p256dh: string,
  authKey: string,
  payload: object,
  vapid: VapidConfig,
): Promise<boolean> {
  if (!isPushEndpoint(endpoint)) throw new Error("not a known push service");
  const plaintext = Buffer.from(JSON.stringify(payload));
  const { body } = await encryptPayload(plaintext, p256dh, authKey);
  const jwt = await vapidJwt(endpoint, vapid);
  const authorization = `vapid t=${jwt},k=${vapid.publicKey}`;
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      "content-type": "application/octet-stream",
      "content-encoding": "aes128gcm",
      "authorization": authorization,
      "ttl": "86400",
    },
    body,
  });
  if (res.status === 404 || res.status === 410) return false; // subscription gone
  if (!res.ok) throw new Error(`push endpoint answered ${res.status}`);
  return true;
}

/** Payload shapes per event kind. */
function payloadFor(event: PushEvent): { title: string; body: string; url: string; tag: string } {
  if (typeof event === "object") {
    // newsletter_finished
    return { title: "Newsletter", body: `Newsletter sent (${event.count} delivered)`, url: "/admin/newsletters", tag: `newsletter_${event.sendId}` };
  }
  switch (event) {
    case "waitlist_signup": return { title: "Waitlist", body: "New waitlist signup(s)", url: "/admin/signups", tag: "waitlist_signup" };
    case "account_created": return { title: "New account", body: "New beta account(s)", url: "/admin/users", tag: "account_created" };
    case "feedback_received": return { title: "Feedback", body: "New feedback message(s)", url: "/admin/feedback", tag: "feedback_received" };
    case "privacy_case_filed": return { title: "Privacy case", body: "A new privacy request was filed", url: "/admin/privacy", tag: "privacy_case" };
    case "newsletter_finished": return { title: "Newsletter", body: "Newsletter sent", url: "/admin/newsletters", tag: "newsletter_finished" };
  }
}

/** Returns the string key of an event for prefs lookup. */
function prefKey(event: PushEvent): keyof NotificationPrefs["events"] {
  if (typeof event === "object") return "newsletter_finished";
  return event;
}

type NotificationPrefs = { events: Record<PushEventKind, boolean>; emailDigest: boolean };
const DEFAULT_PREFS: NotificationPrefs = {
  events: { waitlist_signup: true, account_created: true, feedback_received: true, privacy_case_filed: true, newsletter_finished: true },
  emailDigest: true,
};

/** Sends the push (or removes the subscription on 404/410). */
async function dispatchToSubscription(
  db: Db,
  subId: string,
  endpoint: string,
  p256dh: string,
  authKey: string,
  payload: ReturnType<typeof payloadFor>,
  vapid: VapidConfig,
): Promise<void> {
  try {
    const alive = await sendPushRaw(endpoint, p256dh, authKey, payload, vapid);
    if (!alive) {
      await db.query("delete from staff_push_subscriptions where id = $1", [subId]);
    }
  } catch {
    // Network errors are non-fatal: best-effort delivery.
  }
}

/**
 * Dispatches a push event to all subscribed staff members whose preference for
 * the event is true. For newsletter_finished and privacy_case_filed this fires
 * immediately; the batching wrapper handles the others.
 */
export async function dispatchPush(db: Db, event: PushEvent, vapid: VapidConfig, count = 1): Promise<void> {
  const pk = prefKey(event);
  // Build payload with count interpolated
  let payload = payloadFor(event);
  if (typeof event !== "object" && (event === "waitlist_signup" || event === "account_created" || event === "feedback_received")) {
    const noun = event === "waitlist_signup" ? "waitlist signup" : event === "account_created" ? "beta account" : "feedback message";
    payload = { ...payload, body: `${count} new ${noun}${count !== 1 ? "s" : ""}` };
  }

  const { rows } = await db.query<{ id: string; endpoint: string; p256dh: string; auth_key: string; prefs: NotificationPrefs | null }>(
    `select s.id, s.endpoint, s.p256dh, s.auth_key,
            (select row_to_json(x) from (select coalesce(p.events, d.events) as events, coalesce(p.email_digest, d.email_digest) as "emailDigest"
              from staff_notification_defaults d
              left join staff_notification_prefs p on p.user_id = s.user_id) x) as prefs
     from staff_push_subscriptions s`,
    [],
  );

  await Promise.all(rows.map(async (row) => {
    const prefs: NotificationPrefs = row.prefs ?? DEFAULT_PREFS;
    if (!prefs.events[pk]) return;
    await dispatchToSubscription(db, row.id, row.endpoint, row.p256dh, row.auth_key, payload, vapid);
  }));
}

/** Email digest body builder (plain text + HTML). */
function digestBody(events: { kind: string; count: number }[]): { text: string; html: string } {
  const lines = events.map((e) => `- ${e.count} ${e.kind.replace(/_/g, " ")}${e.count !== 1 ? "s" : ""}`);
  const text = `Daily summary:\n\n${lines.join("\n")}\n\nView details at https://nekkoagent.com/admin`;
  const html = `<!doctype html><html><body style="margin:0;background:#fbf6f8;font-family:'Inter Tight',system-ui,sans-serif;color:#000">
<div style="max-width:520px;margin:0 auto;padding:32px 24px">
<p style="font-size:20px;font-weight:700;color:#5a2352;margin:0 0 24px">Nekko Agent</p>
<p style="font-weight:600">Daily summary</p>
<ul>${events.map((e) => `<li>${escape(String(e.count))} ${escape(e.kind.replace(/_/g, " "))}${e.count !== 1 ? "s" : ""}</li>`).join("")}</ul>
<p><a href="https://nekkoagent.com/admin" style="color:#5a2352">View dashboard</a></p>
</div></body></html>`;
  return { text, html };
}

/**
 * Sends a daily email digest to staff members who opted in and have activity
 * since midnight UTC. Called from the daily cron job in index.ts.
 */
export async function sendDailyDigest(db: Db, mailer: Mailer): Promise<void> {
  // Count events since midnight UTC for the digest
  const { rows: staff } = await db.query<{ user_id: string; email: string; email_digest: boolean }>(
    `select u.id as user_id, u.email, coalesce(p.email_digest, nd.email_digest) as email_digest
     from users u
     join staff_members sm on sm.user_id = u.id
     join staff_notification_defaults nd on true
     left join staff_notification_prefs p on p.user_id = u.id
     where u.email_verified = true`,
    [],
  );

  const { rows: counts } = await db.query<{ kind: string; count: string }>(
    `select
       'signups' as kind, count(*) as count
     from signups where status = 'confirmed' and confirmed_at >= date_trunc('day', now())
     union all
     select 'accounts_created', count(*) from users where created_at >= date_trunc('day', now())
     union all
     select 'feedback', count(*) from feedback where received_on = current_date`,
    [],
  );

  const events = counts.map((r) => ({ kind: r.kind, count: Number(r.count) })).filter((e) => e.count > 0);
  if (!events.length) return;

  const { text, html } = digestBody(events);
  await Promise.all(
    staff.filter((s) => s.email_digest).map((s) =>
      mailer({ to: s.email, subject: "Nekko Agent daily summary", text, html, headers: {} }).catch(() => {}),
    ),
  );
}

/** Batched event counts for the coalescing events. */
type BatchKey = "waitlist_signup" | "account_created" | "feedback_received";
interface BatchState {
  count: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Creates a push dispatcher with 60-second batching for the three high-frequency
 * event kinds. The returned function is called once per event arrival; it queues
 * and coalesces, then fires after the window closes.
 *
 * Usage: const dispatch = createPushDispatch(db, vapid);
 *        dispatch("waitlist_signup"); // from signups route
 */
export function createPushDispatch(db: Db, vapid: VapidConfig): (event: PushEvent) => void {
  const batches = new Map<BatchKey, BatchState>();

  const flush = async (kind: BatchKey) => {
    const state = batches.get(kind);
    if (!state) return;
    const { count } = state;
    state.count = 0;
    state.timer = null;
    if (count > 0) {
      await dispatchPush(db, kind, vapid, count).catch(() => {});
    }
  };

  const BATCH_WINDOW_MS = 60_000;
  const BATCHED: ReadonlySet<string> = new Set(["waitlist_signup", "account_created", "feedback_received"]);

  return (event: PushEvent) => {
    const kind = typeof event === "object" ? event.kind : event;
    if (BATCHED.has(kind)) {
      const bk = kind as BatchKey;
      let state = batches.get(bk);
      if (!state) {
        state = { count: 0, timer: null };
        batches.set(bk, state);
      }
      state.count++;
      if (!state.timer) {
        state.timer = setTimeout(() => { void flush(bk); }, BATCH_WINDOW_MS);
        state.timer.unref();
      }
    } else {
      // Immediate: privacy_case_filed, newsletter_finished
      const count = typeof event === "object" ? event.count : 1;
      void dispatchPush(db, event, vapid, count).catch(() => {});
    }
  };
}

// Re-export so callers can import emailHash from push.ts without a separate import.
export { emailHash } from "./retention.js";
