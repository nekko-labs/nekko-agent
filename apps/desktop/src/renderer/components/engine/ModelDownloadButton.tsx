import { useRef, useState } from 'react';
import { CloseIcon, DownloadIcon } from '../../icons.js';
import { useDownloadAction } from './useDownloadAction.js';
import { DownloadProgress, downloadPercent, downloadStatusLabel } from './DownloadProgress.js';
import { isActive } from './downloadGroups.js';
import { Spinner } from '../UpdateBanner.js';
import { tx, useTexts } from '../../texts.js';

/** Shared acquisition state also locks this build when queued from recommendations. */
export function ModelDownloadButton({ modelId, quant, prepare, onResult, variant = 'primary', label = tx('Download'), choice, compact = false }: {
  modelId: string; quant: string; prepare?: () => Promise<boolean>;
  label?: string; choice?: Parameters<typeof window.nekko.engineDownloadModel>[2];
  onResult: (res: { ok: boolean; message: string }) => void;
  /** `quiet` for a row among many (a quant table), where one primary per view is the rule. */
  variant?: 'primary' | 'quiet';
  /** Show only a spinner while downloading, for rows whose progress is already shown elsewhere. */
  compact?: boolean;
}) {
  useTexts();
  const download = useDownloadAction({ model: modelId, quant });
  const [preparing, setPreparing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const locked = useRef(false);
  // One job is enough: the daemon cancels the model's whole group and deletes its files.
  const activeJobId = download.group?.jobs.find(job => isActive(job.state))?.id;
  const cancel = async () => {
    if (!activeJobId || cancelling) return;
    setCancelling(true);
    try { await window.nekko.engineCancelDownload(activeJobId); }
    catch (e) { onResult({ ok: false, message: e instanceof Error ? e.message : tx('Could not cancel the download.') }); }
    finally { setCancelling(false); }
  };
  const start = async () => {
    if (locked.current || download.active) return;
    locked.current = true;
    setPreparing(true);
    try {
      if (prepare && !await prepare()) return;
      const res = await download.run(() => window.nekko.engineDownloadModel(modelId, quant, choice));
      if (res) onResult(res);
    } finally { locked.current = false; setPreparing(false); }
  };
  if (compact && (preparing || download.active)) {
    const percent = downloadPercent(download.group);
    const status = `${downloadStatusLabel(download.group)}${percent !== undefined ? ` ${percent}%` : ''}`;
    return <span className="inline-flex items-center justify-end text-ink-faint" role="status" title={status} aria-label={status}><Spinner /></span>;
  }
  const busy = preparing || download.active;
  return <div className="shrink-0">
    <div className="flex items-center gap-1">
      <button className={`btn ${variant === 'primary' ? 'btn-primary' : 'btn-ghost text-accent'} py-1 text-xs disabled:opacity-60`} disabled={busy} onClick={() => void start()}>
        <DownloadIcon className="mr-1 inline h-3 w-3" />{busy ? tx('Downloading…') : label}
      </button>
      {busy && <button className="btn btn-ghost px-1.5 py-1 text-ink-faint disabled:opacity-60" aria-label={tx('Cancel download')} title="Cancel and delete the downloaded files" disabled={!activeJobId || cancelling} onClick={() => void cancel()}>
        <CloseIcon className="h-3 w-3" />
      </button>}
    </div>
    {busy && <DownloadProgress group={download.group} />}
  </div>;
}
