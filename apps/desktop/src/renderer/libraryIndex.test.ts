import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionSummary } from '@nekko-agent/shared';
import { DISK_LOOK_MS, __resetLibraryIndex, chatFiles, keepChatFiles, libraryMemory, untilNextLook } from './libraryIndex.js';
import { MAX_CHATS, __resetSessionCache, cachedSessionIds, putCachedSession } from './sessionCache.js';

const workspaces = [{ id: 'w1', path: 'C:/code/app' }];
const chat = (id: string, updatedAt = 1, file = 'report.md') => ({
  id, title: `Chat ${id}`, workspaceId: 'w1', updatedAt, createdAt: 0,
  messages: [{ id: 'm1', role: 'assistant', content: '', createdAt: 5, toolCalls: [{ id: 'c1', name: 'write_file', input: { path: file } }] }],
}) as unknown as Session;
const summary = (s: Session) => ({ ...s, messages: undefined }) as unknown as SessionSummary;
const getSession = vi.fn<(id: string) => Promise<Session | null>>();

beforeEach(() => {
  __resetLibraryIndex();
  __resetSessionCache();
  getSession.mockReset();
  vi.stubGlobal('window', { nekko: { getSession } });
});
afterEach(() => vi.unstubAllGlobals());

describe('the files each chat made', () => {
  it('reads a chat once, and again only when it changed', async () => {
    getSession.mockResolvedValue(chat('a'));
    expect((await chatFiles(summary(chat('a')), workspaces))?.map((f) => f.path)).toEqual(['C:/code/app/report.md']);
    await chatFiles(summary(chat('a')), workspaces);
    expect(getSession).toHaveBeenCalledTimes(1);
    getSession.mockResolvedValue(chat('a', 2, 'plan.md'));
    expect((await chatFiles(summary(chat('a', 2)), workspaces))?.map((f) => f.path)).toEqual(['C:/code/app/plan.md']);
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it('follows a new title and a moved folder', async () => {
    getSession.mockResolvedValue(chat('a'));
    await chatFiles(summary(chat('a')), workspaces);
    getSession.mockResolvedValue({ ...chat('a'), title: 'Renamed' });
    expect((await chatFiles({ ...summary(chat('a')), title: 'Renamed' }, workspaces))?.[0].sessionTitle).toBe('Renamed');
    expect((await chatFiles({ ...summary(chat('a')), title: 'Renamed' }, [{ id: 'w1', path: 'D:/app' }]))?.[0].path).toBe('D:/app/report.md');
  });

  it('leaves the chats open on Agents in the session cache', async () => {
    const open = Array.from({ length: MAX_CHATS }, (_, i) => `open${i}`);
    for (const id of open) putCachedSession(chat(id));
    getSession.mockImplementation(async (id) => chat(id));
    for (let i = 0; i < 20; i++) await chatFiles(summary(chat(`other${i}`)), workspaces);
    await chatFiles(summary(chat(open[0])), workspaces);
    expect(cachedSessionIds()).toEqual(open);
    expect(getSession).toHaveBeenCalledTimes(20);
  });

  it('asks again for a chat that could not be read, and forgets one that is gone', async () => {
    getSession.mockRejectedValueOnce(new Error('away')).mockResolvedValue(chat('a'));
    expect(await chatFiles(summary(chat('a')), workspaces)).toBeNull();
    expect(await chatFiles(summary(chat('a')), workspaces)).toHaveLength(1);
    keepChatFiles(new Set());
    await chatFiles(summary(chat('a')), workspaces);
    expect(getSession).toHaveBeenCalledTimes(3);
  });
});

describe('what Library remembers between visits', () => {
  it('belongs to one profile and its folders', () => {
    libraryMemory('one').chats = { key: 'k', entries: [] };
    expect(libraryMemory('one').chats?.key).toBe('k');
    expect(libraryMemory('two').chats).toBeUndefined();
    expect(libraryMemory('one').chats).toBeUndefined();
  });
  it('looks at the disk at once the first time, then no more often than the limit', () => {
    expect(untilNextLook(undefined, 1000)).toBe(0);
    expect(untilNextLook(1000, 1000)).toBe(DISK_LOOK_MS);
    expect(untilNextLook(1000, 1000 + DISK_LOOK_MS * 2)).toBe(0);
  });
});
