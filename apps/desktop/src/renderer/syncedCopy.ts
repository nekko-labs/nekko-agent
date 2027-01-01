import { fleetLinkIdOf, type LibraryRemoteFile, type ScopedFile } from '@nekko-agent/shared';
import { mainCheckoutPath } from './artifactPaths.js';

/**
 * The copies of other computers' files Nekko Cloud keeps on this one (Library sync, #2748),
 * for a chat whose computer can't be asked. Each names the computer and path it came from.
 */

/** Which computer a chat runs on, as far as this one knows. */
export interface ChatPlace {
  /** Its connection id (`@<id>:...`). */
  computerId?: string;
  /** Its account device id, when the chat is a synced copy. */
  deviceId?: string;
  name?: string;
  /** False when it is known not to answer. */
  online?: boolean;
}

export interface SyncedFrom { device: string; modifiedAt: number }

let files: Promise<readonly LibraryRemoteFile[]> | null = null;
const listeners = new Set<() => void>();
const signature = (list: readonly LibraryRemoteFile[]) => list.map((f) => `${f.id}:${f.modifiedAt}`).join('|');

/** What is synced here now. Asked once, then followed. */
export function syncedFiles(): Promise<readonly LibraryRemoteFile[]> {
  if (files) return files;
  let last = '';
  const keep = (list: readonly LibraryRemoteFile[]) => { last = signature(list); return list; };
  window.nekko.onCloudStatus?.((status) => {
    const list = status.library?.remote ?? [];
    if (signature(list) === last) return;
    files = Promise.resolve(keep(list));
    listeners.forEach((notify) => notify());
  });
  files = Promise.resolve(window.nekko.cloudStatus?.())
    .then((status) => keep(status?.library?.remote ?? []))
    .catch(() => { files = null; return []; });
  return files;
}

/** Told when a synced file arrives, changes or goes. */
export function onSyncedFiles(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

const plain = (path: string) => path.replaceAll('\\', '/').toLowerCase();
const same = (a?: string, b?: string) => !!a?.trim() && a.trim().toLowerCase() === b?.trim().toLowerCase();

/**
 * The synced copy of `path` from the chat's own computer, or null. A relative path must fit
 * exactly one file there; a file from a worktree also counts under its main checkout. Another
 * computer's file with the same path is never offered: it can be a different file.
 */
export function copyFor(list: readonly LibraryRemoteFile[], path: string, place: ChatPlace): LibraryRemoteFile | null {
  const byId = list.filter((f) => f.deviceId === place.deviceId || (!!place.computerId && fleetLinkIdOf(f.deviceId) === place.computerId));
  // A paired computer has an id of its own, so its name is what the two have in common.
  const mine = (byId.length ? byId : list.filter((f) => same(f.device, place.name))).filter((f) => !f.thumbOnly);
  const wanted = plain(path);
  if (/^(?:[a-z]:|\/)/.test(wanted)) {
    const main = mainCheckoutPath(wanted);
    return mine.find((f) => plain(f.originalPath) === wanted) ?? (main ? mine.find((f) => plain(f.originalPath) === main) : undefined) ?? null;
  }
  const fits = mine.filter((f) => plain(f.originalPath).endsWith('/' + wanted));
  const homes = new Set(fits.map((f) => mainCheckoutPath(plain(f.originalPath)) ?? plain(f.originalPath)));
  return homes.size === 1 ? fits.reduce((a, b) => (b.modifiedAt > a.modifiedAt ? b : a)) : null;
}

/** Reads a copy. Its path is this app's own cloud folder, never the other computer's path. */
export async function readCopy(file: LibraryRemoteFile): Promise<ScopedFile & { synced: SyncedFrom }> {
  const read = await window.nekko.readFile(file.path);
  return {
    path: file.path, name: file.originalPath.split(/[\\/]/).pop() || file.title, size: file.size, mtime: file.modifiedAt, hash: null,
    kind: read.imageDataUrl ? 'image' : read.binary ? 'binary' : 'text', editable: false, truncated: read.truncated,
    content: read.binary || read.imageDataUrl ? undefined : read.content, imageDataUrl: read.imageDataUrl,
    synced: { device: file.device, modifiedAt: file.modifiedAt },
  };
}
