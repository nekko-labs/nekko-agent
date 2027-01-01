import type { FileContent } from '@nekko-agent/shared';
import { documentLines } from '../../documentLines.js';
import { localImageData, LOCAL_IMAGE_EXT } from '../../localImages.js';

export const THUMBNAIL_EDGE = 640;
const DOCUMENT_EXT = /\.(?:md|markdown|txt)$/i;
export function thumbnailKind(path: string): 'document' | 'image' | null {
  return DOCUMENT_EXT.test(path) ? 'document' : LOCAL_IMAGE_EXT.test(path) ? 'image' : null;
}

/** Source is always text inside an inert image, never HTML in the app's DOM. */
const xml = (text: string) => text.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/** A bounded first page, not a full Markdown viewer: no media, links, scripts or fonts. */
export function documentThumbnail(path: string, file: FileContent): string | null {
  if (file.binary || !file.content.slice(0, 24_000).trim()) return null;
  const output: string[] = [];
  let y = 42;
  for (const line of documentLines(path, file.content)) {
    if (y >= 770) break;
    if (line.kind === 'fence') { y += 8; continue; }
    if (line.kind === 'blank') { y += 10; continue; }
    const heading = line.kind === 'heading', code = line.kind === 'code';
    const size = heading ? (line.level === 1 ? 25 : 18) : 13;
    if (heading) y += 10;
    // Wrapping also splits long unbroken tokens; a malicious line cannot grow the SVG.
    const columns = heading ? 38 : 74;
    const words = Array.from(line.text.trim().replace(/\s+/g, ' '));
    while (words.length && y < 770) {
      let end = Math.min(columns, words.length);
      if (end < words.length) { const space = words.slice(0, end).lastIndexOf(' '); if (space > columns / 2) end = space; }
      const text = words.splice(0, end).join('').trim();
      output.push(`<text x="36" y="${y}" font-size="${size}"${heading ? ' font-weight="700"' : ''}${code ? ' font-family="monospace"' : ''}>${xml(text)}</text>`);
      y += heading ? size * 1.3 : 21;
    }
    if (heading) y += 8;
  }
  if (!output.length) return null;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800" viewBox="0 0 640 800"><rect width="640" height="800" fill="#faf9f6"/><g fill="#26232c" font-family="system-ui,sans-serif">${output.join('')}</g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

type Record = { value: string | null; expires: number; bytes: number };
export interface ThumbnailCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
  concurrency?: number;
  ttl?: number;
  failureTtl?: number;
  now?: () => number;
}

/** Renderer-local only: bounded LRU, shared in-flight jobs and a small read/decode queue. */
export function createThumbnailCache(loader: (path: string, revision?: string | number) => Promise<string | null>, options: ThumbnailCacheOptions = {}) {
  const { maxEntries = 80, maxBytes = 8 * 1024 * 1024, concurrency = 3, ttl = 60_000, failureTtl = 5_000, now = Date.now } = options;
  const entries = new Map<string, Record>();
  const pending = new Map<string, Promise<string | null>>();
  const queue: Array<() => void> = [];
  let active = 0, bytes = 0;
  const keyOf = (path: string, revision: string | number = '') => JSON.stringify([path, revision]);
  const remove = (key: string) => { const entry = entries.get(key); if (entry) bytes -= entry.bytes; entries.delete(key); };
  const peek = (path: string, revision?: string | number): string | null | undefined => {
    const key = keyOf(path, revision), entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= now()) { remove(key); return undefined; }
    entries.delete(key); entries.set(key, entry);
    return entry.value;
  };
  const remember = (path: string, revision: string | number | undefined, value: string | null) => {
    const key = keyOf(path, revision), cost = (value?.length ?? 0) * 2;
    if (cost > maxBytes || maxEntries <= 0) return;
    remove(key);
    entries.set(key, { value, bytes: cost, expires: now() + (value ? ttl : failureTtl) }); bytes += cost;
    while (entries.size > maxEntries || bytes > maxBytes) remove(entries.keys().next().value!);
  };
  const drain = () => { while (active < Math.max(1, concurrency) && queue.length) { active++; queue.shift()!(); } };
  const load = (path: string, revision?: string | number): Promise<string | null> => {
    const cached = peek(path, revision);
    if (cached !== undefined) return Promise.resolve(cached);
    const key = keyOf(path, revision), existing = pending.get(key);
    if (existing) return existing;
    const promise = new Promise<string | null>(resolve => {
      queue.push(() => {
        void Promise.resolve().then(() => loader(path, revision)).catch(() => null).then(value => {
          remember(path, revision, value);
          pending.delete(key); active--; resolve(value); drain();
        });
      });
    });
    pending.set(key, promise); drain();
    return promise;
  };
  return { peek, load, remember };
}

/** Store a small still picture, not the original multi-megabyte image or animation. */
async function resizeImage(source: string, edge = THUMBNAIL_EDGE, quality = 0.8): Promise<string | null> {
  const image = new Image();
  image.decoding = 'async';
  image.src = source;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) return null;
  const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/webp', quality);
}

/** The full local preview stays local. Never send an oversized or truncated image. */
export async function syncThumbnail(source: string): Promise<string | null> {
  if (!rasterThumbnail(source)) return null;
  for (const edge of [240, 144, 96]) {
    const still = await resizeImage(source, edge, 0.68);
    if (still?.startsWith('data:image/webp;base64,') && still.length <= 12_000) return still;
  }
  return null;
}

type Listener = (path: string, revision: string | number, url: string) => void;
const listeners = new Set<Listener>();
export function onThumbnail(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Flush a computed thumbnail to the on-disk cache (non-blocking). */
function persist(path: string, revision: string | number | undefined, url: string): void {
  if (revision === undefined) return;
  diskThumbnails.remember(path, revision, url);
  for (const notify of listeners) notify(path, revision, url);
  if (!window.nekko?.libraryThumbPut) return;
  void window.nekko.libraryThumbPut(path, revision, url).catch(() => {});
}

/** Only inert raster URLs from the disk bridge or another computer's sealed record. */
export function rasterThumbnail(data: string | null | undefined): string | null {
  return data && /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/.test(data) ? data : null;
}

// Rows and tiles share disk hits, short-lived misses, and in-flight IPC. Rows never read source files.
export const diskThumbnails = createThumbnailCache(async (path, revision) => {
  if (revision === undefined) return null;
  const url = rasterThumbnail(await window.nekko?.libraryThumbGet?.(path, revision));
  if (url) for (const notify of listeners) notify(path, revision, url);
  return url;
});

const generatedThumbnails = createThumbnailCache(async (path, revision) => {
  const kind = thumbnailKind(path);
  if (!kind) return null;
  const file = await window.nekko.readFile(path);
  const source = kind === 'image' ? localImageData(path, file) : null;
  const url = kind === 'document' ? documentThumbnail(path, file) : source ? await resizeImage(source) : null;
  if (url && kind === 'document' && revision !== undefined && window.nekko?.libraryThumbPut) {
    // The disk store only accepts raster data, not the inert SVG used by the tile.
    const raster = await resizeImage(url).catch(() => null);
    if (raster) persist(path, revision, raster);
  } else if (url) persist(path, revision, url);
  return url;
});

export function peekThumbnail(path: string, revision?: string | number) {
  return diskThumbnails.peek(path, revision) || generatedThumbnails.peek(path, revision) || null;
}

export async function loadThumbnailWithDisk(path: string, revision?: string | number): Promise<string | null> {
  return peekThumbnail(path, revision) ?? await diskThumbnails.load(path, revision) ?? generatedThumbnails.load(path, revision);
}

/** Capture only a URL the isolated preview server issued. Never cache a live frame. */
export async function captureAndStoreHtmlThumbnail(path: string, revision: string | number | undefined, servedUrl: string): Promise<string | null> {
  if (!window.nekko?.libraryThumbCapture || revision === undefined) return null;
  const cached = diskThumbnails.peek(path, revision);
  if (cached) return cached;
  try {
    const png = rasterThumbnail(await window.nekko.libraryThumbCapture(servedUrl));
    if (png) {
      persist(path, revision, png);
    }
    return png;
  } catch { return null; }
}
