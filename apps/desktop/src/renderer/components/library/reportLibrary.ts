import type { LibrarySyncFile } from '@nekko-agent/shared';
import { diskThumbnails, onThumbnail, syncThumbnail } from './thumbnailCache.js';

/** Report the list once. Rows and tiles surface both disk hits and late captures;
 * there is no second scan of the disk cache for thousands of files. */
export function reportLibrary(files: LibrarySyncFile[], send: (batch: LibrarySyncFile[]) => Promise<void>) {
  const local = new Map(files.map((file) => [file.path, file]));
  // Queue keys, not a second unbounded cache of the full PNGs.
  const pending = new Set<string>();
  const reported = new Set<string>();
  let live = true, busy = false, first = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (!timer && !busy && live) timer = setTimeout(flush, first ? 800 : 400);
  };
  const queue = (path: string, revision: string | number) => {
    if (local.get(path)?.thumbnailRevision !== revision || reported.has(path)) return;
    pending.add(path);
    schedule();
  };
  async function flush() {
    timer = undefined;
    busy = true;
    // One decode at a time, at most 16 compact pictures per call. A late
    // preview updates just its own file, not the entire Library.
    const pictures = new Map<string, string>();
    for (const path of [...pending.keys()].slice(0, 16)) {
      const source = diskThumbnails.peek(path, local.get(path)?.thumbnailRevision);
      pending.delete(path);
      if (!source) continue;
      const url = await syncThumbnail(source).catch(() => null);
      if (!live) return;
      if (url) pictures.set(path, url);
    }
    const batch = first ? files : [...pictures.keys()].map((path) => local.get(path)!);
    try {
      if (batch.length) await send(batch.map((f) => pictures.has(f.path) ? { ...f, thumbnailData: pictures.get(f.path) } : f));
      for (const path of pictures.keys()) reported.add(path);
    } catch { /* best effort: the next visit reports cached pictures again */ }
    first = false;
    busy = false;
    if (live && pending.size) schedule();
  }
  const stop = onThumbnail(queue);
  for (const { path, thumbnailRevision } of files) {
    if (thumbnailRevision === undefined) continue;
    const url = diskThumbnails.peek(path, thumbnailRevision);
    if (url) queue(path, thumbnailRevision);
  }
  schedule();
  return () => { live = false; stop(); clearTimeout(timer); pending.clear(); };
}
