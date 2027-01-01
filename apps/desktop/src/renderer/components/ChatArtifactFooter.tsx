import React from 'react';
import type { FileCopy } from '@nekko-agent/shared';
import { GfArrowUpRightIcon, GfDownloadIcon } from '../gentleface-icons.js';
import { useStore } from '../store.js';
import { DownloadStatus, saveArtifact, useDownloading } from './artifactDownload.js';
import { tx } from '../texts.js';

export function ChatArtifactFooter({ title, filename, chip, actions, copySource }: {
  title: string; filename: string; chip?: string; actions: React.ReactNode; copySource?: { path: string; remote?: string };
}) {
  return <span className="block min-w-0 p-2" data-artifact-footer>
    <span className="flex min-w-0 items-start gap-2">
      {chip && <span className="artifact-card-chip grid h-9 w-9 shrink-0 place-items-center overflow-hidden text-2xs font-semibold uppercase" aria-hidden>{chip}</span>}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 [overflow-wrap:anywhere] text-sm font-medium text-ink" title={title}>{title}</span>
        <span className="line-clamp-2 [overflow-wrap:anywhere] text-2xs text-ink-soft" title={filename}>{filename}</span>
        {copySource && <DownloadStatus {...copySource} />}
      </span>
    </span>
    <span className="mt-2 flex flex-wrap items-center justify-end gap-2" data-artifact-actions>{actions}</span>
  </span>;
}

export function OpenArtifactButton({ filename, onOpen, disabled, label = 'Open' }: {
  filename: string; onOpen: () => void; disabled?: boolean; label?: string;
}) {
  return <button type="button" className="artifact-card-action inline-flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap px-2 text-xs disabled:opacity-50"
    disabled={disabled} data-open-card aria-label={label + ' ' + filename}
    title={disabled ? 'Host file previews are unavailable in Sandbox' : label + ' ' + filename + ' beside this chat'}
    onClick={(event) => { event.stopPropagation(); onOpen(); }}>{label}<GfArrowUpRightIcon className="h-3.5 w-3.5" /></button>;
}

export function DownloadArtifactButton({ filename, path, remote, read, blob, disabled }: {
  filename: string; path: string; remote?: string; disabled?: boolean;
  read?: () => Promise<FileCopy>;
  /** The file's bytes, for one too big for a single read (a recording). */
  blob?: () => Promise<Blob>;
}) {
  const busy = useDownloading(path, remote);
  const label = 'Download a copy of ' + filename;
  return <button type="button" className="btn btn-ghost artifact-download-button shrink-0" aria-label={label} title={label}
    data-artifact-download disabled={disabled} aria-busy={busy || undefined} aria-disabled={busy || undefined}
    onClick={async (event) => {
      event.stopPropagation();
      if (busy) return;
      try {
        await saveArtifact(path, undefined, remote, async () => {
          if (blob) return new Blob([await blob()], { type: 'application/octet-stream' });
          const file = await read!();
          if (file.truncated !== false || typeof file.bytesBase64 !== 'string') throw new Error('No complete copy');
          const bytes = Uint8Array.from(atob(file.bytesBase64), (ch) => ch.charCodeAt(0));
          // An opaque attachment, never a navigable preview or a destination path.
          return new Blob([bytes], { type: 'application/octet-stream' });
        });
      } catch {
        useStore.getState().pushToast('error', tx('Could not download a complete copy of this file.'));
      }
    }}><GfDownloadIcon className="h-4 w-4" /></button>;
}
