import { isAttachedFile } from '../sessionCache.js';
import React from 'react';
import type { ChatArtifact } from '../chatArtifacts.js';
import { useChatPlace } from '../chatPlace.js';
import { copyRemoteOutput, readRemoteOutput, type RemoteFile } from '../remoteArtifact.js';
import { onSyncedFiles } from '../syncedCopy.js';
import { DocumentSheet } from './DocumentSheet.js';
import { thumbnailKind } from './library/thumbnailCache.js';
import { tx } from '../texts.js';
import { useStore } from '../store.js';
import { ArtifactPreview, isolatedDocument } from './ArtifactPreview.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';

/** Read-only on the viewing computer. No host path goes to local preview or shell actions. */
export function RemoteOutput({ sessionId, path, card }: { sessionId: string; path: string; card?: ChatArtifact }) {
  const [loaded, setLoaded] = React.useState<{ sessionId: string; path: string; file: RemoteFile | null }>();
  const file = loaded?.sessionId === sessionId && loaded.path === path ? loaded.file : undefined;
  const box = React.useRef<HTMLDivElement>(null);
  const { name, online, deviceId } = useChatPlace(sessionId);
  // A file that couldn't be shown is tried again when its copy arrives; so is a copy that was replaced.
  const [again, setAgain] = React.useState(0);
  const settled = file === null || !!file?.synced;
  React.useEffect(() => settled ? onSyncedFiles(() => setAgain((n) => n + 1)) : undefined, [settled]);
  React.useEffect(() => {
    let active = true;
    const load = () => { void readRemoteOutput(sessionId, path, { name, online, deviceId }).then(f => { if (active) setLoaded({ sessionId, path, file: f }); }, () => { if (active) setLoaded({ sessionId, path, file: null }); }); };
    if (!card || !box.current || typeof IntersectionObserver === 'undefined') {
      load();
      return () => { active = false; };
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { observer.disconnect(); load(); }
    }, { rootMargin: '200px' });
    observer.observe(box.current);
    return () => { active = false; observer.disconnect(); };
  }, [sessionId, path, !!card, name, online, deviceId, again]);

  const page = file && /\.html?$/i.test(file.name) && !file.truncated && file.content;
  const preview = page && !card ? <ArtifactPreview external={isAttachedFile(path, sessionId)} sourceOnly source={page} title={file.name} />
    : page ? <iframe title={file.name} sandbox="" referrerPolicy="no-referrer" srcDoc={isolatedDocument(page)}
    tabIndex={card ? -1 : 0} className="h-full w-full border-0 bg-white" style={card ? { pointerEvents: 'none', width: 1280, height: 800, transformOrigin: '0 0', transform: 'scale(.25)' } : undefined} />
    : file?.imageDataUrl ? <img className="h-full w-full object-contain" alt={file.name} src={file.imageDataUrl} />
    : file === null ? <p className="p-5 text-sm text-ink-soft" role="status">{unavailable(name, online)}</p>
    : card && file?.content && thumbnailKind(file.name) === 'document' ? <DocumentSheet path={file.name} content={file.content} note="Preview unavailable." />
    : <pre className="whitespace-pre-wrap break-words p-3 text-xs">{file === undefined ? 'Loading preview…' : file.content ?? 'Preview unavailable.'}{file?.truncated && ' (truncated)'}</pre>;
  if (!card) return <div className="flex h-full flex-col">
    {file?.synced && <p className="shrink-0 px-5 py-2 text-2xs text-ink-soft" data-synced-copy title={new Date(file.synced.modifiedAt).toLocaleString()}>
      {tx('From {device}, through Nekko Cloud. Read-only here', { device: file.synced.device || name || tx('Another computer') })}
    </p>}
    <div className="min-h-0 flex-1 overflow-auto">{preview}</div>
  </div>;
  if (card.named && file === null) return null;
  const open = () => useStore.getState().openFilePane(path, sessionId);
  return <div ref={box} className="artifact-card artifact-render-card min-w-0 cursor-pointer overflow-hidden" data-render-card onClick={open}>
    <div className="h-[200px] overflow-hidden">{preview}</div>
    <ChatArtifactFooter title={card.title} filename={card.filename} copySource={{ path, remote: sessionId }} actions={<>
      <OpenArtifactButton filename={card.filename} onOpen={open} />
      <DownloadArtifactButton path={path} remote={sessionId} filename={card.filename} disabled={!file?.path}
        read={() => file?.path ? copyRemoteOutput(sessionId, file) : Promise.reject(new Error('Preview unavailable'))} />
    </>} />
  </div>;
}

/** Why there is nothing to show, and what would change it. */
function unavailable(name: string | undefined, online: boolean | undefined): string {
  const device = name || tx('Another computer');
  return online === false
    ? tx('{device} is offline, and this file has no copy in Nekko Cloud. It opens when {device} is back.', { device })
    : tx("{device} couldn't open this file, and it has no copy in Nekko Cloud.", { device });
}
