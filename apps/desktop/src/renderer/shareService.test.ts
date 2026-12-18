import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSealed } from './shareCrypto.js';
import { ShareError, createShare, readForShare, refreshShare, refreshSharesSoon, shareLink, shareRecord, stopSharing } from './shareService.js';

let files: Record<string, { content: string; binary?: boolean; truncated?: boolean; imageDataUrl?: string }>;
let calls: Array<{ method: string; path: string; body?: any }>;
let answer: (method: string, path: string, body?: any) => unknown;

beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) });
  files = { '/w/a.html': { content: '<h1>One</h1>' } };
  calls = [];
  answer = (method, path) => (method === 'POST' && path === '/v1/shares' ? { id: 'AAAAAAAAAAAAAAAAAAAAAA', revision: 1 } : { revision: 2 });
  vi.stubGlobal('window', { nekko: {
    readFile: async (p: string) => ({ truncated: false, binary: false, ...files[p] }),
    cloudApi: async (method: string, path: string, body?: unknown) => { calls.push({ method, path, body }); return answer(method, path, body); },
  } });
});
afterEach(() => vi.unstubAllGlobals());

describe('sharing a file', () => {
  it('sends only sealed bytes, keeps the key on this computer, and links with it after #', async () => {
    const rec = await createShare('/w/a.html', { access: 'people', linkRole: 'viewer' });
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/shares', body: { access: 'people', linkRole: 'viewer' } });
    expect(JSON.stringify(calls[0].body)).not.toContain('One');
    expect(JSON.stringify(calls[0].body)).not.toContain(rec.key);
    expect((await openSealed(calls[0].body.blob, rec.key)).name).toBe('a.html');
    expect(shareRecord('/w/a.html')).toEqual(rec);
    expect(shareLink({ id: 'a/b', key: 'c&d' })).toBe('https://app.nekkoagent.com/s/a%2Fb#k=c%26d');
    expect(shareLink(rec)).toBe(`https://app.nekkoagent.com/s/AAAAAAAAAAAAAAAAAAAAAA#k=${rec.key}`);
  });

  it('sends a new version only when the file changed, with the same key', async () => {
    const rec = await createShare('/w/a.html', { access: 'link', linkRole: 'viewer' });
    await refreshShare('/w/a.html');
    expect(calls).toHaveLength(1);
    files['/w/a.html'].content = '<h1>Two</h1>';
    const next = await refreshShare('/w/a.html');
    expect(calls[1]).toMatchObject({ method: 'PUT', path: `/v1/shares/${rec.id}`, body: { revision: 1 } });
    expect(new TextDecoder().decode((await openSealed(calls[1].body.blob, rec.key)).bytes)).toBe('<h1>Two</h1>');
    expect(next).toMatchObject({ revision: 2, key: rec.key });
  });

  it('puts its version on top of an editor’s when they saved in between', async () => {
    await createShare('/w/a.html', { access: 'link', linkRole: 'editor' });
    files['/w/a.html'].content = 'changed';
    let first = true;
    answer = (method, path, body) => {
      if (method === 'PUT' && first) { first = false; throw new Error('conflict'); }
      if (method === 'GET') return { revision: 5 };
      return { revision: body.revision + 1 };
    };
    expect((await refreshShare('/w/a.html'))?.revision).toBe(6);
  });

  it('sends a saved file’s new version by itself, once, after saves pause', async () => {
    await createShare('/w/a.html', { access: 'link', linkRole: 'viewer' });
    files['/w/a.html'].content = 'saved again';
    refreshSharesSoon(5); refreshSharesSoon(5);
    await vi.waitFor(() => expect(shareRecord('/w/a.html')?.revision).toBe(2));
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('forgets a share that was stopped elsewhere, so the file can be shared again', async () => {
    await createShare('/w/a.html', { access: 'link', linkRole: 'viewer' });
    files['/w/a.html'].content = 'changed';
    answer = (method) => { if (method === 'PUT') throw new Error('no-longer-shared'); return { revision: 1, deletedAt: '2026-12-10T00:00:00Z' }; };
    await expect(refreshShare('/w/a.html')).rejects.toThrow(/no longer shared/);
    expect(shareRecord('/w/a.html')).toBeNull();
  });

  it('says why a file cannot be shared', async () => {
    files['/w/big.md'] = { content: 'x', truncated: true };
    files['/w/b.pdf'] = { content: '' };
    await expect(readForShare('/w/big.md')).rejects.toThrow(ShareError);
    await expect(readForShare('/w/b.pdf')).rejects.toThrow(/can’t be shared yet/);
    files['/w/p.png'] = { content: '', binary: true, imageDataUrl: 'data:image/png;base64,iVBORw==' };
    expect(Array.from((await readForShare('/w/p.png')).bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('stops sharing and can undo it', async () => {
    const rec = await createShare('/w/a.html', { access: 'link', linkRole: 'viewer' });
    const undo = await stopSharing('/w/a.html');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: `/v1/shares/${rec.id}` });
    expect(shareRecord('/w/a.html')).toBeNull();
    await undo();
    expect(calls.at(-1)).toMatchObject({ method: 'POST', path: `/v1/shares/${rec.id}/restore` });
    expect(shareRecord('/w/a.html')).toEqual(rec);
  });
});
