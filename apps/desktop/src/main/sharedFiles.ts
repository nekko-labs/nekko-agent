import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SHARE_ID, SHARE_KEY, SHARED_FILE_CHANNELS, SHARED_FILE_MAX_BYTES, safeSharedName,
  type SharedCopy, type SharedCopyMeta,
} from '@nekko-agent/shared';

/**
 * Where a file someone shared with you is kept once the app has unlocked it (#4720): one folder
 * per share under `{userData}/shared-with-you/`, holding only the newest copy. The renderer does
 * the fetching and unlocking; this only writes bytes it was handed, under a name made safe here.
 *
 * Beside the copy, `.share.json` keeps the link's key and the copy's revision (#4728), so Library
 * can list it as Shared with you, fetch a newer version, and offer View on the web. The key opens
 * only this one share, whose unlocked bytes already sit beside it.
 */
export const MANIFEST = '.share.json';

export function sharedCopyPath(root: string, id: string, name: string): string {
  if (!SHARE_ID.test(id)) throw new Error('That is not a share link.');
  return join(root, id, safeSharedName(name));
}

/** A manifest the renderer sent, or null when it is not one. */
function metaOf(v: unknown): SharedCopyMeta | null {
  if (!v || typeof v !== 'object') return null;
  const { key, revision, role, sent } = v as Record<string, unknown>;
  if (typeof key !== 'string' || !SHARE_KEY.test(key)) return null;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null;
  if (role !== undefined && role !== 'viewer' && role !== 'editor') return null;
  if (sent !== undefined && (typeof sent !== 'string' || !SHARE_KEY.test(sent))) return null; // a SHA-256 is as long as a key
  return { key, revision, ...(role ? { role } : {}), ...(sent ? { sent } : {}) };
}

/** Every copy kept under `root` that still has its file and manifest, newest first. */
export function listSharedCopies(root: string): SharedCopy[] {
  let ids: string[];
  try { ids = readdirSync(root); } catch { return []; }
  const out: SharedCopy[] = [];
  for (const id of ids) {
    if (!SHARE_ID.test(id)) continue;
    const dir = join(root, id);
    try {
      const raw = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Record<string, unknown>;
      const meta = metaOf(raw);
      if (!meta || typeof raw.name !== 'string') continue;
      const path = sharedCopyPath(root, id, raw.name);
      if (!existsSync(path)) continue;
      const savedAt = typeof raw.savedAt === 'number' ? raw.savedAt : statSync(path).mtimeMs;
      out.push({ id, name: safeSharedName(raw.name), path, savedAt, ...meta });
    } catch { /* a copy from before #4728, or a half-written one: not listed */ }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

export function registerSharedFiles(authorized: (sender: WebContents) => boolean): void {
  const root = join(app.getPath('userData'), 'shared-with-you');
  const fromApp = (event: IpcMainInvokeEvent) => {
    if (!authorized(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Shared files require the application main frame.');
  };
  ipcMain.handle(SHARED_FILE_CHANNELS.save, async (event, id: unknown, name: unknown, bytes: unknown, meta?: unknown): Promise<string> => {
    fromApp(event);
    if (typeof id !== 'string' || typeof name !== 'string' || !(bytes instanceof Uint8Array)) throw new Error('That shared file could not be kept.');
    if (bytes.byteLength > SHARED_FILE_MAX_BYTES) throw new Error('That shared file is too large.');
    const kept = meta === undefined ? null : metaOf(meta);
    if (meta !== undefined && !kept) throw new Error('That shared file could not be kept.');
    const path = sharedCopyPath(root, id, name);
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    // A newer version may carry another name: keep one copy per share.
    for (const old of readdirSync(dir)) if (join(dir, old) !== path) rmSync(join(dir, old), { force: true, recursive: true });
    writeFileSync(path, bytes);
    if (kept) writeFileSync(join(dir, MANIFEST), JSON.stringify({ ...kept, name: safeSharedName(name), savedAt: Date.now() }));
    return path;
  });
  ipcMain.handle(SHARED_FILE_CHANNELS.list, async (event): Promise<SharedCopy[]> => {
    fromApp(event);
    return listSharedCopies(root);
  });
  ipcMain.handle(SHARED_FILE_CHANNELS.remove, async (event, id: unknown): Promise<void> => {
    fromApp(event);
    if (typeof id !== 'string' || !SHARE_ID.test(id)) throw new Error('That is not a share link.');
    rmSync(join(root, id), { force: true, recursive: true });
  });
}
