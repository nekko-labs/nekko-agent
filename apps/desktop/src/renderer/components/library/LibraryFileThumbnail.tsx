import React, { useEffect, useState } from 'react';
import { usePreview } from './usePreview.js';
import { isServableHtml, type LibraryPreviewRequest } from '@nekko-agent/shared';
import type { ArtifactKind } from '../../artifactsIndex.js';
import { LibraryFileIcon } from './LibraryFileIcon.js';
import { diskThumbnails, onThumbnail, rasterThumbnail, thumbnailKind } from './thumbnailCache.js';

/** Rows only look up existing thumbnails. The icon and image reserve the same space. */
export function LibraryFileThumbnail({ kind, path, revision, thumbnailData: fallback, previewRequest, enabled, className = '' }: {
  kind: ArtifactKind;
  path: string;
  revision?: string | number;
  /** Null means a remote file without a thumbnail, not permission to inspect a local path. */
  thumbnailData?: string | null;
  previewRequest?: LibraryPreviewRequest;
  enabled: boolean;
  className?: string;
}) {
  const [result, setResult] = useState<{ path: string; revision?: string | number; url: string | null }>();
  const box = React.useRef<HTMLSpanElement>(null);
  const thumbnailData = usePreview(box, enabled, previewRequest, fallback);
  const local = thumbnailData === undefined;
  const canCheck = local && enabled && revision !== undefined && (!!thumbnailKind(path) || isServableHtml(path));
  useEffect(() => {
    if (!canCheck) return;
    let live = true;
    void diskThumbnails.load(path, revision).then((url) => { if (live) setResult({ path, revision, url }); });
    const stop = onThumbnail((p, rev, url) => {
      if (p === path && rev === revision) setResult({ path, revision, url });
    });
    return () => { live = false; stop(); };
  }, [canCheck, path, revision]);
  const url = !enabled ? null : !local ? rasterThumbnail(thumbnailData)
    : diskThumbnails.peek(path, revision) ?? (result?.path === path && result.revision === revision ? result.url : null);
  if (!url && !previewRequest) return <LibraryFileIcon kind={kind} className={className} />;
  return (
    <span ref={box} className={`library-file-icon ${className}`} aria-hidden="true">
      {url ? <img src={url} alt="" className="h-full w-full rounded-[inherit] object-cover object-top" decoding="async" draggable={false} /> : <LibraryFileIcon kind={kind} />}
    </span>
  );
}
