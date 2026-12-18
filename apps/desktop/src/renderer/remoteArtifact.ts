import { computerIdOf, type ScopedFile } from '@nekko-agent/shared';

// Relative links need a base even though this computer has no matching workspace.
export function replyBase(sessionId: string, local?: string) {
  return computerIdOf(sessionId) ? '.' : local;
}

const prefix = 'session-file:';
export function filePaneRef(path: string, sessionId?: string) {
  return computerIdOf(sessionId) ? prefix + encodeURIComponent(sessionId!) + '/' + path : path;
}

export function remoteRef(ref: string) {
  if (!ref.startsWith(prefix)) return null;
  const slash = ref.indexOf('/');
  if (slash < 0) return null;
  try {
    const sessionId = decodeURIComponent(ref.slice(prefix.length, slash));
    return computerIdOf(sessionId) ? { sessionId, path: ref.slice(slash + 1) } : null;
  } catch { return null; }
}

// The host chooses the root and enforces secrets, symlink and size limits. Never
// try the viewer's disk, even when the two computers have identical paths.
export async function readRemoteOutput(sessionId: string, path: string): Promise<ScopedFile> {
  const root = { sessionId };
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '');
  const read = (relative: string) => window.nekko.readScopedFile(root, relative, { maxBytes: 1_048_576 });
  if (!computerIdOf(sessionId) || normalized.split('/').includes('..')) throw new Error('Invalid session path');
  if (!/^(?:[a-z]:|\/)/i.test(normalized)) {
    try { return await read(normalized); }
    catch (error) { if (!String(error).includes('not-found:')) throw error; }
  }
  // Worktree paths may be gone after merge. Only accept a unique matching suffix.
  const name = normalized.split('/').at(-1)!;
  if (!name) throw new Error('Missing file name');
  const { hits, complete, truncated } = await window.nekko.searchScopedFiles(root, name);
  const matches = hits.filter(h => h.name === name && (normalized.endsWith('/' + h.path) || h.path.endsWith('/' + normalized) ||
    (normalized.includes('/nekko-designs/') && h.path.endsWith('nekko-designs/' + name))));
  if (!complete || truncated || matches.length !== 1) throw new Error('No unique file in this chat');
  return read(matches[0].path);
}
