/**
 * One open file being edited together (#2751): the live room's text, the file on this computer, and
 * the versions stored in Nekko Cloud, kept in step. While it runs the ordinary sending of the share
 * waits (shareService's holdForLive). One editor's app, the keeper, saves versions for everyone.
 *
 * Nothing here runs unless Nekko Cloud hands out a ticket, which it does only while
 * `library-multiplayer` is on for the file's owner.
 */
import { changed, LiveRefused, LiveShare, type LiveCursor, type LivePeer, type LiveTicket } from './liveShare.js';
import { openSealed } from './shareCrypto.js';
import { keepSharedEdit, noteCopyStored, sendSharedEditSoon, syncSharedEdit } from './sharedEdit.js';
import { holdForLive, isSharedText, liveLock, noteStored, refreshShare, refreshSharesSoon, sealAgain, sharedType } from './shareService.js';
import type { Sealed } from './sharedLinkOpen.js';
import { followEdit, lineEndingsLike, mergeText } from './textMerge.js';

/** The file is written this long after the last change, from anyone. */
const DISK_MS = 900;
/** The keeper stores a version once changes pause this long, and at least this often while they don't: each is kept for 30 days. */
const STORE_IDLE_MS = 10_000;
const STORE_MAX_MS = 60_000;
/** Without a room this long, ordinary saving takes over: a network may let requests through and not this. */
const LOST_MS = 60_000;
const lf = (s: string) => s.replace(/\r\n/g, '\n');
const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Where a live file's text goes besides the room. */
export interface LiveStore {
  ticket(body: object): Promise<LiveTicket>;
  /** Sends what is unsent and takes in the newest version, so everyone starts from the same one. False when that needs a person's choice. */
  prepare(): Promise<boolean>;
  /** The file on this computer; null when it can't be read whole. */
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  newest(): Promise<{ revision: number; text: string }>;
  /** Stores a new version on top of `revision` and answers its number; throws `conflict` when there is a newer one. */
  store(text: string, revision: number, epoch: string): Promise<number>;
  /** Remembers which version this computer last matched. */
  stored(revision: number, text: string): Promise<void>;
  /** The ordinary sending takes over again. */
  resume(): void;
}

/** The engine's words for an answer from Nekko Cloud, back to its status. */
function refusal(e: unknown): unknown {
  const m = words(e);
  if (/no-longer-shared/.test(m)) return new LiveRefused(410);
  if (/no-access/.test(m)) return new LiveRefused(403);
  if (/not-found/.test(m)) return new LiveRefused(404);
  if (/sign in|sign-in|signed out|unauthenticated/i.test(m)) return new LiveRefused(401);
  return e;
}
const cloud = <T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => window.nekko.cloudApi(method, path, body) as Promise<T>;

function storeFor(id: string, key: string, path: string): Omit<LiveStore, 'prepare' | 'write' | 'stored' | 'resume'> {
  const name = path.split(/[\\/]/).pop()!;
  const read = async () => {
    const f = await window.nekko.readFile(path);
    return f.binary || f.truncated ? null : f.content;
  };
  return {
    ticket: (body) => cloud<LiveTicket>('POST', `/v1/s/${id}/live`, body).catch((e) => { throw refusal(e); }),
    read,
    async newest() {
      const s = await cloud<Sealed>('GET', `/v1/s/${id}`);
      return { revision: s.revision ?? 0, text: new TextDecoder().decode((await openSealed(s.blob, key)).bytes) };
    },
    async store(text, revision, epoch) {
      const blob = await sealAgain({ name, type: sharedType(name), bytes: new TextEncoder().encode(text) }, key);
      return (await cloud<{ revision: number }>('PUT', `/v1/shares/${id}`, { blob, revision, live: epoch })).revision;
    },
  };
}
/** A file this computer shared. */
export const ownStore = (path: string, share: { id: string; key: string }): LiveStore => ({
  ...storeFor(share.id, share.key, path),
  prepare: async () => { const { revision } = await cloud<{ revision: number }>('GET', `/v1/shares/${share.id}`); return !!await refreshShare(path, revision); },
  write: async (text) => { await window.nekko.writeFile(path, text); },
  stored: (revision, text) => noteStored(path, revision, text),
  resume: () => refreshSharesSoon(0),
});
/** A copy of a file someone shared with you. */
export const copyStore = (path: string, share: { id: string; key: string }): LiveStore => ({
  ...storeFor(share.id, share.key, path),
  prepare: async () => ['current', 'saved', 'updated'].includes((await syncSharedEdit(share.id)).state),
  write: (text) => keepSharedEdit(share.id, text),
  stored: (revision, text) => noteCopyStored(share.id, revision, text),
  resume: () => sendSharedEditSoon(share.id, 0),
});
export const canGoLive = (name: string) => isSharedText(name);

export type LiveChange =
  /** The text changed under the pane. */
  | 'text'
  /** People, carets or the connection. */
  | 'people'
  /** Live editing is over here; the pane goes back to ordinary saving. */
  | 'over'
  /** The same, for want of a connection: worth trying again in a while. */
  | 'lost'
  /** A version saved outside the room changed the same lines. The room's text was kept. */
  | 'conflict';

export interface LiveFileOptions {
  id: string;
  key: string;
  store: LiveStore;
  /** False for someone who may only look: nothing is written or stored. */
  writes: boolean;
  /** What the pane shows now, which may be ahead of the file. */
  shown(): string;
  on(change: LiveChange): void;
  diskMs?: number;
  storeIdleMs?: number;
  lostMs?: number;
}

const mark = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return `${s.length}:${h}`;
};

export class LiveFile {
  /** What the pane showed when this joined; anything it shows beyond that has yet to be typed in. */
  joined = '';
  private room!: LiveShare;
  private closed = false;
  /** The file as this last read or wrote it. */
  private disk = '';
  /** The stored version the room's text is known to include. */
  private base = { revision: 0, text: '' };
  /** Texts this room has been through, so an older one saved by another window isn't taken for a new edit. */
  private seen = new Set<string>();
  private unhold = () => {};
  private holdsDisk = false;
  private release: (() => void) | undefined;
  private diskTimer: ReturnType<typeof setTimeout> | undefined;
  private storeTimer: ReturnType<typeof setTimeout> | undefined;
  private lostTimer: ReturnType<typeof setTimeout> | undefined;
  private storeBy = 0;
  private work: Promise<unknown> = Promise.resolve();

  private constructor(private readonly o: LiveFileOptions) {}

  /** Joins the file's room, or answers null: live editing is off, or this isn't the moment. */
  static async open(o: LiveFileOptions, stopped: () => boolean = () => false): Promise<LiveFile | null> {
    let first: LiveTicket | null = await o.store.ticket(o.writes ? {} : { view: true }).catch(() => null);
    if (!first || stopped()) return null;
    if (o.writes && !await o.store.prepare().catch(() => false)) return null;
    const [text, newest] = await Promise.all([o.store.read().catch(() => null), o.writes ? o.store.newest().catch(() => null) : null]);
    if (text === null || (o.writes && !newest) || stopped()) return null;
    const me = new LiveFile(o);
    me.disk = lf(text);
    if (newest) me.base = { revision: newest.revision, text: lf(newest.text) };
    me.unhold = holdForLive(o.id, () => me.fromDisk());
    me.lock();
    me.joined = lf(o.shown());
    me.room = new LiveShare({
      share: o.id, key: o.key, text: me.joined, base: me.base.text || me.disk, merge: mergeText,
      connect: async (resume) => {
        const ticket = first ?? await o.store.ticket({ ...(resume ? { resume } : {}), ...(o.writes ? {} : { view: true }) });
        first = null;
        return ticket;
      },
      on: (e) => {
        if (me.closed) return;
        if (e.kind === 'text') me.textChanged(e.from === 'others');
        else if (e.kind === 'saved') me.storedElsewhere(e.live);
        else if (e.kind === 'conflict') o.on('conflict');
        else if (e.kind === 'role') { if (me.room && me.room.role !== (o.writes ? 'editor' : 'viewer')) me.over(); }
        else if (e.kind === 'status' && me.room?.status === 'ended') me.over();
        else {
          if (e.kind === 'status') me.watch();
          if (me.room?.isKeeper) me.storeSoon();
          o.on('people');
        }
      },
    });
    me.watch();
    return me;
  }
  private watch() {
    clearTimeout(this.lostTimer);
    if (!this.closed && this.room.status !== 'live' && this.room.status !== 'waiting') this.lostTimer = setTimeout(() => this.over('lost'), this.o.lostMs ?? LOST_MS);
  }

  get text(): string { return this.room.text; }
  get status() { return this.room.status; }
  get peers(): LivePeer[] { return this.room.peers.filter((p) => p.id !== this.room.me); }
  /** Everyone here in one order for all of them, so each person has one colour on every screen. */
  get people(): string[] { return [...new Set(this.room.peers.map((p) => p.person))].sort(); }
  get cursors(): LiveCursor[] { return this.room.cursors; }
  get steps() { return this.room.steps; }

  /** The text box went from `before` to `next`. Someone's words may have arrived that it doesn't show yet. */
  type(before: string, next: string): string {
    const now = this.room.text;
    const change = changed(before, next);
    if (before === now) this.room.edit(next);
    else if (change) {
      const from = followEdit(before, now, change.at);
      const to = Math.max(from, followEdit(before, now, change.at + change.remove));
      this.room.edit(now.slice(0, from) + change.insert + now.slice(to));
    }
    return this.room.text;
  }
  undo() { return this.room.undo(); }
  redo() { return this.room.redo(); }
  select(anchor: number, head: number) { this.room.select(anchor, head); }
  retry() { this.room.retry(); }

  /** Save, asked for by a person: the file now, and a stored version from whoever keeps them. */
  async save(): Promise<void> {
    await this.queue(() => this.toDisk());
    if (this.room.isKeeper) await this.queue(() => this.store());
  }

  /** Leaves the room; the file and the stored version catch up first. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    const keeper = this.room.isKeeper;
    await this.queue(async () => {
      await this.toDisk();
      if (keeper) await this.store();
    });
    const others = this.room.settled && this.room.peers.some((p) => p.id !== this.room.me && p.role === 'editor');
    await this.room.leave();
    this.letGo();
    // Someone who is still there saves this text too; sending it from here as well would only be an echo.
    if (!others) this.o.store.resume();
  }

  private over(why: 'over' | 'lost' = 'over') {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    // What was typed here stays in the file, and ordinary saving says what became of it.
    const text = this.room.text;
    // No longer allowed to edit, with every word already in the room: nothing is left to send.
    const done = this.o.writes && this.room.given && (this.room.role === 'viewer' || this.room.ended === 'denied');
    void this.queue(async () => {
      await this.toDisk(text);
      const kept = done ? await this.o.store.read() : null;
      if (kept !== null) await this.o.store.stored(this.base.revision, kept);
    }).then(() => this.room.leave()).then(() => { this.letGo(); this.o.store.resume(); this.o.on(why); });
  }
  private stopTimers() { for (const t of [this.diskTimer, this.storeTimer, this.lostTimer]) clearTimeout(t); }
  private letGo() {
    this.unhold();
    this.release?.();
    this.release = () => {};
  }

  /** One window writes the file, so two never undo each other through it. */
  private lock() {
    if (!this.o.writes) return;
    const held = () => new Promise<void>((done) => {
      if (this.release) return done();
      this.holdsDisk = true;
      this.release = done;
      this.diskSoon();
    });
    if (globalThis.navigator?.locks) void navigator.locks.request(liveLock(this.o.id), held).catch(() => {});
    else void held();
  }

  private queue<T>(run: () => Promise<T>): Promise<T | undefined> {
    const next = this.work.then(run).catch(() => undefined);
    this.work = next;
    return next;
  }
  private textChanged(show: boolean) {
    this.seen.add(mark(this.room.text));
    if (this.seen.size > 2_000) this.seen.delete(this.seen.values().next().value!);
    if (show) this.o.on('text');
    this.diskSoon();
    if (this.room.isKeeper) this.storeSoon();
  }

  private diskSoon() {
    if (!this.o.writes || this.closed) return;
    clearTimeout(this.diskTimer);
    this.diskTimer = setTimeout(() => void this.queue(() => this.toDisk()), this.o.diskMs ?? DISK_MS);
  }
  /** An agent or another app may have changed the file: that goes into the room like any edit. */
  private fromDisk() { if (this.o.writes && !this.closed) void this.queue(() => this.takeDisk()); }
  private async takeDisk(): Promise<string | null> {
    const raw = await this.o.store.read();
    if (raw === null || !this.holdsDisk) return null;
    const found = lf(raw);
    if (found !== this.disk) {
      const merged = mergeText(this.disk, this.room.text, found).text;
      this.disk = found;
      if (merged !== this.room.text && this.room.role === 'editor') { this.room.edit(merged); this.o.on('text'); }
    }
    return raw;
  }
  private async toDisk(last?: string) {
    if (!this.o.writes || !this.holdsDisk) return;
    const was = this.disk;
    const raw = await this.takeDisk();
    if (raw === null) return;
    const text = last === undefined ? this.room.text : mergeText(was, last, this.disk).text;
    if (text === this.disk) return;
    await this.o.store.write(lineEndingsLike(text, raw));
    this.disk = text;
  }

  private storeSoon() {
    if (this.closed || this.room.text === this.base.text) return;
    const now = Date.now();
    this.storeBy ||= now + STORE_MAX_MS;
    clearTimeout(this.storeTimer);
    this.storeTimer = setTimeout(() => void this.queue(() => this.store()), Math.max(0, Math.min(this.o.storeIdleMs ?? STORE_IDLE_MS, this.storeBy - now)));
  }
  private async store(tries = 3): Promise<void> {
    this.storeBy = 0;
    const text = this.room.text;
    if (!this.o.writes || text === this.base.text || !this.room.isKeeper) return;
    const like = await this.o.store.read().catch(() => null);
    try {
      const whole = lineEndingsLike(text, like ?? '');
      const revision = await this.o.store.store(whole, this.base.revision, this.room.epoch);
      this.base = { revision, text };
      await this.o.store.stored(revision, whole);
    } catch (e) {
      if (!/conflict/.test(words(e)) || tries <= 0) { if (!this.closed) this.storeSoon(); return; }
      await this.takeOutside();
      return this.store(tries - 1);
    }
    if (this.room.text !== text) this.storeSoon();
  }
  /** A version someone stored without being in the room. */
  private async takeOutside() {
    const theirs = await this.o.store.newest();
    if (theirs.revision <= this.base.revision) return;
    const text = lf(theirs.text);
    const merged = this.seen.has(mark(text)) ? { text: this.room.text, conflict: false } : mergeText(this.base.text, this.room.text, text);
    this.base = { revision: theirs.revision, text };
    if (merged.conflict) this.o.on('conflict');
    if (merged.text !== this.room.text) { this.room.edit(merged.text); this.o.on('text'); }
  }
  private storedElsewhere(live: boolean) {
    if (!this.o.writes) return;
    void this.queue(async () => {
      if (this.room.revision <= this.base.revision) return;
      if (!live) { if (this.room.isKeeper) { await this.takeOutside(); this.storeSoon(); } return; }
      const now = await this.o.store.newest();
      if (now.revision !== this.room.revision) return;
      this.base = { revision: now.revision, text: lf(now.text) };
      await this.o.store.stored(now.revision, now.text);
    });
  }
}
