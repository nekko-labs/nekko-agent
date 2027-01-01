import * as Y from 'yjs';

/**
 * Editing a shared file together (#2751): the client half of docs/library-live-protocol.md, used
 * by the app and by the shared file's web page. It keeps the text as a Yjs document, seals every
 * frame with a key made from the link's own key, and talks to a room in Nekko Cloud that passes
 * frames on without being able to read them.
 *
 * Not in the package's index, so only what edits together loads Yjs.
 */

const utf8 = new TextEncoder();
const LINEAGE = 16;
const NONCE = 12;

export const toB64url = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const fromB64url = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const same = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/** `doc` frames change the text (seed, update, snapshot); `cursor` frames say where someone is. */
export type SealedKind = 'doc' | 'cursor';
export interface LiveCipher {
  seal(kind: SealedKind, epoch: string, plain: Uint8Array, nonce?: Uint8Array<ArrayBuffer>): Promise<string>;
  open(kind: SealedKind, epoch: string, data: string): Promise<Uint8Array<ArrayBuffer>>;
}

/** The room's key, from the 32-byte key in the link. The associated data ties a frame to its share, room and kind. */
export async function liveCipher(share: string, linkKey: string): Promise<LiveCipher> {
  const base = await crypto.subtle.importKey('raw', fromB64url(linkKey), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: utf8.encode(share), info: utf8.encode('nekko-live-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const bound = (kind: SealedKind, epoch: string) => utf8.encode(`nekko-live-v1:${kind}:${share}:${epoch}`);
  return {
    async seal(kind, epoch, plain, nonce = random(NONCE)) {
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: bound(kind, epoch) }, key, plain as Uint8Array<ArrayBuffer>));
      const out = new Uint8Array(NONCE + sealed.length);
      out.set(nonce);
      out.set(sealed, NONCE);
      return toB64url(out);
    },
    async open(kind, epoch, data) {
      const raw = fromB64url(data);
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, NONCE), additionalData: bound(kind, epoch) }, key, raw.slice(NONCE)));
    },
  };
}

export interface LivePeer { id: string; person: string; name: string; role: 'viewer' | 'editor' }
/** Where someone is in the text now, and when they last moved there. */
export interface LiveCursor { peer: LivePeer; anchor: number; head: number; at: number }
/**
 * `waiting`: connected, and nobody who can edit has opened the text yet (a viewer sees the saved
 * version). `offline`: trying again. `ended`: over, for the reason in `ended`.
 */
export type LiveStatus = 'connecting' | 'waiting' | 'live' | 'offline' | 'ended';
export type LiveEnd = 'off' | 'gone' | 'denied' | 'sign-in' | 'too-large' | 'error' | 'left';
export type LiveEvent =
  | { kind: 'text'; from: 'me' | 'others' }
  | { kind: 'people' } | { kind: 'cursors' } | { kind: 'status' } | { kind: 'role' }
  /** A new version is stored in Nekko Cloud; `live` when it was saved from this room. */
  | { kind: 'saved'; revision: number; live: boolean }
  /** What this side typed while away and the room's text changed the same lines; `theirs` is the room's, whole. */
  | { kind: 'conflict'; theirs: string };

export interface LiveTicket { ticket: string; url: string; protocol: string }
/** Thrown by `connect` with the service's answer. */
export class LiveRefused extends Error {
  constructor(readonly status: number) { super(`live editing answered ${status}`); }
}

export interface LiveOptions {
  share: string;
  key: string;
  /** This side's text now, with `\n` line endings, and the saved version it started from. */
  text: string;
  base: string;
  /** `POST /v1/s/:id/live`; throws LiveRefused for an answer that isn't a ticket. */
  connect(resume: { epoch: string; seq: number } | null): Promise<LiveTicket>;
  merge?(base: string, mine: string, theirs: string): { text: string; conflict: boolean };
  on(event: LiveEvent): void;
  /** Tests: the waits between tries, and before edits are sent. */
  retryMs?: number;
  batchMs?: number;
}

const ENDS: Record<number, LiveEnd> = { 4404: 'off', 4410: 'gone', 4403: 'denied', 4400: 'error', 404: 'off', 410: 'gone', 403: 'denied', 401: 'sign-in' };
const SILENT_MS = 60_000;
const CURSOR_MS = 60;

/** The one changed stretch between two texts, never splitting a surrogate pair. */
export function changed(before: string, after: string): { at: number; remove: number; insert: string } | null {
  if (before === after) return null;
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const high = (s: string, i: number) => i >= 0 && s.charCodeAt(i) >= 0xd800 && s.charCodeAt(i) < 0xdc00;
  if (head > 0 && high(before, head - 1)) head--;
  if (tail > 0 && (high(before, before.length - tail - 1) || high(after, after.length - tail - 1))) tail--;
  return { at: head, remove: before.length - tail - head, insert: after.slice(head, after.length - tail) };
}

export class LiveShare {
  status: LiveStatus = 'connecting';
  ended: LiveEnd | null = null;
  role: 'viewer' | 'editor' = 'viewer';
  me = '';
  keeper = '';
  peers: LivePeer[] = [];
  /** The newest stored version the room has told this side about. */
  revision = 0;

  private cipher: Promise<LiveCipher>;
  private doc: Y.Doc | null = null;
  private lineage: Uint8Array | null = null;
  private undoer: Y.UndoManager | null = null;
  /** The text while there is no document yet. */
  private loose: string;
  /** The text both sides last had, to merge from when this side meets a room with other history. */
  private agreed: string;

  private socket: WebSocket | null = null;
  /** The room, for the save that says it came from here. */
  epoch = '';
  private seq = 0;
  private roomLineage: Uint8Array | null = null;
  /** Doc frames that came before `ready`. */
  private replay: Uint8Array[] | null = null;
  private seeding = false;
  private nextId = 1;
  private sent = new Map<number, Uint8Array>();
  private outbox: Uint8Array[] = [];
  private incoming: Promise<unknown> = Promise.resolve();
  private outgoing: Promise<unknown> = Promise.resolve();
  private places = new Map<string, { a: Y.RelativePosition; h: Y.RelativePosition; at: number }>();
  private selection: { anchor: number; head: number } | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private cursorTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private quiet: ReturnType<typeof setInterval> | undefined;
  private heardAt = 0;
  private tries = 0;

  constructor(private readonly o: LiveOptions) {
    this.loose = o.text;
    this.agreed = o.base;
    this.cipher = liveCipher(o.share, o.key);
    this.cipher.catch(() => {});
    void this.open();
  }

  get text(): string { return this.doc ? this.doc.getText('text').toString() : this.loose; }
  /** Whether everything typed here has reached the room. */
  get settled(): boolean { return this.status === 'live' && this.given; }
  /** Whether the room has everything typed here, connected or not. */
  get given(): boolean { return !!this.doc && !this.sent.size && !this.outbox.length && !this.seeding; }
  get isKeeper(): boolean { return this.status === 'live' && !!this.me && this.keeper === this.me; }

  /** The text box's new contents. */
  edit(next: string): void {
    if (this.role !== 'editor' && this.doc) return;
    const change = changed(this.text, next);
    if (!change) return;
    if (!this.doc) { this.loose = next; return; }
    const text = this.doc.getText('text');
    this.doc.transact(() => {
      if (change.remove) text.delete(change.at, change.remove);
      if (change.insert) text.insert(change.at, change.insert);
    }, this);
  }
  /** Takes back only what was typed here, never someone else's words. */
  undo(): boolean { return !!(this.role === 'editor' && this.undoer?.undo()); }
  get steps(): { undo: number; redo: number } { return { undo: this.undoer?.undoStack.length ?? 0, redo: this.undoer?.redoStack.length ?? 0 }; }
  redo(): boolean { return !!(this.role === 'editor' && this.undoer?.redo()); }

  select(anchor: number, head: number): void {
    this.selection = { anchor, head };
    if (!this.cursorTimer) this.cursorTimer = setTimeout(() => { this.cursorTimer = undefined; this.sendCursor(); }, CURSOR_MS);
  }
  get cursors(): LiveCursor[] {
    if (!this.doc) return [];
    const out: LiveCursor[] = [];
    for (const [id, place] of this.places) {
      const peer = this.peers.find((p) => p.id === id);
      const a = peer && Y.createAbsolutePositionFromRelativePosition(place.a, this.doc);
      const h = peer && Y.createAbsolutePositionFromRelativePosition(place.h, this.doc);
      if (peer && a && h) out.push({ peer, anchor: a.index, head: h.index, at: place.at });
    }
    return out;
  }

  /** Leaves, after sending what is still waiting. */
  async leave(): Promise<void> {
    if (this.status === 'ended') return;
    this.flush();
    await this.outgoing.catch(() => {});
    this.end('left');
  }
  /** Tries again now, for a computer that just woke or came back online. */
  retry(): void {
    if (this.status !== 'offline') return;
    clearTimeout(this.retryTimer);
    void this.open();
  }

  private set(status: LiveStatus) {
    if (this.status === status) return;
    this.status = status;
    this.o.on({ kind: 'status' });
  }
  private end(why: LiveEnd) {
    if (this.status === 'ended') return;
    this.ended = why;
    this.disconnect();
    clearTimeout(this.retryTimer);
    clearTimeout(this.cursorTimer);
    this.peers = [];
    this.places.clear();
    this.set('ended');
  }

  private async open() {
    this.set(this.tries ? 'offline' : 'connecting');
    try {
      const t = await this.o.connect(this.epoch ? { epoch: this.epoch, seq: this.seq } : null);
      if (this.ended) return;
      const socket = new WebSocket(t.url, [t.protocol, `ticket.${t.ticket}`]);
      this.socket = socket;
      this.heardAt = Date.now();
      this.quiet = setInterval(() => { if (Date.now() - this.heardAt > SILENT_MS) this.lost(socket, 0); }, SILENT_MS / 4);
      socket.onmessage = (e) => {
        this.heardAt = Date.now();
        this.incoming = this.incoming.then(() => (this.socket === socket ? this.hear(socket, String(e.data)) : undefined)).catch(() => {});
      };
      // What arrived before the close is read first: it may say why.
      socket.onclose = (e) => { this.incoming = this.incoming.then(() => this.lost(socket, e.code)); };
    } catch (e) {
      const why = e instanceof LiveRefused ? ENDS[e.status] : undefined;
      if (why) this.end(why); else this.again();
    }
  }
  private lost(socket: WebSocket, code: number) {
    if (this.socket !== socket) return;
    this.disconnect();
    if (this.ended) return;
    if (ENDS[code]) return this.end(ENDS[code]);
    this.again();
  }
  private disconnect() {
    const socket = this.socket;
    this.socket = null;
    clearInterval(this.quiet);
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    socket?.close();
    // Not acknowledged is not sent. Applying one twice changes nothing.
    this.outbox = [...this.sent.values(), ...this.outbox];
    this.sent.clear();
    this.seeding = false;
    this.replay = null;
  }
  private again() {
    if (this.ended) return;
    const wait = Math.min(30_000, (this.o.retryMs ?? 1_000) * 2 ** Math.min(this.tries, 5));
    this.tries++;
    this.set('offline');
    this.retryTimer = setTimeout(() => void this.open(), wait * (0.75 + Math.random() / 2));
  }

  private send(socket: WebSocket | null, message: object) {
    if (socket && socket === this.socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }
  /** Seals and sends in order; dropped when the connection it was meant for is gone. */
  private seal(kind: SealedKind, plain: Uint8Array, message: (data: string) => object) {
    const { socket, epoch } = this;
    this.outgoing = this.outgoing.then(async () => this.send(socket, message(await (await this.cipher).seal(kind, epoch, plain)))).catch(() => {});
  }
  private framed(update: Uint8Array): Uint8Array {
    const out = new Uint8Array(LINEAGE + update.length);
    out.set(this.lineage!);
    out.set(update, LINEAGE);
    return out;
  }

  private async hear(socket: WebSocket, raw: string) {
    let f: { t?: string; [k: string]: unknown };
    try { f = JSON.parse(raw); } catch { return; }
    switch (f.t) {
      case 'welcome':
        if (f.epoch !== this.epoch) { this.roomLineage = null; this.seq = 0; }
        this.epoch = String(f.epoch);
        this.me = String(f.me);
        this.role = f.role === 'editor' ? 'editor' : 'viewer';
        this.revision = Number(f.revision) || this.revision;
        if (!f.resumed) { this.roomLineage = null; this.seq = 0; }
        this.replay = [];
        this.meet(f);
        this.o.on({ kind: 'role' });
        return;
      case 'peers': return this.meet(f);
      case 'update': {
        this.seq = Math.max(this.seq, Number(f.seq) || 0);
        // One bad frame is one person's broken app: skipped, and the room goes on.
        const plain = await (await this.cipher).open('doc', this.epoch, String(f.data)).catch(() => null);
        if (!plain || plain.length <= LINEAGE || this.socket !== socket) return;
        if (this.replay) this.replay.push(plain); else this.take([plain]);
        return;
      }
      case 'ready': return this.ready(Number(f.seq) || 0);
      case 'cursor': {
        const from = String(f.from);
        const plain = await (await this.cipher).open('cursor', this.epoch, String(f.data)).catch(() => null);
        if (!plain || this.socket !== socket) return;
        try {
          const { a, h } = JSON.parse(new TextDecoder().decode(plain)) as { a: string; h: string };
          this.places.set(from, { a: Y.decodeRelativePosition(fromB64url(a)), h: Y.decodeRelativePosition(fromB64url(h)), at: Date.now() });
          this.o.on({ kind: 'cursors' });
        } catch { /* not a place in this text */ }
        return;
      }
      case 'ack':
        this.sent.delete(Number(f.id));
        this.seq = Math.max(this.seq, Number(f.seq) || 0);
        if (this.seeding) { this.seeding = false; this.roomLineage = this.lineage; this.nowLive(); }
        this.agree();
        return this.flushSoon();
      case 'refused':
        this.sent.delete(Number(f.id));
        if (f.error === 'seeded') {
          // Someone else's text got in first. Same history: the room only needs what it lacks.
          this.seeding = false;
          if (same(this.lineage, this.roomLineage) && this.doc) this.queue(Y.encodeStateAsUpdate(this.doc));
          this.nowLive();
        } else if (f.error === 'too-large' || f.error === 'full') this.end('too-large');
        return;
      case 'role':
        this.role = f.role === 'editor' ? 'editor' : 'viewer';
        this.o.on({ kind: 'role' });
        if (this.role === 'viewer' && (this.sent.size || this.outbox.length)) {
          // Words the room will never take: the listener above has seen them, and the text goes back to the room's.
          this.disconnect();
          this.outbox = [];
          this.lineage = null;
          this.epoch = '';
          void this.open();
        }
        return;
      case 'compact':
        if (this.doc && this.lineage && this.role === 'editor') {
          const [id, upto] = [this.nextId++, this.seq];
          this.seal('doc', this.framed(Y.encodeStateAsUpdate(this.doc)), (data) => ({ t: 'snapshot', id, upto, data }));
        }
        return;
      case 'saved':
        this.revision = Number(f.revision) || this.revision;
        this.o.on({ kind: 'saved', revision: this.revision, live: f.live === true });
        return;
      case 'ping': return this.send(socket, { t: 'pong' });
    }
  }

  private meet(f: { [k: string]: unknown }) {
    this.keeper = typeof f.keeper === 'string' ? f.keeper : '';
    this.peers = Array.isArray(f.peers) ? f.peers as LivePeer[] : [];
    for (const id of this.places.keys()) if (!this.peers.some((p) => p.id === id && p.role === 'editor')) this.places.delete(id);
    this.o.on({ kind: 'people' });
  }

  private ready(seq: number) {
    const frames = this.replay ?? [];
    this.replay = null;
    this.tries = 0;
    if (seq === 0) {
      if (this.role !== 'editor') return this.set('waiting');
      return this.seed();
    }
    const whole = !this.roomLineage;
    this.take(frames);
    if (whole && this.doc && same(this.lineage, this.roomLineage)) {
      // The whole log came. If it lacks something this side has, send all of it once.
      const room = new Y.Doc();
      for (const f of frames) if (same(f.subarray(0, LINEAGE), this.roomLineage)) try { Y.applyUpdate(room, f.subarray(LINEAGE)); } catch { /* skipped above too */ }
      const lacking = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(room));
      const before = room.getText('text').toString();
      Y.applyUpdate(room, lacking);
      if (this.role === 'editor' && (this.outbox.length || room.getText('text').toString() !== before)) this.outbox = [lacking];
      room.destroy();
    }
    if (this.role !== 'editor') this.outbox = [];
    this.nowLive();
  }
  private nowLive() {
    if (!this.doc) return this.set('waiting');
    this.set('live');
    this.flush();
    this.agree();
    this.sendCursor();
  }

  private seed() {
    if (!this.doc) {
      const doc = new Y.Doc();
      doc.getText('text').insert(0, this.loose);
      this.use(doc, random(LINEAGE));
    }
    this.seeding = true;
    this.outbox = [];
    const id = this.nextId++;
    const state = Y.encodeStateAsUpdate(this.doc!);
    this.sent.set(id, state);
    this.seal('doc', this.framed(state), (data) => ({ t: 'seed', id, data }));
  }

  /** Doc frames from the room, in order. */
  private take(frames: Uint8Array[]) {
    if (!frames.length) return;
    this.roomLineage ??= frames[0].slice(0, LINEAGE);
    const mine = frames.filter((f) => same(f.subarray(0, LINEAGE), this.roomLineage));
    const known = this.doc && same(this.lineage, this.roomLineage);
    const doc = known ? this.doc! : new Y.Doc();
    const before = this.text;
    doc.transact(() => {
      for (const f of mine) try { Y.applyUpdate(doc, f.subarray(LINEAGE), 'room'); } catch { /* one person's broken app */ }
    }, 'room');
    if (!known) {
      // Another history: the room's text is the text now, and what was typed here goes in on top.
      const theirs = doc.getText('text').toString();
      this.outbox = [];
      this.sent.clear();
      this.use(doc, this.roomLineage);
      const unsent = this.role === 'editor' && before !== this.agreed;
      const merged = unsent && this.o.merge ? this.o.merge(this.agreed, before, theirs) : { text: theirs, conflict: false };
      this.agreed = theirs;
      if (merged.conflict) this.o.on({ kind: 'conflict', theirs });
      if (merged.text !== theirs) this.edit(merged.text);
      if (this.status === 'waiting') this.nowLive();
      this.o.on({ kind: 'text', from: 'others' });
      return;
    }
    this.agree();
  }
  private agree() { if (!this.sent.size && !this.outbox.length) this.agreed = this.text; }

  private use(doc: Y.Doc, lineage: Uint8Array) {
    this.undoer?.destroy();
    this.doc?.destroy();
    this.doc = doc;
    this.lineage = lineage;
    this.places.clear();
    const text = doc.getText('text');
    this.undoer = new Y.UndoManager(text, { trackedOrigins: new Set([this]) });
    doc.on('update', (update: Uint8Array, origin: unknown) => { if (origin !== 'room') this.queue(update); });
    text.observe((e) => this.o.on({ kind: 'text', from: e.transaction.origin === this ? 'me' : 'others' }));
  }

  private queue(update: Uint8Array) {
    this.outbox.push(update);
    this.flushSoon();
  }
  private flushSoon() {
    if (this.outbox.length && !this.flushTimer) this.flushTimer = setTimeout(() => { this.flushTimer = undefined; this.flush(); }, this.o.batchMs ?? 40);
  }
  private flush() {
    if (!this.outbox.length || this.seeding || this.replay || this.role !== 'editor' || !this.doc || !same(this.lineage, this.roomLineage) || this.socket?.readyState !== WebSocket.OPEN) return;
    const update = this.outbox.length === 1 ? this.outbox[0] : Y.mergeUpdates(this.outbox);
    this.outbox = [];
    const id = this.nextId++;
    this.sent.set(id, update);
    this.seal('doc', this.framed(update), (data) => ({ t: 'update', id, data }));
  }
  private sendCursor() {
    if (!this.selection || !this.doc || this.status !== 'live' || this.role !== 'editor') return;
    const text = this.doc.getText('text');
    const at = (i: number) => toB64url(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, Math.min(i, text.length))));
    const plain = utf8.encode(JSON.stringify({ a: at(this.selection.anchor), h: at(this.selection.head) }));
    this.seal('cursor', plain, (data) => ({ t: 'cursor', data }));
  }
}
