import { DownloadStatus } from './artifactDownload.js';
import { DownloadButton } from './ArtifactLinkMenu.js';
import React from 'react';
import type { ScopedFile } from '@nekko-agent/shared';
import type { ChatArtifact } from '../chatArtifacts.js';
import { readRemoteOutput } from '../remoteArtifact.js';
import { useStore } from '../store.js';
import { isolatedDocument } from './ArtifactPreview.js';

/** Read-only on the viewing computer. No host path goes to local preview or shell actions. */
export function RemoteOutput({ sessionId, path, card }: { sessionId: string; path: string; card?: ChatArtifact }) {
  const [file, setFile] = React.useState<ScopedFile | null>();
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    let active = true;
    const load = () => { void readRemoteOutput(sessionId, path).then(f => { if (active) setFile(f); }, () => { if (active) setFile(null); }); };
    if (!card || !box.current || typeof IntersectionObserver === 'undefined') {
      load();
      return () => { active = false; };
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { observer.disconnect(); load(); }
    }, { rootMargin: '200px' });
    observer.observe(box.current);
    return () => { active = false; observer.disconnect(); };
  }, [sessionId, path, !!card]);

  const page = file && /\.html?$/i.test(file.name) && !file.truncated && file.content;
  const preview = page ? <iframe title={file.name} sandbox="" referrerPolicy="no-referrer" srcDoc={isolatedDocument(page)}
    tabIndex={card ? -1 : 0} className="h-full w-full border-0 bg-white" style={card ? { pointerEvents: 'none', width: 1280, height: 800, transformOrigin: '0 0', transform: 'scale(.25)' } : undefined} />
    : file?.imageDataUrl ? <img className="h-full w-full object-contain" alt={file.name} src={file.imageDataUrl} />
    : <pre className="whitespace-pre-wrap break-words p-3 text-xs">{file === undefined ? 'Loading preview…' : !file ? 'File unavailable on the connected computer.' : file.content ?? 'Preview unavailable.'}{file?.truncated && ' (truncated)'}</pre>;
  if (!card) return <div className="h-full overflow-auto">{preview}</div>;
  if (card.named && file === null) return null;
  return <div ref={box} className="artifact-card artifact-render-card min-w-0 overflow-hidden" data-render-card>
    <button type="button" className="block w-full text-left" title={'Open ' + path} onClick={() => useStore.getState().openFilePane(path, sessionId)}>
      <span className="block h-[200px] overflow-hidden">{preview}</span>
      <span className="flex items-center gap-2 px-3 py-2"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{card.title}</span><span className="block truncate text-2xs text-ink-soft">{card.filename}</span><DownloadStatus path={path} remote={sessionId} /></span><span className="artifact-card-action text-xs">Open ↗</span></span>
    </button>
    {file && !file.truncated && (file.kind === 'text' || file.imageDataUrl) && <DownloadButton path={path} remote={sessionId} />}
  </div>;
}
