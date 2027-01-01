import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import {
  CARD_LEVELS,
  capBytes,
  cardForLevel,
  finishedBody,
  finishedId, needsYouBody, needsYouId,
  cardPriority,
  createPushSender,
  type ActivityPush,
  type CardLevel,
  type CardPush,
  type CardState,
  type PushPayload,
  type PushSender,
  type Tally,
} from './push.js';
import { type PeerMessage, type PeerOptions, Peers, type RoomFacts } from './peers.js';
import { checkTicket, MAX_TICKET_SECONDS, type Ticket } from './ticket.js';

/**
 * Nekko Agent relay v2, the piece that lets a paired phone reach a local agent
 * (your desktop/server) without inbound ports. Both ends dial in over an
 * outbound WebSocket and are matched by a room code; the relay routes frames
 * between them. It never inspects payloads beyond the routing envelope, so it
 * carries end-to-end-encrypted traffic unchanged (zero-knowledge for content).
 *
 * v2 protocol (see @nekko-agent/shared remote.ts for the same contract):
 *   - every client connection gets a `cid`; client frames reach the agent as
 *     { type:'c', cid, data } and the agent unicasts { type:'d', cid, data }.
 *     No client ever receives another client's traffic.
 *   - the agent may { type:'kick', cid } to force-close a client (revocation).
 *   - { type:'welcomed', cid, deviceId } says a device passed the sealed handshake.
 *     An agent that connects with `proto` sends it, and in that room only such a
 *     connection may register for pushes, under that device id: the room
 *     credential alone is held by every device ever paired, and the card
 *     carries chat text.
 *   - { type:'client-open'|'client-close', cid } keep the agent's view current.
 *   - push: clients register tokens per device, optionally with the `kinds`
 *     they want ('needs-you' | 'finished' | 'failed' | 'runner'), and the relay answers
 *     { type:'push-registered', delivers } (whether it holds the credentials).
 *     The agent's content-free { type:'notify', kind, tag? } fans out to the
 *     phones that asked for that kind when that device is not connected; kind
 *     'test' goes to one `deviceId` whether or not it is connected. { type:'dismiss',
 *     tag } (an approval or question was handled) goes to connected clients as
 *     is and to iPhones as a push. { type:'push-remove', deviceId } drops a
 *     revoked device's token. Badge authority requires a complete agent
 *     { type:'attention-snapshot', tags } on each connection and the phone's
 *     complete `badgeRooms` membership on register-push. Unknown counts are
 *     omitted, never represented by an observed subtotal or a guessed zero.
 *   - Live Activities: an iPhone registers an ActivityKit push token per chat
 *     under an opaque tag (a hash of the session id; { type:'register-activity' }),
 *     and the agent's content-free { type:'activity', tag, phase } updates or
 *     ends it, whether or not the phone looks connected (a suspended app's
 *     socket can linger). Older phones only; newer ones register the card.
 *   - The Live Activity card (one per iPhone, all chats): the phone registers
 *     { type:'register-card', deviceId, token?, startToken?, level,
 *     computerId, computerName, app? } (its card's update token and its
 *     push-to-start token; level 'none' drops it). The agent's { type:'card',
 *     state } updates every registered card, blanked for each phone's level
 *     (Minimal: no title, step or reply; Standard: no reply), and ends it when
 *     the state has no chats; { type:'card-start', state } also starts a card,
 *     once, on a phone with none up and no live socket (one that is open
 *     starts its own). A push that only changes a step goes at priority 5. The
 *     card's text passes through the relay in the clear, as ActivityKit requires.
 *     While a phone has a card up, a `quiet` finish changes the card and not the
 *     phone's notification; Apple's 410 for the card brings the notification back.
 *
 * Hardening: pairing-key hashes compared in constant time, frame-size cap, a
 * per-connection token-bucket rate limit, client + room caps, and an optional
 * agent-enrollment gate for managed/paid hosting: a Nekko Cloud Relay ticket
 * (NEKKO_RELAY_TICKET_KEY, decision 0116) checked here with no call out, or
 * NEKKO_RELAY_AUTHZ_URL for other hosts.
 *
 * Nekko Cloud Relay tickets: an agent presents `access=nkr1.…`, signed by the
 * Cloud API for this one room, and is told { type:'access-ok', expiresAt }
 * once it is let in (a refused ticket closes it 4003 instead, so the agent
 * knows to ask for a fresh one). The agent renews it before it expires with
 * { type:'access', access } (answered { type:'access-ok', expiresAt } or
 * { type:'access-denied' }); a ticket left to expire closes the agent 4003.
 *
 * The account channel (`/account`, Nekko Cloud Relay only): every signed-in
 * device of one account (computers and phones) holds one socket, so they learn
 * about each other at once instead of polling the Cloud API. It is
 * content-free: the relay knows an opaque account id and device ids, nothing
 * else. Frames:
 *   - { type:'auth', access, kind } first (an `account` ticket; kind
 *     'computer' | 'phone'), answered { type:'ready', expiresAt, devices }
 *     with every device online now.
 *   - { type:'presence', dev, kind, online } when a device comes or goes
 *     (its first socket opens, its last one closes).
 *   - { type:'nudge', topic, rev? } from a device goes to the account's
 *     other devices as { type:'nudge', topic, rev?, from }: "sync has
 *     something new", "my routes changed", never what.
 *   - { type:'signal', to, data } carries an opaque string (sealed by the
 *     devices, up to 16 KB) to one device of the same account as
 *     { type:'signal', from, data }.
 *   - { type:'access', access } renews, as for agents.
 *
 * Several machines (`peers`, peers.ts): a room lives on one of them. A connection that
 * reaches another is answered `fly-replay` before it upgrades, and Fly's proxy takes it to
 * the machine that holds the room. Account sockets stay where they land; presence, nudges
 * and signals pass between machines.
 */

const sha256 = (s: string) => createHash('sha256').update(s).digest();
const hashEq = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Parse a relay control frame (plain JSON with a known `type`); else null. */
export function controlFrame(s: string): { type: string; [k: string]: any } | null {
  try {
    const o = JSON.parse(s);
    return o && typeof o.type === 'string' ? o : null;
  } catch {
    return null;
  }
}

export interface RelayLimits {
  /** Max frame size in bytes (chat images ride as data URLs, so generous). */
  maxFrameBytes: number;
  /** Max simultaneously connected clients per room. */
  maxClientsPerRoom: number;
  /** Max rooms held in memory. */
  maxRooms: number;
  /** Max `/relay` connections one address may open a minute. High: an office shares one, and all of it reconnects after a restart. */
  dialsPerMin: number;
  /** Token bucket: sustained frames/second per connection. */
  ratePerSec: number;
  /** Token bucket: burst capacity per connection. */
  rateBurst: number;
}

export const DEFAULT_LIMITS: RelayLimits = {
  maxFrameBytes: 32 * 1024 * 1024,
  maxClientsPerRoom: 16,
  maxRooms: 10_000,
  dialsPerMin: 600,
  ratePerSec: 40,
  rateBurst: 400,
};

interface Room {
  agent: any | null;
  clients: Map<string, any>;
  /** sha256 of the pairing key, claimed by the agent; clients must match. */
  keyHash: Buffer | null;
  /** Push tokens registered by paired devices, keyed by deviceId. */
  pushTokens: Map<string, PushRegistration>;
  /** Relay-observed waiting chats, independent of Live Activity subscriptions. */
  attention: Set<string>;
  /** Every chat or automation that waits for an answer, oldest first: what the one needs-you notification counts. */
  asked: Map<string, 'chat' | 'automation'>;
  /** Only a complete snapshot on the current agent connection establishes authority. */
  attentionKnown: boolean;
  pushOwners: Map<string, string>;
  /** The agent names who it welcomed, so registering needs that (`welcomed`). */
  gated: boolean;
  /** Connection to the device the agent welcomed on it. */
  welcomed: Map<string, string>;
  /** Live Activity push tokens: tag → deviceId → token. */
  activities: Map<string, Map<string, { token: string; app?: string; at: number }>>;
  /** The Live Activity card per device (`register-card`). */
  cards: Map<string, CardRegistration>;
  /** The agent's Nekko Cloud Relay ticket: the account it belongs to, when it runs out, and the timer that closes it then. */
  access?: { acct: string; exp: number; timer: ReturnType<typeof setTimeout> };
}

/** One socket on the account channel. */
interface Member {
  socket: any;
  dev: string;
  kind: DeviceKind;
  exp: number;
  timer: ReturnType<typeof setTimeout>;
}
type DeviceKind = 'computer' | 'phone';
/** What a nudge may be about. Content-free: the topic says where to look, never what changed. */
export const NUDGE_TOPICS = new Set(['sync', 'fleet', 'library', 'settings', 'orgs', 'routes']);
/** Sockets one account may hold on the account channel. */
export const MAX_ACCOUNT_SOCKETS = 64;
/** A signal's opaque payload, at most. */
export const MAX_SIGNAL_BYTES = 16 * 1024;
/** How long a socket may wait before it authenticates. */
const AUTH_WAIT_MS = 10_000;
/** What an account socket may send before its ticket is accepted: the ticket is about 1 KB, so this is ample. */
const MAX_PRE_AUTH_BYTES = 64 * 1024;
/** Most answers kept from `authzUrl`; the oldest goes first. */
export const MAX_AUTHZ_CACHE = 10_000;

interface PushRegistration {
  token: string;
  platform: 'ios' | 'android';
  app?: string;
  kinds?: string[];
  /** Complete set of this token/topic's needs-you rooms on this relay, supplied by the phone. */
  badgeRooms?: string[];
  /** What ended since this phone last connected: its one notification's counts. */
  ended?: Tally;
  /** The last needs-you notification sent to this target, kept across phone reconnects. */
  needs?: { tag?: string; count: number };
}

/** Counts a chat's end once, as it last ended. An end without a tag (older agents) can only count as one chat. */
function countEnd(t: PushRegistration, kind: 'finished' | 'failed', tag = ''): Tally {
  const ended = (t.ended ??= { finished: new Set(), failed: new Set() });
  ended.finished.delete(tag);
  ended.failed.delete(tag);
  if (ended.finished.size + ended.failed.size < MAX_ATTENTION) ended[kind].add(tag);
  return ended;
}

const wantsAttention = (t: PushRegistration) => !t.kinds || t.kinds.includes('needs-you');
const MAX_ATTENTION = 4096;

interface CardRegistration {
  /** The card that is up; gone once it ended. */
  token?: string;
  startToken?: string;
  level: CardLevel;
  computerId: string;
  computerName: string;
  app?: string;
  /** A start was pushed: no other until the phone registers again (with the new card's token). */
  started?: boolean;
  /** What the card last got, for the next push's priority. */
  last?: CardState;
  /** A quiet finish went to the card alone: its notification follows if the card turns out to be gone. */
  skipped?: true;
}

/** At most this many Live Activities per room, and how long one is kept without an end. */
const MAX_ACTIVITIES = 64;
/** At most this many phones with a card per room. */
const MAX_CARDS = 64;
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVITY_TOKEN = /^[0-9a-fA-F]{20,512}$/;
const ACTIVITY_TTL_MS = 12 * 60 * 60 * 1000;
const PHASES = new Set(['approval', 'question', 'running', 'done', 'failed']);
const APP_ID = /^[A-Za-z0-9.-]{3,155}$/;
/** What a phone can ask to be pushed about; a `notify` without a kind is a finished run (older agents). `runner`: a fleet CI runner alert (decision 0064). */
const PUSH_KINDS = new Set(['needs-you', 'finished', 'failed', 'runner']);
const TAG = /^[0-9a-f]{32}$/;

interface Bucket {
  tokens: number;
  last: number;
}

function allow(b: Bucket, limits: RelayLimits): boolean {
  const now = Date.now();
  b.tokens = Math.min(limits.rateBurst, b.tokens + ((now - b.last) / 1000) * limits.ratePerSec);
  b.last = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

export interface RelayOptions {
  limits?: Partial<RelayLimits>;
  /** Fly's proxy is in front, so its `fly-client-ip` can be trusted. */
  behindFly?: boolean;
  /**
   * Managed-hosting gate: when set, agents must connect with `&access=<token>`
   * and the relay authorizes enrollment via `POST <authzUrl>` with a bearer
   * token, expecting `{ ok: true }`. Clients are unaffected (room-key authed).
   */
  authzUrl?: string;
  /** Nekko Cloud Relay (decision 0116): the Cloud API's Ed25519 public key; agents and the account channel present tickets it signed. */
  ticketKey?: import('node:crypto').KeyObject;
  allowUnauthenticated?: boolean;
  pushSender?: PushSender;
  /**
   * Liveness: every room and account socket is pinged every `pingMs` (default 25 s) and
   * terminated once it has sent nothing (no pong, no frame) for `deadlineMs` (default 55 s),
   * so a half-open socket goes offline (`agent-offline`, presence `online:false`) as on a clean close.
   */
  liveness?: { pingMs?: number; deadlineMs?: number };
  /**
   * Internal presence (`GET /presence?acct=<hash>&acct=...`, `authorization: Bearer <secret>`):
   * which devices of the named accounts are online. Off (404) when unset.
   */
  presenceSecret?: string;
  /** The relay's other machines (peers.ts). Unset, this relay is the only one. */
  peers?: PeerOptions;
}

/** A machine that reads this slowly is dropped; it dials again and gets the state afresh. */
const MAX_PEER_BACKLOG = 8 * 1024 * 1024;

/** Default liveness timings, in ms. A silent socket is gone after at most deadline plus a fifth of the ping interval. */
export const PING_MS = 25_000;
export const DEADLINE_MS = 55_000;
/** Most accounts one /presence call may ask about. */
export const MAX_PRESENCE_ACCOUNTS = 100;

/** Sites allowed to read /healthz from a browser: the website's status page. */
export const STATUS_PAGE_ORIGINS = new Set(['https://nekkoagent.com', 'https://www.nekkoagent.com']);

export function buildRelay(opts: RelayOptions = {}): { app: FastifyInstance; rooms: Map<string, Room>; accounts: Map<string, Map<any, Member>>; peers: Peers | null } {
  const limits: RelayLimits = { ...DEFAULT_LIMITS, ...opts.limits };
  const pushSender = opts.pushSender ?? createPushSender();
  const authzUrl = opts.authzUrl;
  const allowUnauthenticated = opts.allowUnauthenticated === true;
  const authzCache = new Map<string, { ok: boolean; until: number }>();

  const rooms = new Map<string, Room>();
  const room = (code: string): Room | null => {
    let r = rooms.get(code);
    if (!r) {
      if (rooms.size >= limits.maxRooms) return null;
      r = { agent: null, clients: new Map(), keyHash: null, pushTokens: new Map(), attention: new Set(), asked: new Map(), attentionKnown: false, pushOwners: new Map(), gated: false, welcomed: new Map(), activities: new Map(), cards: new Map() };
      rooms.set(code, r);
    }
    return r;
  };
  const cleanup = (code: string) => {
    const r = rooms.get(code);
    // Keep registered offline rooms as unknown, not silently absent from app-wide counts.
    // They remain bounded by maxRooms, and disappear when their registrations are revoked.
    if (r && !r.agent && r.clients.size === 0 && r.pushTokens.size === 0) rooms.delete(code);
    publish(code);
  };

  // The other machines' sockets here, and what each room last told them.
  const listeners = new Set<any>();
  const told = new Map<string, string>();
  const tellPeers = (m: PeerMessage) => {
    const text = JSON.stringify(m);
    for (const s of listeners) {
      if (s.bufferedAmount > MAX_PEER_BACKLOG) s.terminate();
      else s.send(text);
    }
  };
  const facts = (code: string): RoomFacts | null => {
    const r = rooms.get(code);
    if (!r?.keyHash) return null;
    return {
      agent: r.agent !== null,
      known: r.attentionKnown,
      waiting: r.attention.size,
      targets: [...r.pushTokens.values()].filter((t) => t.platform === 'ios')
        .map((t) => ({ key: peerKey(targetKey(t)), ...(t.badgeRooms ? { rooms: JSON.stringify(t.badgeRooms) } : {}), wants: wantsAttention(t) })),
    };
  };
  /** Tell the other machines about a room, when what they know of it changed. */
  const publish = (code: string) => {
    if (!opts.peers) return;
    const f = facts(code);
    const text = f ? JSON.stringify(f) : undefined;
    if (text === told.get(code)) return;
    if (text) told.set(code, text);
    else told.delete(code);
    tellPeers({ t: 'room', code, facts: f });
  };
  // Push tokens stay on the machine that holds them; the others match on this.
  const peerKey = (key: string) => sha256(key).toString('base64url');

  // APNs badges are app-wide. Count each room once for a token/topic, even if
  // two device ids registered it. Equal tags in different rooms are distinct.
  const targetKey = (t: PushRegistration) => JSON.stringify([t.token.toLowerCase(), pushSender.apnsTopic?.(t.app) ?? t.app ?? 'dev.nekkolabs.nekkoagent']);
  const badgeCount = (target: PushRegistration): number | undefined => {
    const key = targetKey(target);
    let manifest: string | undefined;
    const contributing = new Set<string>();
    let count = 0;
    /** Counts one room; false when the total can't be known. */
    const add = (code: string, registrations: { rooms?: string; wants: boolean }[], known: boolean, waiting: number): boolean => {
      for (const t of registrations) {
        // Room snapshots alone cannot prove membership after a relay restart.
        // Require all registrations to agree on the phone's complete room list.
        if (!t.rooms || (manifest !== undefined && manifest !== t.rooms)) return false;
        manifest = t.rooms;
      }
      if (!registrations.some((t) => t.wants)) return true;
      if (!known) return false;
      contributing.add(code);
      count += waiting;
      return true;
    };
    for (const [code, r] of rooms) {
      const registrations = [...r.pushTokens.values()].filter((t) => t.platform === 'ios' && targetKey(t) === key)
        .map((t) => ({ rooms: t.badgeRooms && JSON.stringify(t.badgeRooms), wants: wantsAttention(t) }));
      if (!add(code, registrations, !!r.agent && r.attentionKnown, r.attention.size)) return undefined;
    }
    // shortcut: two machines pushing at the same moment can each miss the other's change until the next one; needs one sender per phone if that shows.
    const hashed = peers && peerKey(key);
    for (const [code, f] of peers?.rooms() ?? []) {
      if (!add(code, f.targets.filter((t) => t.key === hashed), f.agent && f.known, f.waiting)) return undefined;
    }
    if (manifest === undefined || manifest !== JSON.stringify([...contributing].sort())) return undefined;
    return count;
  };
  const sendCurrentBadge = (t: PushRegistration) => sendIos(t, () => {
    const badge = badgeCount(t);
    if (badge !== undefined) return pushSender.sendBadge?.(t.token, badge, t.app);
  });
  // Serialize badge-bearing requests across rooms: a slow older request must
  // not be submitted after a newer zero. APNs delivery itself is best effort.
  const pendingPushes = new Map<string, Promise<void>>();
  const sendIos = (t: PushRegistration, send: () => Promise<void> | undefined) => {
    const key = targetKey(t);
    const next = (pendingPushes.get(key) ?? Promise.resolve()).then(send).then(() => {}, () => {});
    pendingPushes.set(key, next);
    void next.then(() => { if (pendingPushes.get(key) === next) pendingPushes.delete(key); });
  };
  /** A room's one notification about ended chats: replaced each time, never one per chat, so it carries no chat's tag. */
  const sendEnded = (code: string, t: PushRegistration, kind: 'finished' | 'failed', body: string, silent?: 'passive' | 'active') => {
    const payload: PushPayload = { title: 'Nekko Agent', body, kind, collapse: finishedId(code), ...(silent ? { silent } : {}) };
    if (t.platform !== 'ios') return void pushSender.send(t.token, t.platform, payload, t.app);
    sendIos(t, () => {
      const badge = badgeCount(t);
      return pushSender.send(t.token, t.platform, { ...payload, ...(badge !== undefined ? { badge } : {}) }, t.app);
    });
  };
  /**
   * A room's one needs-you notification, naming the newest chat that still waits so a tap
   * opens something that needs an answer. `quiet` only corrects one that is already there.
   */
  const sendNeedsYou = (code: string, r: Room, t: PushRegistration, tag: string | undefined, quiet = false) => {
    const payload: PushPayload = {
      title: 'Nekko Agent', body: needsYouBody(r.asked.size), kind: 'needs-you', collapse: needsYouId(code),
      ...(tag ? { tag } : {}), ...(quiet ? { silent: 'passive' as const } : {}),
    };
    t.needs = { tag, count: r.asked.size };
    if (t.platform !== 'ios') return void pushSender.send(t.token, t.platform, payload, t.app);
    sendIos(t, () => {
      const badge = badgeCount(t);
      return pushSender.send(t.token, t.platform, { ...payload, ...(badge !== undefined ? { badge } : {}) }, t.app);
    });
  };
  /**
   * Apple says the phone's card is no longer up: finishes go to its one
   * notification again, starting with the ones only the card was told. No new
   * card is started until the phone registers again, since the user may have
   * swiped this one away.
   */
  const cardGone = (code: string, r: Room, deviceId: string, reg: CardRegistration, token: string) => {
    if (r.cards.get(deviceId) !== reg || reg.token !== token) return;
    const skipped = reg.skipped;
    delete reg.token;
    delete reg.last;
    delete reg.skipped;
    reg.started = true;
    if (!reg.startToken) r.cards.delete(deviceId);
    const t = r.pushTokens.get(deviceId);
    if (skipped && t?.ended && !deviceOnline(r, deviceId)) sendEnded(code, t, 'finished', finishedBody(t.ended), 'passive');
  };
  const updateBadges = (r: Room) => {
    const seen = new Set<string>();
    for (const t of r.pushTokens.values()) {
      if (t.platform !== 'ios' || !wantsAttention(t) || seen.has(targetKey(t))) continue;
      seen.add(targetKey(t));
      sendCurrentBadge(t);
    }
  };
  const setAttention = (r: Room, tag: string, waiting: boolean) => {
    if (r.attention.has(tag) === waiting) return;
    if (waiting && r.attention.size >= MAX_ATTENTION) {
      r.attentionKnown = false;
      return;
    }
    waiting ? r.attention.add(tag) : r.attention.delete(tag);
    updateBadges(r);
  };
  const deviceOnline = (r: Room, deviceId: string) =>
    [...r.welcomed].some(([cid, id]) => id === deviceId && r.clients.has(cid)) ||
    (!r.gated && r.clients.has(r.pushOwners.get(deviceId) ?? ''));

  const reconcileNeedsYou = (code: string, r: Room, dismissedTag?: string) => {
    const next = [...r.asked.keys()].at(-1);
    const told = new Set<string>();
    for (const [deviceId, t] of r.pushTokens) {
      const previous = t.needs;
      if (!previous) continue;
      if (!next) {
        delete t.needs;
        const tag = previous.tag;
        // Explicit dismissals already asked iOS to remove this tag.
        if (tag && tag !== dismissedTag && t.platform === 'ios' && wantsAttention(t) && !told.has(targetKey(t))) {
          told.add(targetKey(t));
          sendIos(t, () => pushSender.sendDismiss?.(t.token, tag, t.app, badgeCount(t)));
        }
        continue;
      }
      if (previous.count === r.asked.size && previous.tag && r.asked.has(previous.tag)) continue;
      if (!wantsAttention(t) || deviceOnline(r, deviceId) || told.has(targetKey(t))) continue;
      told.add(targetKey(t));
      sendNeedsYou(code, r, t, next, true);
    }
  };

  /** A Nekko Cloud Relay ticket good for `scope` (and for agents, this room); else null. */
  const ticketFor = (access: unknown, scope: Ticket['scope'], code?: string): Ticket | null => {
    if (!opts.ticketKey || typeof access !== 'string') return null;
    const t = checkTicket(opts.ticketKey, access);
    if (!t || t.scope !== scope) return null;
    if (scope === 'agent' && (typeof code !== 'string' || t.room !== code.toLowerCase())) return null;
    return t;
  };
  /** Fire `fn` when a ticket runs out: never later than the longest a ticket may run, whatever it says. */
  const atExpiry = (exp: number, fn: () => void) => {
    let wait = exp * 1000 - Date.now();
    if (!(wait > 0)) wait = 0;
    if (wait > MAX_TICKET_SECONDS * 1000) wait = MAX_TICKET_SECONDS * 1000;
    return setTimeout(fn, wait);
  };

  const authorizeAgent = async (access: string | undefined, code: string): Promise<boolean | Ticket> => {
    if (opts.ticketKey && access?.startsWith('nkr1.')) return ticketFor(access, 'agent', code) ?? false;
    if (!authzUrl) return allowUnauthenticated;
    if (!access) return false;
    const key = sha256(access).toString('hex');
    const hit = authzCache.get(key);
    if (hit && hit.until > Date.now()) return hit.ok;
    let ok = false;
    try {
      const res = await fetch(authzUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access}` },
        signal: AbortSignal.timeout(5000),
      });
      ok = res.ok && ((await res.json()) as { ok?: boolean })?.ok === true;
    } catch {
      ok = false;
    }
    authzCache.delete(key);
    if (authzCache.size >= MAX_AUTHZ_CACHE) authzCache.delete(authzCache.keys().next().value!);
    authzCache.set(key, { ok, until: Date.now() + 5 * 60_000 });
    return ok;
  };

  const app = Fastify();
  app.register(websocket, { options: { maxPayload: limits.maxFrameBytes } });
  // Nothing else ends a socket that asked to upgrade and got a plain answer.
  app.addHook('onSend', async (req, reply) => {
    if (!req.headers.upgrade) return;
    reply.header('connection', 'close');
    reply.raw.once('finish', () => req.raw.socket.end());
  });

  // Liveness: a half-open socket (a sleeping laptop, a dropped network) never closes by itself.
  const pingMs = opts.liveness?.pingMs ?? PING_MS;
  const deadlineMs = opts.liveness?.deadlineMs ?? DEADLINE_MS;
  const beating = new Map<any, { seen: number; pinged: number }>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [socket, b] of beating) {
      if (now - b.seen > deadlineMs) {
        beating.delete(socket);
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      } else if (now - b.pinged >= pingMs) {
        b.pinged = now;
        try {
          socket.ping();
        } catch {
          /* closing */
        }
      }
    }
  }, Math.max(5, Math.floor(pingMs / 5)));
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));
  /** Watch a socket: any pong or frame shows it is alive. Dropped when it closes. */
  const watch = (socket: any) => {
    const b = { seen: Date.now(), pinged: Date.now() };
    beating.set(socket, b);
    const alive = () => {
      b.seen = Date.now();
    };
    socket.on('pong', alive);
    socket.on('message', alive);
    socket.on('close', () => beating.delete(socket));
  };
  /** Handle a socket's frames, then run `after` unless the frame only passed through (`true`). One that throws ends only its own socket: every room shares this process. */
  const onFrame = (socket: any, handle: (data: Buffer) => true | void, after?: () => void) => {
    socket.on('message', (data: Buffer) => {
      try {
        if (!handle(data)) after?.();
      } catch (e) {
        console.error('relay: closed a socket whose frame could not be handled:', (e as Error)?.message);
        socket.close(1011, 'bad frame');
      }
    });
  };

  /** A room another machine holds is answered there: Fly's proxy replays the request, before any upgrade. */
  const toRoomsMachine = async (req: FastifyRequest, reply: FastifyReply) => {
    const code = (req.query as Record<string, unknown>).room;
    // Handed over once already, or that machine didn't answer: serve it here.
    if (!peers || typeof code !== 'string' || req.headers['fly-replay-src'] || req.headers['fly-replay-failed']) return;
    const r = rooms.get(code);
    const id = peers.home(code, r?.keyHash ? { agent: r.agent !== null } : null);
    if (!id) return;
    return reply.header('fly-replay', `instance=${id};timeout=5s;fallback=force_self`).send();
  };

  app.register(async (scope) => {
    // Each dial with an unknown token asks the Cloud API about it.
    // shortcut: on Fly an IPv6 address counts alone, group by /64 if someone rotates through theirs.
    await scope.register(rateLimit, {
      max: limits.dialsPerMin,
      timeWindow: 60_000,
      ...(opts.behindFly && { keyGenerator: (req: FastifyRequest) => String(req.headers['fly-client-ip'] ?? req.ip) }),
    });
    scope.get('/relay', { websocket: true, preValidation: toRoomsMachine }, async (socket: any, req) => {
      watch(socket);
      const q = req.query as Record<string, string>;
      const code = q.room;
      const role = q.role; // 'agent' | 'client'
      // The room credential both ends derive from their pairing secret
      // (relayAuth, decision 0036). The relay never receives the secret itself,
      // so it can match the two ends without being able to derive the E2E key.
      const key = q.key;
      if (!code || !key || (role !== 'agent' && role !== 'client')) {
        socket.close(1008, 'room + role + key required');
        return;
      }
      const hash = sha256(key);
      let granted: boolean | Ticket = false;
      if (role === 'agent') {
        // Before the room is looked up: asking can take seconds, in which the room may go or this socket close.
        let closed = false;
        socket.on('close', () => {
          closed = true;
        });
        // A repeated query parameter arrives as an array: only a single string is a ticket or token.
        const access = typeof q.access === 'string' ? q.access : undefined;
        granted = await authorizeAgent(access, code);
        if (closed) return;
        if (!granted) {
          socket.close(
            4003,
            opts.ticketKey && access?.startsWith('nkr1.')
              ? 'Nekko Cloud Relay ticket refused'
              : authzUrl
              ? 'relay access denied by NEKKO_RELAY_AUTHZ_URL'
              : opts.ticketKey
              ? 'Nekko Cloud Relay needs a ticket: sign in to Nekko Cloud on a plan that includes it'
              : 'unauthenticated enrollment disabled; set NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1 or configure NEKKO_RELAY_AUTHZ_URL',
          );
          return;
        }
      }
      const r = room(code);
      if (!r) {
        socket.close(1013, 'relay full');
        return;
      }
      const bucket: Bucket = { tokens: limits.rateBurst, last: Date.now() };

      if (role === 'agent') {
        const ticket = typeof granted === 'object' ? granted : null;
        // A room held under one account's ticket is that account's while its agent is on.
        if (ticket && r.agent && r.access && r.access.acct !== ticket.acct) {
          socket.close(4003, 'room in use');
          cleanup(code);
          return;
        }
        // First agent claims the room's key; a reconnecting agent must match it.
        if (r.keyHash && !hashEq(r.keyHash, hash)) {
          socket.close(1008, 'bad pairing key');
          cleanup(code);
          return;
        }
        r.keyHash = hash;
        if (q.proto) r.gated = true;
        if (r.agent) r.agent.close(1000, 'replaced by a newer agent');
        r.agent = socket;
        if (r.access) clearTimeout(r.access.timer);
        r.access = undefined;
        const expire = () => {
          if (r.agent === socket) socket.close(4003, 'Nekko Cloud Relay ticket expired');
        };
        if (ticket) {
          r.access = { acct: ticket.acct, exp: ticket.exp, timer: atExpiry(ticket.exp, expire) };
          // Before anything else: the agent stops backing off from refused tickets only on this.
          safeSend(socket, { type: 'access-ok', expiresAt: new Date(ticket.exp * 1000).toISOString() });
        }
        r.attentionKnown = false;
        r.attention.clear();
        r.asked.clear();
        // `idle`: finishes marked `quiet` stay silent here, and one `idle` announces them all.
        safeSend(socket, { type: 'relay', features: ['idle'] });
        for (const [cid, c] of r.clients) {
          safeSend(c, { type: 'agent-online' });
          safeSend(socket, { type: 'client-open', cid });
        }
        publish(code);
        onFrame(socket, (data) => {
          if (r.agent !== socket) return;
          if (!allow(bucket, limits)) {
            r.attentionKnown = false; // A dropped delta may have changed the set.
            return;
          }
          const s = data.toString();
          const ctrl = controlFrame(s);
          if (!ctrl) return; // v2 agents always speak routing envelopes
          const cid = typeof ctrl.cid === 'string' ? ctrl.cid : '';
          switch (ctrl.type) {
            case 'access': {
              // Renewing the ticket this agent connected with: same account, same room.
              const next = r.access ? ticketFor(ctrl.access, 'agent', code) : null;
              if (!next || !r.access || next.acct !== r.access.acct) {
                safeSend(socket, { type: 'access-denied' });
                return;
              }
              clearTimeout(r.access.timer);
              r.access = { acct: next.acct, exp: next.exp, timer: atExpiry(next.exp, expire) };
              safeSend(socket, { type: 'access-ok', expiresAt: new Date(next.exp * 1000).toISOString() });
              return;
            }
            case 'd': {
              const c = r.clients.get(cid);
              if (c && typeof ctrl.data === 'string') {
                try {
                  c.send(ctrl.data);
                } catch {
                  /* closing */
                }
              }
              return true;
            }
            case 'kick': {
              const c = r.clients.get(cid);
              r.welcomed.delete(cid);
              if (c) c.close(4001, 'kicked by agent');
              return;
            }
            case 'welcomed': {
              if (r.clients.has(cid) && typeof ctrl.deviceId === 'string') {
                r.welcomed.set(cid, ctrl.deviceId);
                // It sees the chats themselves now: what ends next is counted afresh.
                delete r.pushTokens.get(ctrl.deviceId)?.ended;
              }
              return;
            }
            case 'attention-snapshot': {
              // Atomic, complete replacement. Never truncate an invalid or oversized list.
              if (!Array.isArray(ctrl.tags) || ctrl.tags.length > MAX_ATTENTION ||
                  !ctrl.tags.every((tag: unknown) => typeof tag === 'string' && TAG.test(tag))) {
                r.attentionKnown = false;
                return;
              }
              r.attention = new Set(ctrl.tags);
              // Replace the chat portion, retaining automation waits and the order of surviving tags.
              for (const [tag, source] of r.asked) {
                if (source === 'chat' && !r.attention.has(tag)) r.asked.delete(tag);
              }
              for (const tag of r.attention) r.asked.set(tag, 'chat');
              r.attentionKnown = true;
              updateBadges(r);
              reconcileNeedsYou(code, r);
              return;
            }
            case 'attention-unknown': {
              r.attentionKnown = false;
              return;
            }
            case 'notify': {
              if (ctrl.kind === 'idle') {
                const told = new Set<string>();
                for (const [deviceId, t] of r.pushTokens) {
                  if (!t.ended || deviceOnline(r, deviceId) || (t.kinds && !t.kinds.includes('finished')) || told.has(targetKey(t))) continue;
                  told.add(targetKey(t));
                  const ended = t.ended;
                  sendEnded(code, t, 'finished', finishedBody(ended, true));
                }
                return;
              }
              const kind = ctrl.kind === 'test' || PUSH_KINDS.has(ctrl.kind) ? String(ctrl.kind) : 'finished';
              const tag = typeof ctrl.tag === 'string' && TAG.test(ctrl.tag) ? ctrl.tag : undefined;
              // A runner alert's tag names the alert, not a chat: no attention to change.
              if (kind !== 'test' && kind !== 'runner') {
                const automation = kind === 'needs-you' && ctrl.automation === true;
                if (!tag) r.attentionKnown = false;
                else {
                  if (!automation) setAttention(r, tag, kind === 'needs-you');
                  const wasAsked = r.asked.delete(tag);
                  if (kind === 'needs-you' && (wasAsked || r.asked.size < MAX_ATTENTION)) {
                    r.asked.set(tag, automation ? 'automation' : 'chat');
                  }
                }
              }
              // Never forward agent-supplied text into an ordinary notification.
              const body = kind === 'runner' ? 'A Mac in your organization needs a look.'
                : kind === 'test' ? 'Test notification: your computer can reach this phone.' : '';
              const title = kind === 'runner' ? 'CI runner alert' : 'Nekko Agent';
              const payload = { title, body, kind, ...(tag ? { tag } : {}) };
              if (kind === 'test') {
                // The phone asked for it, so it goes to that phone even while it is connected.
                const t = typeof ctrl.deviceId === 'string' ? r.pushTokens.get(ctrl.deviceId) : undefined;
                // A test must not create attention or reset the app badge.
                if (t?.platform === 'ios') sendIos(t, () => pushSender.send(t.token, t.platform, payload, t.app));
                else if (t) void pushSender.send(t.token, t.platform, payload, t.app);
                return;
              }
              // A different connected phone must not suppress this device's alert.
              const sent = new Set<string>();
              for (const [deviceId, t] of r.pushTokens) {
                if (deviceOnline(r, deviceId) || (t.kinds && !t.kinds.includes(kind))) continue;
                if (kind === 'finished' || kind === 'failed') {
                  if (sent.has(targetKey(t))) continue;
                  sent.add(targetKey(t));
                  // An agent that never says `idle` keeps the sound, or nothing would make one.
                  const silent = ctrl.quiet !== true ? undefined : kind === 'failed' ? 'active' : 'passive';
                  const ended = countEnd(t, kind, tag);
                  // A card that is up says it already.
                  const card = r.cards.get(deviceId);
                  if (silent === 'passive' && card?.token) card.skipped = true;
                  else sendEnded(code, t, kind, finishedBody(ended), silent);
                } else if (kind === 'needs-you') {
                  if (sent.has(targetKey(t))) continue;
                  sent.add(targetKey(t));
                  sendNeedsYou(code, r, t, tag);
                } else if (t.platform === 'ios') {
                  if (sent.has(targetKey(t))) continue;
                  sent.add(targetKey(t));
                  sendIos(t, () => {
                    const badge = badgeCount(t);
                    return pushSender.send(t.token, t.platform, { ...payload, ...(badge !== undefined ? { badge } : {}) }, t.app);
                  });
                } else void pushSender.send(t.token, t.platform, payload, t.app);
              }
              return;
            }
            case 'dismiss': {
              if (typeof ctrl.tag !== 'string' || !TAG.test(ctrl.tag)) return;
              setAttention(r, ctrl.tag, false);
              r.asked.delete(ctrl.tag);
              for (const c of r.clients.values()) safeSend(c, { type: 'dismiss', tag: ctrl.tag });
              const seen = new Set<string>();
              for (const t of r.pushTokens.values()) {
                if (t.platform !== 'ios' || !wantsAttention(t) || seen.has(targetKey(t))) continue;
                seen.add(targetKey(t));
                sendIos(t, () => pushSender.sendDismiss?.(t.token, ctrl.tag, t.app, badgeCount(t)));
              }
              reconcileNeedsYou(code, r, ctrl.tag);
              return;
            }
            case 'push-remove': {
              if (typeof ctrl.deviceId === 'string') {
                const previous = r.pushTokens.get(ctrl.deviceId);
                r.pushTokens.delete(ctrl.deviceId);
                // Recompute only if remaining membership still proves a complete total.
                // A removed room in an old manifest stays unknown until the phone refreshes it.
                if (previous?.platform === 'ios' && wantsAttention(previous)) {
                  sendCurrentBadge(previous);
                }
                for (const devices of r.activities.values()) devices.delete(ctrl.deviceId);
                r.cards.delete(ctrl.deviceId);
              }
              return;
            }
            case 'activity': {
              const tag = typeof ctrl.tag === 'string' ? ctrl.tag : '';
              if (!TAG.test(tag) || !PHASES.has(ctrl.phase)) return;
              setAttention(r, tag, ctrl.phase === 'approval' || ctrl.phase === 'question');
              const devices = r.activities.get(tag);
              if (!devices) return;
              const end = ctrl.phase === 'done' || ctrl.phase === 'failed';
              const push: ActivityPush = { event: end ? 'end' : 'update', phase: ctrl.phase };
              if (ctrl.phase === 'approval' && typeof ctrl.callId === 'string' && ctrl.callId.length <= 200) {
                push.callId = ctrl.callId;
                push.severity = ctrl.severity === 'high' || ctrl.severity === 'medium' ? ctrl.severity : 'low';
              }
              for (const { token, app } of devices.values()) void pushSender.sendActivity?.(token, push, app);
              if (end) r.activities.delete(tag);
              return;
            }
            case 'card':
            case 'card-start': {
              const start = ctrl.type === 'card-start';
              for (const [deviceId, reg] of r.cards) {
                const state = cardForLevel(ctrl.state, reg.level);
                if (!state) return;
                const ended = state.chats.length === 0;
                // A phone with a live socket starts its own card (its token may not have arrived yet).
                const owner = r.pushOwners.get(deviceId);
                const live = owner !== undefined && r.clients.has(owner);
                if (reg.token) {
                  const push: CardPush = { event: ended ? 'end' : 'update', state };
                  push.priority = cardPriority(reg.last, push);
                  const token = reg.token;
                  void pushSender.sendCard?.(token, push, reg.app).then((sent) => {
                    if (sent === 'gone') cardGone(code, r, deviceId, reg, token);
                  });
                  reg.last = state;
                  if (ended) {
                    delete reg.token;
                    delete reg.last;
                    delete reg.skipped;
                    if (!reg.startToken) r.cards.delete(deviceId);
                  }
                } else if (start && !ended && !live && reg.startToken && !reg.started) {
                  reg.started = true;
                  const attributes = { computerId: reg.computerId, computerName: reg.computerName, level: reg.level };
                  void pushSender.sendCard?.(reg.startToken, { event: 'start', state, attributes, priority: 10 }, reg.app);
                }
              }
              return;
            }
            default:
              return; // unknown agent frames are dropped, never broadcast
          }
        }, () => publish(code));
        socket.on('close', () => {
          // A replaced agent's late close says nothing: its successor is online.
          if (r.agent === socket) {
            if (r.access) clearTimeout(r.access.timer);
            r.access = undefined;
            r.agent = null;
            r.attentionKnown = false;
            for (const c of r.clients.values()) safeSend(c, { type: 'agent-offline' });
          }
          cleanup(code);
        });
      } else {
        // Clients can only join a room an agent has claimed, with the right key.
        if (!r.keyHash) {
          socket.close(1008, 'room not paired (agent offline)');
          cleanup(code);
          return;
        }
        if (!hashEq(r.keyHash, hash)) {
          socket.close(1008, 'bad pairing key');
          cleanup(code);
          return;
        }
        if (r.clients.size >= limits.maxClientsPerRoom) {
          socket.close(1013, 'room full');
          return;
        }
        const cid = randomBytes(6).toString('hex');
        r.clients.set(cid, socket);
        safeSend(socket, { type: r.agent ? 'agent-online' : 'agent-offline' });
        if (r.agent) safeSend(r.agent, { type: 'client-open', cid });
        onFrame(socket, (data) => {
          if (!allow(bucket, limits)) return;
          const s = data.toString();
          const ctrl = controlFrame(s);
          if (typeof ctrl?.type === 'string' && ctrl.type.startsWith('register-') && r.gated && r.welcomed.get(cid) !== ctrl.deviceId) return;
          if (ctrl?.type === 'register-push') {
            const deviceId = typeof ctrl.deviceId === 'string' ? ctrl.deviceId : '';
            const token = typeof ctrl.token === 'string' ? ctrl.token : '';
            const platform = ctrl.platform === 'android' ? 'android' : ctrl.platform === 'ios' ? 'ios' : '';
            const validDevice = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId);
            // APNs tokens are hex; FCM registration tokens also carry ':'.
            const validToken = /^[A-Za-z0-9_:-]{20,4096}$/.test(token);
            const owner = r.pushOwners.get(deviceId);
            const app = typeof ctrl.app === 'string' && APP_ID.test(ctrl.app) ? ctrl.app : undefined;
            // Absent means every kind (phones from before per-type settings).
            const kinds: string[] | undefined = Array.isArray(ctrl.kinds)
              ? [...new Set<string>(ctrl.kinds.filter((k: unknown) => typeof k === 'string' && PUSH_KINDS.has(k)))]
              : undefined;
            const badgeRooms = Array.isArray(ctrl.badgeRooms) && ctrl.badgeRooms.length <= 64 &&
              ctrl.badgeRooms.every((code: unknown) => typeof code === 'string' && code.length > 0 && code.length <= 256)
              ? [...new Set<string>(ctrl.badgeRooms)].sort() : undefined;
            if (validDevice && validToken && platform && (!owner || owner === cid)) {
              const previous = r.pushTokens.get(deviceId);
              r.pushOwners.set(deviceId, cid);
              r.pushTokens.set(deviceId, {
                token: platform === 'ios' ? token.toLowerCase() : token,
                platform,
                ...(app ? { app } : {}),
                ...(kinds ? { kinds } : {}),
                ...(badgeRooms ? { badgeRooms } : {}),
              });
              const current = r.pushTokens.get(deviceId)!;
              if (previous?.needs && previous.platform === current.platform && targetKey(previous) === targetKey(current)) {
                current.needs = previous.needs;
              }
              if (current.platform === 'ios') sendCurrentBadge(current);
              if (previous?.platform === 'ios' && targetKey(previous) !== targetKey(current)) sendCurrentBadge(previous);
              // No badge (not even zero) until snapshots and the full membership agree.
              // So the phone's *Send a test notification* can say which path it took.
              safeSend(socket, { type: 'push-registered', delivers: pushSender.delivers ? pushSender.delivers(platform) : pushSender.enabled });
            }
            return;
          }
          if (ctrl?.type === 'register-card') {
            const deviceId = typeof ctrl.deviceId === 'string' && DEVICE_ID.test(ctrl.deviceId) ? ctrl.deviceId : '';
            const level = ctrl.level === 'none' || CARD_LEVELS.has(ctrl.level) ? (ctrl.level as CardLevel | 'none') : '';
            const token = (v: unknown) => (typeof v === 'string' && ACTIVITY_TOKEN.test(v) ? v : undefined);
            const owner = r.pushOwners.get(deviceId);
            if (!deviceId || !level || (owner && owner !== cid)) return;
            if ((ctrl.token !== undefined && !token(ctrl.token)) || (ctrl.startToken !== undefined && !token(ctrl.startToken))) return;
            r.pushOwners.set(deviceId, cid);
            if (level === 'none' || (!ctrl.token && !ctrl.startToken)) {
              r.cards.delete(deviceId);
              return;
            }
            if (!r.cards.has(deviceId) && r.cards.size >= MAX_CARDS) return;
            // Capped so a start's attributes keep the payload under 4 KB.
            const name = (v: unknown) => capBytes(v, 64);
            const app = typeof ctrl.app === 'string' && APP_ID.test(ctrl.app) ? ctrl.app : undefined;
            r.cards.set(deviceId, {
              ...(token(ctrl.token) ? { token: ctrl.token } : {}),
              ...(token(ctrl.startToken) ? { startToken: ctrl.startToken } : {}),
              level,
              computerId: name(ctrl.computerId),
              computerName: name(ctrl.computerName),
              ...(app ? { app } : {}),
            });
            return;
          }
          if (ctrl?.type === 'register-activity') {
            const deviceId = typeof ctrl.deviceId === 'string' ? ctrl.deviceId : '';
            const token = typeof ctrl.token === 'string' ? ctrl.token : '';
            const tag = typeof ctrl.tag === 'string' ? ctrl.tag : '';
            const app = typeof ctrl.app === 'string' && APP_ID.test(ctrl.app) ? ctrl.app : undefined;
            const valid =
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId) &&
              /^[0-9a-f]{32}$/.test(tag) &&
              /^[0-9a-fA-F]{20,512}$/.test(token);
            const owner = r.pushOwners.get(deviceId);
            if (valid && (!owner || owner === cid)) {
              r.pushOwners.set(deviceId, cid);
              const now = Date.now();
              for (const [t, devices] of r.activities) {
                for (const [d, a] of devices) if (now - a.at > ACTIVITY_TTL_MS) devices.delete(d);
                if (devices.size === 0) r.activities.delete(t);
              }
              if (!r.activities.has(tag) && r.activities.size >= MAX_ACTIVITIES) {
                const oldest = r.activities.keys().next().value;
                if (oldest !== undefined) r.activities.delete(oldest);
              }
              const devices = r.activities.get(tag) ?? new Map();
              devices.set(deviceId, { token, at: now, ...(app ? { app } : {}) });
              r.activities.set(tag, devices);
            }
            return;
          }
          if (r.agent) safeSend(r.agent, { type: 'c', cid, data: s });
          else safeSend(socket, { type: 'agent-offline' });
          return true;
        }, () => publish(code));
        socket.on('close', () => {
          r.clients.delete(cid);
          r.welcomed.delete(cid);
          for (const [deviceId, owner] of r.pushOwners) {
            if (owner === cid) r.pushOwners.delete(deviceId);
          }
          if (r.agent) safeSend(r.agent, { type: 'client-close', cid });
          cleanup(code);
        });
      }
    });
  });

  // The account channel (decision 0116). Only a relay with a ticket key has one.
  const accounts = new Map<string, Map<any, Member>>();
  const online = (members: Map<any, Member>, dev: string) => [...members.values()].some((m) => m.dev === dev);
  const roster = (members: Map<any, Member>) => {
    const seen = new Map<string, DeviceKind>();
    for (const m of members.values()) if (!seen.has(m.dev)) seen.set(m.dev, m.kind);
    return seen;
  };
  /** Every device of the account online on any machine. */
  const everyone = (acct: string) =>
    [...new Map([...(peers?.devices(acct) ?? []), ...roster(accounts.get(acct) ?? new Map())])].map(([dev, kind]) => ({ dev, kind }));
  /** To the account's sockets on this machine, except one device's. */
  const toAccount = (acct: string, except: string, frame: object) => {
    for (const m of accounts.get(acct)?.values() ?? []) if (m.dev !== except) safeSend(m.socket, frame);
  };
  if (opts.ticketKey) {
    app.register(async () => {
      app.get('/account', { websocket: true }, (socket: any, req) => {
        watch(socket);
        // `maxFrameBytes` is for sealed frames: count what arrives before a ticket, so nobody without one fills memory.
        let early = 0;
        const count = (chunk: Buffer) => {
          early += chunk.length;
          if (early > MAX_PRE_AUTH_BYTES) socket.terminate();
        };
        req.raw.socket.on('data', count);
        const bucket: Bucket = { tokens: limits.rateBurst, last: Date.now() };
        let me: Member | null = null;
        let acct = '';
        const waiting = setTimeout(() => {
          if (!me) socket.close(4003, 'authenticate first');
        }, AUTH_WAIT_MS);
        const members = () => accounts.get(acct);
        onFrame(socket, (data) => {
          if (!allow(bucket, limits)) return;
          const ctrl = controlFrame(data.toString());
          if (!ctrl) return;
          if (!me) {
            const t = ctrl.type === 'auth' ? ticketFor(ctrl.access, 'account') : null;
            if (!t) {
              socket.close(4003, 'Nekko Cloud Relay ticket refused');
              return;
            }
            const kind: DeviceKind = ctrl.kind === 'phone' ? 'phone' : 'computer';
            let group = accounts.get(t.acct);
            if (!group) {
              if (accounts.size >= limits.maxRooms) {
                socket.close(1013, 'relay full');
                return;
              }
              group = new Map();
              accounts.set(t.acct, group);
            }
            if (group.size >= MAX_ACCOUNT_SOCKETS) {
              socket.close(1013, 'too many devices');
              return;
            }
            clearTimeout(waiting);
            req.raw.socket.off('data', count);
            acct = t.acct;
            const first = !online(group, t.dev);
            me = { socket, dev: t.dev, kind, exp: t.exp, timer: atExpiry(t.exp, () => socket.close(4003, 'Nekko Cloud Relay ticket expired')) };
            group.set(socket, me);
            safeSend(socket, { type: 'ready', dev: me.dev, expiresAt: new Date(t.exp * 1000).toISOString(), devices: everyone(acct) });
            if (first) {
              if (!peers?.devices(acct).has(t.dev)) toAccount(acct, t.dev, { type: 'presence', dev: t.dev, kind, online: true });
              tellPeers({ t: 'dev', acct, dev: t.dev, kind, online: true });
            }
            return;
          }
          switch (ctrl.type) {
            case 'access': {
              const t = ticketFor(ctrl.access, 'account');
              if (!t || t.acct !== acct || t.dev !== me.dev) {
                safeSend(socket, { type: 'access-denied' });
                return;
              }
              clearTimeout(me.timer);
              me.exp = t.exp;
              me.timer = atExpiry(t.exp, () => socket.close(4003, 'Nekko Cloud Relay ticket expired'));
              safeSend(socket, { type: 'access-ok', expiresAt: new Date(t.exp * 1000).toISOString() });
              return;
            }
            case 'nudge': {
              if (typeof ctrl.topic !== 'string' || !NUDGE_TOPICS.has(ctrl.topic)) return;
              const rev = Number.isSafeInteger(ctrl.rev) && ctrl.rev >= 0 ? { rev: ctrl.rev } : {};
              toAccount(acct, me.dev, { type: 'nudge', topic: ctrl.topic, ...rev, from: me.dev });
              if (peers?.devices(acct).size) tellPeers({ t: 'nudge', acct, topic: ctrl.topic, ...rev, from: me.dev });
              return;
            }
            case 'signal': {
              if (typeof ctrl.to !== 'string' || typeof ctrl.data !== 'string' || Buffer.byteLength(ctrl.data) > MAX_SIGNAL_BYTES) return;
              if (ctrl.to === me.dev) return;
              for (const m of members()?.values() ?? []) if (m.dev === ctrl.to) safeSend(m.socket, { type: 'signal', from: me.dev, data: ctrl.data });
              if (peers?.devices(acct).has(ctrl.to)) tellPeers({ t: 'signal', acct, to: ctrl.to, from: me.dev, data: ctrl.data });
              return;
            }
            default:
              return;
          }
        });
        socket.on('close', () => {
          clearTimeout(waiting);
          if (!me) return;
          clearTimeout(me.timer);
          const group = members();
          group?.delete(socket);
          if (group && !online(group, me.dev)) {
            tellPeers({ t: 'dev', acct, dev: me.dev, kind: me.kind, online: false });
            if (!peers?.devices(acct).has(me.dev)) toAccount(acct, me.dev, { type: 'presence', dev: me.dev, kind: me.kind, online: false });
          }
          if (group?.size === 0) accounts.delete(acct);
        });
      });
    });
  }

  // The other machines of this relay (peers.ts).
  const peers = opts.peers ? new Peers(opts.peers, {
    device: (acct, dev, kind, on) => {
      // Still, or already, online through this machine or a third one: no news.
      if (online(accounts.get(acct) ?? new Map(), dev) || (!on && peers!.devices(acct).has(dev))) return;
      toAccount(acct, dev, { type: 'presence', dev, kind, online: on });
    },
    nudge: ({ acct, topic, rev, from }) => toAccount(acct, from, { type: 'nudge', topic, ...(rev === undefined ? {} : { rev }), from }),
    signal: ({ acct, to, from, data }) => {
      for (const m of accounts.get(acct)?.values() ?? []) if (m.dev === to) safeSend(m.socket, { type: 'signal', from, data });
    },
    // The machines lost each other for a while and the computer came back on the other one: phones waiting here dial again and are taken there.
    agentElsewhere: (code) => {
      const r = rooms.get(code);
      if (!r?.keyHash || r.agent) return;
      rooms.delete(code);
      for (const c of r.clients.values()) c.close(1012, 'room moved');
      publish(code);
    },
  }) : null;
  if (opts.peers) {
    const want = sha256(`Bearer ${opts.peers.secret}`);
    app.register(async () => {
      app.get('/peer', {
        websocket: true,
        preValidation: async (req, reply) => {
          // Fly's proxy names the client on everything from outside; the machines dial each other directly.
          if (req.headers['fly-client-ip'] || !hashEq(sha256(req.headers.authorization ?? ''), want)) return reply.code(404).send({ error: 'not found' });
        },
      }, (socket: any) => {
        watch(socket);
        safeSend(socket, {
          t: 'state',
          rooms: [...rooms.keys()].flatMap((code) => { const f = facts(code); return f ? [[code, f]] : []; }),
          accounts: [...accounts].map(([acct, group]) => [acct, [...roster(group)]]),
        } as PeerMessage);
        listeners.add(socket);
        socket.on('close', () => listeners.delete(socket));
      });
    });
    const beat = setInterval(() => tellPeers({ t: 'beat' }), peers!.beatMs);
    beat.unref();
    app.addHook('onClose', async () => { clearInterval(beat); peers!.stop(); });
  }

  // Internal presence, for the Cloud API only: who of these accounts is online. Content-free:
  // device ids only, from the same map the account channel already keeps. Off without a secret.
  const presenceSecret = opts.presenceSecret;
  if (presenceSecret) {
    const want = sha256(presenceSecret);
    app.get('/presence', async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const auth = req.headers.authorization;
      const given = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : '';
      // Digests of equal length, so the compare takes the same time whatever was sent.
      if (!hashEq(sha256(given), want)) return reply.code(401).send({ error: 'unauthorized' });
      const raw = (req.query as Record<string, unknown>).acct;
      const asked = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
      if (asked.length > MAX_PRESENCE_ACCOUNTS) return reply.code(400).send({ error: `at most ${MAX_PRESENCE_ACCOUNTS} acct` });
      const online: Record<string, string[]> = {};
      for (const acct of asked) {
        if (typeof acct !== 'string' || acct.length === 0 || acct.length > 128) return reply.code(400).send({ error: 'bad acct' });
        const devs = everyone(acct).map((d) => d.dev);
        if (devs.length) online[acct] = devs;
      }
      return { online };
    });
  }

  // Room presence, for a paired phone: is this room's computer connected right now? The phone asks
  // while it dials the computer's direct addresses, so an offline computer shows as offline at once
  // instead of after those dials time out. The credential is the one a client joins the room with
  // (`relayAuth` of the pairing secret), sent in a header so it stays out of access logs. A room the
  // relay doesn't hold is offline; a held room with another key is 401, as the socket's close says.
  // Answers one boolean: no device counts, routes or times.
  app.get('/room-presence', { preValidation: toRoomsMachine }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const code = (req.query as Record<string, unknown>).room;
    const key = req.headers['x-nekko-room-key'];
    if (typeof code !== 'string' || !code || code.length > 256 || typeof key !== 'string' || !key) {
      return reply.code(400).send({ error: 'room + x-nekko-room-key required' });
    }
    const r = rooms.get(code);
    if (!r?.keyHash) return { online: false };
    if (!hashEq(r.keyHash, sha256(key))) return reply.code(401).send({ error: 'bad pairing key' });
    return { online: r.agent !== null };
  });

  // The website's status page (nekkoagent.com/status) reads this from the
  // visitor's browser, so the website may read the answer.
  app.get('/healthz', async (req, reply) => {
    if (req.headers.origin && STATUS_PAGE_ORIGINS.has(req.headers.origin)) {
      reply.header('access-control-allow-origin', req.headers.origin).header('vary', 'Origin');
    }
    return { ok: true, rooms: rooms.size, ...(opts.ticketKey ? { accounts: accounts.size } : {}) };
  });

  return { app, rooms, accounts, peers };
}

function safeSend(socket: any, obj: unknown) {
  try {
    socket.send(JSON.stringify(obj));
  } catch {
    /* socket closing */
  }
}
