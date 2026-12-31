import { useEffect, useState, type RefObject } from 'react';
import type { LibraryPreviewRequest } from '@nekko-agent/shared';
import { previewBatches, useProximity } from '../../previewBatches.js';
import { rasterThumbnail } from './thumbnailCache.js';

const request = previewBatches<LibraryPreviewRequest, string>(32, async items => {
  const result = await window.nekko.libraryPreviews?.(items);
  return items.map(item => rasterThumbnail(result?.[item.id]));
});

/** null: waiting, so do not run a page or read a file. undefined: the cached
 * copy can supply a missing preview if no network result was available. */
export function usePreview(ref: RefObject<HTMLElement | null>, enabled: boolean, item: LibraryPreviewRequest | undefined, fallback: string | null | undefined) {
  const priority = useProximity(ref, enabled && !!item);
  const key = item && `${item.id}:${item.fileRevision}:${item.previewRevision}`;
  const [loaded, setLoaded] = useState<{ key: string; value: string | null }>();
  const ready = loaded?.key === key;
  useEffect(() => {
    if (!key || !item || ready || priority === 'away') return;
    return request(key, item, priority, value => setLoaded({ key, value }));
  }, [key, item, ready, priority]);
  return !item ? fallback : ready ? loaded?.value ?? fallback : null;
}
