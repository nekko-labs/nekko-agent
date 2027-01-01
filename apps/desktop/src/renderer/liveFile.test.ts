import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveFile, type LiveChange, type LiveStore } from './liveFile.js';
import { isLive } from './shareService.js';

/** A room as Nekko Cloud runs one, without the network: it numbers frames and passes them on. */
class Room {
  log: Array<{ seq: number; from: string; data: string }> = [];
  here: FakeSocket[] = [];
  revision = 1;
  roles: Record<string, 'editor' | 'viewer'> = {};
  join(s: FakeSocket) {
    this.here.push(s);
    s.say({ t: 'welcome', me: s.id, epoch: 'room', role: this.roles[s.id] ?? 'editor', revision: this.revision, seq: this.log.length, resumed: false, ...this.people() });
    for (const f of this.log) s.say({ t: 'update', ...f });
    s.say({ t: 'ready', seq: this.log.length });
    this.tell(this.message());
  }
  people() { return { keeper: this.here[0]?.id ?? null, peers: this.here.map((s) => ({ id: s.id, person: s.id, name: s.id, role: this.roles[s.id] ?? 'editor' })) }; }
  message() { return { t: 'peers', ...this.people() }; }
  tell(m: object, except?: FakeSocket) { for (const s of this.here) if (s !== except) s.say(m); }
  hear(s: FakeSocket, m: { t: string; id?: number; data?: string }) {
    if (m.t === 'seed' && this.log.length) return s.say({ t: 'refused', id: m.id, error: 'seeded' });
    if (m.t === 'seed' || m.t === 'update') {
      const f = { seq: this.log.length + 1, from: s.id, data: m.data! };
      this.log.push(f);
      this.tell({ t: 'update', ...f }, s);
      s.say({ t: 'ack', id: m.id, seq: f.seq });
    }
  }
  saved(revision: number, live: boolean) { this.revision = revision; this.tell({ t: 'saved', revision, live }); }
}
let room = new Room();
let next = 0;
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  id = `c${++next}`;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor() { queueMicrotask(() => room.join(this)); }
  say(m: object) { queueMicrotask(() => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) }); }); }
  send(raw: string) { room.hear(this, JSON.parse(raw)); }
  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    room.here = room.here.filter((s) => s !== this);
    room.tell(room.message());
    queueMicrotask(() => this.onclose?.({ code }));
  }
}
vi.stubGlobal('WebSocket', FakeSocket);
// Each "computer" here is a computer of its own, so none waits for another's lock.
vi.stubGlobal('navigator', {});

/** One computer: its file, and the share's versions everyone has in common. */
let versions: string[] = [];
function computer(over: Partial<LiveStore> = {}) {
  const c = {
    file: versions.at(-1)!, changes: [] as LiveChange[], noted: [] as Array<[number, string]>, resumed: 0, shown: null as string | null,
    store: {} as LiveStore,
    open: (writes = true) => LiveFile.open({ id: 'share', key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', store: c.store, writes, shown: () => c.shown ?? c.file, on: (x) => c.changes.push(x), diskMs: 5, storeIdleMs: 20 }),
  };
  c.store = {
    ticket: async () => ({ ticket: 't', url: 'ws://nekko.test', protocol: 'nekko-live.v1' }),
    prepare: async () => true,
    read: async () => c.file,
    write: async (t) => { c.file = t; },
    newest: async () => ({ revision: versions.length, text: versions.at(-1)! }),
    store: async (text, revision) => {
      if (revision !== versions.length) throw new Error('conflict');
      room.saved(versions.push(text), true);
      return versions.length;
    },
    stored: async (r, t) => { c.noted.push([r, t]); },
    resume: () => { c.resumed++; },
    ...over,
  };
  return c;
}
const open: LiveFile[] = [];
const join = async (c: ReturnType<typeof computer>, writes = true) => { const f = await c.open(writes); if (f) open.push(f); return f!; };
const until = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 5 });
const begin = (text: string) => { versions = [text]; room = new Room(); };
afterEach(async () => { for (const f of open.splice(0)) await f.close(); });

describe('a file edited together', () => {
  it('stays an ordinary file when Nekko Cloud hands out no ticket', async () => {
    begin('one\n');
    const prepare = vi.fn(async () => true);
    const c = computer({ ticket: async () => { throw new Error('not-found'); }, prepare });
    expect(await c.open()).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(await isLive('share')).toBe(false);
  });

  it("writes everyone's words to each computer's file, with that file's line endings, and stores one version", async () => {
    begin('one\r\ntwo\r\n');
    const a = computer(), b = computer();
    const fa = await join(a), fb = await join(b);
    await until(() => { expect(fa.status).toBe('live'); expect(fb.status).toBe('live'); });
    expect(await isLive('share')).toBe(true);
    fa.type('one\ntwo\n', 'ONE\ntwo\n');
    fb.type('one\ntwo\n', 'one\ntwo\nthree\n');
    await until(() => { expect(a.file).toBe('ONE\r\ntwo\r\nthree\r\n'); expect(b.file).toBe(a.file); });
    await until(() => expect(versions.at(-1)).toBe('ONE\r\ntwo\r\nthree\r\n'));
    // Only the keeper stored, and the other computer knows which version it matches.
    await until(() => expect(b.noted.at(-1)).toEqual([versions.length, versions.at(-1)]));
    expect(a.noted.at(-1)).toEqual([versions.length, versions.at(-1)]);
  });

  it('puts a change an agent made on disk into the room instead of writing over it', async () => {
    begin('one\ntwo\n');
    const a = computer(), b = computer();
    const fa = await join(a), fb = await join(b);
    await until(() => { expect(fa.status).toBe('live'); expect(fb.status).toBe('live'); });
    a.file = 'one\ntwo\nfrom the agent\n';
    fa.type('one\ntwo\n', 'mine\none\ntwo\n');
    await until(() => expect(b.file).toBe('mine\none\ntwo\nfrom the agent\n'));
    expect(a.file).toBe(b.file);
    expect(a.changes).toContain('text');
  });

  it('takes in a version someone saved without being in the room', async () => {
    begin('one\ntwo\nthree\n');
    const a = computer();
    const fa = await join(a);
    await until(() => expect(fa.status).toBe('live'));
    versions.push('one\ntwo\nTHREE\n');
    fa.type('one\ntwo\nthree\n', 'ONE\ntwo\nthree\n');
    await until(() => expect(versions.at(-1)).toBe('ONE\ntwo\nTHREE\n'));
    expect(fa.text).toBe('ONE\ntwo\nTHREE\n');
    expect(a.changes).not.toContain('conflict');
  });

  it('knows an older text of its own again, so it is not taken for a new edit', async () => {
    begin('one\n');
    const a = computer();
    const fa = await join(a);
    await until(() => expect(fa.status).toBe('live'));
    fa.type('one\n', 'one two\n');
    versions.push('one two\n');
    fa.type('one two\n', 'one two three\n');
    room.saved(2, false);
    await until(() => expect(versions.at(-1)).toBe('one two three\n'));
    expect(a.changes).not.toContain('conflict');
  });

  it('keeps typing that the text box did not show the newest words for', async () => {
    begin('one\n');
    const a = computer(), b = computer();
    const fa = await join(a), fb = await join(b);
    await until(() => { expect(fa.status).toBe('live'); expect(fb.status).toBe('live'); });
    fb.type('one\n', 'zero\none\n');
    await until(() => expect(fa.text).toBe('zero\none\n'));
    expect(fa.type('one\n', 'one!\n')).toBe('zero\none!\n');
  });

  it('lets someone who may only look watch, and writes nothing for them', async () => {
    begin('one\n');
    const a = computer(), v = computer({ write: vi.fn(), store: vi.fn() });
    const fa = await join(a);
    await until(() => expect(fa.status).toBe('live'));
    room.roles[`c${next + 1}`] = 'viewer';
    const fv = await join(v, false);
    fa.type('one\n', 'one two\n');
    await until(() => expect(fv.text).toBe('one two\n'));
    expect(fv.type('one two\n', 'mine')).toBe('one two\n');
    await fv.close();
    expect(v.store.write).not.toHaveBeenCalled();
    expect(v.store.store).not.toHaveBeenCalled();
  });

  it('keeps what was typed and goes back to ordinary saving when it ends', async () => {
    begin('one\n');
    const a = computer();
    const fa = await join(a);
    await until(() => expect(fa.status).toBe('live'));
    fa.type('one\n', 'one, kept\n');
    room.here[0].close(4403);
    await until(() => expect(a.changes).toContain('over'));
    expect(a.file).toBe('one, kept\n');
    expect(a.resumed).toBe(1);
    // It never reached the room, so it is not noted as sent.
    expect(a.noted).toEqual([]);
    expect(await isLive('share')).toBe(false);
  });

  it('has nothing left to send when a role is lowered after every word arrived', async () => {
    begin('one\n');
    const a = computer(), b = computer();
    const fa = await join(a), fb = await join(b);
    await until(() => { expect(fa.status).toBe('live'); expect(fb.status).toBe('live'); });
    fb.type('one\n', 'one two\n');
    await until(() => { expect(fa.text).toBe('one two\n'); expect(b.file).toBe('one two\n'); });
    room.here[1].say({ t: 'role', role: 'viewer' });
    await until(() => expect(b.changes).toContain('over'));
    expect(b.noted.at(-1)?.[1]).toBe('one two\n');
  });

  it('stores a last version when the one who saves leaves, and leaves it to the others otherwise', async () => {
    begin('one\n');
    const a = computer(), b = computer();
    const fa = await join(a), fb = await join(b);
    await until(() => { expect(fa.status).toBe('live'); expect(fb.status).toBe('live'); });
    fb.type('one\n', 'one two\n');
    await until(() => expect(fa.text).toBe('one two\n'));
    await fb.close();
    expect(b.resumed).toBe(0);
    fa.type('one two\n', 'one two three\n');
    await fa.close();
    expect(versions.at(-1)).toBe('one two three\n');
    expect(a.file).toBe('one two three\n');
    expect(a.resumed).toBe(1);
  });
});
