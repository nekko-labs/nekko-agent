import { app, ipcMain, type WebContents } from 'electron';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHARE_ID, SHARED_FILE_CHANNELS, SHARED_FILE_MAX_BYTES, safeSharedName } from '@nekko-agent/shared';

/**
 * Where a file someone shared with you is kept once the app has unlocked it (#4720): one folder
 * per share under `{userData}/shared-with-you/`, holding only the newest copy. The renderer does
 * the fetching and unlocking; this only writes bytes it was handed, under a name made safe here.
 */
export function sharedCopyPath(root: string, id: string, name: string): string {
  if (!SHARE_ID.test(id)) throw new Error('That is not a share link.');
  return join(root, id, safeSharedName(name));
}

export function registerSharedFiles(authorized: (sender: WebContents) => boolean): void {
  const root = join(app.getPath('userData'), 'shared-with-you');
  ipcMain.handle(SHARED_FILE_CHANNELS.save, async (event, id: unknown, name: unknown, bytes: unknown): Promise<string> => {
    if (!authorized(event.sender) || event.senderFrame !== event.sender.mainFrame) throw new Error('Shared files require the application main frame.');
    if (typeof id !== 'string' || typeof name !== 'string' || !(bytes instanceof Uint8Array)) throw new Error('That shared file could not be kept.');
    if (bytes.byteLength > SHARED_FILE_MAX_BYTES) throw new Error('That shared file is too large.');
    const path = sharedCopyPath(root, id, name);
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    // A newer version may carry another name: keep one copy per share.
    for (const old of readdirSync(dir)) if (join(dir, old) !== path) rmSync(join(dir, old), { force: true, recursive: true });
    writeFileSync(path, bytes);
    return path;
  });
}
