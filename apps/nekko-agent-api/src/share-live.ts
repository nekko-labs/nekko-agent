import { createHash, randomBytes } from "node:crypto";
import type { WebSocket } from "@fastify/websocket";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Editing a shared file together (issue #2751): one room per share, in memory.
 *
 * The room passes sealed frames between the people in it and can open none of them: the key is
 * derived from the link's key, which never reaches this service. What the service does know is who
 * is connected, their role, and how much they send. It decides who may write, so a view-only person
 * is refused here whatever their app sends. The wire format is docs/library-live-protocol.md.
 */

export const LIVE_PROTOCOL = "nekko-live.v1";
export const LIVE_PATH = "/v1/live";

export interface LiveLimits {
  ticketMs: number;
  /** How often every connected person's access is read again, for changes this process did not make. */
  recheckMs: number;
  /** Failed rechecks in a row before a person is let go: no answer is not a yes for long. */
  recheckMisses: number;
  /** An empty room keeps its sealed log this long, so a dropped network loses nothing. */
  keepEmptyMs: number;
  pingMs: number;
  deadlineMs: number;
  perRoom: number;
  sockets: number;
  tickets: number;
  updateBytes: number;
  cursorBytes: number;
  roomBytes: number;
  totalBytes: number;
  /** Log length or size at which the keeper is asked for a snapshot. */
  compactFrames: number;
  compactBytes: number;
  /** Messages a socket may send at once, and per second after that. */
  burst: number;
  perSecond: number;
  /** Unsent bytes a slow reader may pile up. */
  backlogBytes: number;
}

// One 512 MB machine with a 500-connection limit runs all of this.
export const LIVE_LIMITS: LiveLimits = {
  ticketMs: 60_000, recheckMs: 15_000, recheckMisses: 3, keepEmptyMs: 10 * 60_000, pingMs: 25_000, deadlineMs: 55_000,
  perRoom: 32, sockets: 200, tickets: 1_000, updateBytes: 2 * 1024 * 1024, cursorBytes: 1024,
  roomBytes: 6 * 1024 * 1024, totalBytes: 48 * 1024 * 1024, compactFrames: 400, compactBytes: 3 * 1024 * 1024,
  burst: 120, perSecond: 50, backlogBytes: 8 * 1024 * 1024,
};

export type LiveRole = "viewer" | "editor";
export type LiveRefusal = "gone" | "off" | "denied" | "sign-in";
export interface LiveAccess { role: LiveRole; person: string; name: string; revision: number }
/** Whether these credentials may be in this share's room now, read fresh each time. Throws when it can't tell. */
export type LiveCheck = (share: string, authorization: string) => Promise<LiveAccess | LiveRefusal>;

export const LIVE_CLOSE = { off: 4404, gone: 4410, denied: 4403, "sign-in": 4401, ticket: 4401, bad: 4400, rate: 4429, busy: 1013 } as const;
const REFUSED = { off: [404, "not-found"], gone: [410, "no-longer-shared"], denied: [403, "no-access"], "sign-in": [401, "sign-in"] } as const;

interface Grant { share: string; authorization: string; viewOnly: boolean; until: number; resume: { epoch: string; seq: number } | null }
interface Member {
  id: string;
  socket: WebSocket;
  grant: Grant;
  access: LiveAccess | null;
  /** The last check that started; an older one that answers later is ignored. */
  check: number;
  misses: number;
  cursor: string | null;
  seen: number;
  pinged: number;
  tokens: number;
  filled: number;
}
interface Frame { seq: number; from: string; data: string }
interface Room {
  share: string;
  /** Names this log. A restarted service makes a new one, so nobody mistakes one log's numbers for another's. */
  epoch: string;
  log: Frame[];
  bytes: number;
  seq: number;
  /** Everything up to here is inside the log's first frame. */
  snapshot: number;
  compacting: boolean;
  members: Map<string, Member>;
  keeper: string | null;
  emptySince: number;
}

const DATA = /^[A-Za-z0-9_-]+$/;
const token = (n: number) => randomBytes(n).toString("base64url");
const natural = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export interface ShareLive {
  /** Read everyone's access to this share again now; resolves once anyone who lost it is out. */
  recheck(share: string): Promise<void>;
  /** A new revision is stored. `epoch` is set when it was saved from this room. */
  saved(share: string, revision: number, epoch?: unknown): void;
}

export function registerShareLive(app: FastifyInstance, check: LiveCheck, publicUrl: string, over: Partial<LiveLimits> = {}): ShareLive {
  const limits = { ...LIVE_LIMITS, ...over };
  const url = publicUrl.replace(/^http/, "ws").replace(/\/+$/, "") + LIVE_PATH;
  const grants = new Map<string, Grant>();
  const rooms = new Map<string, Room>();
  let sockets = 0;
  let total = 0;

  const send = (m: Member, message: object | string) => {
    if (m.socket.readyState !== m.socket.OPEN) return;
    // A reader that can't keep up is dropped; it comes back and picks up from its last seq.
    if (m.socket.bufferedAmount > limits.backlogBytes) return m.socket.terminate();
    m.socket.send(typeof message === "string" ? message : JSON.stringify(message));
  };
  const cast = (room: Room, message: object, except?: Member) => {
    const text = JSON.stringify(message);
    for (const m of room.members.values()) if (m.access && m !== except) send(m, text);
  };
  const people = (room: Room) => ({
    keeper: room.keeper,
    peers: [...room.members.values()].filter((m) => m.access).map((m) => ({ id: m.id, person: m.access!.person, name: m.access!.name, role: m.access!.role })),
  });
  /** The editor here longest saves the text for everyone. */
  const settle = (room: Room) => {
    const editors = [...room.members.values()].filter((m) => m.access?.role === "editor");
    if (!editors.some((m) => m.id === room.keeper)) {
      room.keeper = editors[0]?.id ?? null;
      room.compacting = false;
    }
    cast(room, { t: "peers", ...people(room) });
  };
  const drop = (room: Room) => { total -= room.bytes; rooms.delete(room.share); };
  const leave = (room: Room, m: Member) => {
    if (!room.members.delete(m.id)) return;
    if (!room.members.size) room.emptySince = Date.now();
    settle(room);
  };
  const put = (m: Member, room: Room, reason: keyof typeof LIVE_CLOSE) => {
    leave(room, m);
    m.socket.close(LIVE_CLOSE[reason], reason);
  };

  /** Read one person's access. False once they are out of the room. */
  async function admit(room: Room, m: Member): Promise<boolean> {
    const mine = ++m.check;
    let now: LiveAccess | LiveRefusal;
    try {
      now = await check(room.share, m.grant.authorization);
    } catch (e) {
      app.log.error({ err: e }, "live access check failed");
      if (mine === m.check && (++m.misses >= limits.recheckMisses || !m.access)) put(m, room, "busy");
      return room.members.has(m.id);
    }
    if (!room.members.has(m.id)) return false;
    if (typeof now === "string") {
      put(m, room, now);
      return false;
    }
    if (mine !== m.check) return true;
    m.misses = 0;
    if (m.grant.viewOnly) now.role = "viewer";
    const before = m.access;
    m.access = now;
    if (before && (before.role !== now.role || before.name !== now.name)) {
      if (now.role === "viewer") m.cursor = null;
      if (before.role !== now.role) send(m, { t: "role", role: now.role });
      settle(room);
    }
    return true;
  }

  const refuse = (m: Member, error: string, id?: unknown) => send(m, { t: "refused", error, ...(natural(id) ? { id } : {}) });

  function add(room: Room, m: Member, data: string): number | null {
    if (room.bytes + data.length > limits.roomBytes || total + data.length > limits.totalBytes) return null;
    const frame = { seq: ++room.seq, from: m.id, data };
    room.log.push(frame);
    room.bytes += data.length;
    total += data.length;
    cast(room, { t: "update", ...frame }, m);
    return frame.seq;
  }
  function askCompact(room: Room) {
    const keeper = room.keeper ? room.members.get(room.keeper) : null;
    if (!keeper || room.compacting || (room.log.length < limits.compactFrames && room.bytes < limits.compactBytes) || room.log.length < 2) return;
    room.compacting = true;
    send(keeper, { t: "compact" });
  }

  function heard(room: Room, m: Member, raw: Buffer, binary: boolean) {
    m.seen = Date.now();
    m.tokens = Math.min(limits.burst, m.tokens + (m.seen - m.filled) / 1000 * limits.perSecond);
    m.filled = m.seen;
    if (m.tokens < 1) return put(m, room, "rate");
    m.tokens--;
    let f: Record<string, unknown> | null = null;
    if (!binary) try { f = JSON.parse(raw.toString()); } catch { /* refused below */ }
    if (!f || typeof f !== "object" || Array.isArray(f)) return put(m, room, "bad");
    if (f.t === "pong") return;
    const data = f.data;
    if (typeof data !== "string" || data.length < 38 || !DATA.test(data)) return put(m, room, "bad");
    // The one place writing is decided. A viewer's app is never trusted to hold back.
    if (m.access?.role !== "editor") return refuse(m, "view-only", f.id);
    if (f.t === "cursor") {
      if (data.length > limits.cursorBytes) return put(m, room, "bad");
      m.cursor = data;
      return cast(room, { t: "cursor", from: m.id, data }, m);
    }
    if (!natural(f.id)) return put(m, room, "bad");
    if (data.length > limits.updateBytes) return refuse(m, "too-large", f.id);
    if (f.t === "seed" || f.t === "update") {
      // The first text in wins; whoever lost the race takes it up from the log.
      if (f.t === "seed" && room.seq > 0) return refuse(m, "seeded", f.id);
      if (f.t === "update" && room.seq === 0) return refuse(m, "not-seeded", f.id);
      const seq = add(room, m, data);
      if (seq === null) { refuse(m, "full", f.id); room.compacting = false; return askCompact(room); }
      send(m, { t: "ack", id: f.id, seq });
      return askCompact(room);
    }
    if (f.t === "snapshot") {
      const upto = f.upto;
      if (!natural(upto) || upto <= room.snapshot || upto > room.seq) return refuse(m, "stale", f.id);
      const rest = room.log.filter((x) => x.seq > upto);
      const bytes = data.length + rest.reduce((n, x) => n + x.data.length, 0);
      if (bytes > limits.roomBytes || total - room.bytes + bytes > limits.totalBytes) return refuse(m, "full", f.id);
      total += bytes - room.bytes;
      room.bytes = bytes;
      room.log = [{ seq: upto, from: m.id, data }, ...rest];
      room.snapshot = upto;
      room.compacting = false;
      return send(m, { t: "ack", id: f.id, seq: upto });
    }
    return put(m, room, "bad");
  }

  function welcome(room: Room, m: Member) {
    const r = m.grant.resume;
    const from = r && r.epoch === room.epoch && r.seq >= room.snapshot && r.seq <= room.seq ? r.seq : 0;
    send(m, { t: "welcome", me: m.id, epoch: room.epoch, role: m.access!.role, revision: m.access!.revision, seq: room.seq, resumed: from > 0, ...people(room) });
    for (const f of room.log) if (f.seq > from) send(m, { t: "update", ...f });
    // After this the text is current, and an editor in an empty room may seed it.
    send(m, { t: "ready", seq: room.seq });
    for (const o of room.members.values()) if (o !== m && o.cursor) send(m, { t: "cursor", from: o.id, data: o.cursor });
  }

  app.post("/v1/s/:id/live", { bodyLimit: 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "no-store");
    const share = (req.params as { id: string }).id;
    const authorization = req.headers.authorization;
    if (!authorization) return reply.code(401).send({ error: "sign-in" });
    const access = await check(share, authorization);
    if (typeof access === "string") return reply.code(REFUSED[access][0]).send({ error: REFUSED[access][1] });
    if (sockets >= limits.sockets || grants.size >= limits.tickets || (rooms.get(share)?.members.size ?? 0) >= limits.perRoom) {
      return reply.code(503).header("retry-after", "30").send({ error: "busy" });
    }
    const b = (req.body ?? {}) as { view?: unknown; resume?: { epoch?: unknown; seq?: unknown } | null };
    const resume = typeof b.resume?.epoch === "string" && natural(b.resume.seq) ? { epoch: b.resume.epoch, seq: b.resume.seq } : null;
    const ticket = token(32);
    grants.set(ticket, { share, authorization, viewOnly: b.view === true, until: Date.now() + limits.ticketMs, resume });
    return reply.code(201).send({ ticket, url, protocol: LIVE_PROTOCOL, role: b.view === true ? "viewer" : access.role });
  });

  // The ticket comes as a subprotocol: never in the URL, where a proxy or a log would keep it.
  const taken = new WeakMap<object, Grant>();
  app.get(LIVE_PATH, {
    websocket: true,
    preValidation: async (req, reply) => {
      const offered = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      const ticket = offered.find((s) => s.startsWith("ticket."))?.slice(7) ?? "";
      const grant = grants.get(ticket);
      grants.delete(ticket);
      if (offered[0] !== LIVE_PROTOCOL || !grant || grant.until <= Date.now()) return reply.code(401).send({ error: "sign-in" });
      if (sockets >= limits.sockets) return reply.code(503).send({ error: "busy" });
      taken.set(req.raw, grant);
    },
  }, (socket, req) => {
    const grant = taken.get(req.raw);
    if (!grant) return socket.close(LIVE_CLOSE.ticket, "ticket");
    let room = rooms.get(grant.share);
    if (room && room.members.size >= limits.perRoom) return socket.close(LIVE_CLOSE.busy, "busy");
    if (!room) rooms.set(grant.share, (room = { share: grant.share, epoch: token(16), log: [], bytes: 0, seq: 0, snapshot: 0, compacting: false, members: new Map(), keeper: null, emptySince: 0 }));
    const here = room;
    const now = Date.now();
    const m: Member = { id: token(6), socket, grant, access: null, check: 0, misses: 0, cursor: null, seen: now, pinged: now, tokens: limits.burst, filled: now };
    sockets++;
    // In the room before the check, so access taken away while it runs is checked again too.
    here.members.set(m.id, m);
    socket.on("close", () => { sockets--; leave(here, m); });
    socket.on("error", () => socket.terminate());
    socket.on("pong", () => { m.seen = Date.now(); });
    // Nothing may be said before the welcome, so anything early is a broken client.
    socket.on("message", (data: Buffer, binary: boolean) => {
      if (!here.members.has(m.id)) return;
      if (!m.access) return put(m, here, "bad");
      heard(here, m, data, binary);
    });
    void admit(here, m).then((ok) => {
      if (!ok || !m.access) return;
      if (!here.keeper && m.access.role === "editor") here.keeper = m.id;
      welcome(here, m);
      settle(here);
    }).catch((e) => { req.log.error({ err: e }, "live join failed"); put(m, here, "busy"); });
  });

  const recheck = async (share: string) => {
    const room = rooms.get(share);
    if (room) await Promise.all([...room.members.values()].map((m) => admit(room, m)));
  };
  let checking = false;
  const recheckAll = async () => {
    if (checking) return;
    checking = true;
    // One room at a time: the database is shared with everything else.
    try { for (const share of [...rooms.keys()]) await recheck(share); } finally { checking = false; }
  };
  const recheckTimer = setInterval(() => void recheckAll(), limits.recheckMs);
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, g] of grants) if (g.until <= now) grants.delete(key);
    for (const room of [...rooms.values()]) {
      if (!room.members.size && now - room.emptySince >= limits.keepEmptyMs) { drop(room); continue; }
      for (const m of [...room.members.values()]) {
        if (now - m.seen > limits.deadlineMs) { m.socket.terminate(); leave(room, m); }
        else if (now - m.pinged >= limits.pingMs) {
          m.pinged = now;
          // Browsers never show a protocol ping; the text one lets a page notice a dead connection.
          try { m.socket.ping(); send(m, { t: "ping" }); } catch { /* closing */ }
        }
      }
    }
  }, Math.min(5_000, limits.pingMs));
  recheckTimer.unref();
  sweep.unref();
  app.addHook("onClose", async () => { clearInterval(recheckTimer); clearInterval(sweep); });

  return {
    recheck,
    saved(share, revision, epoch) {
      const room = rooms.get(share);
      if (room) cast(room, { t: "saved", revision, live: epoch === room.epoch });
    },
  };
}

/** A person's mark inside one share: the same on every connection, and no use outside it. */
export const personMark = (share: string, id: string) => createHash("sha256").update(`live:${share}:${id}`).digest("base64url").slice(0, 10);
