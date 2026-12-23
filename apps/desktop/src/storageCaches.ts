/** Settings → Storage, App caches: the desktop app's own browser caches (main process only). */
export const STORAGE_CLEAR_CACHES_CHANNEL = 'storage:clearCaches';

type CacheSession = Pick<import('electron').Session, 'clearCache' | 'clearCodeCaches' | 'clearStorageData'>;

/** HTTP, code, service worker, cache storage and shader caches; never cookies, local storage or IndexedDB. */
export async function clearAppCaches(s: CacheSession): Promise<void> {
  await s.clearCache();
  await s.clearCodeCaches({});
  await s.clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'shadercache'] });
}

/** Settings → Delete everything, after the engine: what the windows keep goes too (main process only). */
export const START_FRESH_CHANNEL = 'storage:startFresh';

type FreshWindow = { loadURL(url: string): Promise<void>; destroy(): void; webContents: { getURL(): string } };

/**
 * Clears everything the app's windows keep, then opens the app as on a new
 * computer. The page is left first, because leaving saves drafts and the
 * layout. Only `clearStorageData` takes the text off the disk: a page's own
 * `localStorage.clear()` leaves it readable in the database file (#5624).
 */
export async function startFresh(main: FreshWindow, others: FreshWindow[], s: CacheSession): Promise<void> {
  for (const win of others) win.destroy();
  const url = main.webContents.getURL();
  await main.loadURL('about:blank');
  try {
    await s.clearStorageData();
    await clearAppCaches(s);
  } finally { await main.loadURL(url); }
}
