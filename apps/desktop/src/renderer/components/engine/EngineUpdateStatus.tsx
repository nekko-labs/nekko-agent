import type { DownloadJob } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { CheckIcon } from '../../icons.js';
import { progressLine } from './DownloadsPanel.js';
import { DownloadProgress } from './DownloadProgress.js';
import { isActive, type DownloadGroup } from './downloadGroups.js';
import { tx, useTexts } from '../../texts.js';

type RuntimeTransfer = { active: boolean; group?: DownloadGroup; runtimeJobs: DownloadJob[] };

/** Engine transfers stay next to the runtime that owns them, including the final outcome. */
export function EngineUpdateStatus({ download, onChanged }: { download: RuntimeTransfer; onChanged: () => void }) {
  useTexts();
  const pushToast = useStore(s => s.pushToast);
  const { active, group, runtimeJobs } = download;
  if (!active && !runtimeJobs.length) return null;
  const change = async (job: DownloadJob) => {
    try {
      if (isActive(job.state)) await window.nekko.engineCancelDownload(job.id);
      else await window.nekko.engineDismissDownload(job.id);
      onChanged();
    } catch (e) { pushToast('error', e instanceof Error ? e.message : tx('Could not change the engine download.')); }
  };
  return <div className="mt-2 space-y-2" aria-label={tx('Engine update status')} data-engine-update-status>
    {active && !group && <DownloadProgress />}
    {runtimeJobs.map(job => <div key={job.id} className="text-xs text-ink-soft">
      <div className="flex flex-wrap items-center gap-x-2">
        <span>{job.label}</span>
        {!isActive(job.state) && <span role="status" className={`inline-flex items-center gap-1 ${job.state === 'failed' ? 'text-danger-text' : 'text-ink-faint'}`}>
          {job.state === 'done' && <CheckIcon className="h-3.5 w-3.5 text-success" />}
          {job.state === 'done' ? tx('Installed') : job.state === 'failed' ? tx('Update failed') : tx('Cancelled')}
        </span>}
        <button type="button" className="btn btn-ghost ml-2 text-xs font-semibold" onClick={() => void change(job)} aria-label={isActive(job.state) ? tx('Cancel {name}', { name: job.label }) : tx('Dismiss {name}', { name: job.label })}>
          {isActive(job.state) ? tx('Cancel') : tx('Dismiss')}
        </button>
      </div>
      {isActive(job.state) && <DownloadProgress group={{ jobs: [job], receivedBytes: job.receivedBytes, totalBytes: job.totalBytes }} />}
      {job.state === 'downloading' && <p className="mt-1 text-2xs tabular-nums text-ink-faint" data-engine-transfer>{progressLine(job)}</p>}
      {job.state === 'failed' && job.message && <p className="text-danger-text">{job.message}</p>}
    </div>)}
  </div>;
}
