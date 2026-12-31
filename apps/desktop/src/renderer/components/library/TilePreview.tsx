import React, { useEffect, useRef, useState } from 'react';
import { usePreview } from './usePreview.js';
import { isServableHtml, type LibraryPreviewRequest, type HtmlPreviewServed } from '@nekko-agent/shared';
import type { ArtifactKind } from '../../artifactsIndex.js';
import { SERVED_PREVIEW_SANDBOX } from '../ArtifactPreview.js';
import { ArtifactPreview } from './ArtifactPreview.js';
import { FRAME } from './designCanvasView.js';
import { captureAndStoreHtmlThumbnail, diskThumbnails, loadThumbnailWithDisk, peekThumbnail, rasterThumbnail, thumbnailKind } from './thumbnailCache.js';

/** How long a page runs before its motion is held, so a fade-in has landed. */
const SETTLE_MS = 1200;

/** Starts true once the element has come near the screen, and stays true. */
function useSeen(ref: React.RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen || !enabled) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const observer = new IntersectionObserver((list) => { if (list.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: '200px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, seen, enabled]);
  return seen;
}

/**
 * What a file in Library actually looks like: an HTML page running, laid out
 * at a desktop width and shrunk to the tile, then held still; cached first-page
 * document text and resized images. Anything else, a file that cannot be read or served, and the moment
 * before a tile comes into view show the kind's drawing.
 *
 * A page runs where every served page does (an opaque-origin sandbox with no
 * network), cannot be clicked or focused, and is served only once its tile is
 * near the screen. It is released when the tile goes.
 */
type Props = {
  kind: ArtifactKind;
  path: string;
  ext: string;
  revision?: string | number;
  enabled: boolean;
  thumbnailData?: string | null;
  previewRequest?: LibraryPreviewRequest;
  /** A synced HTML copy may be captured offline, never run in a live tile. */
  offlineCopy?: boolean;
  className?: string;
  mover?: string;
  badge?: React.ReactNode;
};

export function TilePreview(props: Props) {
  // Drop old pixels, timers and served URLs when the version or source changes.
  return <Preview key={JSON.stringify([props.path, props.revision, props.thumbnailData === undefined, props.offlineCopy, props.enabled, props.previewRequest])} {...props} />;
}

function Preview({ kind, path, ext, revision, enabled, thumbnailData: fallback, previewRequest, offlineCopy, className = '', mover, badge }: Props) {
  const box = useRef<HTMLSpanElement>(null);
  const seen = useSeen(box, enabled);
  const thumbnailData = usePreview(box, enabled, previewRequest, fallback);
  const local = thumbnailData === undefined;
  const html = local && enabled && isServableHtml(path) && typeof window !== 'undefined' && !!window.nekko?.serveHtmlPreview;
  const pictureKind = thumbnailKind(path);
  const canRead = local && enabled && !!pictureKind && typeof window !== 'undefined' && !!window.nekko?.readFile;
  const [served, setServed] = useState<HtmlPreviewServed | null>(null);
  const [picture, setPicture] = useState(() => enabled && local ? peekThumbnail(path, revision) : null);
  const [checked, setChecked] = useState(!!picture);
  const [ready, setReady] = useState(false);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const needsFrame = seen && html && checked && !picture && !offlineCopy;

  useEffect(() => {
    if (!seen || !html || checked) return;
    let live = true;
    void diskThumbnails.load(path, revision).then((cached) => {
      if (live) { setPicture(cached); setChecked(true); }
    });
    return () => { live = false; };
  }, [seen, html, checked, path, revision]);

  useEffect(() => {
    if (!offlineCopy || !seen || !html || !checked || picture || !window.nekko.libraryThumbCapture) return;
    let live = true;
    void window.nekko.serveHtmlPreview!(path, { internet: false, controls: true }).then(async (s) => {
      if (!s?.url) return;
      try {
        if (!live) return;
        const png = await captureAndStoreHtmlThumbnail(path, revision, s.url);
        if (live && png) setPicture(png);
      } finally { await window.nekko.releaseHtmlPreview?.(s.id); }
    }).catch(() => {});
    return () => { live = false; };
  }, [offlineCopy, seen, html, checked, picture, path, revision]);

  useEffect(() => {
    if (!needsFrame) return;
    let live = true;
    let id = '';
    const release = (id: string) => { void window.nekko.releaseHtmlPreview?.(id).catch(() => {}); };
    void window.nekko.serveHtmlPreview!(path, { internet: false, controls: true }).then((s) => {
      if (!s?.url) return;
      if (!live) { release(s.id); return; }
      id = s.id;
      setServed(s);
    }).catch(() => {});
    return () => { live = false; if (id) release(id); };
  }, [needsFrame, path]);

  useEffect(() => {
    if (!seen || !canRead) return;
    let live = true;
    void loadThumbnailWithDisk(path, revision).then((url) => { if (live) setPicture(url); });
    return () => { live = false; };
  }, [seen, canRead, path, revision]);

  useEffect(() => {
    const el = box.current;
    if (!el || !html) return;
    const measure = () => { setWidth(el.clientWidth); setHeight(el.clientHeight); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [html]);

  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!loaded || !needsFrame || !served) return;
    let live = true;
    const timer = setTimeout(() => {
      frame.current?.contentWindow?.postMessage({ nekkoPreview: 'pause' }, '*');
      setReady(true);
      // Decode the still before taking the settled frame away.
      void captureAndStoreHtmlThumbnail(path, revision, served.url).then(async (png) => {
        if (!png || !live) return;
        const image = new Image();
        image.src = png;
        await image.decode();
        if (live) setPicture(png);
      }).catch(() => {});
    }, SETTLE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [loaded, needsFrame, served, path, revision]);

  const pictureUrl = !enabled ? null : local ? picture : rasterThumbnail(thumbnailData);
  const live = (needsFrame && served) || pictureUrl;
  const scale = width > 0 ? width / FRAME.width : 0;
  return (
    <span ref={box} className={`library-live ${className}`} data-library-mover={mover} data-library-mover-class={mover ? 'library-preview' : undefined} data-live-preview={live ? (html ? 'page' : pictureKind ?? 'image') : undefined}>
      {!pictureUrl && <ArtifactPreview kind={kind} path={path} ext={ext} className="library-live-art" />}
      {pictureUrl && <img src={pictureUrl} alt="" className="library-live-image" decoding="async" draggable={false} />}
      {needsFrame && served && scale > 0 && (
        <iframe ref={frame} title="" aria-hidden="true" tabIndex={-1} src={served.url} sandbox={SERVED_PREVIEW_SANDBOX} referrerPolicy="no-referrer" onLoad={() => setLoaded(true)}
          className="library-live-frame" data-ready={ready || undefined}
          style={{ width: FRAME.width, height: Math.ceil(height / scale), transform: `scale(${scale})` }} />
      )}
      {badge}
    </span>
  );
}
