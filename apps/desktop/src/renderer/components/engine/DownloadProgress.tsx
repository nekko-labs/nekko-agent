import './downloadProgress.css';
import type { DownloadGroup } from './downloadGroups.js';
import { tx, useTexts } from '../../texts.js';

type ProgressGroup = Pick<DownloadGroup, 'jobs' | 'receivedBytes' | 'totalBytes'>;

/** Whole percent received, or undefined until the host knows every file's size. */
export function downloadPercent(group?: ProgressGroup): number | undefined {
  return group?.totalBytes && Number.isFinite(group.receivedBytes)
    ? Math.max(0, Math.min(100, Math.round(group.receivedBytes / group.totalBytes * 100))) : undefined;
}

/** 'Verifying…' only once nothing is still downloading or queued. */
export function downloadStatusLabel(group?: ProgressGroup): string {
  return group?.jobs.some(j => j.state === 'verifying') && !group.jobs.some(j => j.state === 'downloading' || j.state === 'queued')
    ? tx('Verifying…') : tx('Downloading…');
}

/** Native progress is indeterminate until the host knows every file's size. */
export function DownloadProgress({ group }: { group?: ProgressGroup }) {
  useTexts();
  const percent = downloadPercent(group);
  const label = downloadStatusLabel(group);
  return <div className="mt-1 min-w-[120px] max-w-full text-2xs text-ink-faint" role="status">
    <span>{label}{percent !== undefined ? ` ${percent}%` : ''}</span>
    <progress className="engine-download-progress mt-1 block h-1.5 w-full" style={{ accentColor: 'var(--accent)' }} aria-label={tx('Download progress')} role="progressbar" max={100} value={percent} aria-valuenow={percent} />
  </div>;
}
