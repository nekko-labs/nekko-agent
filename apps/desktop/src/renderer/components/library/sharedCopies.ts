import type { SharedCopy } from '@nekko-agent/shared';
import { artifactKind, type ArtifactEntry } from '../../artifactsIndex.js';
import { normalizePath } from '../../artifactPaths.js';
import { appDeps, refreshSharedCopy, type CopyCheck } from '../../sharedLinkOpen.js';
import { canEditCopy, syncSharedEdit } from '../../sharedEdit.js';
import { tx, msg } from '../../texts.js';

/**
 * Files other people shared with you, in Library (#4728): the copy the app kept when each link
 * opened, listed with the rest, named "Shared with you" where a chat's name would be, read-only,
 * and checked for a newer version each time one is opened.
 */
export const SHARED_WITH_YOU = msg('Shared with you');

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

/** A file you may edit is looked at this often while it is open and in view, for what others saved. */
export const LOOK_EVERY_MS = 30_000;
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
  check: (copy: SharedCopy) => Promise<CopyCheck> = (c) => (canEditCopy(c) ? syncSharedEdit(c.id) : refreshSharedCopy(c, appDeps(() => {}, 0))),
): Promise<CopyCheck> {
  const last = checked.get(copy.id);
  if (last && now - last.at < CHECK_EVERY_MS) return last.result.state === 'updated' ? { state: 'current' } : last.result;
  const result = await check(copy);
  checked.set(copy.id, { at: now, result });
  return result;
}

/** What sending an edit found counts as a check too, so opening the file again does not show an older answer. */
export function recordSharedCheck(id: string, result: CopyCheck, now = Date.now()): void { checked.set(id, { at: now, result }); }

/** For tests: forget every check. */
export function forgetSharedChecks(): void { checked.clear(); }

/** What the open file's header says about its copy, or null while nothing is known yet. */
export function copyNote(check: CopyCheck | null, unsent = false): string | null {
  // Any of these can hold an edit that is only here so far.
  if (unsent && check?.state === 'unchecked') return check.problem === 'sign-in' || check.problem === 'denied'
    ? tx('Your changes are kept here. Sign in as someone it was shared with to send them.') : tx('Your changes are kept here and go out when Nekko Cloud answers.');
  if (!check) return tx('Checking for a newer version…');
  switch (check.state) {
    case 'current': return tx('Up to date');
    case 'sending': return tx('Sending your changes…');
    case 'saved': return tx('Saved. Everyone with access sees it');
    case 'conflict': return tx('Someone changed the same lines as you. Your changes are kept here and not sent yet.');
    case 'refused': return 'You can no longer edit this file. Your last changes are only on this computer.';
    case 'updated': return tx('Updated to the newest version');
    case 'gone': return tx('No longer shared. This is the last version you opened');
    case 'unchecked': return check.problem === 'sign-in' || check.problem === 'denied'
      ? tx('Sign in as someone it was shared with to get newer versions')
      : tx('Couldn’t check for a newer version');
  }
}
