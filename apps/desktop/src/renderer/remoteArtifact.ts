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
  const name = normalized.split('/').at(-1)!;
  if (!name) throw new Error('Missing file name');
  // A chat folder is often the parent of many repos (~/code), each with its own
  // nekko-designs/: try the same path one project down before searching, since a
  // search of a folder that big stops early and cannot prove a match is unique.
  if (!/^(?:[a-z]:|\/)/i.test(normalized)) {
    const nested = await readOneProjectDown(root, normalized, read);
    if (nested) return nested;
  }
  // Worktree paths may be gone after merge. Only accept a unique matching suffix.
  const { hits, complete, truncated } = await window.nekko.searchScopedFiles(root, name);
  const matches = hits.filter(h => h.name === name && (normalized.endsWith('/' + h.path) || h.path.endsWith('/' + normalized) ||
    (normalized.includes('/nekko-designs/') && h.path.endsWith('nekko-designs/' + name))));
  if (!complete || truncated || matches.length !== 1) throw new Error('No unique file in this chat');
  return read(matches[0].path);
}

/** Pages, pictures and documents a chat makes: the files worth looking for one project down. */
const MADE_FILE = /\.(?:html?|svg|png|jpe?g|gif|webp|avif|pdf|md)$/i;

/**
 * `<project>/<path>` for the chat folder's projects, when exactly one has it. Listings and
 * reads only, inside the chat's root; at most the root's first 500 folders, 16 at a time.
 */
async function readOneProjectDown(root: { sessionId: string }, path: string, read: (relative: string) => Promise<ScopedFile>): Promise<ScopedFile | null> {
  if (!MADE_FILE.test(path)) return null;
  let folders: string[];
  try {
    const listing = await window.nekko.listScopedFiles(root, '');
    folders = listing.entries.filter(e => e.dir && !e.name.startsWith('.') && e.name !== 'node_modules').map(e => e.path);
  } catch { return null; }
  const found: Array<{ path: string; file: ScopedFile }> = [];
  for (let i = 0; i < folders.length && found.length < 2; i += 16) {
    const batch = folders.slice(i, i + 16).map(async dir => {
      const candidate = `${dir}/${path}`;
      try { found.push({ path: candidate, file: await read(candidate) }); } catch { /* not in this project */ }
    });
    await Promise.all(batch);
  }
  return found.length === 1 ? found[0].file : null;
}
