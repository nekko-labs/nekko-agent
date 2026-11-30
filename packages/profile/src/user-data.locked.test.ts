import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';

// Windows refuses to rename a folder another process holds open. Simulate that
// for one folder name, since a real cross-platform lock is not reproducible here.
const locked = vi.hoisted(() => ({ name: '' }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (locked.name && basename(String(from)) === locked.name && String(to).includes('desktop-before-move-')) {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
      }
      return fs.renameSync(from, to);
    },
  };
});

const { migrateUserData } = await import('./user-data.js');

const dirs: string[] = [];
afterEach(async () => { locked.name = ''; for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }); });

describe('migrateUserData with a folder held open by the running browser', () => {
  it('stops with a readable message, leaves no empty backup, and resumes once the folder is free', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nekko-migration-locked-'));
    dirs.push(dir);
    const source = join(dir, 'old'), target = join(dir, 'new');
    for (const root of [source, target]) {
      mkdirSync(join(root, 'desktop', 'Local Storage'), { recursive: true });
      writeFileSync(join(root, 'desktop', 'Local Storage', 'data'), root);
    }
    writeFileSync(join(source, 'settings.json'), '{}');
    locked.name = 'Local Storage';
    expect(() => migrateUserData(source, target)).toThrow(/Local Storage .* is in use by another program/);
    expect(existsSync(join(target, 'backups')) ? readdirSync(join(target, 'backups')) : []).toEqual([]);
    expect(readFileSync(join(target, 'desktop', 'Local Storage', 'data'), 'utf8')).toBe(target);

    locked.name = '';
    migrateUserData(source, target);
    expect(readFileSync(join(target, 'desktop', 'Local Storage', 'data'), 'utf8')).toBe(source);
    expect(existsSync(join(target, 'settings.json'))).toBe(true);
  });
});
