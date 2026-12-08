import React, { useEffect, useRef, useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { openLink } from '../artifactLinks.js';
import { OWN_SERVER_URL, SHARE_GATE_TEXT, shareGate, type ShareGate } from '../artifactShare.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { CopyIcon } from '../icons.js';
import { useStore } from '../store.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';
import { downloadTextFile } from './downloadTextFile.js';

const fileName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** Puts the file's one link on the clipboard: an https URL that opens it in Nekko Agent. */
export async function copyArtifactLink(path: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(openLink(path));
    useStore.getState().pushToast('success', 'Link copied. It opens this file in Nekko Agent on your computers.');
  } catch {
    useStore.getState().pushToast('error', 'Could not copy the link.');
  }
}

/** Saves a copy of a text file through the browser (the Local Web UI has no Open file). */
export async function downloadCopy(path: string): Promise<void> {
  try {
    const file = await window.nekko.readFile(path);
    if (file.truncated || file.binary) throw new Error('Not a complete text file');
    downloadTextFile(path, file.content);
  } catch {
    useStore.getState().pushToast('error', 'Could not download this file.');
  }
}

/** The account's share state, read when the panel opens. */
async function readShareGate(): Promise<ShareGate> {
  let cloud: CloudStatus | null = null;
  try { cloud = (await window.nekko.cloudStatus?.()) ?? null; } catch { /* treated as signed out */ }
  return shareGate(cloud);
}

/**
 * Who can open the file and its one link. Without a plan that shares, the link
 * opens the file in Nekko Agent on the owner's own computers, and sharing with
 * other people is one line pointing at Nekko Cloud or your own server.
 */
export function SharePanel({ path, title, onClose }: { path: string; title?: string; onClose: () => void }) {
  const [gate, setGate] = useState<ShareGate | null>(null);
  useEffect(() => { void readShareGate().then(setGate); }, []);
  return <div className="flex flex-col gap-5 p-3" data-share-panel onClick={(e) => e.stopPropagation()}>
    <p className="truncate text-sm font-semibold text-ink">Share “{title || fileName(path)}”</p>
    <div className="flex flex-col gap-2">
      <p className="quiet-group-label-dense">General access</p>
      <div className="flex flex-col gap-1" data-share-access="only-you">
        <p className="text-xs font-medium text-ink">Only you</p>
        <p className="text-2xs text-ink-faint">Opens in Nekko Agent on your computers</p>
      </div>
    </div>
    {gate && <div className="flex items-center gap-3" data-share-gate={gate}>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-ink">Share with other people</p>
        <p className="text-2xs text-ink-faint">{SHARE_GATE_TEXT[gate]} <button type="button" className="underline" onClick={() => { onClose(); void window.nekko.openPath(OWN_SERVER_URL); }}>Your own server</button></p>
      </div>
      {gate !== 'soon' && <button type="button" className="btn shrink-0 py-1 text-xs" onClick={() => { onClose(); openSettingsGroup('account'); }}>
        {gate === 'sign-in' ? 'Sign in' : 'See plans'}
      </button>}
    </div>}
    <div className="flex justify-end">
      <button type="button" className="btn btn-primary gap-2 py-1 text-xs" data-share-copy onClick={() => { onClose(); void copyArtifactLink(path); }}>
        <CopyIcon className="h-3.5 w-3.5" /> Copy link
      </button>
    </div>
  </div>;
}

/** Right-click menu for one artifact or design: Copy link, Share…, Open file, Download a copy. */
export function ArtifactMenu({ path, title, x, y, onClose }: { path: string; title?: string; x: number; y: number; onClose: () => void }) {
  const [sharing, setSharing] = useState(false);
  const act = (fn: () => void) => () => { onClose(); fn(); };
  return <ContextMenu x={x} y={y} onClose={onClose} wide={sharing}>
    {/* The menu is portaled, but its clicks still bubble through React to a card that opens on click. */}
    <div onClick={(e) => e.stopPropagation()} data-artifact-menu>
      {sharing ? <SharePanel path={path} title={title} onClose={onClose} /> : <>
        <ContextAction onClick={act(() => void copyArtifactLink(path))}>Copy link</ContextAction>
        <ContextAction onClick={() => setSharing(true)}>Share…</ContextAction>
        <div className="quiet-rule my-1" />
        <ContextAction onClick={act(() => void window.nekko.openPath(path))}>Open file</ContextAction>
        <ContextAction onClick={act(() => void downloadCopy(path))}>Download a copy</ContextAction>
      </>}
    </div>
  </ContextMenu>;
}

/** A right-click handler and the menu it opens, for a surface that shows `path`. */
export function useArtifactMenu(path: string | null | undefined, title?: string) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const onContextMenu = (e: React.MouseEvent) => {
    if (!path) return;
    e.preventDefault();
    e.stopPropagation();
    setAt({ x: e.clientX, y: e.clientY });
  };
  const menu = path && at ? <ArtifactMenu path={path} title={title} x={at.x} y={at.y} onClose={() => setAt(null)} /> : null;
  return { onContextMenu, menu };
}

/** The visible Copy link button, in the weight of the surface's other actions. */
export function CopyLinkButton({ path, className = 'btn btn-ghost gap-2 py-1 text-xs', disabled = false, icon = true }: { path: string; className?: string; disabled?: boolean; icon?: boolean }) {
  return <button type="button" className={className} disabled={disabled} data-copy-link title="Copy a link that opens this file in Nekko Agent. Right-click to share it."
    onClick={(e) => { e.stopPropagation(); void copyArtifactLink(path); }}>
    {icon && <CopyIcon className="h-3.5 w-3.5" />}{icon ? " " : ""}Copy link
  </button>;
}

/** The header's Share button and the panel it opens under itself. */
export function ShareButton({ path, title }: { path: string; title?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const open = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setAt({ x: r.right - 400, y: r.bottom + 6 });
  };
  return <>
    <button ref={ref} type="button" className="btn btn-primary shrink-0 py-1 text-xs" data-share-open aria-expanded={!!at} onClick={() => (at ? setAt(null) : open())}>Share</button>
    {at && <ContextMenu x={at.x} y={at.y} onClose={() => setAt(null)} wide>
      <SharePanel path={path} title={title} onClose={() => setAt(null)} />
    </ContextMenu>}
  </>;
}
