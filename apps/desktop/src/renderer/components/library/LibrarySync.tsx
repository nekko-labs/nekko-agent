import React, { useEffect, useMemo, useState } from 'react';
import type { CloudStatus, LibrarySyncStatus } from '@nekko-agent/shared';
import { StatusDot } from '../primitives/Badge.js';
import type { ArtifactEntry } from '../../artifactsIndex.js';
import { syncFilesOf, syncKey, syncLabel, syncSummary, type TileSync } from './librarySyncState.js';
import { reportLibrary } from './reportLibrary.js';

export function useLibrarySync(entries: readonly ArtifactEntry[] | null): LibrarySyncStatus | null {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  useEffect(() => {
    let live = true;
    window.nekko?.cloudStatus?.().then((s) => { if (live) setStatus(s); }).catch(() => {});
    const off = window.nekko?.onCloudStatus?.((s) => { if (live) setStatus(s); });
    return () => { live = false; off?.(); };
  }, []);
  const library = status?.library ?? null;
  const on = library?.on === true;
  const files = useMemo(() => {
    if (!on || !entries) return [];
    const revisions = new Map(entries.filter((e) => e.source !== 'cloud' && e.source !== 'shared').map((e) => [e.path, e.at]));
    return syncFilesOf(entries).map((f) => ({ ...f, thumbnailRevision: revisions.get(f.path) }));
  }, [on, entries]);
  const key = useMemo(() => syncKey(files), [files]);
  useEffect(() => {
    if (!files.length || !window.nekko?.librarySync) return;
    let live = true;
    const stop = reportLibrary(files, async (batch) => {
      const next = await window.nekko.librarySync(batch);
      if (live) setStatus(next);
    });
    return () => { live = false; stop(); };
    // A refreshed index with the same paths and revisions must not restart an upload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return library;
}

/**
 * A file's cloud, for the top-right corner of its tile and the end of its row:
 * a check when it is backed up, an arrow while it waits or uploads, a slash
 * when it isn't backed up, and a down arrow for another computer's file.
 */
export function LibrarySyncGlyph({ state, device, className = '' }: { state: TileSync; device?: string; className?: string }) {
  const label = syncLabel(state, device);
  const mark = state === 'synced'
    ? <path d="M9.4 14.2l1.9 1.9 3.4-3.6" />
    : state === 'syncing' || state === 'pending'
      ? <path d="M12 16.6v-4.8M9.9 13.7 12 11.6l2.1 2.1" />
      : state === 'remote'
        ? <path d="M12 11.4v4.8M9.9 14.3 12 16.4l2.1-2.1" />
        : <path d="M4.5 4.5l15 15" />;
  return (
    <span className={`library-sync ${className}`} data-library-sync={state} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 11a3.5 3.5 0 0 1-.5 7H7Z" />
        {mark}
      </svg>
    </span>
  );
}

/** The header's dot and word for Library's sync as a whole; the detail behind a hover. */
export function LibrarySyncSummary({ library, entries }: { library: LibrarySyncStatus | null; entries: readonly ArtifactEntry[] }) {
  const summary = syncSummary(library, entries);
  if (!summary) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-2xs text-ink-soft" data-library-sync-summary={summary.tone} title={summary.detail}>
      <StatusDot tone={summary.tone} size={6} />
      <span className={summary.tone === 'warning' ? 'text-warning-text' : undefined}>{summary.word}</span>
    </span>
  );
}
