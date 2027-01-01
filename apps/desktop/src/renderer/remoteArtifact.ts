import { computerIdOf, type FileCopy, type LinkedFile, type ScopedFile } from '@nekko-agent/shared';
import { copyFor, readCopy, syncedFiles, type ChatPlace, type SyncedFrom } from './syncedCopy.js';

/** A file of a chat on another computer, and where its bytes came from. */
export interface RemoteFile extends ScopedFile {
  /** Set for the copy Nekko Cloud keeps, read because that computer couldn't answer. */
  synced?: SyncedFrom;
  /** Set for a file read by its link (`artifact:read`): these are all its bytes. */
  linked?: LinkedFile;
}

// Relative links need a base even though this computer has no matching workspace.
// `away`: a synced copy of another computer's chat, whose id reads like a local one.
export function replyBase(sessionId: string, local?: string, away = false) {
  return away || computerIdOf(sessionId) ? '.' : local;
}

const prefix = 'session-file:';
export function filePaneRef(path: string, sessionId?: string, away = false) {
  return sessionId && (away || computerIdOf(sessionId)) ? prefix + encodeURIComponent(sessionId) + '/' + path : path;
}

export function remoteRef(ref: string) {
  if (!ref.startsWith(prefix)) return null;
  const slash = ref.indexOf('/');
  if (slash < 0) return null;
  try {
    const sessionId = decodeURIComponent(ref.slice(prefix.length, slash));
    return sessionId ? { sessionId, path: ref.slice(slash + 1) } : null;
  } catch { return null; }
}

/** The path a file window names: its own, or the one on the other computer. */
export const filePanePath = (ref: string) => remoteRef(ref)?.path ?? ref;

const ABSOLUTE = /^(?:[a-z]:|\/)/i;
const tidy = (path: string) => path.replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * A file of a chat that belongs to another computer. That computer is asked while it is
 * online; when it is not, or can't give the file, the copy Nekko Cloud synced here is read
 * (sealed there, opened on this computer). An offline computer is asked only as a last
 * resort, so an asleep laptop never holds up a file that is already here.
 */
export async function readRemoteOutput(sessionId: string, path: string, place: ChatPlace = {}): Promise<RemoteFile> {
  if (tidy(path).split('/').includes('..')) throw new Error('Invalid session path');
  const live = computerIdOf(sessionId) ? () => readFromComputer(sessionId, path) : null;
  const copy = async () => {
    const found = copyFor(await syncedFiles(), tidy(path), { ...place, computerId: computerIdOf(sessionId) ?? undefined });
    if (!found) throw new Error('No synced copy');
    return readCopy(found);
  };
  const tries = !live ? [copy] : place.online === false ? [copy, live] : [live, copy];
  let first: unknown;
  for (const read of tries) {
    try { return await read(); } catch (error) { first ??= error; }
  }
  throw first;
}

/** The whole file for Download, from wherever `file` was read. */
export async function copyRemoteOutput(sessionId: string, file: RemoteFile): Promise<FileCopy> {
  if (file.synced) return window.nekko.readFile(file.path, { copy: true });
  if (file.linked) {
    const { base64, content, truncated } = file.linked;
    if (base64 !== undefined) return { truncated, bytesBase64: base64 };
    let binary = '';
    for (const byte of new TextEncoder().encode(content ?? '')) binary += String.fromCharCode(byte);
    return { truncated: truncated || content === undefined, bytesBase64: btoa(binary) };
  }
  return window.nekko.readScopedFile({ sessionId }, file.path, { copy: true });
}

/** An absolute path the reply linked: the computer checks the link itself, so its folder needn't be searched. */
async function readLinked(sessionId: string, path: string): Promise<RemoteFile> {
  const linked = await window.nekko.readLinkedFile(sessionId, path);
  const image = linked.base64 && /^image\/(?:png|jpeg|gif|webp|avif)$/.test(linked.mime);
  return {
    path: linked.path, name: linked.name, size: linked.size, mtime: linked.mtime, hash: null, editable: false,
    kind: image ? 'image' : linked.kind, content: linked.content, truncated: linked.truncated, linked,
    ...(image ? { imageDataUrl: `data:${linked.mime};base64,${linked.base64}` } : {}),
  };
}

// The host chooses the root and enforces secrets, symlink and size limits. Never
// try the viewer's disk, even when the two computers have identical paths.
async function readFromComputer(sessionId: string, path: string): Promise<RemoteFile> {
  const root = { sessionId };
  const normalized = tidy(path);
  const read = (relative: string) => window.nekko.readScopedFile(root, relative, { maxBytes: 1_048_576 });
  if (ABSOLUTE.test(normalized)) {
    // An older app there, or a file moved since: the folder is searched, as before.
    try { return await readLinked(sessionId, normalized); } catch { /* searched below */ }
  } else {
    try { return await read(normalized); }
    catch (error) { if (!String(error).includes('not-found:')) throw error; }
  }
  const name = normalized.split('/').at(-1)!;
  if (!name) throw new Error('Missing file name');
  // A chat folder is often the parent of many repos (~/code), each with its own
  // nekko-designs/: try the same path one project down before searching, since a
  // search of a folder that big stops early and cannot prove a match is unique.
  if (!ABSOLUTE.test(normalized)) {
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
