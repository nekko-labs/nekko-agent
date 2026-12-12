import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueToken } from "./auth.js";
import { androidOrigin } from "./passkeys.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";
import { buildServer } from "./server.js";
import { pgliteDb } from "./test-db.js";

const RP_ID = "nekkoagent.com";
const ORIGIN = "https://nekkoagent.com";

// A software authenticator: just enough CBOR and COSE to answer WebAuthn the way a device does.
const head = (major: number, n: number) => {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
};
const cbor = (v: unknown): Buffer => {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  const entries = [...(v as Map<unknown, unknown>).entries()];
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
};
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
const b64 = (b: Buffer) => b.toString("base64url");

class Device {
  private keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  readonly credId = randomBytes(32);
  counter = 0;
  private clientData(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }
  register(options: { challenge: string }, o: { origin?: string; rpId?: string; flags?: number } = {}) {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const cose = cbor(new Map<unknown, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
    const counter = Buffer.alloc(4);
    const idLen = Buffer.from([0, this.credId.length]);
    const authData = Buffer.concat([sha256(o.rpId ?? RP_ID), Buffer.from([o.flags ?? 0x45]), counter, Buffer.alloc(16), idLen, this.credId, cose]);
    const attestationObject = cbor(new Map<unknown, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64(this.credId), rawId: b64(this.credId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(this.clientData("webauthn.create", options.challenge, o.origin ?? ORIGIN)), attestationObject: b64(attestationObject), transports: ["internal"] },
    };
  }
  assert(options: { challenge: string }, o: { origin?: string; rpId?: string; flags?: number; counter?: number } = {}) {
    this.counter = o.counter ?? this.counter + 1;
    const c = Buffer.alloc(4);
    c.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(o.rpId ?? RP_ID), Buffer.from([o.flags ?? 0x05]), c]);
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, o.origin ?? ORIGIN);
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.keys.privateKey);
    return {
      id: b64(this.credId), rawId: b64(this.credId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authData), signature: b64(signature) },
    };
  }
}

let db: Db;
beforeEach(async () => {
  db = pgliteDb(new PGlite());
  await migrate(db, undefined, { lock: false });
});
afterEach(() => db.close());

const server = () => buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "open", passkeys: { rpId: RP_ID, origins: [ORIGIN] }, authRateLimit: { max: 1000, windowMs: 60_000 } });

async function newUser(email = "mika@example.com", gate = false) {
  const { rows } = await db.query<{ id: string }>("insert into users (email, email_verified, passkey_offered_at) values ($1, true, $2) returning id", [email, gate ? null : new Date()]);
  return { id: rows[0].id, token: await issueToken(db, rows[0].id, "test") };
}
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function addPasskey(app: ReturnType<typeof server>, token: string, device: Device, name = "Mika's iPhone") {
  const opt = (await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(token) })).json();
  return app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(token), payload: { challengeId: opt.challengeId, response: device.register(opt.options), name } });
}
async function signInOptions(app: ReturnType<typeof server>) {
  return (await app.inject({ method: "POST", url: "/v1/auth/passkey/options" })).json();
}

describe("adding a passkey", () => {
  it("stores only the public key and lists it", async () => {
    const app = server();
    const u = await newUser();
    const res = await addPasskey(app, u.token, new Device());
    expect(res.statusCode).toBe(201);
    const list = (await app.inject({ url: "/v1/account/passkeys", headers: auth(u.token) })).json();
    expect(list.passkeys).toHaveLength(1);
    expect(list.passkeys[0].name).toBe("Mika's iPhone");
    expect(JSON.stringify(list)).not.toMatch(/public|credential/i);
    const { rows } = await db.query<Record<string, unknown>>("select * from passkeys", []);
    expect(Object.keys(rows[0]).sort()).toEqual(["backed_up", "counter", "created_at", "credential_id", "device_type", "id", "last_used_at", "name", "public_key", "transports", "user_id"]);
  });

  it("needs a signed-in account", async () => {
    const app = server();
    expect((await app.inject({ method: "POST", url: "/v1/account/passkeys/options" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/account/passkeys" })).statusCode).toBe(401);
  });

  it("refuses a challenge used twice, an unknown one and another account's", async () => {
    const app = server();
    const a = await newUser("a@example.com");
    const b = await newUser("b@example.com");
    const opt = (await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(a.token) })).json();
    const device = new Device();
    const response = device.register(opt.options);
    const other = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(b.token), payload: { challengeId: opt.challengeId, response } });
    expect(other.statusCode).toBe(400);
    // Another account can't read or spend it; its owner uses it once, and a replay is refused.
    const mine = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(a.token), payload: { challengeId: opt.challengeId, response } });
    expect(mine.statusCode).toBe(201);
    const again = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(a.token), payload: { challengeId: opt.challengeId, response } });
    expect(again.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(a.token), payload: { challengeId: "00000000-0000-4000-8000-000000000000", response } })).statusCode).toBe(400);
  });

  it("refuses an expired challenge", async () => {
    const app = server();
    const u = await newUser();
    const opt = (await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) })).json();
    await db.query("update passkey_challenges set expires_at = now() - interval '1 second'", []);
    const res = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(u.token), payload: { challengeId: opt.challengeId, response: new Device().register(opt.options) } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("challenge-expired");
  });

  it.each([
    ["the wrong origin", { origin: "https://evil.example" }],
    ["the wrong RP ID", { rpId: "evil.example" }],
    ["no user verification", { flags: 0x41 }],
  ])("refuses %s", async (_name, flaw) => {
    const app = server();
    const u = await newUser();
    const opt = (await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) })).json();
    const res = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(u.token), payload: { challengeId: opt.challengeId, response: new Device().register(opt.options, flaw) } });
    expect(res.statusCode).toBe(400);
    expect((await db.query("select 1 from passkeys", [])).rows).toHaveLength(0);
  });

  it("holds at most ten and refuses a credential that is already added", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    expect((await addPasskey(app, u.token, d)).statusCode).toBe(201);
    // The options exclude the credential already held; a replayed credential still can't be added twice.
    const opt = (await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) })).json();
    expect(opt.options.excludeCredentials).toHaveLength(1);
    const dup = await app.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(u.token), payload: { challengeId: opt.challengeId, response: d.register(opt.options) } });
    expect(dup.statusCode).toBe(409);
    for (let i = 0; i < 9; i++) expect((await addPasskey(app, u.token, new Device())).statusCode).toBe(201);
    const full = await app.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) });
    expect(full.statusCode).toBe(409);
  });
});

describe("signing in with a passkey", () => {
  it("trades a good answer for a device token, and the token works", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    await addPasskey(app, u.token, d);
    const opt = await signInOptions(app);
    expect(opt.options.userVerification).toBe("required");
    expect(opt.options.allowCredentials ?? []).toEqual([]);
    const res = await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options), label: "Nekko account web" } });
    expect(res.statusCode).toBe(201);
    const { token, account } = res.json();
    expect(account.email).toBe("mika@example.com");
    expect((await app.inject({ url: "/v1/auth/me", headers: auth(token) })).statusCode).toBe(200);
    const { rows } = await db.query<{ counter: string; last_used_at: Date | null }>("select counter, last_used_at from passkeys", []);
    expect(Number(rows[0].counter)).toBe(1);
    expect(rows[0].last_used_at).not.toBeNull();
  });

  it("a challenge works once, even for a good answer", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    await addPasskey(app, u.token, d);
    const opt = await signInOptions(app);
    const answer = d.assert(opt.options);
    expect((await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: answer } })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: answer } })).statusCode).toBe(401);
  });

  it("refuses an expired challenge, an unknown passkey, a wrong origin, a wrong RP ID and a missing user check", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    await addPasskey(app, u.token, d);
    const tries: Array<[Parameters<Device["assert"]>[1], Device?]> = [
      [{ origin: "https://evil.example" }],
      [{ rpId: "evil.example" }],
      [{ flags: 0x01 }],
      [{}, new Device()],
    ];
    for (const [flaw, dev] of tries) {
      const opt = await signInOptions(app);
      const res = await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: (dev ?? d).assert(opt.options, flaw) } });
      expect(res.statusCode).toBe(401);
    }
    const opt = await signInOptions(app);
    await db.query("update passkey_challenges set expires_at = now() - interval '1 second'", []);
    expect((await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options) } })).statusCode).toBe(401);
  });

  it("refuses a sign count that goes backwards (a cloned key)", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    await addPasskey(app, u.token, d);
    let opt = await signInOptions(app);
    expect((await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options, { counter: 5 }) } })).statusCode).toBe(201);
    opt = await signInOptions(app);
    expect((await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options, { counter: 3 }) } })).statusCode).toBe(401);
  });

  it("is refused for an account outside the invite-only gate, like every other request", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "open", passkeys: { rpId: RP_ID, origins: [ORIGIN] }, accountsAllowedDomains: ["nekkolabs.com"] });
    const u = await newUser("mika@nekkolabs.com");
    const d = new Device();
    await addPasskey(app, u.token, d);
    await db.query("update users set email = 'mika@example.com'", []);
    const opt = await signInOptions(app);
    const res = await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options) } });
    expect(res.statusCode).toBe(403);
  });

  it("is rate limited", async () => {
    const app = buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "open", passkeys: { rpId: RP_ID, origins: [ORIGIN] }, authRateLimit: { max: 3, windowMs: 60_000 } });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await app.inject({ method: "POST", url: "/v1/auth/passkey/options" })).statusCode);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes[4]).toBe(429);
  });

  it("does not give a passkey session any sync keyring", async () => {
    const app = server();
    const u = await newUser();
    const d = new Device();
    await addPasskey(app, u.token, d);
    const opt = await signInOptions(app);
    const { token } = (await app.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: opt.challengeId, response: d.assert(opt.options) } })).json();
    // The token is a plain device token with no sync device: it carries no key material and no wrap.
    const { rows } = await db.query<{ device_id: string | null }>("select device_id from api_tokens where user_id = $1 order by created_at desc limit 1", [u.id]);
    expect(rows[0].device_id).toBeNull();
    expect((await db.query("select 1 from sync_key_wraps", [])).rows).toHaveLength(0);
    expect(token).toMatch(/^nk_/);
  });
});

describe("managing passkeys", () => {
  it("renames and removes only your own", async () => {
    const app = server();
    const a = await newUser("a@example.com");
    const b = await newUser("b@example.com");
    await addPasskey(app, a.token, new Device());
    const id = (await app.inject({ url: "/v1/account/passkeys", headers: auth(a.token) })).json().passkeys[0].id;
    expect((await app.inject({ method: "PATCH", url: `/v1/account/passkeys/${id}`, headers: auth(b.token), payload: { name: "x" } })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/v1/account/passkeys/${id}`, headers: auth(b.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: "PATCH", url: `/v1/account/passkeys/${id}`, headers: auth(a.token), payload: { name: "Work laptop" } })).statusCode).toBe(204);
    expect((await app.inject({ url: "/v1/account/passkeys", headers: auth(a.token) })).json().passkeys[0].name).toBe("Work laptop");
    expect((await app.inject({ method: "DELETE", url: `/v1/account/passkeys/${id}`, headers: auth(a.token) })).statusCode).toBe(204);
    expect((await app.inject({ url: "/v1/account/passkeys", headers: auth(a.token) })).json().passkeys).toEqual([]);
  });

  it("removing a passkey leaves the email code working: the account and its tokens stay", async () => {
    const app = server();
    const u = await newUser();
    await addPasskey(app, u.token, new Device());
    const id = (await app.inject({ url: "/v1/account/passkeys", headers: auth(u.token) })).json().passkeys[0].id;
    await app.inject({ method: "DELETE", url: `/v1/account/passkeys/${id}`, headers: auth(u.token) });
    expect((await app.inject({ url: "/v1/auth/me", headers: auth(u.token) })).statusCode).toBe(200);
  });

  it("goes with the account, and its names appear in the export", async () => {
    const app = server();
    const u = await newUser();
    await addPasskey(app, u.token, new Device());
    const exp = (await app.inject({ url: "/v1/account/export", headers: auth(u.token) })).json();
    expect(exp.passkeys).toHaveLength(1);
    expect(JSON.stringify(exp.passkeys)).not.toMatch(/public_key|credential/i);
    await db.query("delete from users where id = $1", [u.id]);
    expect((await db.query("select 1 from passkeys", [])).rows).toHaveLength(0);
  });
});

describe("the offer and the reminder", () => {
  const state = async (app: ReturnType<typeof server>, token: string) => {
    const r = (await app.inject({ url: "/v1/account/passkeys", headers: auth(token) })).json();
    return { offer: r.offer, reminder: r.reminder };
  };
  it("offers a new account once, then reminds", async () => {
    const app = server();
    const u = await newUser("new@example.com", true);
    expect(await state(app, u.token)).toEqual({ offer: true, reminder: false });
    await app.inject({ method: "POST", url: "/v1/account/passkeys/prompt", headers: auth(u.token), payload: { action: "offered" } });
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: true });
  });

  it("Later hides the reminder for 30 days, and a second Later ends it", async () => {
    const app = server();
    const u = await newUser();
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: true });
    await app.inject({ method: "POST", url: "/v1/account/passkeys/prompt", headers: auth(u.token), payload: { action: "later" } });
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: false });
    const { rows } = await db.query<{ days: number }>("select round(extract(epoch from (passkey_remind_after - now())) / 86400)::int as days from users", []);
    expect(rows[0].days).toBe(30);
    await db.query("update users set passkey_remind_after = now() - interval '1 day'", []);
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: true });
    await app.inject({ method: "POST", url: "/v1/account/passkeys/prompt", headers: auth(u.token), payload: { action: "later" } });
    await db.query("update users set passkey_remind_after = now() - interval '1 day'", []);
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: false });
  });

  it("neither shows once there is a passkey; a bad action is refused", async () => {
    const app = server();
    const u = await newUser("new@example.com", true);
    await addPasskey(app, u.token, new Device());
    expect(await state(app, u.token)).toEqual({ offer: false, reminder: false });
    expect((await app.inject({ method: "POST", url: "/v1/account/passkeys/prompt", headers: auth(u.token), payload: { action: "nope" } })).statusCode).toBe(400);
  });

  it("is advertised in the public sign-in config only when configured", async () => {
    const signIn = { supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "anon", verify: async () => { throw new Error("unused"); } };
    const on = buildServer({ db, allowedOrigins: [], cloudSignupMode: "open", signIn, passkeys: { rpId: RP_ID, origins: [ORIGIN] } });
    const off = buildServer({ db, allowedOrigins: [], cloudSignupMode: "open", signIn });
    expect((await on.inject({ url: "/v1/auth/config" })).json().passkeys).toBe(true);
    expect((await off.inject({ url: "/v1/auth/config" })).json().passkeys).toBe(false);
    expect((await off.inject({ method: "POST", url: "/v1/auth/passkey/options" })).statusCode).toBe(404);
  });
});

describe("the Android app's origin", () => {
  // A made-up certificate fingerprint: 32 bytes, as assetlinks.json writes them.
  const FINGERPRINT = Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).padStart(2, "0").toUpperCase()).join(":");
  const ANDROID = androidOrigin(FINGERPRINT)!;

  it("is android:apk-key-hash: and the unpadded base64url of the certificate's SHA-256", () => {
    expect(ANDROID).toBe(`android:apk-key-hash:${Buffer.from(FINGERPRINT.replace(/:/g, ""), "hex").toString("base64url")}`);
    expect(ANDROID).not.toMatch(/[=+/]/);
    expect(androidOrigin(FINGERPRINT.replace(/:/g, "").toLowerCase())).toBe(ANDROID);
  });

  it("is refused for anything that is not a SHA-256 fingerprint, so the placeholder never becomes an origin", () => {
    expect(androidOrigin("REPLACE_WITH_ANDROID_RELEASE_SIGNING_CERT_SHA256")).toBeNull();
    expect(androidOrigin("AA:BB")).toBeNull();
    expect(androidOrigin("")).toBeNull();
  });

  it("lets the app register and sign in when its origin is configured, and not when it is not", async () => {
    const withAndroid = buildServer({ db, allowedOrigins: [ORIGIN], cloudSignupMode: "open", passkeys: { rpId: RP_ID, origins: [ORIGIN, ANDROID] }, authRateLimit: { max: 1000, windowMs: 60_000 } });
    const u = await newUser();
    const phone = new Device();
    const opt = (await withAndroid.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) })).json();
    const added = await withAndroid.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(u.token), payload: { challengeId: opt.challengeId, response: phone.register(opt.options, { origin: ANDROID }), name: "Pixel" } });
    expect(added.statusCode).toBe(201);
    const signIn = await signInOptions(withAndroid);
    const ok = await withAndroid.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: signIn.challengeId, response: phone.assert(signIn.options, { origin: ANDROID }) } });
    expect(ok.statusCode).toBe(201);

    // Without the origin in the list, the same app is refused, and so is an app with another certificate.
    const webOnly = server();
    const o2 = (await webOnly.inject({ method: "POST", url: "/v1/account/passkeys/options", headers: auth(u.token) })).json();
    expect((await webOnly.inject({ method: "POST", url: "/v1/account/passkeys", headers: auth(u.token), payload: { challengeId: o2.challengeId, response: new Device().register(o2.options, { origin: ANDROID }) } })).statusCode).toBe(400);
    const s2 = await signInOptions(withAndroid);
    const other = androidOrigin("11:".repeat(31) + "11")!;
    expect((await withAndroid.inject({ method: "POST", url: "/v1/auth/passkey/verify", payload: { challengeId: s2.challengeId, response: phone.assert(s2.options, { origin: other }) } })).statusCode).toBe(401);
  });
});
