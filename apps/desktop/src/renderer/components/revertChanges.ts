import type { FileChange } from '@nekko-agent/shared';

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/**
 * Writes each change's original back and stops tracking it, but only for a file still
 * exactly as the reader saw it. Reverts with Undo run a few seconds after the click
 * (#2406), so the agent may have edited a file again meanwhile: that file is left alone
 * and named in the returned problem rather than losing the newer edit.
 */
export async function revertChanges(sessionId: string, seen: readonly FileChange[]): Promise<string | void> {
  const now = new Map((await window.nekko.listChanges(sessionId)).map((c) => [c.path, c]));
  const skipped: string[] = [];
  for (const change of seen) {
    const live = now.get(change.path);
    // Already kept or reverted elsewhere: nothing left to do for it.
    if (!live) continue;
    if (live.current !== change.current || live.original !== change.original) { skipped.push(baseName(change.path)); continue; }
    await window.nekko.writeFile(change.path, change.original);
    await window.nekko.acceptChange(sessionId, change.path);
  }
  if (skipped.length) return `${skipped.join(', ')} changed again, so ${skipped.length === 1 ? 'it was' : 'they were'} not reverted.`;
}

/** The Undo toast's text for reverting these files. */
export function revertedMessage(changes: readonly FileChange[]): string {
  return changes.length === 1 ? `Reverted ${baseName(changes[0].path)}.` : `Reverted ${changes.length} files.`;
}
