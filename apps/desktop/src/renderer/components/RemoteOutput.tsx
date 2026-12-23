import React from 'react';
import type { ScopedFile } from '@nekko-agent/shared';
import type { ChatArtifact } from '../chatArtifacts.js';
import { readRemoteOutput } from '../remoteArtifact.js';
import { useStore } from '../store.js';
import { isolatedDocument } from './ArtifactPreview.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';

/** Read-only on the viewing computer. No host path goes to local preview or shell actions. */
export function RemoteOutput({ sessionId, path, card }: { sessionId: string; path: string; card?: ChatArtifact }) {
  const [loaded, setLoaded] = React.useState<{ sessionId: string; path: string; file: ScopedFile | null }>();
  const file = loaded?.sessionId === sessionId && loaded.path === path ? loaded.file : undefined;
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    let active = true;
    const load = () => { void readRemoteOutput(sessionId, path).then(f => { if (active) setLoaded({ sessionId, path, file: f }); }, () => { if (active) setLoaded({ sessionId, path, file: null }); }); };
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
  const open = () => useStore.getState().openFilePane(path, sessionId);
  return <div ref={box} className="artifact-card artifact-render-card min-w-0 cursor-pointer overflow-hidden" data-render-card onClick={open}>
    <div className="h-[200px] overflow-hidden">{preview}</div>
    <ChatArtifactFooter title={card.title} filename={card.filename} copySource={{ path, remote: sessionId }} actions={<>
      <OpenArtifactButton filename={card.filename} onOpen={open} />
      <DownloadArtifactButton path={path} remote={sessionId} filename={card.filename} disabled={!file?.path}
        read={() => file?.path ? window.nekko.readScopedFile({ sessionId }, file.path, { copy: true }) : Promise.reject(new Error('Preview unavailable'))} />
    </>} />
  </div>;
}
