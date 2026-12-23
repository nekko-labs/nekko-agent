import { useState } from 'react';
import { useSharedTick } from '../visibleInterval.js';
import { refreshAgentWatches, useAgentWatches, watchClock, watchName, watchProgress } from '../agentWatches.js';
import { WatchIcon } from './agent-console/WatchRow.js';

/** One session’s rows in the transcript footer. */
export function ActiveWatchChips({ sessionId, owner }: { sessionId: string; owner?: string }) {
  // Claude Code's own background watchers already have their row in BackgroundWork.
  const watches = useAgentWatches(sessionId).filter(w => w.status === 'active' && w.kind !== 'background');
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useSharedTick(() => setNow(Date.now()), 1000, watches.length > 0);
  if (!watches.length && !error) return null;
  return <div className="contents text-xs" data-active-watch-chips>
    {watches.map(w => {
      const clock = watchClock({ action: 'create', kind: w.kind, prompt: '' }, w, now);
      const progress = watchProgress(w);
      return <details key={w.id} className="min-w-0">
        <summary className="flex cursor-pointer items-center gap-2 rounded-lg py-1 transition-colors hover:bg-surface-2" title={clock?.title}>
          <WatchIcon />
          <span className="min-w-0 flex-1 truncate" title={owner}>
            {owner && <>{owner} · </>}{watchName(w)}
          </span>
          {progress && <span className="max-w-[45%] truncate text-ink-faint" title={progress} data-watch-progress>{progress}</span>}
          <span className="max-w-[45%] truncate tabular-nums">{clock?.text ?? 'Status unavailable'}</span>
        </summary>
        <div className="space-y-1 py-2">
          {owner && <p className="break-words">{owner} · {watchName(w)}</p>}
          <div className="break-all text-ink-faint">Watch {w.id}</div>
          {w.url && /^https:\/\/github\.com\//i.test(w.url) && <a href={w.url} target="_blank" rel="noreferrer" className="underline">Open pull request</a>}
          <p>{clock?.title}</p>
          {w.auto && <p className="text-ink-faint">Nekko started this watcher because the agent opened the PR. Cancel watcher stops it for this PR only. To stop watching every PR, go to Settings › Tools, click Show advanced settings if it's there, then turn off Watch each PR until it is merge-ready under Pull requests.</p>}
          <button type="button" className="btn btn-outline text-xs" disabled={busy !== null} onClick={async () => {
            setBusy(w.id); setError(null);
            try { await window.nekko.cancelAgentWatch(sessionId, w.id); refreshAgentWatches(sessionId); }
            catch (e) { setError(`Could not cancel ${w.kind === 'clip' ? 'the clip' : 'watcher'}: ${String(e)}`); }
            finally { setBusy(null); }
          }}>{busy === w.id ? 'Cancelling…' : w.kind === 'clip' ? 'Cancel clip' : 'Cancel watcher'}</button>
        </div>
      </details>;
    })}
    {error && <p role="alert">{error}</p>}
  </div>;
}
