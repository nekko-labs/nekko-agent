import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharedCopy, SharedCopyMeta } from '@nekko-agent/shared';
import { openSealed } from './shareCrypto.js';
import { createShare, onShareArrival, refreshShare, shareRecord, type ShareArrival } from './shareService.js';
import { canEditCopy, keepSharedEdit, onSharedEditSent, sendUnsentEdits, syncSharedEdit } from './sharedEdit.js';
import { appDeps, openShared } from './sharedLinkOpen.js';

// The owner's app and an editor's app against one stand-in Nekko Cloud, which only ever holds sealed bytes.
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const FILE = 'C:/w/notes.md';
const COPY = `C:/data/shared-with-you/${ID}/notes.md`;
let versions: string[];
let role: 'viewer' | 'editor' | null;
let offline: boolean;
let disk: Record<string, string>;
let copy: (SharedCopyMeta & { name: string }) | null;
let calls: string[];
let who: 'owner' | 'editor';
let arrivals: ShareArrival[];
let off: () => void;

function cloud(method: string, path: string, body?: any): unknown {
  calls.push(`${method} ${path}`);
  if (offline) throw new Error("Couldn't reach Nekko Cloud");
  const may = who === 'owner' ? 'editor' : role;
  if (path === '/v1/shares') {
    if (method === 'GET') return { shares: [{ id: ID, revision: versions.length }] };
    versions = [body.blob];
    return { id: ID, revision: 1 };
  }
  if (path === `/v1/s/${ID}`) {
    if (!may) throw new Error('no-access');
    return { id: ID, revision: versions.length, blob: versions.at(-1), role: may };
  }
  if (path === `/v1/shares/${ID}` && method === 'GET') return { id: ID, revision: versions.length, deletedAt: null };
  if (may !== 'editor') throw new Error('not-found');
  if (path === `/v1/shares/${ID}` && method === 'PUT') {
    if (body.revision !== versions.length) throw new Error('conflict');
    return { id: ID, revision: versions.push(body.blob) };
  }
  if (path === `/v1/shares/${ID}/versions`) return { current: { revision: versions.length } };
  const n = Number(path.split('/versions/')[1]);
  if (!(n < versions.length)) throw new Error('not-found');
  return { revision: n, blob: versions[n - 1] };
}

beforeEach(async () => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) });
  vi.stubGlobal('window', { nekko: {
    readFile: async (p: string) => { if (disk[p] === undefined) throw new Error('missing'); return { content: disk[p], truncated: false, binary: false }; },
    writeFile: async (p: string, text: string) => { disk[p] = text; },
    cloudApi: async (m: string, p: string, b?: unknown) => cloud(m, p, b),
    listSharedCopies: async (): Promise<SharedCopy[]> => (copy ? [{ id: ID, path: COPY, savedAt: 1, ...copy }] : []),
    saveSharedCopy: async (_id: string, name: string, bytes: Uint8Array, meta: SharedCopyMeta) => { disk[COPY] = new TextDecoder().decode(bytes); copy = { ...meta, name }; return COPY; },
  } });
  versions = []; role = 'editor'; offline = false; copy = null; calls = []; arrivals = [];
  disk = { [FILE]: 'one\ntwo\nthree\nfour\nfive' };
  off = onShareArrival((a) => arrivals.push(a));
  who = 'owner';
  const rec = await createShare(FILE, { access: 'people', linkRole: 'viewer' });
  who = 'editor';
  await openShared({ id: ID, key: rec.key }, { ...appDeps(() => {}, 0), owned: () => null });
});
afterEach(() => { off(); vi.unstubAllGlobals(); });

const latest = async () => new TextDecoder().decode((await openSealed(versions.at(-1)!, shareRecord(FILE)!.key)).bytes);
const edit = (text: string) => keepSharedEdit(ID, text);
const asOwner = async <T>(run: () => Promise<T>) => { who = 'owner'; try { return await run(); } finally { who = 'editor'; } };

describe('changing a file someone shared with you (#4678)', () => {
  it('is offered for text you may edit, never for a picture, a design or a copy kept before', () => {
    expect(canEditCopy({ name: 'notes.md', role: 'editor' })).toBe(true);
    for (const c of [{ name: 'notes.md', role: 'viewer' }, { name: 'notes.md' }, { name: 'a.png', role: 'editor' }, { name: 'checkout-design.html', role: 'editor' }] as const) expect(canEditCopy(c)).toBe(false);
  });

  it('saves a new version, and the owner’s file takes it', async () => {
    await edit('one\ntwo\nTHREE\nfour\nfive');
    expect(versions).toHaveLength(1);
    expect(await syncSharedEdit(ID)).toEqual({ state: 'saved' });
    expect(await latest()).toBe('one\ntwo\nTHREE\nfour\nfive');
    expect(copy).toMatchObject({ revision: 2, role: 'editor' });
    // Nothing more to send.
    expect(await syncSharedEdit(ID)).toEqual({ state: 'current' });
    expect(versions).toHaveLength(2);

    await asOwner(() => refreshShare(FILE, 2));
    expect(disk[FILE]).toBe('one\ntwo\nTHREE\nfour\nfive');
    expect(arrivals.at(-1)).toEqual({ path: FILE, read: 'one\ntwo\nthree\nfour\nfive', written: disk[FILE] });
    // Taking it in is not an edit of the owner's.
    await asOwner(() => refreshShare(FILE));
    expect(versions).toHaveLength(2);
  });

  it('merges the owner’s own edit with the editor’s, and the editor gets the result', async () => {
    await edit('one\ntwo\nthree\nfour\nFIVE');
    await syncSharedEdit(ID);
    disk[FILE] = 'ONE\ntwo\nthree\nfour\nfive';
    // The owner's save meets the editor's newer version.
    await asOwner(() => refreshShare(FILE));
    expect(disk[FILE]).toBe('ONE\ntwo\nthree\nfour\nFIVE');
    expect(await latest()).toBe(disk[FILE]);
    expect(await syncSharedEdit(ID)).toMatchObject({ state: 'updated', revision: 3 });
    expect(disk[COPY]).toBe(disk[FILE]);
  });

  it('keeps the owner’s lines and the editor’s whole version when both changed the same lines', async () => {
    await edit('one\neditor\nthree\nfour\nFIVE');
    await syncSharedEdit(ID);
    disk[FILE] = 'one\nowner\nthree\nfour\nfive';
    await asOwner(() => refreshShare(FILE));
    expect(disk[FILE]).toBe('one\nowner\nthree\nfour\nFIVE');
    const aside = arrivals.at(-1)!.aside!;
    expect(aside).toMatch(/^C:\/w\/notes \(shared edit .+\)\.md$/);
    expect(disk[aside]).toBe('one\neditor\nthree\nfour\nFIVE');
    expect(await latest()).toBe(disk[FILE]);
  });

  it('keeps the owner’s CRLF line endings, which an editor’s text box drops', async () => {
    disk[FILE] = 'a\r\nb\r\nc';
    await asOwner(() => refreshShare(FILE));
    await syncSharedEdit(ID);
    expect(disk[COPY]).toBe('a\r\nb\r\nc');
    await edit('a\nB\nc');
    await syncSharedEdit(ID);
    await asOwner(() => refreshShare(FILE, versions.length));
    expect(disk[FILE]).toBe('a\r\nB\r\nc');
  });

  it('merges with what someone saved in between', async () => {
    disk[FILE] = 'ONE\ntwo\nthree\nfour\nfive';
    await asOwner(() => refreshShare(FILE));
    await edit('one\ntwo\nthree\nfour\nfive\nsix');
    expect(await syncSharedEdit(ID)).toEqual({ state: 'saved' });
    expect(await latest()).toBe('ONE\ntwo\nthree\nfour\nfive\nsix');
    expect(disk[COPY]).toBe(await latest());
  });

  it('asks which version stays when both changed the same lines, sending nothing until then', async () => {
    disk[FILE] = 'owner\ntwo\nthree\nfour\nfive';
    await asOwner(() => refreshShare(FILE));
    await edit('editor\ntwo\nthree\nfour\nfive');
    expect(await syncSharedEdit(ID)).toEqual({ state: 'conflict' });
    expect(versions).toHaveLength(2);
    expect(disk[COPY]).toBe('editor\ntwo\nthree\nfour\nfive');
    expect(await syncSharedEdit(ID, 'mine')).toEqual({ state: 'saved' });
    expect(await latest()).toBe('editor\ntwo\nthree\nfour\nfive');

    disk[FILE] = 'owner again\ntwo\nthree\nfour\nfive';
    await asOwner(() => refreshShare(FILE));
    await edit('editor again\ntwo\nthree\nfour\nfive');
    await syncSharedEdit(ID);
    const newest = await latest();
    expect(await syncSharedEdit(ID, 'theirs')).toEqual({ state: 'current' });
    expect(disk[COPY]).toBe(newest);
  });

  it('keeps an edit made offline and sends it later', async () => {
    offline = true;
    await edit('offline');
    expect(await syncSharedEdit(ID)).toEqual({ state: 'unchecked', problem: 'unavailable' });
    offline = false;
    const sent = new Promise((r) => { const stop = onSharedEditSent((_id, result) => { stop(); r(result); }); });
    await sendUnsentEdits();
    expect(await sent).toEqual({ state: 'saved' });
    expect(await latest()).toBe('offline');
  });

  it('sends nothing once Can edit is taken away, and keeps the edit here', async () => {
    await edit('late');
    role = 'viewer';
    expect(await syncSharedEdit(ID)).toEqual({ state: 'refused' });
    expect(versions).toHaveLength(1);
    expect(disk[COPY]).toBe('late');
    expect(canEditCopy(copy!)).toBe(false);
    // Still kept when looked at again, and sent if the role comes back.
    expect(await syncSharedEdit(ID)).toEqual({ state: 'refused' });
    role = 'editor';
    expect(await syncSharedEdit(ID)).toEqual({ state: 'saved' });
    expect(await latest()).toBe('late');
    role = null;
    await edit('later');
    expect(await syncSharedEdit(ID)).toEqual({ state: 'unchecked', problem: 'denied' });
    expect(disk[COPY]).toBe('later');
  });
});
