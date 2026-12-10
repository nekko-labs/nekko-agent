/**
 * Passkeys for the Nekko Cloud account (#4646, decision 0176).
 *
 *   POST   /v1/auth/passkey/options    a one-time challenge to sign in with a passkey (public)
 *   POST   /v1/auth/passkey/verify     the signed answer; trades it for this device's token (public)
 *   GET    /v1/account/passkeys        the account's passkeys, and whether to offer or remind
 *   POST   /v1/account/passkeys/options  a one-time challenge to add a passkey
 *   POST   /v1/account/passkeys        the new passkey's answer; stores its public key
 *   PATCH  /v1/account/passkeys/:id    rename
 *   DELETE /v1/account/passkeys/:id    remove
 *   POST   /v1/account/passkeys/prompt the offer was shown, or "Later" on the reminder
 *
 * The ceremony is WebAuthn run here with SimpleWebAuthn, not Supabase Auth's
 * beta passkeys: the account, its tokens and its gates already live in this
 * service, so a passkey sign-in ends in the same place a completed email code
 * does, an `nk_` device token. A passkey is exactly as strong as that code and
 * no stronger: it never unlocks the end-to-end keyring (docs/SYNC-ENCRYPTION.md).
 *
 * Verified on every answer, server-side: the challenge (single use, minutes
 * long), the origin, the RP ID, user presence and user verification, and the
 * sign count. Stored: the credential id, the public key and the count, never a
 * private key.
 */
import type { FastifyInstance } from "fastify";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, AuthenticatorTransport, RegistrationResponseJSON } from "@simplewebauthn/server";
import { account, type UserRow } from "./account.js";
import { accountAllowed, authenticate, issueToken } from "./auth.js";
import type { Db } from "./db.js";

export interface PasskeyConfig {
  /** The relying party id: the registrable domain the passkeys belong to, e.g. nekkoagent.com. Fixed; a passkey is bound to it forever. */
  rpId: string;
  /** The name a device shows in its passkey sheet. */
  rpName?: string;
  /** The page origins that may run a ceremony, e.g. https://nekkoagent.com. */
  origins: string[];
}

/**
 * The origin the Android app's ceremonies carry: Credential Manager reports a native app as
 * `android:apk-key-hash:` and the unpadded base64url of the SHA-256 of its signing certificate,
 * not as a web origin. Takes the fingerprint the way assetlinks.json and Play Console write it
 * (32 hex pairs, with or without colons), so the one value is pasted in both places. A public
 * identifier of the app, config rather than a secret. Anything else is not a fingerprint: null.
 */
export function androidOrigin(fingerprint: string): string | null {
  const hex = fingerprint.trim().replace(/:/g, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return `android:apk-key-hash:${Buffer.from(hex, "hex").toString("base64url")}`;
}

/** A challenge is good for this long, once. */
export const CHALLENGE_TTL_SECONDS = 180;
/** Passkeys one account may hold. */
export const MAX_PASSKEYS = 10;
/** "Later" on the reminder hides it this long; a second one ends it. */
export const REMIND_AFTER_DAYS = 30;
export const MAX_DISMISSALS = 2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Reads the tokens of a stored challenge back, once. */
async function consumeChallenge(db: Db, id: unknown, kind: "register" | "sign-in", userId: string | null): Promise<string | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const { rows } = await db.query<{ challenge: string }>(
    `delete from passkey_challenges
      where id = $1 and kind = $2 and user_id is not distinct from $3::uuid and expires_at > now()
      returning challenge`,
    [id, kind, userId],
  );
  return rows[0]?.challenge ?? null;
}

async function storeChallenge(db: Db, kind: "register" | "sign-in", challenge: string, userId: string | null): Promise<string> {
  // Expired ones are swept as new ones arrive, so the table stays as small as the traffic.
  await db.query("delete from passkey_challenges where expires_at < now()", []);
  const { rows } = await db.query<{ id: string }>(
    `insert into passkey_challenges (kind, challenge, user_id, expires_at)
     values ($1, $2, $3, now() + make_interval(secs => ${CHALLENGE_TTL_SECONDS})) returning id`,
    [kind, challenge, userId],
  );
  return rows[0].id;
}

interface PasskeyRow {
  id: string;
  credential_id: string;
  public_key: string;
  counter: string | number;
  transports: string[];
  name: string;
  device_type: string;
  backed_up: boolean;
  created_at: Date;
  last_used_at: Date | null;
}

const listItem = (r: PasskeyRow) => ({
  id: r.id,
  name: r.name,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  synced: r.device_type === "multiDevice",
});

const asBytes = (b64url: string) => new Uint8Array(Buffer.from(b64url, "base64url"));

/** A response body that is plainly not a WebAuthn answer is refused before the library parses it. */
function looksLikeResponse(v: unknown): v is { id: string; response: Record<string, unknown> } {
  return isObject(v) && typeof v.id === "string" && v.id.length <= 1400 && isObject(v.response) && JSON.stringify(v).length < 16_384;
}

export function registerPasskeys(
  app: FastifyInstance,
  db: Db,
  cfg: PasskeyConfig,
  limit: { max: number; timeWindow: number },
): void {
  const rpName = cfg.rpName ?? "Nekko Agent";
  const rateLimit = { config: { rateLimit: limit } };

  // ---------------------------------------------------------------- sign in
  app.post("/v1/auth/passkey/options", rateLimit, async () => {
    const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: "required", timeout: 60_000 });
    const challengeId = await storeChallenge(db, "sign-in", options.challenge, null);
    return { challengeId, options };
  });

  app.post("/v1/auth/passkey/verify", rateLimit, async (req, reply) => {
    const body = isObject(req.body) ? req.body : {};
    const refused = () => reply.code(401).send({ error: "passkey-refused", message: "That passkey didn't work. Use your email code instead." });
    if (!looksLikeResponse(body.response)) return reply.code(400).send({ error: "bad-request" });
    // The challenge is spent first: a wrong answer burns it, so one challenge never gets a second guess.
    const challenge = await consumeChallenge(db, body.challengeId, "sign-in", null);
    if (!challenge) return refused();
    const { rows } = await db.query<PasskeyRow & { user_id: string }>(
      "select id, user_id, credential_id, public_key, counter, transports, name, device_type, backed_up, created_at, last_used_at from passkeys where credential_id = $1",
      [body.response.id],
    );
    const key = rows[0];
    if (!key) return refused();
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response: body.response as unknown as AuthenticationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: cfg.origins,
        expectedRPID: cfg.rpId,
        requireUserVerification: true,
        credential: {
          id: key.credential_id,
          publicKey: asBytes(key.public_key),
          counter: Number(key.counter),
          transports: key.transports as AuthenticatorTransport[],
        },
      });
    } catch {
      return refused();
    }
    if (!result.verified) return refused();
    const { rows: users } = await db.query<UserRow & { email_verified: boolean }>(
      "select id, email, plan, auth_subject, delete_at, email_verified from users where id = $1",
      [key.user_id],
    );
    const user = users[0];
    if (!user) return refused();
    // The same invite-only gate every other request already goes through.
    if (!accountAllowed(req.server.accountGate, user.email, user.email_verified)) {
      return reply.code(403).send({ error: "account-not-available", message: "Nekko Cloud is invite-only for this account." });
    }
    await db.query(
      "update passkeys set counter = $2, backed_up = $3, device_type = $4, last_used_at = now() where id = $1",
      [key.id, result.authenticationInfo.newCounter, result.authenticationInfo.credentialBackedUp, result.authenticationInfo.credentialDeviceType],
    );
    const token = await issueToken(db, user.id, clean(body.label, 60) || null);
    return reply.code(201).send({ token, account: account(user) });
  });

  // ----------------------------------------------------------------- manage
  app.get("/v1/account/passkeys", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { rows } = await db.query<PasskeyRow>(
      "select id, credential_id, public_key, counter, transports, name, device_type, backed_up, created_at, last_used_at from passkeys where user_id = $1 order by created_at",
      [caller.userId],
    );
    const { rows: u } = await db.query<{ offered: Date | null; dismissals: number; remind_after: Date | null; due: boolean; offered_set: boolean }>(
      `select passkey_offered_at as offered, passkey_dismissals as dismissals, passkey_remind_after as remind_after,
              (passkey_remind_after is null or passkey_remind_after <= now()) as due,
              passkey_offered_at is not null as offered_set
         from users where id = $1`,
      [caller.userId],
    );
    const s = u[0];
    const none = rows.length === 0;
    return {
      passkeys: rows.map(listItem),
      max: MAX_PASSKEYS,
      // The step after sign-in: once, for an account that has never been offered a passkey.
      offer: none && !!s && !s.offered_set,
      // The line on the account page: after the offer or an older account, until it is dismissed twice.
      reminder: none && !!s && s.offered_set && s.dismissals < MAX_DISMISSALS && s.due,
    };
  });

  app.post("/v1/account/passkeys/options", rateLimit, async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const { rows } = await db.query<{ credential_id: string; transports: string[] }>(
      "select credential_id, transports from passkeys where user_id = $1",
      [caller.userId],
    );
    if (rows.length >= MAX_PASSKEYS) return reply.code(409).send({ error: "too-many-passkeys", message: `An account holds up to ${MAX_PASSKEYS} passkeys. Remove one first.` });
    const options = await generateRegistrationOptions({
      rpName,
      rpID: cfg.rpId,
      userName: caller.email,
      userDisplayName: caller.email,
      // The account's own id, as bytes: stable, and nothing a person would recognise.
      userID: new Uint8Array(Buffer.from(caller.userId.replace(/-/g, ""), "hex")),
      attestationType: "none",
      timeout: 60_000,
      excludeCredentials: rows.map((r) => ({ id: r.credential_id, transports: r.transports as AuthenticatorTransport[] })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    const challengeId = await storeChallenge(db, "register", options.challenge, caller.userId);
    return { challengeId, options };
  });

  app.post("/v1/account/passkeys", rateLimit, async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const body = isObject(req.body) ? req.body : {};
    if (!looksLikeResponse(body.response)) return reply.code(400).send({ error: "bad-request" });
    const challenge = await consumeChallenge(db, body.challengeId, "register", caller.userId);
    if (!challenge) return reply.code(400).send({ error: "challenge-expired", message: "That took too long. Try again." });
    let result;
    try {
      result = await verifyRegistrationResponse({
        response: body.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: cfg.origins,
        expectedRPID: cfg.rpId,
        requireUserVerification: true,
      });
    } catch {
      return reply.code(400).send({ error: "passkey-refused", message: "That passkey couldn't be added. Try again." });
    }
    if (!result.verified || !result.registrationInfo) return reply.code(400).send({ error: "passkey-refused", message: "That passkey couldn't be added. Try again." });
    const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    const name = clean(body.name, 60) || "Passkey";
    // The cap is checked again in the insert's own transaction so two tabs can't both pass it.
    const saved = await db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`passkeys:${caller.userId}`]);
      const count = await tx.query<{ n: string }>("select count(*) as n from passkeys where user_id = $1", [caller.userId]);
      if (Number(count.rows[0].n) >= MAX_PASSKEYS) return null;
      const ins = await tx.query<PasskeyRow>(
        `insert into passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, name)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (credential_id) do nothing
         returning id, credential_id, public_key, counter, transports, name, device_type, backed_up, created_at, last_used_at`,
        [caller.userId, credential.id, Buffer.from(credential.publicKey).toString("base64url"), credential.counter, credential.transports ?? [], credentialDeviceType, credentialBackedUp, name],
      );
      if (ins.rows[0]) await tx.query("update users set passkey_offered_at = coalesce(passkey_offered_at, now()) where id = $1", [caller.userId]);
      return ins.rows[0] ?? undefined;
    });
    if (saved === null) return reply.code(409).send({ error: "too-many-passkeys", message: `An account holds up to ${MAX_PASSKEYS} passkeys. Remove one first.` });
    if (!saved) return reply.code(409).send({ error: "passkey-exists", message: "That passkey is already added." });
    return reply.code(201).send({ passkey: listItem(saved) });
  });

  app.patch("/v1/account/passkeys/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const id = (req.params as { id: string }).id;
    const name = clean(isObject(req.body) ? req.body.name : "", 60);
    if (!UUID.test(id) || !name) return reply.code(400).send({ error: "bad-request" });
    const { rows } = await db.query("update passkeys set name = $3 where id = $1 and user_id = $2 returning id", [id, caller.userId, name]);
    return rows.length ? reply.code(204).send() : reply.code(404).send({ error: "not-found" });
  });

  app.delete("/v1/account/passkeys/:id", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) return reply.code(400).send({ error: "bad-request" });
    const { rows } = await db.query("delete from passkeys where id = $1 and user_id = $2 returning id", [id, caller.userId]);
    return rows.length ? reply.code(204).send() : reply.code(404).send({ error: "not-found" });
  });

  // "offered": the step was shown (the account is no longer new). "later": the
  // reminder was put off, for 30 days, and the second time for good.
  app.post("/v1/account/passkeys/prompt", async (req, reply) => {
    const caller = await authenticate(db, req);
    if (!caller) return reply.code(401).send({ error: "unauthenticated" });
    const action = isObject(req.body) ? req.body.action : undefined;
    if (action === "offered") {
      await db.query("update users set passkey_offered_at = coalesce(passkey_offered_at, now()) where id = $1", [caller.userId]);
    } else if (action === "later") {
      await db.query(
        `update users set passkey_offered_at = coalesce(passkey_offered_at, now()),
                passkey_dismissals = least(passkey_dismissals + 1, ${MAX_DISMISSALS}),
                passkey_remind_after = now() + make_interval(days => ${REMIND_AFTER_DAYS})
          where id = $1`,
        [caller.userId],
      );
    } else return reply.code(400).send({ error: "bad-request" });
    return reply.code(204).send();
  });
}
