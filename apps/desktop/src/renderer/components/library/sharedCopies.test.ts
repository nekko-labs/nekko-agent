import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharedCopy } from '@nekko-agent/shared';
import { CHECK_EVERY_MS, checkSharedCopy, copyNote, forgetSharedChecks, sharedEntries, sharedTitle } from './sharedCopies.js';
import { fileSync, syncFilesOf, syncSummary } from './librarySyncState.js';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const copy: SharedCopy = {
  id: ID, key: 'k'.repeat(43), revision: 2, name: 'checkout-design.html',
  path: `C:\\Users\\me\\AppData\\Roaming\\Nekko Agent\\shared-with-you\\${ID}\\checkout-design.html`, savedAt: 1_765_000_000_000,
};

describe('files shared with you in Library (#4728)', () => {
  beforeEach(() => forgetSharedChecks());

  it('are listed like any file, named Shared with you where the chat would be', () => {
    expect(sharedEntries([copy])).toEqual([{
      path: `C:/Users/me/AppData/Roaming/Nekko Agent/shared-with-you/${ID}/checkout-design.html`,
      title: 'Checkout design',
      filename: 'checkout-design.html',
      kind: 'design',
      sessionId: '',
      sessionTitle: 'Shared with you',
      at: copy.savedAt,
      source: 'shared',
      shareId: ID,
    }]);
    expect(sharedEntries([{ ...copy, name: 'notes.md' }])[0].kind).toBe('doc');
    expect(sharedTitle('Q3_report.pdf')).toBe('Q3 report');
    expect(sharedTitle('.env')).toBe('.env');
  });

  it('are never backed up as this computer’s files, and carry no cloud of their own', () => {
    const [e] = sharedEntries([copy]);
    expect(syncFilesOf([e])).toEqual([]);
    const library = { on: true, files: {}, remote: [] } as unknown as Parameters<typeof fileSync>[0];
    expect(fileSync(library, e)).toBeNull();
    expect(syncSummary(library, [e])).toBeNull();
  });

  it('are checked for a newer version at most once a minute', async () => {
    const check = vi.fn(async () => ({ state: 'updated' as const, path: copy.path, revision: 3 }));
    expect(await checkSharedCopy(copy, 1_000, check)).toEqual({ state: 'updated', path: copy.path, revision: 3 });
    // Asked again inside the minute, the newer copy is already the one kept.
    expect(await checkSharedCopy(copy, 1_000 + CHECK_EVERY_MS - 1, check)).toEqual({ state: 'current' });
    expect(check).toHaveBeenCalledTimes(1);
    await checkSharedCopy(copy, 1_000 + CHECK_EVERY_MS, check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('say what the check found', () => {
    expect(copyNote(null)).toBe('Checking for a newer version…');
    expect(copyNote({ state: 'current' })).toBe('Up to date');
    expect(copyNote({ state: 'updated', path: '', revision: 3 })).toBe('Updated to the newest version');
    expect(copyNote({ state: 'gone' })).toBe('No longer shared. This is the last version you opened');
    expect(copyNote({ state: 'unchecked', problem: 'sign-in' })).toBe('Sign in as someone it was shared with to get newer versions');
    expect(copyNote({ state: 'unchecked', problem: 'unavailable' })).toBe('Couldn’t check for a newer version');
    // An edit that did not go out is never reported as a failed look.
    expect(copyNote({ state: 'unchecked', problem: 'unavailable' }, true)).toMatch(/kept here/);
    expect(copyNote({ state: 'conflict' })).toMatch(/not sent yet/);
  });
});
