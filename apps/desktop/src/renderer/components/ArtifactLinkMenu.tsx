import React, { useState } from 'react';
import type { CloudStatus } from '@nekko-agent/shared';
import { artifactLink } from '../artifactLinks.js';
import { OWN_SERVER_URL, SHARE_GATE_TEXT, SHARE_NEEDS, shareGate, type ShareGate } from '../artifactShare.js';
import { openSettingsGroup } from '../settingsIndex.js';
import { CopyIcon } from '../icons.js';
import { useStore } from '../store.js';
import { ContextAction, ContextMenu } from './ContextMenu.js';

/** Puts the link that opens `path` in Library on this computer on the clipboard. */
export async function copyArtifactLink(path: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(artifactLink(path));
    useStore.getState().pushToast('success', 'Link copied. It opens this file in Library on this computer.');
  } catch {
    useStore.getState().pushToast('error', 'Could not copy the link.');
  }
}

/** The account's share state, read when the menu asks for it. */
async function readShareGate(): Promise<ShareGate> {
  let cloud: CloudStatus | null = null;
  try { cloud = (await window.nekko.cloudStatus?.()) ?? null; } catch { /* treated as signed out */ }
  return shareGate(cloud);
}

/**
 * Right-click menu for one artifact or design: Copy link (this computer) and
 * Copy share link (other people). Where sharing is not available the second
 * one turns into a short explanation in the same popover, with a way to get
 * Nekko Cloud or run your own server; the local link always works.
 */
export function ArtifactMenu({ path, x, y, onClose }: { path: string; x: number; y: number; onClose: () => void }) {
  const [gate, setGate] = useState<ShareGate | null>(null);
  const share = async () => setGate(await readShareGate());
  return <ContextMenu x={x} y={y} onClose={onClose}>
    {/* The menu is portaled, but its clicks still bubble through React to a card that opens on click. */}
    <div onClick={(e) => e.stopPropagation()} data-artifact-menu>
      {gate === null ? <>
        <ContextAction onClick={() => { onClose(); void copyArtifactLink(path); }}>Copy link</ContextAction>
        <ContextAction onClick={() => void share()}>Copy share link</ContextAction>
      </> : <div className="flex flex-col gap-2 p-1" data-share-explainer>
        <p className="text-xs font-medium text-ink">{SHARE_NEEDS}</p>
        <p className="text-xs text-ink-soft">{SHARE_GATE_TEXT[gate]}</p>
        <div className="flex flex-col gap-1">
          <button type="button" className="btn btn-primary py-1 text-xs" onClick={() => { onClose(); openSettingsGroup('account'); }}>
            {gate === 'sign-in' ? 'Sign in to Nekko Cloud' : 'See Nekko Cloud plans'}
          </button>
          <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => { onClose(); void window.nekko.openPath(OWN_SERVER_URL); }}>Run your own server</button>
          <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => { onClose(); void copyArtifactLink(path); }}>Copy link for this computer</button>
        </div>
      </div>}
    </div>
  </ContextMenu>;
}

/** A right-click handler and the menu it opens, for a surface that shows `path`. */
export function useArtifactMenu(path: string | null | undefined) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const onContextMenu = (e: React.MouseEvent) => {
    if (!path) return;
    e.preventDefault();
    e.stopPropagation();
    setAt({ x: e.clientX, y: e.clientY });
  };
  const menu = path && at ? <ArtifactMenu path={path} x={at.x} y={at.y} onClose={() => setAt(null)} /> : null;
  return { onContextMenu, menu };
}

/** The visible Copy link button, in the weight of the surface's other actions. */
export function CopyLinkButton({ path, className = 'btn btn-ghost gap-2 py-1 text-xs', disabled = false, icon = true }: { path: string; className?: string; disabled?: boolean; icon?: boolean }) {
  return <button type="button" className={className} disabled={disabled} data-copy-link title="Copy a link that opens this file in Library on this computer. Right-click for a link to share."
    onClick={(e) => { e.stopPropagation(); void copyArtifactLink(path); }}>
    {icon && <CopyIcon className="h-3.5 w-3.5" />}{icon ? " " : ""}Copy link
  </button>;
}
