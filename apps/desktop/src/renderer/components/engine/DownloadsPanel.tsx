import type { DownloadJob } from '@nekko-agent/shared';
import { CloseIcon } from '../../icons.js';
import { formatBytes } from '../runtimes/verdict.js';
import { eta, fileRole, groupDownloads, isActive, type DownloadGroup } from './downloadGroups.js';
import { MiddleTruncate } from '../primitives/MiddleTruncate.js';
import { tx, useTexts, msg } from '../../texts.js';

/**
 * What is coming down the wire, as the first rows of the Models list.
 *
 * There used to be a Downloads tab beside the list. A download is a model on
 * its way, so it now leads the list it is about to join, in its downloading
 * state, and leaves it when it lands (the model's own row takes over). A
 * failed one stays, with the reason, until it is dismissed.
 *
 * A model download is minutes to hours, so a row answers "is it still going"
 * at a glance and "how much longer" on a second look. Cancel is always there,
 * because a 20 GB file started by mistake should not be something you wait out.
 * One model is one row even when it arrives as several files; the files fold
 * under it, each named for what it is and why it is needed.
 */

const STATE_LABEL: Record<DownloadJob['state'], string> = {
  queued: msg('Queued'),
  downloading: msg('Downloading'),
  verifying: msg('Checking the file'),
  done: msg('Done'),
  failed: msg('Failed'),
  cancelled: msg('Cancelled'),
};

function stateTone(state: DownloadJob['state']): string {
  return state === 'failed' ? 'text-danger-text' : 'text-ink-faint';
}

/** "240 MB of 1.1 GB · 12 MB/s · 70s left" */
export function progressLine(p: { receivedBytes: number; totalBytes?: number; bytesPerSecond?: number }): string {
  return [
    p.totalBytes ? tx('{received} of {total}', { received: formatBytes(p.receivedBytes), total: formatBytes(p.totalBytes) }) : formatBytes(p.receivedBytes),
    p.bytesPerSecond ? `${formatBytes(p.bytesPerSecond)}/s` : null,
    eta(p),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The downloads the list leads with: the ones still going, and the ones that failed. Newest first. */
export function listedDownloads(jobs: DownloadJob[]): DownloadGroup[] {
  return groupDownloads(jobs).filter((g) => isActive(g.state) || g.state === 'failed');
}

/** Whether a download matches what is typed in the search: every word, in its name or its files. */
export function downloadMatches(group: DownloadGroup, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = [group.label, ...group.jobs.map((j) => `${j.target} ${j.file ?? ''}`)].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/** The download rows, for the jobs given; nothing when none is going or failed. */
export function DownloadsPanel({ jobs, onChanged }: { jobs: DownloadJob[]; onChanged: () => void }) {
  useTexts();
  return <DownloadRows groups={listedDownloads(jobs)} onChanged={onChanged} />;
}

type DownloadApi = { engineCancelDownload: (id: string) => Promise<unknown>; engineDismissDownload: (id: string) => Promise<unknown> };

/** `api`: where the downloads are, when not on this computer. */
export function DownloadRows({ groups, onChanged, api }: { groups: DownloadGroup[]; onChanged: () => void; api?: DownloadApi }) {
  useTexts();
  if (!groups.length) return null;
  return (
    <div data-download-rows>
      {groups.map((group) => (
        <DownloadGroupRow key={group.id} group={group} onChanged={onChanged} api={api} />
      ))}
    </div>
  );
}

/**
 * The group's ✕. Cancel comes first for every active job: cancelling one job of
 * a model discards the whole group and deletes its files, so a finished job
 * dismissed before that would drop out of the list and keep its file on disk.
 */
export async function removeGroup(
  jobs: Pick<DownloadJob, 'id' | 'state'>[],
  api: DownloadApi,
): Promise<void> {
  const wasActive = jobs.filter((job) => isActive(job.state));
  for (const job of wasActive) await api.engineCancelDownload(job.id);
  for (const job of jobs) if (!wasActive.includes(job)) await api.engineDismissDownload(job.id);
}

function DownloadGroupRow({ group, onChanged, api }: { group: DownloadGroup; onChanged: () => void; api?: DownloadApi }) {
  const active = isActive(group.state);
  const pct = percentOf(group.receivedBytes, group.totalBytes);
  const multi = group.jobs.length > 1;
  const status = group.state === 'downloading' && pct !== null ? `${tx(STATE_LABEL.downloading)} ${Math.round(pct)}%` : tx(STATE_LABEL[group.state]);

  return (
    <div className="-mx-2 rounded-lg px-2 py-(--q-inline) transition-colors duration-(--dur-fast) hover:bg-(--q-wash)" data-download-group={group.id} data-download-state={group.state}>
      <div className="flex min-w-0 items-center gap-2">
        <MiddleTruncate text={group.label} tail={24} className="flex-1 text-sm font-medium" />
        <span className={`shrink-0 text-xs tabular-nums ${stateTone(group.state)}`} role="status">
          {status}
        </span>
        <button
          className="btn btn-ghost shrink-0 px-2 py-1 text-ink-faint hover:text-ink"
          title={active ? (multi ? tx('Cancel this download (every file)') : tx('Cancel this download')) : tx('Remove from the list')}
          aria-label={active ? tx('Cancel download') : tx('Remove from the list')}
          onClick={async () => {
            await removeGroup(group.jobs, api ?? window.nekko);
            onChanged();
          }}
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      {active && <ProgressBar pct={pct} />}

      <p className={`mt-(--q-tight) text-xs ${group.state === 'failed' ? 'text-danger-text' : 'text-ink-faint'}`}>
        {group.message ?? progressLine(group)}
      </p>

      {multi && (
        <details className="mt-(--q-tight) text-xs">
          <summary className="cursor-pointer text-ink-faint hover:text-ink">{tx('{n} files', { n: group.jobs.length })}</summary>
          <ul className="models-open-in mt-(--q-inline) space-y-1 pl-3">
            {group.jobs.map((job) => (
              <FileRow key={job.id} job={job} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** 0 to 100, or null when the total is unknown or a reading is not a number. */
function percentOf(received: number, total: number | undefined): number | null {
  if (!total || !Number.isFinite(total) || total <= 0 || !Number.isFinite(received)) return null;
  return Math.max(0, Math.min(100, (received / total) * 100));
}

function FileRow({ job }: { job: DownloadJob }) {
  const file = job.file ?? job.label;
  const name = file.split('/').pop() ?? file;
  const role = fileRole(file, job.role);
  const active = isActive(job.state);
  const pct = percentOf(job.receivedBytes, job.totalBytes);
  return (
    <li data-download-file={name}>
      {/* The name keeps its own line's room: on a phone the progress text
          wraps under it rather than squeezing it to nothing. */}
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="shrink-0 text-xs">{role.title}</span>
        <MiddleTruncate text={name} tail={24} className="flex-1 basis-32 font-mono text-2xs text-ink-faint" />
        <span className="min-w-0 text-2xs tabular-nums text-ink-faint">
          {job.state === 'done' ? formatBytes(job.totalBytes ?? job.receivedBytes) : progressLine({ ...job, bytesPerSecond: undefined })}
        </span>
        <span className={`shrink-0 text-2xs tabular-nums ${stateTone(job.state)}`}>
          {job.state === 'downloading' && pct !== null ? `${Math.round(pct)}%` : tx(STATE_LABEL[job.state])}
        </span>
      </div>
      <p className="text-2xs text-ink-faint">{job.state === 'failed' && job.message ? job.message : role.purpose}</p>
      {active && <ProgressBar pct={pct} thin />}
    </li>
  );
}

function ProgressBar({ pct, thin }: { pct: number | null; thin?: boolean }) {
  return (
    <div className={`${thin ? 'mt-1 h-0.5' : 'mt-(--q-tight) h-1'} w-full overflow-hidden rounded-full bg-(--q-wash)`}>
      <div
        className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-(--dur-slow) ease-(--ease-out)"
        style={{
          // An unknown total still shows motion rather than an empty
          // bar, which otherwise reads as "stuck". A NaN reading counts as unknown.
          transform: `scaleX(${pct === null || !Number.isFinite(pct) ? 0.35 : Math.max(0, Math.min(100, pct)) / 100})`,
          opacity: pct === null ? 0.5 : 1,
        }}
      />
    </div>
  );
}
