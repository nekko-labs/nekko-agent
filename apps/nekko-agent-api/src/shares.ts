import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { account, AccountConflict, retryAuthDeletions, userForIdentity } from "./account.js";
import { accountAllowed, authenticate, authenticateToken, type Caller, issueToken, type Plan, SYNC_PLANS } from "./auth.js";
import { type LifecycleSink, noLifecycleSink } from "./lifecycle-events.js";
import { type DeleteAuthUser, InvalidSession, type SupabaseIdentity, type VerifyAccessToken } from "./supabase.js";
import { escape, type Mailer } from "./confirmations.js";
import type { Db } from "./db.js";
import { featuresFor, type Features } from "./features.js";
import { bodyWeight, ensureClient, holdMemory, pageWeight } from "./memory-gate.js";
import { type LiveAccess, type LiveLimits, type LiveRefusal, personMark, registerShareLive } from "./share-live.js";
import { emailHash, isSuppressed } from "./retention.js";
import { type Answer, HISTORY_DAYS, SYNC_QUOTA, answer, b64url, bytes, isPositiveInt, sendAnswer, shareBytes } from "./sync.js";

/**
 * Shared Library files (issue #2749), with versions and 30-day recovery
 * (#2750). The app seals a file with a fresh key and sends only the sealed
 * bytes; the key travels in the link's #fragment, which a browser never sends
 * to a server, so this service stores and serves bytes it can't open.
 *
 * Who gets the sealed bytes (`GET /v1/s/:id`) is the share's general access
 * (#4485): anyone with the link, members of one org, or only the people it is
 * addressed to, each signed in as that email. Only the owner
 * lists, deletes, restores and goes back to a version. Changing the file
 * needs the owner, or an edit link's token (the service keeps its SHA-256).
 * Writing needs Pro or Enterprise and the `library-cloud` switch; reading,
 * deleting and restoring a deleted share never depend on either.
 */

/** One shared file at most, sealed. */
export const MAX_SHARE_BYTES = 10 * 1024 * 1024;
/** The smallest sealed file: a version byte, a 12-byte nonce and a 16-byte tag. */
const MIN_SHARE_BYTES = 1 + 12 + 16;
const SHARE_ID = /^[A-Za-z0-9_-]{22}$/;
const EDIT_HEADER = "x-nekko-share-edit";
const EDIT_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (s: string) => createHash("sha256").update(s).digest();

type Access = "people" | "org" | "link";
type Role = "viewer" | "editor";
const ACCESS: readonly Access[] = ["people", "org", "link"];
const ROLES: readonly Role[] = ["viewer", "editor"];
/** People one share may be addressed to. */
export const MAX_SHARE_PEOPLE = 100;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,189}\.[^\s@<>"]{2,}$/;
const NAME_MAX = 120;
/** Invite emails one account may send in a day. */
export const MAX_INVITE_EMAILS_PER_DAY = 50;
/** An invite carries one link, the share's own: the words around it are the sender's, so a web address there is refused. */
const WEB_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}\//i;
const BARE_DOMAIN = /\b[a-z0-9-]+\.(com|net|org|info|biz|io|co|dev|app|ai|me|us|uk|eu|de|ru|cn|xyz|top|site|online|shop|store|club|live|link|click)\b/i;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Where share links live; an invite email may only carry one of these, for its own share. */
export const SHARE_SITE = "https://nekkoagent.com/s/";

interface ShareRow {
  id: string;
  user_id: string;
  feedback: boolean;
  access: Access;
  link_role: Role;
  org_id: string | null;
  revision: number;
  blob: Buffer;
  edit_hash: Buffer | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const summary = (r: Omit<ShareRow, "blob"> & { size: number }) => ({
  id: r.id, revision: r.revision, size: r.size, canEdit: !!r.edit_hash,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), deletedAt: iso(r.deleted_at),
});

export interface SharesOptions {
  /** This service's public origin, for the live editing address. */
  publicUrl: string;
  /** Tests: shorter live editing timers and smaller limits. */
  live?: Partial<LiveLimits>;
  hosted?: boolean;
  /** Sends the "shared with you" email; without it people are added and nobody is emailed. */
  mailer?: Mailer;
  /** Opening an invite with an emailed code (decision 0177); without it `POST /v1/s/:id/open` answers 503. */
  invites?: {
    verify: VerifyAccessToken;
    /** Removes the sign-in a guest's code made; without it the removal waits in `pending_auth_deletions`. */
    deleteAuthUser?: DeleteAuthUser;
    lifecycleSink?: LifecycleSink;
  };
}

/** The Terms and Privacy policy versions the invite page shows: `<terms>_<privacy>`, each a date. */
const TERMS_VERSION = /^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/;
const OPEN_AS = ["guest", "account"] as const;
/** How long a browser that proved its address opens shared files without a new code. */
export const VISITOR_DAYS = 30;
const VISITOR_TOKEN = /^Bearer visitor_[A-Za-z0-9_-]{43}$/;
const clean = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 60) : "");

const better = (a: Role | null, b: Role | null): Role | null => (a === "editor" || b === "editor" ? "editor" : a ?? b);

export function registerShares(app: FastifyInstance, db: Db, f: Features, opts: SharesOptions): void {
  const unauthenticated = (reply: FastifyReply) => { reply.code(401).send({ error: "unauthenticated" }); return null; };

  /** The signed-in caller, for owner routes. */
  async function owner(req: FastifyRequest, reply: FastifyReply): Promise<Caller | null> {
    return (await authenticate(db, req)) ?? unauthenticated(reply);
  }

  /** May this account write shares now: the switch is on for it and its plan pays for storage. */
  async function mayWrite(reply: FastifyReply, userId: string, plan: Plan): Promise<boolean> {
    // A 404 while the switch is off: the feature doesn't exist for this account yet.
    if (!(await featuresFor(db, f, userId)).features["library-cloud"]) { reply.code(404).send({ error: "not-found" }); return false; }
    if (!SYNC_PLANS.has(plan)) { reply.code(402).send({ error: "plan-required", plan, needs: ["pro", "team"] }); return false; }
    return true;
  }

  /**
   * A share's row without its blob (up to 10 MB), with the blob's size. Everything that is not
   * serving the bytes needs only this: the owner and edit checks, delete, restore, version lists.
   */
  type ShareHead = Omit<ShareRow, "blob"> & { size: number };
  async function load(id: string): Promise<ShareHead | null> {
    if (!SHARE_ID.test(id)) return null;
    const { rows } = await db.query<ShareHead>(
      `select id, user_id, feedback, access, link_role, org_id, revision, edit_hash, created_at, updated_at, deleted_at, octet_length(blob) as size
         from library_shares where id = $1`, [id]);
    return rows[0] ?? null;
  }
  const loadHead = load;

  async function isMember(orgId: string, userId: string): Promise<boolean> {
    const { rows } = await db.query("select 1 from org_members where org_id = $1 and user_id = $2", [orgId, userId]);
    return rows.length > 0;
  }

  /** What a signed-in caller may do with a share: the owner edits; others by the people list and general access. */
  async function admitted(caller: Caller, share: ShareHead): Promise<Role | null> {
    if (caller.userId === share.user_id) return "editor";
    // Only a proven address counts: an account can exist with one nobody has confirmed.
    const { rows } = await db.query<{ role: Role }>(
      `select p.role from library_share_people p join users u on lower(u.email) = p.email
        where p.share_id = $1 and u.id = $2 and u.email_verified`, [share.id, caller.userId]);
    let role: Role | null = rows[0]?.role ?? null;
    if (share.access === "link") role = better(role, share.link_role);
    else if (share.access === "org" && share.org_id && await isMember(share.org_id, caller.userId)) role = better(role, share.link_role);
    return role;
  }

  /** The owner, a signed-in editor, or anyone holding the edit token of a share that is still open to its link. Null after replying. */
  async function editor(req: FastifyRequest, reply: FastifyReply, share: ShareHead): Promise<{ ownerPlan: Plan } | null> {
    const token = req.headers[EDIT_HEADER];
    if (typeof token === "string" && EDIT_TOKEN.test(token) && share.edit_hash && share.access === "link" && !share.deleted_at && timingSafeEqual(sha256(token), Buffer.from(share.edit_hash))) {
      const { rows } = await db.query<{ plan: Plan }>("select plan from users where id = $1", [share.user_id]);
      return { ownerPlan: rows[0]?.plan ?? "free" };
    }
    const caller = await authenticate(db, req);
    if (caller?.userId === share.user_id) return { ownerPlan: caller.plan };
    if (caller && !share.deleted_at && await admitted(caller, share) === "editor") {
      const { rows } = await db.query<{ plan: Plan }>("select plan from users where id = $1", [share.user_id]);
      return { ownerPlan: rows[0]?.plan ?? "free" };
    }
    reply.code(caller ? 404 : 401).send({ error: caller ? "not-found" : "unauthenticated" });
    return null;
  }

  /**
   * Replace the share's bytes with a new revision, keeping the old one as a version. The new bytes
   * are `blob`, or (restoring a version) copied inside the database from that version, so they never
   * pass through this process. Answers after the transaction has committed.
   */
  async function replace(reply: FastifyReply, share: ShareHead, plan: Plan, source: { blob: Buffer } | { fromVersion: number }, expected: number, epoch?: unknown) {
    const result = await db.transaction(async (tx): Promise<Answer> => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`share:${share.id}`]);
      const { rows } = await tx.query<{ revision: number }>("select revision from library_shares where id = $1 and deleted_at is null", [share.id]);
      if (!rows[0]) return answer(410, { error: "no-longer-shared" });
      if (rows[0].revision !== expected) return answer(409, { error: "conflict", revision: rows[0].revision });
      if ("fromVersion" in source) {
        const have = await tx.query("select 1 from library_share_versions where share_id = $1 and revision = $2", [share.id, source.fromVersion]);
        if (!have.rows.length) return answer(404, { error: "not-found" });
      }
      await tx.query(
        `insert into library_share_versions (share_id, revision, blob) select id, revision, blob from library_shares where id = $1
         on conflict do nothing`, [share.id]);
      if ("fromVersion" in source) {
        await tx.query(
          `update library_shares set blob = (select blob from library_share_versions where share_id = $1 and revision = $2),
                  revision = revision + 1, updated_at = now() where id = $1`, [share.id, source.fromVersion]);
      } else {
        await tx.query("update library_shares set blob = $2, revision = revision + 1, updated_at = now() where id = $1", [share.id, source.blob]);
      }
      if (await overQuota(tx, share.user_id, plan)) throw Object.assign(new Error("quota"), { statusCode: 413 });
      return answer(200, { id: share.id, revision: expected + 1 });
    }).catch((e: { statusCode?: number }) => {
      if (e.statusCode === 413) return answer(413, { error: "quota", limit: SYNC_QUOTA[plan] });
      throw e;
    });
    if (result.code === 200) live.saved(share.id, expected + 1, epoch);
    return sendAnswer(reply, result);
  }

  async function overQuota(tx: Db, userId: string, plan: Plan): Promise<boolean> {
    const { rows } = await tx.query<{ bytes: string }>("select bytes from sync_usage where user_id = $1", [userId]);
    return Number(rows[0]?.bytes ?? 0) + await shareBytes(tx, userId) > SYNC_QUOTA[plan];
  }

  const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;

  /** General access from a request body, checked against the caller's orgs. A string is the error to answer with. */
  async function accessFrom(b: Record<string, unknown>, caller: Caller, current?: ShareHead): Promise<{ access: Access; linkRole: Role; orgId: string | null } | string> {
    const access = (b.access ?? current?.access ?? "link") as Access;
    const linkRole = (b.linkRole ?? current?.link_role ?? "viewer") as Role;
    if (!ACCESS.includes(access) || !ROLES.includes(linkRole)) return "bad access";
    if (access !== "org") return { access, linkRole, orgId: null };
    const orgId = typeof b.orgId === "string" ? b.orgId.toLowerCase() : current?.org_id ?? null;
    if (!orgId || !UUID.test(orgId) || !(await isMember(orgId, caller.userId))) return "not a member of that org";
    return { access, linkRole, orgId };
  }

  /** What the owner's Share panel shows. */
  async function detail(id: string) {
    const { rows } = await db.query<Omit<ShareRow, "blob"> & { size: number; org_name: string | null }>(
      `select s.id, s.user_id, s.feedback, s.access, s.link_role, s.org_id, s.revision, s.edit_hash, s.created_at, s.updated_at, s.deleted_at,
              octet_length(s.blob) as size, o.name as org_name
         from library_shares s left join orgs o on o.id = s.org_id where s.id = $1`, [id]);
    const r = rows[0];
    const people = await db.query<{ email: string; role: Role; added_at: Date; opened_at: Date | null; name: string | null }>(
      `select p.email, p.role, p.added_at, p.opened_at, u.name from library_share_people p
         left join users u on lower(u.email) = p.email where p.share_id = $1 order by p.added_at`, [id]);
    return {
      ...summary(r), ...(await liveOn(r) ? { live: true } : {}), feedback: r.feedback, hosted: !!opts.hosted, access: r.access, linkRole: r.link_role, org: r.org_id ? { id: r.org_id, name: r.org_name } : null,
      people: people.rows.map((p) => ({ email: p.email, name: p.name, role: p.role, addedAt: iso(p.added_at), openedAt: iso(p.opened_at) })),
    };
  }

  /** The owner's share, or null after answering not found. */
  async function owned(req: FastifyRequest, reply: FastifyReply): Promise<{ caller: Caller; share: ShareHead } | null> {
    const caller = await owner(req, reply);
    if (!caller) return null;
    const share = await load((req.params as { id: string }).id);
    if (!share || share.user_id !== caller.userId) { reply.code(404).send({ error: "not-found" }); return null; }
    return { caller, share };
  }
  const sealed = (v: unknown) => bytes(v, MIN_SHARE_BYTES, MAX_SHARE_BYTES);
  const bodyLimit = Math.ceil(MAX_SHARE_BYTES * 4 / 3) + 4096;
  // Who the preParsing hooks below already checked, so the handlers do not check again.
  const vouched = new WeakMap<FastifyRequest, Caller | { ownerPlan: Plan }>();
  // A share's body waits for memory only once the caller is known (the rate limit already ran).
  const createGate = async (req: FastifyRequest, reply: FastifyReply) => {
    const caller = await owner(req, reply);
    if (!caller) return reply;
    vouched.set(req, caller);
    const weight = bodyWeight(req);
    if (weight) await holdMemory(app, req, weight);
  };
  const replaceGate = async (req: FastifyRequest, reply: FastifyReply) => {
    const share = await loadHead((req.params as { id: string }).id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    const who = await editor(req, reply, share);
    if (!who) return reply;
    vouched.set(req, who);
    const weight = bodyWeight(req);
    if (weight) await holdMemory(app, req, weight);
  };
  const limit = { bodyLimit, config: { gateAfterAuth: true } };

  app.post("/v1/shares", { ...limit, preParsing: createGate }, async (req, reply) => {
    const caller = (vouched.get(req) as Caller | undefined) ?? await owner(req, reply);
    if (!caller || !(await mayWrite(reply, caller.userId, caller.plan))) return;
    const blob = sealed(body(req).blob);
    const raw = body(req).editHash;
    const editHash = raw === undefined ? null : bytes(raw, 32);
    if (!blob || (raw !== undefined && !editHash)) return reply.code(400).send({ error: "bad share" });
    const general = await accessFrom(body(req), caller);
    if (typeof general === "string") return reply.code(400).send({ error: general });
    const id = randomBytes(16).toString("base64url");
    const result = await db.transaction(async (tx): Promise<Answer> => {
      await tx.query("insert into library_shares (id, user_id, blob, edit_hash, access, link_role, org_id, feedback) values ($1, $2, $3, $4, $5, $6, $7, $8)",
        [id, caller.userId, blob, editHash, general.access, general.linkRole, general.orgId, body(req).feedback === true]);
      if (await overQuota(tx, caller.userId, caller.plan)) throw Object.assign(new Error("quota"), { statusCode: 413 });
      return answer(201, { id, revision: 1 });
    }).catch((e: { statusCode?: number }) => {
      if (e.statusCode === 413) return answer(413, { error: "quota", limit: SYNC_QUOTA[caller.plan] });
      throw e;
    });
    return sendAnswer(reply, result);
  });

  app.get("/v1/shares", async (req, reply) => {
    const caller = await owner(req, reply);
    if (!caller) return;
    const { rows } = await db.query<Omit<ShareRow, "blob"> & { size: number }>(
      `select id, user_id, revision, edit_hash, created_at, updated_at, deleted_at, octet_length(blob) as size
         from library_shares where user_id = $1 order by updated_at desc`, [caller.userId]);
    return { shares: rows.map(summary), keptDays: HISTORY_DAYS };
  });

  /**
   * A browser that proved its address keeps a read-only `visitor_` token for VISITOR_DAYS, never an
   * account token (migration 0040). It opens whatever that address may open; each use checks again.
   */
  type Visitor = { email: string; name: string | null; guestId: string | null; caller: Caller | null };
  async function rememberVisitor(who: { userId: string } | { guestId: string }): Promise<string> {
    const token = "visitor_" + randomBytes(32).toString("base64url");
    await db.query(
      `insert into share_visitors (token_hash, user_id, guest_id, expires_at) values ($1, $2, $3, now() + make_interval(days => ${VISITOR_DAYS}))`,
      [sha256(token), "userId" in who ? who.userId : null, "guestId" in who ? who.guestId : null]);
    return token;
  }
  const visitorToken = (auth: string | undefined) => (auth && VISITOR_TOKEN.test(auth) ? auth.slice(7) : null);
  async function visitorFor(auth: string | undefined): Promise<Visitor | null> {
    const token = visitorToken(auth);
    if (!token) return null;
    const { rows } = await db.query<{ user_id: string | null; guest_id: string | null; email: string; name: string | null; plan: Plan | null; email_verified: boolean | null }>(
      `select v.user_id, v.guest_id, coalesce(u.email, g.email) as email, coalesce(u.name, g.name) as name, u.plan, u.email_verified
         from share_visitors v left join users u on u.id = v.user_id left join library_guests g on g.id = v.guest_id
        where v.token_hash = $1 and v.expires_at > now()`, [sha256(token)]);
    const r = rows[0];
    if (!r) return null;
    if (!r.user_id) return { email: r.email, name: r.name, guestId: r.guest_id, caller: null };
    // An account outside the operator's allow-list, or with an address nobody proved, is refused here as everywhere.
    if (!r.email_verified || !accountAllowed(app.accountGate, r.email)) return null;
    return { email: r.email, name: r.name, guestId: null, caller: { userId: r.user_id, email: r.email, plan: r.plan!, tokenId: "", deviceId: null, purpose: null } };
  }
  /** Who a visitor is on one share, or null when it doesn't admit them. An org file needs an account in the org. */
  async function admitVisitor(visitor: Visitor, share: ShareHead): Promise<{ id: string; label: string; owner: boolean } | null> {
    if (visitor.caller) return await admitted(visitor.caller, share) ? accountReader(visitor.caller, share) : null;
    if (share.access !== "link" && !(await db.query("select 1 from library_share_people where share_id = $1 and email = $2", [share.id, visitor.email.toLowerCase()])).rows.length) return null;
    return { id: visitor.guestId!, label: visitor.name ? visitor.name + " (guest)" : "Guest " + visitor.guestId!.slice(0, 4), owner: false };
  }

  async function saveProfile(identity: SupabaseIdentity, input: Record<string, unknown>) {
    const email = identity.email.toLowerCase();
    const name = clean(input.name);
    const updates = input.updates === true && input.consent === 'guest-updates-v1';
    const { rows } = await db.query<{ id: string; name: string | null }>(
      `insert into library_guests(email, name, product_updates_at, consent_version)
       values ($1, $2, case when $3 then now() end, $4)
       on conflict(email) do update set verified_at = now(), name = coalesce(excluded.name, library_guests.name),
         product_updates_at = coalesce(excluded.product_updates_at, library_guests.product_updates_at),
         consent_version = coalesce(excluded.consent_version, library_guests.consent_version) returning id, name`,
      [email, name || null, updates, updates ? 'guest-updates-v1' : null]);
    return rows[0];
  }

  async function guestSession(identity: SupabaseIdentity, input: Record<string, unknown>) {
    const { id } = await saveProfile(identity, input);
    await forgetSignIn(identity);
    return { token: await rememberVisitor({ guestId: id }) };
  }

  async function accountReader(caller: Caller, share: ShareHead): Promise<{ id: string; label: string; owner: boolean } | null> {
    const user = await db.query<{ name: string | null; email_verified: boolean }>('select coalesce(g.name, u.name) as name, u.email_verified from users u left join library_guests g on g.email = lower(u.email) where u.id = $1', [caller.userId]);
    if (!user.rows[0]?.email_verified) return null;
    const owner = caller.userId === share.user_id;
    return { id: caller.userId, label: owner ? 'Owner' : clean(user.rows[0].name) || 'Member ' + caller.userId.slice(0, 4), owner };
  }

  async function participant(req: FastifyRequest, share: ShareHead, auth = req.headers.authorization) {
    if (visitorToken(auth)) {
      const visitor = await visitorFor(auth);
      return visitor && admitVisitor(visitor, share);
    }
    const caller = await authenticateToken(db, auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '', null, req.server.accountGate);
    if (!caller || !await admitted(caller, share)) return null;
    return accountReader(caller, share);
  }

  /** Editing together is on for this share: both switches are on for its owner, and their plan pays for sharing. */
  async function liveOn(share: Pick<ShareRow, "user_id" | "deleted_at">): Promise<boolean> {
    const { features } = await featuresFor(db, f, share.user_id);
    if (share.deleted_at || !features["library-multiplayer"] || !features["library-cloud"]) return false;
    const { rows } = await db.query<{ plan: Plan }>("select plan from users where id = $1", [share.user_id]);
    return SYNC_PLANS.has(rows[0]?.plan);
  }

  /** Who may be in a share's live room, and as what. A visitor token reads and never writes, as everywhere. */
  const live = registerShareLive(app, async (id, authorization): Promise<LiveAccess | LiveRefusal> => {
    const share = await load(id);
    if (!share) return "off";
    if (share.deleted_at) return "gone";
    if (!await liveOn(share)) return "off";
    if (visitorToken(authorization)) {
      const visitor = await visitorFor(authorization);
      if (!visitor) return "sign-in";
      const reader = await admitVisitor(visitor, share);
      return reader ? { role: "viewer", person: personMark(id, reader.id), name: reader.label, revision: share.revision } : "denied";
    }
    const caller = await authenticateToken(db, authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "", null, app.accountGate);
    if (!caller) return "sign-in";
    const role = await admitted(caller, share);
    const reader = role && await accountReader(caller, share);
    if (!reader) return "denied";
    return { role, person: personMark(id, reader.id), name: reader.label, revision: share.revision };
  }, opts.publicUrl, opts.live);

  // Cursor positions and review payloads are sealed with a revision-specific key in the browser.
  const pointers = new Map<string, { room: string; author: string; cursor: string; until: number }>();
  app.post('/v1/s/:id/review', { bodyLimit: 10000 }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const share = await load((req.params as { id: string }).id);
    if (!share || share.deleted_at || !share.feedback) return reply.code(404).send({ error: 'review-off' });
    const reader = await participant(req, share);
    if (!reader) return reply.code(403).send({ error: 'no-access' });
    const { revision, after, cursor, sealed } = body(req);
    if (revision !== share.revision) return reply.code(409).send({ error: 'new-revision' });
    const room = share.id + ':' + revision;
    const author = reader.label + ' · ' + sha256(room + reader.id).toString('hex').slice(0, 6);
    const valid = (s: unknown, max: number) => typeof s === 'string' && s.length >= 32 && s.length <= max && /^[a-zA-Z0-9+/=]+$/.test(s);
    if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 || after > 2147483647 ||
        (cursor != null && !valid(cursor, 512)) || (sealed != null && !valid(sealed, 8192))) return reply.code(400).send({ error: 'bad review' });
    if (sealed) {
      const added = await db.transaction(async tx => {
        const live = await tx.query('select 1 from library_shares where id=$1 and revision=$2 and feedback and deleted_at is null for update', [share.id, revision]);
        if (!live.rows.length) return false;
        const result = await tx.query('insert into library_review_marks(share_id, revision, author, sealed) select $1, $2, $3, $4 where (select count(*) from library_review_marks where share_id=$1) < 1000 returning id', [share.id, revision, author, sealed]);
        return !!result.rows.length;
      });
      if (!added) return reply.code(409).send({ error: 'review-unavailable' });
    }
    if (cursor && pointers.size < 4096) pointers.set(author + room, { room, author, cursor: String(cursor), until: Date.now() + 3500 });
    const marks = await db.query('select id, author, sealed from library_review_marks where share_id=$1 and revision=$2 and id>$3 order by id limit 50', [share.id, revision, after]);
    return { marks: marks.rows, cursors: [...pointers.values()].filter(p => p.room === room && p.author !== author && p.until > Date.now()).slice(0, 32).map(({ author, cursor }) => ({ author, cursor })) };
  });

  // Presence is transient, like Fleet leases. Bound memory even when visitors
  // leave without closing cleanly. Never accept a display name from a client.
  const viewers = new Map<string, { share: string; label: string; until: number }>();
  const expire = setInterval(() => {
    for (const [key, value] of pointers) if (value.until <= Date.now()) pointers.delete(key);
    for (const [key, value] of viewers) if (value.until <= Date.now()) viewers.delete(key);
  }, 15000);
  expire.unref();
  app.addHook("onClose", async () => clearInterval(expire));
  app.post("/v1/s/:id/viewers", { config: { rateLimit: { max: 180, timeWindow: 60000 } } }, async (req, reply) => {
    const share = await load((req.params as { id: string }).id);
    if (!share || share.deleted_at) return reply.code(404).send({ error: "not-found" });
    const visit = body(req).visit;
    if (typeof visit !== "string" || !/^[a-f0-9-]{36}$/.test(visit)) return reply.code(400).send({ error: "bad visit" });
    let key = "guest:" + visit, label = "Anonymous";
    if (opts.hosted) {
      const reader = await participant(req, share);
      if (!reader) return reply.code(403).send({ error: "no-access" });
      if (reader.owner) return reply.code(204).send();
      key = reader.id; label = reader.label;
    } else if (share.access !== "link") {
      const caller = await authenticate(db, req);
      if (!caller) return unauthenticated(reply);
      if (caller.userId === share.user_id) return reply.code(204).send();
      if (!await admitted(caller, share)) return reply.code(403).send({ error: "no-access" });
      key = caller.userId;
      const user = await db.query<{ name: string | null }>("select name from users where id = $1", [caller.userId]);
      label = user.rows[0]?.name?.trim() || caller.email;
    }
    key = share.id + ":" + key;
    if (viewers.size < 4096 || viewers.has(key)) viewers.set(key, { share: share.id, label, until: Date.now() + 15000 });
    return reply.code(204).send();
  });
  app.get("/v1/shares/:id/viewers", async (req, reply) => {
    reply.header("cache-control", "no-store");
    const own = await owned(req, reply);
    if (!own) return;
    const names: string[] = [];
    if (!own.share.deleted_at) {
      for (const entry of viewers.values()) if (entry.share === own.share.id && entry.until > Date.now()) names.push(entry.label);
    }
    return { viewers: names };
  });

  // Only the opaque ticket leaves the browser, never a session or the decryption key.
  // Keep grants process-local like guest sessions. Recheck the original identity at redemption.
  const tickets = new Map<string, { id: string; until: number; authorization: string }>();
  app.post('/v1/s/:id/handoff', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const share = await load((req.params as { id: string }).id);
    const authorization = req.headers.authorization;
    if (!opts.hosted || !authorization || !share || share.deleted_at || !await participant(req, share)) {
      return reply.code(403).send({ error: 'no-access' });
    }
    const ticket = randomBytes(32).toString('base64url');
    if (tickets.size >= 4096) tickets.delete(tickets.keys().next().value!);
    tickets.set(ticket, { id: share.id, until: Date.now() + 60000, authorization });
    setTimeout(() => tickets.delete(ticket), 60000).unref();
    return { ticket };
  });

  app.post('/v1/s/:id/redeem', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const ticket = (req.body as { ticket?: unknown } | null)?.ticket;
    const grant = typeof ticket === 'string' ? tickets.get(ticket) : null;
    if (!grant || grant.until <= Date.now() || grant.id !== (req.params as { id: string }).id) {
      return reply.code(401).send({ error: 'sign-in' });
    }
    tickets.delete(ticket as string); // consume before yielding
    const share = await load(grant.id);
    if (!share || share.deleted_at) return reply.code(410).send({ error: 'no-longer-shared' });
    if (!await participant(req, share, grant.authorization)) return reply.code(403).send({ error: 'no-access' });
    return sealedBytes(req, reply, share, 'viewer');
  });

  // The link's page reads this: sealed bytes only, to anyone with the id, from any site.
  app.get("/v1/s/:id", async (req, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("access-control-allow-origin", "*");
    const share = await load((req.params as { id: string }).id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    if (share.deleted_at) return reply.code(410).send({ error: "no-longer-shared" });
    if (visitorToken(req.headers.authorization)) {
      const visitor = await visitorFor(req.headers.authorization);
      // Expired, or the account is gone: ask for the address again.
      if (!visitor) return reply.code(401).send({ error: "sign-in", access: share.access, ...(opts.hosted && share.access === "link" ? { guest: true } : {}) });
      if (!await admitVisitor(visitor, share)) return reply.code(403).send({ error: "no-access", access: share.access });
      await db.query("update library_share_people set opened_at = coalesce(opened_at, now()) where share_id = $1 and email = $2", [share.id, visitor.email.toLowerCase()]);
      const sent = await sealedBytes(req, reply, share, "viewer");
      return reply.sent || !sent || !("blob" in sent) ? sent : { ...sent, visitor: { email: visitor.email } };
    }
    if (opts.hosted && share.access === "link" && !await participant(req, share)) {
      return reply.code(401).send({ error: "sign-in", access: "link", guest: true });
    }
    let role: Role = share.link_role;
    if (share.access === "link" && role === "viewer" && req.headers.authorization) {
      // Someone added by name with Can edit keeps it when the link is open to anyone to read.
      const caller = await authenticate(db, req);
      if (caller) role = better(role, await admitted(caller, share)) ?? role;
    }
    if (share.access !== "link") {
      // A restricted share answers only a signed-in account it admits; the page asks the visitor to sign in.
      const caller = await authenticate(db, req);
      if (!caller) return reply.code(401).send({ error: "sign-in", access: share.access });
      const admits = await admitted(caller, share);
      if (!admits) return reply.code(403).send({ error: "no-access", access: share.access });
      role = admits;
      await db.query("update library_share_people set opened_at = coalesce(opened_at, now()) where share_id = $1 and email = $2",
        [share.id, caller.email.toLowerCase()]);
    }
    return sealedBytes(req, reply, share, role);
  });

  /** The share's sealed bytes. Up to 10 MB, to anyone: it waits for memory like a sync page does, and the blob is read only once it has room. */
  async function sealedBytes(req: FastifyRequest, reply: FastifyReply, share: ShareHead, role: Role) {
    await holdMemory(app, req, pageWeight(share.size));
    const { rows } = await db.query<{ blob: Buffer; revision: number }>("select blob, revision from library_shares where id = $1 and deleted_at is null", [share.id]);
    ensureClient(req);
    if (!rows[0]) return reply.code(410).send({ error: "no-longer-shared" });
    return { id: share.id, revision: rows[0].revision, blob: b64url(rows[0].blob), access: share.access, role, ...(share.feedback ? { feedback: true } : {}), ...(await liveOn(share) ? { live: true } : {}) };
  }

  /** Forgets the sign-in an emailed code made for someone who has no account here, so no Supabase user outlives the visit. */
  async function forgetSignIn(identity: SupabaseIdentity) {
    const { rows } = await db.query("select 1 from users where auth_subject = $1", [identity.subject]);
    if (rows.length) return;
    await db.query("insert into pending_auth_deletions (auth_subject) values ($1) on conflict do nothing", [identity.subject]);
    void retryAuthDeletions(db, opts.invites?.deleteAuthUser, identity.subject).catch(() => {});
  }

  /*
   * An invite opened by someone signed out (decision 0177). The page sends the access token from
   * the emailed code it just verified. Someone with an account is signed in. Someone without one
   * who is on the share's people list chooses: `as: "account"` makes the account (past the
   * waitlist: being invited is the invitation) once they accept the Terms and Privacy policy shown
   * (`terms`), `as: "guest"` hands over the file once and keeps nothing of them but the opened-at
   * time. Without `as` the answer is `{ choose: true }`, and nothing is made yet.
   */
  app.post("/v1/s/:id/open", { config: { rateLimit: { max: 30, timeWindow: 60 * 1000 } } }, async (req, reply) => {
    reply.header("cache-control", "no-store");
    const invites = opts.invites;
    if (!invites) return reply.code(503).send({ error: "sign-in-not-configured" });
    const b = body(req);
    const accessToken = typeof b.accessToken === "string" ? b.accessToken : "";
    if (!accessToken || accessToken.length > 8192) return reply.code(400).send({ error: "accessToken is required" });
    const as = b.as;
    // This page keeps a visitor token; one that doesn't ask gets an account session, as before.
    const remember = b.remember === true;
    if (as !== undefined && !OPEN_AS.includes(as as never)) return reply.code(400).send({ error: "bad as" });
    const share = await load((req.params as { id: string }).id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    if (share.deleted_at) return reply.code(410).send({ error: "no-longer-shared" });
    let identity: SupabaseIdentity;
    try {
      identity = await invites.verify(accessToken);
    } catch (e) {
      if (e instanceof InvalidSession) return reply.code(401).send({ error: "invalid-session", message: e.message });
      throw e;
    }
    if (!identity.emailVerified) return reply.code(401).send({ error: "invalid-session", message: "Confirm your email address, then try again." });
    const email = identity.email.toLowerCase();

    // Already has an account: this is an ordinary sign-in, and the page reads the share with the token.
    const existing = await db.query("select 1 from users where auth_subject = $1 or lower(email) = $2 limit 1", [identity.subject, email]);
    if (existing.rows.length) {
      try {
        const user = await userForIdentity(db, identity);
        if (opts.hosted && share.access === "link" && b.consent === "guest-updates-v1") await saveProfile(identity, b);
        if (remember) return reply.code(201).send({ token: await rememberVisitor({ userId: user.id }) });
        return reply.code(201).send({ token: await issueToken(db, user.id, clean(b.label) || null), account: account(user) });
      } catch (e) {
        if (e instanceof AccountConflict) return reply.code(409).send({ error: "account-conflict", message: e.message });
        throw e;
      }
    }

    if (opts.hosted && share.access === "link") {
      // Someone new says who they are before the file opens; the page asks once, after the code.
      if (remember && !clean(b.name) && !(await db.query("select 1 from library_guests where email = $1 and name is not null", [email])).rows.length) return { profile: true, email };
      return guestSession(identity, b);
    }

    // No account: only an address the share was sent to gets anything. An org needs an account to be a member of.
    const listed = await db.query<{ role: Role }>("select role from library_share_people where share_id = $1 and email = $2", [share.id, email]);
    const role = listed.rows[0]?.role;
    if (!role) {
      await forgetSignIn(identity);
      return reply.code(403).send({ error: "no-access", access: share.access });
    }
    if (as === undefined) return { choose: true, email, ...(opts.hosted ? { days: VISITOR_DAYS } : {}) };

    if (as === "guest") {
      await db.query("update library_share_people set opened_at = coalesce(opened_at, now()) where share_id = $1 and email = $2", [share.id, email]);
      if (opts.hosted) return guestSession(identity, b);
      await forgetSignIn(identity);
      return sealedBytes(req, reply, share, role);
    }

    const terms = typeof b.terms === "string" ? b.terms : "";
    if (!TERMS_VERSION.test(terms)) return reply.code(400).send({ error: "terms-not-accepted" });
    // An account outside the operator's allow-list could sign in and then be refused on every call.
    if (!accountAllowed(req.server.accountGate, email)) return reply.code(403).send({ error: "account-not-available" });
    try {
      const user = await userForIdentity(db, identity);
      await db.query("insert into consent_history (user_id, kind, value, policy_version) values ($1, 'terms', true, $2)", [user.id, terms]);
      if (user.isNew) void (invites.lifecycleSink ?? noLifecycleSink)({ kind: "account_created", userId: user.id, email: user.email, key: user.id });
      if (remember) return reply.code(201).send({ token: await rememberVisitor({ userId: user.id }) });
      return reply.code(201).send({ token: await issueToken(db, user.id, clean(b.label) || null), account: account(user) });
    } catch (e) {
      if (e instanceof AccountConflict) return reply.code(409).send({ error: "account-conflict", message: e.message });
      throw e;
    }
  });

  // "Use another address": this browser stops being remembered.
  app.delete("/v1/s/visitor", async (req, reply) => {
    const token = visitorToken(req.headers.authorization);
    if (token) await db.query("delete from share_visitors where token_hash = $1", [sha256(token)]);
    return reply.code(204).send();
  });

  // Names and emails to offer while the owner types: people in the owner's orgs and people they shared with before.
  app.get("/v1/shares/suggest", async (req, reply) => {
    const caller = await owner(req, reply);
    if (!caller) return;
    const q = String((req.query as { q?: unknown }).q ?? "").trim().toLowerCase().slice(0, 100);
    const like = q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    const orgs = await db.query<{ id: string; name: string }>(
      "select o.id, o.name from orgs o join org_members m on m.org_id = o.id where m.user_id = $1 order by o.name", [caller.userId]);
    if (!q) return { people: [], orgs: orgs.rows };
    const { rows } = await db.query<{ email: string; name: string | null; org: string | null }>(
      `select email, max(name) as name, max(org) as org from (
         select lower(u.email) as email, u.name, o.name as org from org_members mine
           join org_members them on them.org_id = mine.org_id
           join users u on u.id = them.user_id join orgs o on o.id = mine.org_id
          where mine.user_id = $1 and them.user_id <> $1
         union all
         select p.email, u.name, null from library_share_people p join library_shares s on s.id = p.share_id
           left join users u on lower(u.email) = p.email where s.user_id = $1
       ) known
       where email like $2 or lower(coalesce(name, '')) like $2 or lower(coalesce(name, '')) like '% ' || $2
       group by email order by max(org) nulls last, email limit 8`, [caller.userId, like]);
    return { people: rows.map((r) => ({ email: r.email, name: r.name, org: r.org })), orgs: orgs.rows };
  });

  // The owner's view of one share: general access, the people it is addressed to, when each opened it.
  app.get("/v1/shares/:id", async (req, reply) => {
    const own = await owned(req, reply);
    if (!own) return;
    return detail(own.share.id);
  });

  app.put("/v1/shares/:id/access", async (req, reply) => {
    const own = await owned(req, reply);
    if (!own) return;
    const general = await accessFrom(body(req), own.caller, own.share);
    if (typeof general === "string") return reply.code(400).send({ error: general });
    await db.query("update library_shares set access = $2, link_role = $3, org_id = $4, feedback = coalesce($5, feedback), edit_hash = case when $2 = 'link' then edit_hash end where id = $1",
      [own.share.id, general.access, general.linkRole, general.orgId, typeof body(req).feedback === "boolean" ? body(req).feedback : null]);
    // Anyone editing right now who may not any more is out before this answers.
    await live.recheck(own.share.id);
    return detail(own.share.id);
  });

  /** Which of these people may be emailed about this share now, each recorded before anything is sent. */
  async function claimInvites(userId: string, shareId: string, to: string[]): Promise<Array<{ id: string; to: string }>> {
    return db.transaction(async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`share-invites:${userId}`]);
      const { rows } = await tx.query<{ share_id: string; email_hash: string }>(
        "select share_id, email_hash from share_invite_emails where user_id = $1 and sent_at > now() - interval '1 day'", [userId]);
      const had = new Set(rows.filter((r) => r.share_id === shareId).map((r) => r.email_hash));
      const claimed: Array<{ id: string; to: string }> = [];
      for (const email of to) {
        if (rows.length + claimed.length >= MAX_INVITE_EMAILS_PER_DAY) break;
        if (had.has(emailHash(email)) || await isSuppressed(tx, email)) continue;
        const made = await tx.query<{ id: string }>("insert into share_invite_emails (user_id, share_id, email_hash) values ($1, $2, $3) returning id", [userId, shareId, emailHash(email)]);
        claimed.push({ id: made.rows[0].id, to: email });
      }
      return claimed;
    });
  }

  /**
   * The whole people list, as the owner's panel holds it: added people get the
   * role given, changed roles change, and people left out are removed. With
   * `notify` ({ link, title, note }), each newly added person is emailed the link.
   * The link (and so its key) passes through this service and the mail provider
   * to reach them and is stored by neither; it must be this share's own link.
   * An address gets one email a day per share and none once it opted out, and an
   * account sends MAX_INVITE_EMAILS_PER_DAY. Everyone is added either way;
   * `emailed` says how many emails went out.
   */
  app.put("/v1/shares/:id/people", async (req, reply) => {
    const own = await owned(req, reply);
    if (!own) return;
    const { caller, share } = own;
    if (!(await mayWrite(reply, caller.userId, caller.plan))) return;
    const raw = body(req).people;
    if (!Array.isArray(raw) || raw.length > MAX_SHARE_PEOPLE) return reply.code(400).send({ error: "bad people", max: MAX_SHARE_PEOPLE });
    const people = new Map<string, Role>();
    for (const p of raw as Array<{ email?: unknown; role?: unknown }>) {
      const email = typeof p?.email === "string" ? p.email.trim().toLowerCase() : "";
      const role = (p?.role ?? "viewer") as Role;
      if (!EMAIL.test(email) || email.length > 254 || !ROLES.includes(role)) return reply.code(400).send({ error: "bad email", email });
      people.set(email, role);
    }
    const notify = body(req).notify as { link?: unknown; title?: unknown; note?: unknown } | undefined;
    if (notify !== undefined) {
      const link = typeof notify?.link === "string" ? notify.link : "";
      if (![SHARE_SITE, "https://app.nekkoagent.com/s/"].some(site => link.startsWith(`${site}${share.id}#`)) || link.length > 400 || /\s/.test(link)) return reply.code(400).send({ error: "bad link" });
      if (notify.title !== undefined && (typeof notify.title !== "string" || notify.title.length > NAME_MAX)) return reply.code(400).send({ error: "bad title" });
      if (notify.note !== undefined && (typeof notify.note !== "string" || notify.note.length > 500)) return reply.code(400).send({ error: "bad note" });
      const title = String(notify.title ?? ""), note = String(notify.note ?? "");
      if (WEB_ADDRESS.test(title)) return reply.code(400).send({ error: "bad title", message: "Take the web address out of the name. The email already has the link to the file." });
      if (WEB_ADDRESS.test(note) || BARE_DOMAIN.test(note)) return reply.code(400).send({ error: "bad note", message: "Take the web address out of the note. The email already has the link to the file." });
    }
    const added = await db.transaction(async (tx) => {
      const before = await tx.query<{ email: string }>("select email from library_share_people where share_id = $1", [share.id]);
      const had = new Set(before.rows.map((r) => r.email));
      await tx.query("delete from library_share_people where share_id = $1 and not (email = any($2::text[]))", [share.id, [...people.keys()]]);
      for (const [email, role] of people) {
        await tx.query(
          `insert into library_share_people (share_id, email, role) values ($1, $2, $3)
           on conflict (share_id, email) do update set role = excluded.role`, [share.id, email, role]);
      }
      return [...people.keys()].filter((e) => !had.has(e) && e !== caller.email.toLowerCase());
    });
    await live.recheck(share.id);
    let emailed = 0;
    if (notify && opts.mailer && added.length) {
      const { rows } = await db.query<{ name: string | null }>("select name from users where id = $1", [caller.userId]);
      const from = rows[0]?.name || caller.email;
      const mailer = opts.mailer;
      const sent = await Promise.all((await claimInvites(caller.userId, share.id, added)).map(({ id, to }) =>
        mailer(shareEmail(to, from, notify.link as string, notify.title as string | undefined, notify.note as string | undefined))
          // One that never went out doesn't count, so adding them again can send it.
          .then(() => true, () => db.query("delete from share_invite_emails where id = $1", [id]).then(() => false, () => false))));
      emailed = sent.filter(Boolean).length;
    }
    return { ...(await detail(share.id)), emailed };
  });

  app.put("/v1/shares/:id", { ...limit, preParsing: replaceGate }, async (req, reply) => {
    const share = await load((req.params as { id: string }).id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    const who = (vouched.get(req) as { ownerPlan: Plan } | undefined) ?? await editor(req, reply, share);
    if (!who || !(await mayWrite(reply, share.user_id, who.ownerPlan))) return;
    const blob = sealed(body(req).blob);
    const expected = body(req).revision;
    if (!blob || !isPositiveInt(expected, 1_000_000_000)) return reply.code(400).send({ error: "bad share" });
    return replace(reply, share, who.ownerPlan, { blob }, expected, body(req).live);
  });

  // Stop sharing: the link stops at once; the owner can restore it for HISTORY_DAYS. `?forever=1` deletes it now.
  app.delete("/v1/shares/:id", async (req, reply) => {
    const caller = await owner(req, reply);
    if (!caller) return;
    const share = await load((req.params as { id: string }).id);
    if (!share || share.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });
    if ((req.query as { forever?: string }).forever === "1") await db.query("delete from library_shares where id = $1", [share.id]);
    else await db.query("update library_shares set deleted_at = coalesce(deleted_at, now()), edit_hash = null where id = $1", [share.id]);
    await live.recheck(share.id);
    return reply.code(204).send();
  });

  app.post("/v1/shares/:id/restore", async (req, reply) => {
    const caller = await owner(req, reply);
    if (!caller) return;
    const share = await load((req.params as { id: string }).id);
    if (!share || share.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });
    await db.query("update library_shares set deleted_at = null where id = $1", [share.id]);
    return { id: share.id, revision: share.revision };
  });

  /** A revision from a path; anything that can't be one is 0, which no version has. */
  const revisionOf = (v: string) => (isPositiveInt(Number(v), 1_000_000_000) ? Number(v) : 0);

  app.get("/v1/shares/:id/versions", async (req, reply) => {
    const share = await load((req.params as { id: string }).id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    if (!(await editor(req, reply, share))) return;
    const { rows } = await db.query<{ revision: number; size: number; superseded_at: Date }>(
      "select revision, octet_length(blob) as size, superseded_at from library_share_versions where share_id = $1 order by revision desc", [share.id]);
    return {
      current: { revision: share.revision, size: share.size, updatedAt: iso(share.updated_at) },
      versions: rows.map((r) => ({ revision: r.revision, size: r.size, supersededAt: iso(r.superseded_at) })),
      keptDays: HISTORY_DAYS,
    };
  });

  app.get("/v1/shares/:id/versions/:revision", async (req, reply) => {
    const { id, revision } = req.params as { id: string; revision: string };
    const share = await load(id);
    if (!share) return reply.code(404).send({ error: "not-found" });
    if (!(await editor(req, reply, share))) return;
    const { rows } = await db.query<{ blob: Buffer }>("select blob from library_share_versions where share_id = $1 and revision = $2", [share.id, revisionOf(revision)]);
    if (!rows[0]) return reply.code(404).send({ error: "not-found" });
    return { id: share.id, revision: Number(revision), blob: b64url(rows[0].blob) };
  });

  // Go back to a version: it becomes the newest revision, and what was current is kept as a version.
  app.post("/v1/shares/:id/versions/:revision/restore", async (req, reply) => {
    const caller = await owner(req, reply);
    if (!caller) return;
    const { id, revision } = req.params as { id: string; revision: string };
    const share = await load(id);
    if (!share || share.user_id !== caller.userId) return reply.code(404).send({ error: "not-found" });
    if (!(await mayWrite(reply, caller.userId, caller.plan))) return;
    return replace(reply, share, caller.plan, { fromVersion: revisionOf(revision) }, share.revision);
  });
}

/** Drop what is past keeping: replaced revisions, old share versions, and shares deleted more than HISTORY_DAYS ago. */
export async function purgeLibraryHistory(db: Db, now = new Date()): Promise<{ revisions: number; versions: number; shares: number }> {
  const cutoff = new Date(now.getTime() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
  return db.transaction(async (tx) => {
    // Replaced sync revisions stop counting toward their account's storage as they go.
    const gone = await tx.query<{ user_id: string; bytes: string; n: string }>(
      `with gone as (delete from sync_object_history where superseded_at < $1 returning user_id, octet_length(blob) as size)
       select user_id, sum(size) as bytes, count(*) as n from gone group by user_id`, [cutoff]);
    for (const g of gone.rows) {
      await tx.query("update sync_usage set bytes = greatest(bytes - $2::bigint, 0) where user_id = $1", [g.user_id, Number(g.bytes)]);
    }
    const versions = await tx.query("delete from library_share_versions where superseded_at < $1 returning 1", [cutoff]);
    await tx.query("delete from share_visitors where expires_at < $1", [now]);
    await tx.query("delete from share_invite_emails where sent_at < $1::timestamptz - interval '1 day'", [now]);
    const shares = await tx.query("delete from library_shares where deleted_at < $1 returning 1", [cutoff]);
    return { revisions: gone.rows.reduce((t, g) => t + Number(g.n), 0), versions: versions.rows.length, shares: shares.rows.length };
  });
}

/** "<name> shared <file> with you", with the share's own link. Nothing in it is stored. */
export function shareEmail(to: string, from: string, link: string, title?: string, note?: string) {
  const what = title ? `“${title}”` : "a file";
  const subject = `${from} shared ${what} with you`;
  const html = `<!doctype html><html><body style="margin:0;background:#fbf6f8;font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif;color:#000">
<div style="max-width:520px;margin:0 auto;padding:32px 24px">
<p style="font-size:20px;font-weight:700;color:#5a2352;margin:0 0 24px">Nekko Agent</p>
<p>${escape(from)} shared ${escape(what)} with you.</p>
${note ? `<p style="white-space:pre-wrap;border-left:3px solid #e8e8ef;padding-left:12px;color:#52525e">${escape(note)}</p>` : ""}
<p style="margin:28px 0"><a href="${escape(link)}" style="background:linear-gradient(115deg,#190019,#3a1438);color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px;display:inline-block">Open</a></p>
<p style="color:#52525e;font-size:14px">Sign in to Nekko Cloud as ${escape(to)} to open it. The file is encrypted; the key is only in this link, so keep it to yourself.</p>
<p style="color:#52525e;font-size:12px;margin-top:32px">Nekko Labs LLC &middot; <a href="mailto:hello@nekkoagent.com" style="color:#52525e">hello@nekkoagent.com</a></p>
</div></body></html>`;
  const text = `${from} shared ${what} with you.\n\n${note ? note + "\n\n" : ""}Open it: ${link}\n\nSign in to Nekko Cloud as ${to} to open it. The file is encrypted; the key is only in this link, so keep it to yourself.\n\nNekko Labs LLC`;
  return { to, subject, html, text, headers: {} };
}
