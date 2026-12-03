import { describe, expect, it } from 'vitest';
import { ARCHIVE_RETENTION_DAYS, agentsToAutoArchive, archiveDaysLeft, autoArchiveDays, isArchived, withSubagents, workingSubagents } from './archive.js';

const DAY = 24 * 60 * 60 * 1000;

describe('auto-archiving idle agents', () => {
  it('defaults to a month and accepts only the offered choices', () => {
    expect(autoArchiveDays(undefined)).toBe(30);
    expect(autoArchiveDays(0)).toBe(0);
    expect(autoArchiveDays(90)).toBe(90);
    expect(autoArchiveDays(45)).toBe(30);
  });
  it('picks idle, unpinned, top-level, idle agents and nothing for Never', () => {
    const now = 100 * DAY;
    const s = (id: string, idle: number, extra = {}) => ({ id, updatedAt: now - idle * DAY, ...extra });
    const all = [s('a', 31), s('b', 29), s('pin', 60, { pinned: true }), s('kid', 60, { parentSessionId: 'a' }), s('done', 60, { archivedAt: 1 }), s('busy', 60), s('noTime', 60, { updatedAt: 0 })];
    expect(agentsToAutoArchive(all, 30, now, (id) => id === 'busy')).toEqual(['a']);
    expect(agentsToAutoArchive(all, 0, now)).toEqual([]);
  });

  it('leaves imported chats alone, however old they are', () => {
    const now = 1000 * DAY;
    const imported = { provider: 'grok', externalId: 'c1', format: 'grok-export-2026-11', batchId: 'b1', importedAt: now };
    const all = [{ id: 'old', updatedAt: now - 60 * DAY }, { id: 'brought', updatedAt: now - 400 * DAY, imported }];

    expect(agentsToAutoArchive(all, 30, now)).toEqual(['old']);
  });

  it('leaves an idle chat alone while a sub-agent below it is still working', () => {
    const now = 100 * DAY;
    const all = [{ id: 'p', updatedAt: now - 60 * DAY }, { id: 'kid', parentSessionId: 'p', updatedAt: now }, { id: 'gk', parentSessionId: 'kid', updatedAt: now }];
    expect(agentsToAutoArchive(all, 30, now, (id) => id === 'gk')).toEqual([]);
    expect(agentsToAutoArchive(all, 30, now)).toEqual(['p']);
  });
});

describe('a chat with its sub-agents', () => {
  it('lists every chat below the given ones once, loops included', () => {
    const all = [{ id: 'gk', parentSessionId: 'kid' }, { id: 'p' }, { id: 'kid', parentSessionId: 'p' }, { id: 'x' }, { id: 'p2', parentSessionId: 'gk' }, { id: 'p', parentSessionId: 'p2' }];
    expect(withSubagents(['p'], all)).toEqual(['p', 'kid', 'gk', 'p2']);
    expect(withSubagents(['x', 'x'], all)).toEqual(['x']);
  });
});

describe('sub-agents still working', () => {
  it('finds working, unarchived sub-agents at any depth, loops included', () => {
    const all = [
      { id: 'p' }, { id: 'kid', parentSessionId: 'p' }, { id: 'gk', parentSessionId: 'kid' },
      { id: 'gone', parentSessionId: 'p', archivedAt: 5 }, { id: 'other' }, { id: 'p', parentSessionId: 'gk' },
    ];
    const busy = (ids: string[]) => (id: string) => ids.includes(id);
    expect(workingSubagents('p', all, busy(['p', 'gone', 'other']))).toEqual([]);
    expect(workingSubagents('p', all, busy(['gk', 'kid'])).map((s) => s.id)).toEqual(['kid', 'gk']);
  });
});

describe('archive retention', () => {
  it('treats absent, null and zero as live', () => {
    expect(isArchived({})).toBe(false);
    expect(isArchived({ archivedAt: null })).toBe(false);
    expect(isArchived({ archivedAt: 0 })).toBe(false);
    expect(isArchived({ archivedAt: 1 })).toBe(true);
  });

  it('keeps expiry display helpers compatible without an expiry date', () => {
    const at = 1_000_000_000_000;
    expect(ARCHIVE_RETENTION_DAYS).toBe(Number.POSITIVE_INFINITY);
    expect(archiveDaysLeft(at, at)).toBe(Number.POSITIVE_INFINITY);
    expect(archiveDaysLeft(at, Number.MAX_SAFE_INTEGER)).toBe(Number.POSITIVE_INFINITY);
  });
});
