import { describe, expect, it } from 'vitest';
import { clearAppCaches, startFresh } from './storageCaches.js';

describe('clearAppCaches', () => {
  it('clears only cache storage, never sign-ins, local storage or databases', async () => {
    const calls: unknown[][] = [];
    await clearAppCaches({
      clearCache: async () => { calls.push(['cache']); },
      clearCodeCaches: async (o) => { calls.push(['code', o]); },
      clearStorageData: async (o) => { calls.push(['storage', o]); },
    });
    expect(calls).toEqual([
      ['cache'],
      ['code', {}],
      ['storage', { storages: ['serviceworkers', 'cachestorage', 'shadercache'] }],
    ]);
  });
});

describe('startFresh', () => {
  const setup = (clear: () => Promise<void>) => {
    const calls: string[] = [];
    const win = (name: string) => ({
      loadURL: async (url: string) => { calls.push(`${name} ${url}`); },
      destroy: () => { calls.push(`${name} closed`); },
      webContents: { getURL: () => 'file:///app/index.html' },
    });
    const session = {
      clearCache: async () => { calls.push('cache'); },
      clearCodeCaches: async () => {},
      clearStorageData: async (o?: { storages?: string[] }) => { if (!o) { calls.push('all storage'); await clear(); } },
    };
    return { calls, run: () => startFresh(win('main'), [win('chat')], session as never) };
  };

  it('leaves the page before clearing, so its last saves are cleared too, then opens the app again', async () => {
    const { calls, run } = setup(async () => {});
    await run();
    expect(calls).toEqual(['chat closed', 'main about:blank', 'all storage', 'cache', 'main file:///app/index.html']);
  });

  it('opens the app again even when clearing fails', async () => {
    const { calls, run } = setup(async () => { throw new Error('busy'); });
    await expect(run()).rejects.toThrow('busy');
    expect(calls.at(-1)).toBe('main file:///app/index.html');
  });
});
