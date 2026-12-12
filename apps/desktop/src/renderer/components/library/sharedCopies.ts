import type { SharedCopy } from '@nekko-agent/shared';
import { artifactKind, type ArtifactEntry } from '../../artifactsIndex.js';
import { normalizePath } from '../../artifactPaths.js';
import { appDeps, refreshSharedCopy, type CopyCheck } from '../../sharedLinkOpen.js';

/**
 * Files other people shared with you, in Library (#4728): the copy the app kept when each link
 * opened, listed with the rest, named "Shared with you" where a chat's name would be, read-only,
 * and checked for a newer version each time one is opened.
 */
export const SHARED_WITH_YOU = 'Shared with you';

/** The name as Library titles a file: no extension, dashes and underscores as spaces. */
export function sharedTitle(name: string): string {
  const base = name.replace(/\.[^.]+$/, '') || name;
  return base.replace(/[-_]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase()) || name;
}

export function sharedEntries(copies: readonly SharedCopy[]): ArtifactEntry[] {
  return copies.map((c) => ({
    path: normalizePath(c.path),
    title: sharedTitle(c.name),
    filename: c.name,
    kind: artifactKind(c.name) ?? 'doc',
    sessionId: '',
    sessionTitle: SHARED_WITH_YOU,
    at: c.savedAt,
    source: 'shared' as const,
    shareId: c.id,
  }));
}

/** Checked at most this often per share while Library is open, so moving between files stays quiet. */
export const CHECK_EVERY_MS = 60_000;
const checked = new Map<string, { at: number; result: CopyCheck }>();

/**
 * Asks Nekko Cloud whether a newer version of this copy exists, and keeps it when one does.
 * A check inside the last minute answers what it found then.
 */
export async function checkSharedCopy(
  copy: SharedCopy,
  now = Date.now(),
  check: (copy: SharedCopy) => Promise<CopyCheck> = (c) => refreshSharedCopy(c, appDeps(() => {}, 0)),
): Promise<CopyCheck> {
  const last = checked.get(copy.id);
  if (last && now - last.at < CHECK_EVERY_MS) return last.result.state === 'updated' ? { state: 'current' } : last.result;
  const result = await check(copy);
  checked.set(copy.id, { at: now, result });
  return result;
}

/** For tests: forget every check. */
export function forgetSharedChecks(): void { checked.clear(); }

/** What the open file's header says about its copy, or null while nothing is known yet. */
export function copyNote(check: CopyCheck | null): string | null {
  if (!check) return 'Checking for a newer version…';
  switch (check.state) {
    case 'current': return 'Up to date';
    case 'updated': return 'Updated to the newest version';
    case 'gone': return 'No longer shared. This is the last version you opened';
    case 'unchecked': return check.problem === 'sign-in' || check.problem === 'denied'
      ? 'Sign in as someone it was shared with to get newer versions'
      : 'Couldn’t check for a newer version';
  }
}
