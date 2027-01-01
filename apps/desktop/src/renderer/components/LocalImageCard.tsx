import React from 'react';
import type { FileContent } from '@nekko-agent/shared';
import { previewBatches, useProximity } from '../previewBatches.js';
import { localImageData, localImagePath } from '../localImages.js';
import { useStore } from '../store.js';
import { inDesignPlace } from '../artifactsIndex.js';
import { MarkdownSandbox, MarkdownSession } from './Markdown.js';
import { ChatImages } from '../remoteImages.js';
import { CopyLinkButton, useArtifactMenu } from './ArtifactLinkMenu.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';
import { DownloadStatus } from './artifactDownload.js';
import { tx, msg } from '../texts.js';

const chatStills = previewBatches<{ path: string; chat: string }, FileContent>(4, async items => {
  const batch = await window.nekko.readImageThumbnails?.(items).catch(() => null);
  if (Array.isArray(batch)) return batch;
  // Older hosts only know the single-card channel.
  return Promise.all(items.map(async item => await window.nekko.readImageThumbnail?.(item.path).catch(() => null) ?? null));
});

type CardProps = { src: string; title: string; basePath?: string; sessionId?: string };

export function LocalImageCard(props: CardProps) {
  const profile = useStore(s => s.settings?.activeProfileId);
  const session = React.useContext(MarkdownSession);
  const sandbox = React.useContext(MarkdownSandbox);
  return <ImageCard key={JSON.stringify([profile, session, sandbox, props.sessionId, props.src, props.basePath])} {...props} />;
}

function ImageCard({ src, title, basePath, sessionId: origin }: CardProps) {
  const sandbox = React.useContext(MarkdownSandbox);
  const chat = React.useContext(ChatImages);
  const session = React.useContext(MarkdownSession);
  const sessionId = origin ?? session;
  const target = localImagePath(src, basePath);
  const filename = (target ?? src).split(/[\\/]/).at(-1)!;
  const vector = !!target && /\.svg$/i.test(target);
  const [preview, setPreview] = React.useState<{ target: string; data: string; error: string } | null>(null);
  const [opening, setOpening] = React.useState(false);
  const [openError, setOpenError] = React.useState('');
  const pendingOpen = React.useRef<AbortController | null>(null);
  const box = React.useRef<HTMLSpanElement>(null);
  const priority = useProximity(box, !!target && !sandbox);
  const profile = useStore(s => s.settings?.activeProfileId);
  const loaded = preview?.target === target;
  React.useEffect(() => {
    setOpening(false);
    setOpenError('');
    return () => { pendingOpen.current?.abort(); pendingOpen.current = null; };
  }, [target, sandbox, sessionId, profile]);
  React.useEffect(() => {
    if (sandbox || !target || priority === 'away' || loaded) return;
    let active = true;
    const accept = (file: FileContent | null) => {
      if (!file) { if (active) setPreview({ target, data: '', error: msg('Could not read image') }); return; }
      const data = localImageData(target, file);
      const missing = !file.binary && !file.truncated && !file.imageDataUrl && !file.content;
      if (active) setPreview({ target, data: data ?? '', error: data ? '' : missing ? msg('File not found') : msg('Preview unavailable') });
    };
    if (!vector && window.nekko.readImageThumbnails) {
      return chatStills(JSON.stringify([profile, sessionId, target]), { path: target, chat: sessionId ?? '' }, priority, accept);
    }
    const read = vector ? window.nekko.readFile(target, { kept: true }) : window.nekko.readImageThumbnail?.(target);
    if (read) void read.then(accept).catch(() => accept(null));
    else setPreview({ target, data: '', error: msg('Preview unavailable') });
    return () => { active = false; };
  }, [target, sandbox, vector, sessionId, profile, priority, loaded]);
  const { onContextMenu, menu } = useArtifactMenu(sandbox ? null : target);
  const current = !sandbox && preview?.target === target ? preview : null;
  const open = async () => {
    if (!chat || !target || sandbox || pendingOpen.current) return;
    if (vector && current?.data) {
      chat.open([{ src: current.data, alt: title }], 0);
      return;
    }
    const request = new AbortController();
    pendingOpen.current = request;
    setOpening(true);
    setOpenError('');
    try {
      const original = localImageData(target, await window.nekko.readFile(target, { kept: true }));
      if (!request.signal.aborted) {
        if (original) chat.open([{ src: original, alt: title }], 0);
        else setOpenError(tx('Original unavailable in the photo viewer'));
      }
    } catch {
      if (!request.signal.aborted) setOpenError(tx('Could not read the original'));
    } finally {
      if (!request.signal.aborted) { pendingOpen.current = null; setOpening(false); }
    }
  };
  const image = current?.data ? <img src={current.data} alt={title} referrerPolicy="no-referrer" draggable={false}
    className="block h-auto max-h-[640px] w-full object-contain" onError={() => setPreview({ target: current.target, data: '', error: msg('Preview unavailable') })} /> : null;
  return <span ref={box} className="artifact-card my-2 inline-flex w-full max-w-[768px] min-w-0 flex-col overflow-hidden align-middle" aria-label={title} onContextMenu={onContextMenu}>
    {image && chat ? <button type="button" className="block w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ring)"
      title="Open the photo viewer" aria-label={`Open ${title} in photo viewer`} aria-busy={opening || undefined}
      onClick={() => void open()}>
      {image}
    </button> : image ?? <span className="p-4 text-xs text-ink-soft">{sandbox ? tx('Host image previews are unavailable in Sandbox') : !target ? tx('Preview unavailable') : current?.error ? tx(current.error) : tx('Loading image…')}
      {current?.error && current.error !== 'File not found' && !vector && chat && <button type="button" className="ml-2 underline" aria-busy={opening || undefined} onClick={() => void open()}>Open original</button>}
    </span>}
    {(opening || openError) && <span role="status" className="px-3 pt-2 text-xs text-ink-soft">{opening ? tx('Loading original…') : openError}</span>}
    {origin && target ? <ChatArtifactFooter title={title} filename={filename} copySource={sandbox ? undefined : { path: target }} actions={<>
      {!sandbox && <CopyLinkButton path={target} className="artifact-card-action inline-flex min-h-7 items-center gap-1 px-2 text-xs" icon={false} />}
      {inDesignPlace(target) && <button type="button" disabled={sandbox} className="artifact-card-action min-h-7 whitespace-nowrap px-2 text-xs disabled:opacity-50" data-open-in-library
        onClick={() => useStore.getState().openInLibrary(target, sessionId)}>Open in Library</button>}
      <span className="flex items-center gap-2">
        <OpenArtifactButton filename={filename} label="Open source" disabled={sandbox} onOpen={() => useStore.getState().openFilePane(target, sessionId)} />
        {!sandbox && <DownloadArtifactButton path={target} filename={filename} read={() => window.nekko.readFile(target, { copy: true })} />}
      </span>
    </>} /> : <span className="flex min-w-0 items-center gap-3 px-3 py-2">
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink" style={{ color: 'var(--ink)' }}>{title}</span><span className="block truncate text-2xs text-ink-soft" style={{ color: 'var(--ink-soft)' }}>{src.split(/[\\/]/).pop()}</span>{target && !sandbox && <DownloadStatus path={target} />}</span>
      <button type="button" disabled={sandbox || !target} className="shrink-0 text-xs underline disabled:opacity-50" title={target ? `Open ${target}` : src}
        onClick={() => { if (!sandbox && target) useStore.getState().openFilePane(target, sessionId); }}>Open source ↗</button>
      {target && inDesignPlace(target) && <button type="button" disabled={sandbox} className="shrink-0 text-xs underline disabled:opacity-50" data-open-in-library
        title={`Open ${target} in Library, full screen`} onClick={() => { if (!sandbox) useStore.getState().openInLibrary(target, sessionId); }}>Open in Library</button>}
      {target && !sandbox && <CopyLinkButton path={target} className="shrink-0 text-xs underline" icon={false} />}
    </span>}
    {menu}
  </span>;
}
