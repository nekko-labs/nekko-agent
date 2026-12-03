import { beforeEach, describe, expect, it } from 'vitest';
import type { FileChange } from '@nekko-agent/shared';
import { revertChanges, revertedMessage } from './revertChanges.js';

let disk: Record<string, FileChange>;
const calls: string[] = [];
const bridge = {
  listChanges: async () => Object.values(disk),
  writeFile: async (path: string, content: string) => { calls.push(`write ${path}=${content}`); },
  acceptChange: async (_id: string, path: string) => { calls.push(`accept ${path}`); delete disk[path]; },
};
Object.assign(globalThis, { window: { nekko: bridge } });

const change = (path: string, original: string, current: string): FileChange => ({ path, original, current });

describe('revertChanges (#2406)', () => {
  beforeEach(() => {
    calls.length = 0;
    disk = { '/p/a.ts': change('/p/a.ts', 'a0', 'a1'), '/p/b.ts': change('/p/b.ts', 'b0', 'b1') };
  });

  it('writes each original back and stops tracking it', async () => {
    const problem = await revertChanges('s', Object.values(disk));
    expect(problem).toBeUndefined();
    expect(calls).toEqual(['write /p/a.ts=a0', 'accept /p/a.ts', 'write /p/b.ts=b0', 'accept /p/b.ts']);
  });

  it('leaves a file the agent changed again and names it', async () => {
    const seen = Object.values(disk);
    disk['/p/b.ts'] = change('/p/b.ts', 'b0', 'b2');
    const problem = await revertChanges('s', seen);
    expect(calls).toEqual(['write /p/a.ts=a0', 'accept /p/a.ts']);
    expect(problem).toBe('b.ts changed again, so it was not reverted.');
  });

  it('skips a file already kept or reverted elsewhere', async () => {
    const seen = Object.values(disk);
    delete disk['/p/a.ts'];
    expect(await revertChanges('s', seen)).toBeUndefined();
    expect(calls).toEqual(['write /p/b.ts=b0', 'accept /p/b.ts']);
  });

  it('names one file, counts several', () => {
    expect(revertedMessage([change('/p/src/app.ts', '', 'x')])).toBe('Reverted app.ts.');
    expect(revertedMessage(Object.values(disk))).toBe('Reverted 2 files.');
  });
});
