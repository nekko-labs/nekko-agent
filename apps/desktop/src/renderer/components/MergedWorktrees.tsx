import React, { useEffect, useRef, useState } from 'react';
import type { AppSettings, IdlePreview, KeptReason } from '@nekko-agent/shared';
import { SettingRow } from './SettingsSection.js';
import { KEPT_TEXT, folderName } from './StorageSettings.js';
import { Toggle } from './primitives/Toggle.js';
import { formatBytes } from './storageFormat.js';
import { msg, tx } from '../texts.js';

type Management = NonNullable<AppSettings['gitManagement']>;

/** What the hourly cleanup would take right now, before it is allowed to take anything. */
function FirstCleanup({ onConfirm, onClose }: { onConfirm: () => void; onClose: () => void }) {
  const [preview, setPreview] = useState<IdlePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    window.nekko.scanIdleWorktrees({ action: 'merged' })
      .then((r) => { if (!live) return; if (r?.preview) setPreview(r.preview); else setError(tx('The worktrees could not be checked.')); })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [attempt]);
  useEffect(() => { if (preview) heading.current?.focus(); }, [preview]);
  const kept = preview ? (Object.entries(preview.kept).filter(([, n]) => n) as [KeptReason, number][]) : [];
  const n = preview?.idle.length ?? 0;
  return (
    <div className="pb-(--q-inline)" data-first-cleanup={error ? 'error' : preview ? 'ready' : 'checking'}>
      {error ? <p role="alert" className="text-xs text-danger-text">{error}</p>
        : !preview ? <p role="status" className="text-xs text-ink-faint">{tx('Checking worktrees and their pull requests. With hundreds of them this takes a minute or two.')}</p>
          : <>
            <p ref={heading} tabIndex={-1} className="text-sm outline-none">
              {n === 0 ? tx('Nothing to remove now.') : n === 1 ? tx('The first cleanup will remove 1 worktree. Its branch is kept.') : tx('The first cleanup will remove {n} worktrees. Their branches are kept.', { n })}
            </p>
            {n > 0 && <ul className="mt-2 max-h-64 overflow-y-auto" aria-label={tx('Worktrees to remove')}>
              {preview.idle.map((w) => (
                <li key={w.root} className="flex min-w-0 items-baseline justify-between gap-4 py-1" title={w.root}>
                  <span className="min-w-0 truncate text-xs">{folderName(w.root)} <span className="font-mono text-2xs text-ink-faint">{w.branch}</span></span>
                  {w.bytes != null && <span className="shrink-0 text-2xs tabular-nums text-ink-faint">{formatBytes(w.bytes)}</span>}
                </li>
              ))}
            </ul>}
            {kept.length > 0 && <p className="mt-2 text-xs text-ink-faint">{tx('Kept: {list}', { list: kept.map(([k, count]) => tx(k === 'recent' ? msg('{n} used in the last day') : KEPT_TEXT[k], { n: count })).join(' · ') })}</p>}
          </>}
      <div className="mt-3 flex gap-2">
        {preview && !error && <button type="button" className="btn btn-primary py-1 text-xs" onClick={onConfirm}>{tx('Turn on')}</button>}
        {error && <button type="button" className="btn py-1 text-xs" onClick={() => setAttempt((a) => a + 1)}>{tx('Try again')}</button>}
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={onClose}>{tx('Cancel')}</button>
      </div>
    </div>
  );
}

/** The merged-PR cleanup: worktrees chats made, and, once its first list has been seen, those agents made themselves. */
export function MergedWorktreeSettings({ value, onChange }: { value: Management | undefined; onChange: (next: Management) => void }) {
  const [asking, setAsking] = useState(false);
  const on = value?.removeMerged !== false;
  const outside = on && value?.removeMergedOutside === true;
  return <>
    <SettingRow
      title={tx('Remove worktrees after their PR merges')}
      detail={tx('Checked hourly. Worktrees with local changes, untracked files or a running chat are kept.')}
      control={<Toggle label={tx('Remove worktrees after their PR merges')} value={on} onChange={(v) => { setAsking(false); onChange({ ...value, removeMerged: v }); }} />}
    />
    {on && <SettingRow
      title={tx('Include worktrees agents made themselves')}
      detail={tx('Those made with git worktree add, a day after they were last used. You see the first list before anything is removed.')}
      control={<Toggle label={tx('Include worktrees agents made themselves')} value={outside || asking} onChange={(v) => {
        if (v) { setAsking(true); return; }
        setAsking(false);
        if (outside) onChange({ ...value, removeMergedOutside: false });
      }} />}
    />}
    {on && asking && !outside && <FirstCleanup onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); onChange({ ...value, removeMergedOutside: true }); }} />}
  </>;
}
