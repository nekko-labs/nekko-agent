import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentItem, AgentItemKind, AgentItems, CloudStatus, DevTool, DevToolsUsage, DockerPartId, IdleScanProgress, KeptReason, RunnerImage, StorageCategory, StorageCategoryId, StorageUsage } from '@nekko-agent/shared';
import { WorktreeOutputs, useWorktreeOutputsAvailable } from './WorktreeOutputs.js';
import { AGENT_ITEMS_LOOKED, StorageAuditButton } from './StorageAudit.js';
import { storageFindings, type Finding, type FindingTarget } from './storageFindings.js';
import { SettingsSection } from './SettingsSection.js';
import { SettingsSubPage } from './SettingsPanel.js';
import { SettingsBanner } from './banner/SettingsBanner.js';
import { Count } from './banner/Count.js';
import { BannerCat } from './look/BannerCat.js';
import { SlideToggle } from './library/SlideToggle.js';
import { HistorySettings } from './HistorySettings.js';
import { thisComputerName } from './ComputerChip.js';
import { useStore } from '../store.js';
import { formatBytes } from './storageFormat.js';
import { activeProfile } from '../profiles.js';
import { choiceFor, hasReviewKey, idleReviewScan, readReview, reconcile, reviewStamp, week, writeReview, type Choice, type Review, type ReviewPreview, type ReviewRow } from './storageReview.js';
import { GfRefreshIcon } from '../gentleface-icons.js';
import { tx, useTexts, msg } from '../texts.js';

export { formatBytes } from './storageFormat.js';

/** Each category's colour in the bar: series tokens, then lighter mixes of them. */
const COLOUR: Record<StorageCategoryId, string> = {
  worktrees: 'var(--disk-1)',
  runners: 'var(--disk-2)',
  models: 'var(--disk-3)',
  history: 'var(--disk-4)',
  caches: 'var(--disk-5)',
  other: 'var(--disk-6)',
};
const OTHER_APPS = 'color-mix(in srgb, var(--neutral) 45%, var(--paper))';
const HATCH = 'repeating-linear-gradient(135deg, var(--surface-2) 0 6px, color-mix(in srgb, var(--neutral) 30%, var(--paper)) 6px 9px)';

export const KEPT_TEXT: Record<KeptReason, string> = {
  recent: msg('{n} used in the last 3 days'),
  dirty: msg('{n} with uncommitted changes'),
  unpushed: msg('{n} with commits on no remote'),
  running: msg('{n} open in a running chat'),
  locked: msg('{n} locked'),
  open: msg('{n} open in another program'),
  ignored: msg("{n} with ignored files that aren't build output"),
  linked: msg('{n} linked to folders outside them'),
  unmerged: msg('{n} with no pull request merged at their current commit'),
};

export const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast(kind, message);
const errorText = (e: unknown) => String((e as Error)?.message ?? e);

function ago(ms: number): string {
  const m = Math.round((Date.now() - ms) / 60_000);
  const h = Math.round(m / 60);
  return m < 1 ? tx('just now') : m < 60 ? (m === 1 ? tx('1 minute ago') : tx('{n} minutes ago', { n: m })) : h === 1 ? tx('1 hour ago') : tx('{n} hours ago', { n: h });
}

type Segment = { key: string; bytes: number | null; colour: string; label?: string };

/** What fills a disk, part by part. The part whose row is under the pointer (`hot`) stands out. */
function Bar({ total, segments, label, hot, onHot }: { total: number; segments: Segment[]; label: string; hot?: string | null; onHot?: (key: string | null) => void }) {
  return (
    <div data-storage-bar role="img" aria-label={label} className="disk-bar" data-hot={segments.some((s) => s.key === hot) || undefined}>
      {segments.map((s, i) => (
        <span key={s.key} data-hot={s.key === hot || undefined} onMouseEnter={() => onHot?.(s.key)} onMouseLeave={() => onHot?.(null)}
          style={{ '--i': i, width: `${total > 0 ? ((s.bytes ?? 0) / total) * 100 : 0}%`, minWidth: s.bytes ? 2 : 0, background: s.bytes === null ? HATCH : s.colour } as React.CSSProperties} />
      ))}
    </div>
  );
}

/** Free space as a cat in a box: the fuller the disk, the further up it is pushed. */
function DiskArt({ used, full }: { used: number; full: boolean }) {
  return (
    <>
      <g className="disk-cat" style={{ transform: `translateY(${full ? -40 : Math.round(6 - 24 * used)}px)` }}><svg x="138" y="14" width="221" height="221" viewBox="0 0 32 32"><BannerCat eyes={full ? 'open' : 'happy'} /></svg></g>
      <path className="disk-box" d="M150 128H354V200H150Z" /><path className="disk-box-lit" d="M150 128H354V140H150Z" /><path className="disk-box-tape" d="M238 128H266V166H238Z" />
      <path className="disk-box-lit" d="M128 110L150 128V150L124 122ZM376 110L354 128V150L380 122Z" />
    </>
  );
}
/** Close to full: under a few per cent, and never because a small disk has a tidy 20 GB left. */
const nearlyFull = (disk: { total: number; free: number }) => disk.free < Math.min(disk.total * 0.1, Math.max(20e9, disk.total * 0.03));

function Confirm({ title, hint, children, actions }: { title: string; hint: string; children?: React.ReactNode; actions: React.ReactNode }) {
  return (
    <div role="alertdialog" aria-label={title} className="mt-(--q-inline) rounded-xl p-4" style={{ background: 'var(--danger-soft)' }}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-(--q-tight) text-xs text-ink-faint">{hint}</p>
      {children}
      <div className="mt-3 flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

/** A cleanup that is checking or under way, on its own page. */
function Panel({ children, ...rest }: { children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest}>{children}</div>;
}

/** The bar part a row is about, lit while the pointer is on either. */
const Hot = createContext<{ hot: string | null; set: (key: string | null) => void }>({ hot: null, set: () => {} });

function StorageRow({ id, title, detail, bytes, colour, children }: { id: string; title: string; detail: React.ReactNode; bytes: number | null; colour?: string; children?: React.ReactNode }) {
  const { hot, set } = useContext(Hot);
  return (
    <div data-storage-row={id} className="quiet-row flex min-h-(--q-row) flex-wrap items-center gap-x-4 gap-y-2 py-(--q-inline)" style={hot === id ? { background: 'var(--q-wash)' } : undefined}
      onMouseEnter={() => set(id)} onMouseLeave={() => set(null)}>
      <span aria-hidden className="disk-key" style={{ background: bytes === null ? HATCH : colour ?? COLOUR[id as StorageCategoryId] }} />
      <div className="min-w-0 flex-1 basis-40">
        <div className="text-sm font-medium">{title}</div>
        <div className="mt-(--q-tight) text-xs text-ink-faint">{bytes === null ? tx('Measuring…') : detail}</div>
      </div>
      <span className="shrink-0 text-xs text-ink-soft">{bytes === null ? '–' : <Count value={bytes} format={formatBytes} />}</span>
      <span className="flex shrink-0 flex-wrap justify-end gap-2">{children}</span>
    </div>
  );
}

/** Determinate once the daemon knows the total; discovery never invents a percentage. */
function Progress({ value, max, label }: { value: number; max: number | null; label: string }) {
  const known = max !== null && max > 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={known ? 0 : undefined} aria-valuemax={known ? max : undefined}
      aria-valuenow={known ? value : undefined} className="mt-(--q-inline) h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--surface-2)' }}>
      <span className={`block h-full ${known ? 'transition-[width] duration-(--dur-med) ease-(--ease-out) motion-reduce:transition-none' : 'animate-pulse motion-reduce:animate-none'}`}
        style={{ width: known ? `${(value / max) * 100}%` : '100%', background: known ? 'var(--accent)' : 'var(--accent-soft)' }} />
    </div>
  );
}

/** Where one picked worktree is in a removal: waiting, going now, gone, or kept with Git's reason. */
type RowState = { kind: 'removing' } | { kind: 'removed' } | { kind: 'failed'; error: string };
type Phase = 'pick' | 'removing' | 'done';

/**
 * "Remove idle worktrees": a preview to pick from, then removal one worktree
 * at a time so the page can say how far it has got (each takes seconds: the
 * daemon re-checks it, then Git deletes the folder and its build output).
 */
function IdleWorktrees({ profile, active, onRemoved, onBusy, onClose }: { profile: string; active: boolean; onRemoved: () => void; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const [preview, setPreview] = useState<ReviewPreview | null>(null);
  const [scan, setScan] = useState<IdleScanProgress | null>(null);
  const [scanAttempt, setScanAttempt] = useState(0);
  const [review, setReview] = useState(() => readReview(profile));
  const saved = useRef(review);
  const [temporary, setTemporary] = useState(new Set<string>());
  const [confirmedRows, setConfirmedRows] = useState<ReviewRow[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState('');
  const [phase, setPhase] = useState<Phase>('pick');
  const [states, setStates] = useState<Record<string, RowState>>({});
  const [freed, setFreed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const stop = useRef(false);
  const busy = useRef(false);
  const visible = useRef(false);
  const removingQueue = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const update = (next: Review) => {
    saved.current = next;
    writeReview(profile, next);
    setReview(next);
  };
  useLayoutEffect(() => {
    visible.current = active;
    if (!active && !removingQueue.current) { setConfirmedRows(null); setTemporary(new Set()); }
    return () => { visible.current = false; stop.current = true; };
  }, [active]);
  const liveScan = useRef<ReturnType<typeof idleReviewScan> | null>(null);
  useEffect(() => {
    let mounted = true;
    const job = idleReviewScan(profile);
    liveScan.current = job;
    setScan(job.latest);
    job.listeners.add(setScan);
    void job.result.then(result => {
      if (!mounted) return;
      if (!result) { setScanAttempt(n => n + 1); return; }
      update(reconcile(saved.current, result.idle, Date.now()));
      setPreview(result);
    }).catch(e => { if (mounted) setError(errorText(e)); });
    return () => { mounted = false; job.listeners.delete(setScan); };
  }, [profile, scanAttempt]);
  useLayoutEffect(() => {
    if (active && preview && !confirmedRows && list.current) list.current.scrollTop = saved.current.scroll;
  }, [active, preview, confirmedRows, review.reason, review.changes]);
  useEffect(() => {
    if (!preview || !active || phase !== 'pick') return;
    let next = Infinity;
    for (const d of review.decisions.values()) if (d.choice === 'snooze' && d.until) next = Math.min(next, d.until);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => update(reconcile(saved.current, preview.idle, Date.now())), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [profile, preview, review, active, phase]);
  const rescan = () => {
    setNotice('');
    setError('');
    setPreview(null);
    setTemporary(new Set());
    setScanAttempt(n => n + 1);
  };
  // Keep the worktree being removed in view in the scrolling list.
  const current = Object.entries(states).find(([, s]) => s.kind === 'removing')?.[0];
  useEffect(() => {
    if (current) list.current?.querySelector(`[data-worktree-row="${CSS.escape(current)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);

  if (error) {
    return (
      <Panel>
        <p role="alert" className="text-xs text-danger-text">{tx("Couldn't check the worktrees: {error}", { error })}</p>
        <div className="mt-3 flex gap-2"><button type="button" className="btn btn-ghost text-xs" onClick={rescan}>{tx('Try again')}</button><button type="button" className="btn btn-ghost text-xs" onClick={onClose}>{tx('Close')}</button></div>
      </Panel>
    );
  }
  if (!preview) {
    return (
      <Panel data-idle-worktrees="checking">
        <p role="status" className="text-sm">{scan?.total == null ? tx('Finding worktrees…') : tx('Checking for idle worktrees…')}</p>
        {scan?.total != null && <p className="mt-(--q-tight) text-xs text-ink-faint tabular-nums">{tx('{checked} of {total} checked', { checked: scan.checked, total: scan.total })}</p>}
        <Progress value={scan?.checked ?? 0} max={scan?.total ?? null} label={tx('Checking worktrees')} />
        <div className="mt-3"><button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => { liveScan.current?.cancel(); onClose(); }}>{tx('Cancel')}</button></div>
      </Panel>
    );
  }
  const size = (rows: typeof preview.idle) => rows.reduce((n, w) => n + (w.bytes ?? 0), 0);
  const kept = Object.entries(preview.kept).filter(([, n]) => n) as [KeptReason, number][];
  const keptTotal = kept.reduce((n, [, k]) => n + k, 0);
  const keptLine = kept.map(([k, n]) => tx(KEPT_TEXT[k], { n })).join(' · ');
  const now = Date.now();
  const choice = (w: ReviewRow) => choiceFor(review, w, now);
  const picked = (w: ReviewRow) => hasReviewKey(w) ? choice(w) === 'selected' : !choice(w) && temporary.has(w.root);
  const shown = preview.idle.filter(w => (review.reason === 'all' || w.reason === review.reason) &&
    (!review.changes || !hasReviewKey(w) || review.baseline.get(w.root) !== reviewStamp(w)));
  const candidates = [...shown.filter(w => choice(w) === 'pin'), ...shown.filter(w => choice(w) !== 'pin')];
  const selected = candidates.filter(picked);
  const queue = confirmedRows ?? selected;
  const all = Object.values(states);
  const removedCount = all.filter((s) => s.kind === 'removed').length;
  const failed = Object.entries(states).flatMap(([root, s]) => (s.kind === 'failed' ? [{ root, error: s.error }] : []));
  const finished = removedCount + failed.length;

  const decide = (rows: ReviewRow[], value?: Choice) => {
    const decisions = new Map(saved.current.decisions);
    const visit = new Set(temporary);
    for (const w of rows) {
      decisions.delete(w.root);
      visit.delete(w.root);
      if (value === 'selected' && !hasReviewKey(w)) visit.add(w.root);
      else if (value) decisions.set(w.root, { stamp: reviewStamp(w), choice: value, ...(value === 'snooze' ? { until: Date.now() + week } : {}) });
    }
    setTemporary(visit);
    update({ ...saved.current, decisions });
  };

  const remove = async () => {
    if (!confirmedRows?.length || busy.current || !visible.current) return;
    busy.current = true;
    stop.current = false;
    onBusy(true);
    setChecking(true);
    setNotice('');
    const sameProfile = () => activeProfile(useStore.getState().settings).id === profile;
    try {
      const fresh = await idleReviewScan(profile).result;
      if (!fresh || stop.current || !visible.current || !sameProfile()) return;
      const currentRows = new Map(fresh.idle.map(w => [w.root, w]));
      const changed = queue.some(w => {
        const current = currentRows.get(w.root);
        return !current || reviewStamp(current) !== reviewStamp(w);
      });
      if (changed) {
        update(reconcile(saved.current, fresh.idle, Date.now()));
        setTemporary(new Set());
        setPreview(fresh);
        setConfirmedRows(null);
        setNotice('Worktrees changed during review. Check the updated list before removing anything.');
        return;
      }
      setChecking(false);
      removingQueue.current = true;
      setPhase('removing');
      let total = 0, gone = 0, bad = 0;
      const decisions = new Map(saved.current.decisions);
      for (const w of queue) {
        if (stop.current || !sameProfile()) break;
        setStates((s) => ({ ...s, [w.root]: { kind: 'removing' } }));
        let next: RowState;
        try {
          // Send the confirmed identity, not a later lookup. Only older daemons need a path.
          const target = hasReviewKey(w) ? { root: w.root, expectedReviewKey: w.reviewKey } : w.root;
          const r = await window.nekko.removeWorktrees([target]);
          const f = r.failed.find((x) => x.root === w.root);
          if (r.removed.includes(w.root)) { total += r.freed; gone++; next = { kind: 'removed' }; } else { bad++; next = { kind: 'failed', error: f?.error ?? tx('Not removed.') }; }
        } catch (e) { bad++; next = { kind: 'failed', error: errorText(e) }; }
        decisions.delete(w.root);
        setStates((s) => ({ ...s, [w.root]: next }));
        setFreed(total);
      }
      update({ ...saved.current, decisions });
      setPhase('done');
      const summary = gone === 1 ? tx('Removed 1 worktree, freed {size}.', { size: formatBytes(total) }) : tx('Removed {n} worktrees, freed {size}.', { n: gone, size: formatBytes(total) });
      const missed = bad ? ` ${bad === 1 ? tx("1 worktree couldn't be removed.") : tx("{n} worktrees couldn't be removed.", { n: bad })}` : '';
      toast(bad ? 'error' : 'success', `${summary}${missed}`);
      onRemoved();
    } catch (e) {
      setNotice(tx("Couldn't recheck the worktrees. Nothing removed. {error}", { error: errorText(e) }));
      setConfirmedRows(null);
    } finally {
      busy.current = false;
      onBusy(false);
      setChecking(false);
    }
  };

  if (preview.idle.length === 0) {
    return (
      <Panel>
        <p role="status" className="text-sm">{tx('No idle worktrees right now.')}</p>
        {keptLine && <p className="mt-(--q-tight) text-xs text-ink-faint">{keptTotal === 1 ? tx('All 1 worktree kept: {kept}.', { kept: keptLine }) : tx('All {n} worktrees kept: {kept}.', { n: keptTotal, kept: keptLine })}</p>}
        <div className="mt-3"><button type="button" className="btn btn-ghost text-xs" onClick={rescan}>{tx('Scan again')}</button><button type="button" className="btn btn-ghost text-xs" onClick={onClose}>{tx('Close')}</button></div>
      </Panel>
    );
  }

  const rows = (
    <div ref={list} aria-label={tx('Worktree list')} className="-mx-3 mt-(--q-inline) max-h-[min(56vh,560px)] overflow-auto"
      onScroll={e => {
        if (phase !== 'pick' || confirmedRows || !active) return;
        saved.current = { ...saved.current, scroll: e.currentTarget.scrollTop };
        writeReview(profile, saved.current);
      }}>
      {(confirmedRows ? queue : candidates).map((w) => {
        const st = states[w.root];
        const decision = choice(w);
        const protectedRow = !!decision && decision !== 'selected';
        const name = folderName(w.root);
        return (
          <div key={w.root} data-worktree-row={w.root} className={`quiet-row grid! grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-(--q-inline) text-sm ${st?.kind === 'removed' ? 'worktree-gone' : ''}`} title={st?.kind === 'failed' ? st.error : w.root}>
            {!confirmedRows && <input type="checkbox" aria-label={tx('Select {name}', { name })} className="accent-(--accent)" data-worktree={w.root} disabled={protectedRow} checked={picked(w)} onChange={() => decide([w], picked(w) ? undefined : 'selected')} />}
            <span className={confirmedRows ? 'col-span-2 min-w-0' : 'min-w-0'}>
              <span className={`block truncate ${st?.kind === 'removed' ? 'line-through' : ''}`}>{name}</span>
              <span className={`block truncate text-xs ${st?.kind === 'failed' ? 'text-warning-text' : 'text-ink-faint'}`}>
                {st?.kind === 'failed' ? st.error : <><span className="text-nowrap">{w.reason === 'merged' ? tx('PR merged') : tx('Pushed only')}</span>{` · ${[w.projectName, w.branch ?? tx('detached at {commit}', { commit: w.head.slice(0, 7) })].filter(Boolean).join(' · ')}`}</>}
              </span>
            </span>
            <span className="flex items-center justify-end gap-x-2 max-[520px]:flex-col max-[520px]:items-end">
              <span data-worktree-state={st?.kind ?? 'waiting'} className={`font-mono text-xs ${st?.kind === 'removed' ? 'text-success-text' : st?.kind === 'failed' ? 'text-warning-text' : 'text-ink-soft'}`}>
                {st?.kind === 'removing' ? tx('Removing…') : st?.kind === 'removed' ? tx('Removed') : st?.kind === 'failed' ? tx('Kept') : w.bytes === null ? '–' : formatBytes(w.bytes)}
              </span>
              {!confirmedRows && <select aria-label={tx('Decision for {name}', { name })} className="quiet-field w-auto! px-2! py-1! text-xs!" value={protectedRow ? decision : ''} onChange={e => decide([w], (e.target.value || undefined) as Choice | undefined)}>
                <option value="">{tx('Decide…')}</option>
                <option value="keep">{tx('Keep')}</option>
                <option value="pin">{tx('Pin')}</option>
                <option value="snooze">{tx('Snooze 7 days')}</option>
              </select>}
            </span>
          </div>
        );
      })}
    </div>
  );

  if (phase !== 'pick') {
    const stopped = phase === 'done' && finished < queue.length;
    const title = phase === 'removing'
      ? tx('Removing {n} of {total}…', { n: Math.min(finished + 1, queue.length), total: queue.length })
      : removedCount === 1 ? tx('Removed 1 worktree, freed {size}.', { size: formatBytes(freed) }) : tx('Removed {n} worktrees, freed {size}.', { n: removedCount, size: formatBytes(freed) });
    const hint = phase === 'removing'
      ? `${formatBytes(freed)} freed so far. Each one is checked again just before it goes; branches are kept.`
      : [stopped && tx('Stopped with {n} not removed.', { n: queue.length - finished }), failed.length > 0 && (failed.length === 1 ? tx("1 worktree couldn't be removed and was kept; the reason is beside each.") : tx("{n} worktrees couldn't be removed and were kept; the reason is beside each.", { n: failed.length })), 'Branches are kept, so you can check any of them out again.'].filter(Boolean).join(' ');
    return (
      <Panel data-idle-worktrees={phase}>
        <h3 role="status" aria-live="polite" className="text-sm font-semibold">{title}</h3>
        <p className="mt-(--q-tight) text-xs text-ink-faint">{hint}</p>
        <Progress value={finished} max={queue.length} label={tx('Removing worktrees')} />
        {rows}
        <div className="mt-3 flex flex-wrap gap-2">
          {phase === 'removing'
            ? <button type="button" className="btn btn-ghost py-1 text-xs" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>{stopping ? tx('Stopping after this one…') : tx('Stop')}</button>
            : <button type="button" className="btn btn-ghost py-1 text-xs" autoFocus onClick={onClose}>{tx('Done')}</button>}
        </div>
      </Panel>
    );
  }

  if (confirmedRows) return (
    <Confirm title={queue.length === 1 ? tx('Remove 1 worktree?') : tx('Remove {n} worktrees?', { n: queue.length })} hint={`${formatBytes(size(queue))} estimated. Removes the folders permanently, not their branches.`}
      actions={<>
        <button type="button" className="btn btn-ghost text-xs" autoFocus disabled={checking} onClick={() => setConfirmedRows(null)}>{tx('Back to review')}</button>
        <button type="button" className="btn btn-confirm-danger" disabled={checking} onClick={() => void remove()}>{checking ? tx('Rechecking…') : queue.length === 1 ? tx('Remove 1 worktree') : tx('Remove {n} worktrees', { n: queue.length })}</button>
      </>}>
      {rows}
    </Confirm>
  );
  return (
    <section data-idle-worktrees="review" aria-label={tx('Worktree review')}>
      <div className="flex items-center justify-between gap-3"><p className="min-w-0 text-sm text-ink-soft">{tx('Every commit in these is on a remote or merged. Branches stay.')}</p><button type="button" className="btn btn-ghost shrink-0 text-xs" onClick={rescan}>{tx('Scan again')}</button></div>
      {notice && <p role="status" className="mt-1 text-xs text-warning-text">{notice}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <select className="quiet-field w-auto!" aria-label={tx('Worktree merge status')} value={review.reason} onChange={e => update({ ...saved.current, reason: e.target.value as Review['reason'], scroll: 0 })}>
          <option value="all">{tx('All worktrees')}</option><option value="merged">{tx('PR merged')}</option><option value="pushed">{tx('Pushed only')}</option>
        </select>
        <label className="flex items-center gap-2"><input type="checkbox" checked={review.changes} onChange={e => update({ ...saved.current, changes: e.target.checked, scroll: 0 })} />{tx('New or changed only')}</label>
        <button type="button" className="btn btn-ghost text-xs" disabled={!preview.idle.some(w => hasReviewKey(w) && review.baseline.get(w.root) !== reviewStamp(w))} onClick={() => update({ ...saved.current, baseline: new Map(preview.idle.filter(hasReviewKey).map(w => [w.root, reviewStamp(w)])) })}>{tx('Mark current scan reviewed')}</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
        <span>{tx('{n} of {total} shown selected · {size}', { n: selected.length, total: shown.length, size: formatBytes(size(selected)) })}</span>
        <button type="button" className="btn btn-ghost text-xs" disabled={!shown.some(w => !choice(w) && !picked(w))} onClick={() => decide(shown.filter(w => !choice(w) && !picked(w)), 'selected')}>{tx('Select all shown')}</button>
        <button type="button" className="btn btn-ghost text-xs" disabled={!selected.length} onClick={() => decide(selected)}>{tx('Deselect shown')}</button>
      </div>
      {shown.length ? rows : <p className="mt-2 text-xs text-ink-faint">{tx('No worktrees match these filters.')}</p>}
      {keptTotal > 0 && <details className="mt-2 text-xs text-ink-faint"><summary className="w-fit cursor-pointer">{tx('{n} not eligible', { n: keptTotal })}</summary><p className="mt-1">{keptLine}</p></details>}
      <div className="mt-2 flex justify-end"><button type="button" className="btn btn-quiet-danger" disabled={!selected.length} onClick={() => setConfirmedRows(selected)}>{tx('Review removal…')}</button></div>
    </section>
  );
}

const IMAGE_TITLE: Record<RunnerImage['kind'], string> = {
  macos: msg('macOS image'), linux: msg('Linux image'), cache: msg('Download cache'), unfinished: msg('Unfinished image build'), previous: msg('Previous Linux image'), other: '',
};

function RunnerImages({ images, onRemoved }: { images: RunnerImage[]; onRemoved: () => void }) {
  const [asking, setAsking] = useState<RunnerImage | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = async (i: RunnerImage) => {
    setBusy(true);
    try {
      const { freed } = await window.nekko.removeRunnerImage(i.name);
      toast('success', tx('Removed {name}, freed {size}.', { name: i.name, size: formatBytes(freed) }));
      setAsking(null);
      onRemoved();
    } catch (e) { toast('error', errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div>
      {images.map((i) => (
        <div key={i.name} data-runner-image={i.name}>
          <div className="quiet-row flex min-h-(--q-row) items-center gap-4 py-(--q-inline)">
            <div className="min-w-0 flex-1">
              <div className={`truncate text-sm font-medium ${i.kind === 'other' ? 'font-mono' : ''}`}>{IMAGE_TITLE[i.kind] ? tx(IMAGE_TITLE[i.kind]) : i.name}</div>
              <div className="mt-(--q-tight) text-xs text-ink-faint">{i.inUse ? tx('In use') : tx('Not used by any runner · {date}', { date: new Date(i.modifiedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) })}</div>
            </div>
            <span className="font-mono text-xs text-ink-soft">{formatBytes(i.bytes)}</span>
            {!i.inUse && <button type="button" className="btn btn-quiet-danger" disabled={busy} onClick={() => setAsking(i)}>{tx('Remove…')}</button>}
          </div>
          {asking?.name === i.name && (
            <Confirm title={tx('Remove {name}? Frees {size}.', { name: i.name, size: formatBytes(i.bytes) })} hint="No runner uses it. This can't be undone." actions={<>
              <button type="button" className="btn btn-ghost py-1 text-xs" autoFocus disabled={busy} onClick={() => setAsking(null)}>{tx('Cancel')}</button>
              <button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={() => void remove(i)}>{tx('Remove permanently')}</button>
            </>} />
          )}
        </div>
      ))}
    </div>
  );
}

type CacheId = Exclude<DevTool['id'], 'docker'>;
const CACHE_TEXT: Record<CacheId, { title: string; detail: string; command: string; after: string }> = {
  npm: { title: msg('npm cache'), detail: msg('Packages npm downloaded'), command: 'npm cache clean --force', after: 'npm downloads packages again when a project needs them.' },
  pnpm: { title: msg('pnpm store'), detail: msg('Packages pnpm shares between projects'), command: 'pnpm store prune', after: 'Only packages no project uses are removed.' },
  uv: { title: msg('uv cache'), detail: msg('Python packages uv downloaded'), command: 'uv cache clean', after: 'uv downloads packages again when a project needs them.' },
  pip: { title: msg('pip cache'), detail: msg('Python packages pip downloaded'), command: 'pip cache purge', after: 'pip downloads packages again when they are installed.' },
};
const DOCKER_PARTS: { id: DockerPartId; title: string; hint: string; ask: string; removed: string }[] = [
  { id: 'buildCache', title: msg('Build cache'), hint: 'Layers kept to speed up image builds. The next build takes longer.', ask: msg('Remove build cache? Frees about {size}.'), removed: msg('Removed Docker build cache, freed {size}.') },
  { id: 'images', title: msg('Unused images'), hint: 'Images no container uses. Docker downloads them again when one is needed.', ask: msg('Remove unused images? Frees about {size}.'), removed: msg('Removed Docker unused images, freed {size}.') },
  { id: 'containers', title: msg('Stopped containers'), hint: 'Containers that are not running, with anything written inside them.', ask: msg('Remove stopped containers? Frees about {size}.'), removed: msg('Removed Docker stopped containers, freed {size}.') },
  { id: 'volumes', title: msg('Unused volumes'), hint: 'Data no container is attached to. Volumes can hold databases and model files: check before removing.', ask: msg('Remove unused volumes? Frees about {size}.'), removed: msg('Removed Docker unused volumes, freed {size}.') },
];
type DevAsk = { kind: 'clean'; id: CacheId } | { kind: 'prune'; part: DockerPartId } | { kind: 'compact' } | null;

/** Docker and package manager caches: not Nekko's data, so they sit with other apps in the bar, and each is cleaned by its own tool. */
function DevTools({ refreshKey, onFreed, onUsage }: { refreshKey: number; onFreed: () => void; onUsage?: (u: DevToolsUsage) => void }) {
  const [usage, setUsage] = useState<DevToolsUsage | null>(null);
  const [failed, setFailed] = useState('');
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<DevAsk>(null);
  const [busy, setBusy] = useState(false);
  const available = typeof window.nekko.listDevTools === 'function';
  const load = useCallback((refresh: boolean) => {
    window.nekko.listDevTools?.(refresh).then((u) => { setUsage(u); setFailed(''); onUsage?.(u); }).catch((e) => setFailed(tx('Could not measure developer tools: {error}', { error: errorText(e) })));
  }, [onUsage]);
  useEffect(() => { if (available) load(refreshKey > 0); }, [available, load, refreshKey]);
  if (!available || (usage && usage.tools.length === 0 && !failed)) return null;

  const act = async (run: () => Promise<{ freed: number }>, done: (size: string) => string) => {
    setBusy(true);
    try {
      const { freed } = await run();
      toast('success', done(formatBytes(freed)));
      setAsk(null);
      load(true);
      onFreed();
    } catch (e) { toast('error', errorText(e)); } finally { setBusy(false); }
  };
  const cancel = <button type="button" className="btn btn-ghost py-1 text-xs" autoFocus disabled={busy} onClick={() => setAsk(null)}>{tx('Cancel')}</button>;

  const docker = (t: Extract<DevTool, { id: 'docker' }>) => {
    const d = t.detail;
    const detail = d.running
      ? `${tx('Holds {size} of images, containers and volumes', { size: formatBytes(d.liveBytes ?? 0) })}${d.diskImageBytes !== null ? ` · ${tx('its disk image takes {size}', { size: formatBytes(d.diskImageBytes) })}` : ''}`
      : tx('Start Docker to see what it holds');
    return (
      <React.Fragment key="docker">
        <StorageRow id="docker" title="Docker" bytes={t.bytes ?? 0} colour={OTHER_APPS} detail={detail}>
          {d.running && d.live && <button type="button" className="btn py-1 text-xs" aria-expanded={open} disabled={busy} onClick={() => setOpen((o) => !o)}>{open ? tx('Hide') : tx('Review…')}</button>}
          {d.canCompact && <button type="button" className="btn btn-ghost py-1 text-xs" disabled={busy} onClick={() => setAsk({ kind: 'compact' })}>{tx('Compact…')}</button>}
        </StorageRow>
        {ask?.kind === 'compact' && (
          <Confirm title={d.compactEstimate ? tx("Compact Docker's disk image? Frees about {size}.", { size: formatBytes(d.compactEstimate) }) : tx("Compact Docker's disk image?")}
            hint={`Its disk image keeps space Docker no longer uses. Nothing inside Docker is removed. Docker Desktop and WSL stop while it runs${d.running ? ', and Docker starts again after' : ''}. Windows asks for permission.`}
            actions={<>{cancel}<button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={() => void act(() => window.nekko.compactDocker!(), (size) => tx("Compacted Docker's disk image, freed {size}.", { size }))}>{busy ? tx('Compacting… this can take a few minutes') : tx('Compact')}</button></>} />
        )}
        {open && d.live && (
          <div className="pl-6" data-docker-parts>
            {DOCKER_PARTS.filter((p) => (d.live?.[p.id]?.bytes ?? 0) > 0).map((p) => {
              const part = d.live![p.id]!;
              return (
                <div key={p.id} data-docker-part={p.id}>
                  <div className="quiet-row flex min-h-(--q-row) items-center gap-4 py-(--q-inline)">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{tx(p.title)}</div>
                      <div className="mt-(--q-tight) text-xs text-ink-faint">{part.reclaimable > 0 ? tx('{unused} unused of {total}', { unused: formatBytes(part.reclaimable), total: formatBytes(part.bytes) }) : tx('All in use')}</div>
                    </div>
                    <span className="font-mono text-xs text-ink-soft">{formatBytes(part.bytes)}</span>
                    {part.reclaimable > 0 && <button type="button" className="btn btn-quiet-danger" disabled={busy} onClick={() => setAsk({ kind: 'prune', part: p.id })}>{tx('Remove…')}</button>}
                  </div>
                  {ask?.kind === 'prune' && ask.part === p.id && (
                    <Confirm title={tx(p.ask, { size: formatBytes(part.reclaimable) })} hint={`${p.hint} This can't be undone.`}
                      actions={<>{cancel}<button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={() => void act(() => window.nekko.pruneDocker!(p.id), (size) => tx(p.removed, { size }))}>{tx('Remove permanently')}</button></>} />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </React.Fragment>
    );
  };

  const cache = (t: Extract<DevTool, { id: CacheId }>) => {
    const text = CACHE_TEXT[t.id];
    return (
      <React.Fragment key={t.id}>
        <StorageRow id={t.id} title={tx(text.title)} bytes={t.bytes} colour={OTHER_APPS} detail={tx(text.detail)}>
          {t.canClean && t.bytes > 0 && <button type="button" className="btn py-1 text-xs" disabled={busy} onClick={() => setAsk({ kind: 'clean', id: t.id })}>{tx('Clean…')}</button>}
        </StorageRow>
        {ask?.kind === 'clean' && ask.id === t.id && (
          <Confirm title={tx('Clean the {name}? Frees up to {size}.', { name: tx(text.title), size: formatBytes(t.bytes) })} hint={`Runs ${text.command}. ${text.after}`}
            actions={<>{cancel}<button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={() => void act(() => window.nekko.cleanDevTool!(t.id), (size) => tx('Cleaned the {name}, freed {size}.', { name: tx(text.title), size }))}>{busy ? tx('Cleaning…') : tx('Clean')}</button></>} />
        )}
      </React.Fragment>
    );
  };

  const tools = [...(usage?.tools ?? [])].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  return (
    <section data-storage-devtools className="mt-(--q-section)">
      <h3 className="text-base font-semibold">{tx('Developer tools')}</h3>
      <p className="mt-(--q-tight) text-xs text-ink-faint">What Docker and package managers keep on this computer. Not Nekko's data: each is cleaned with its own tool, after you confirm.</p>
      <div className="-mx-3 mt-(--q-inline)">
        {usage ? tools.map((t) => (t.id === 'docker' ? docker(t) : cache(t))) : !failed && <p role="status" className="px-3 text-xs text-ink-faint">{tx('Measuring…')}</p>}
      </div>
      {failed && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{failed}</p>}
    </section>
  );
}

const AGENT_KIND: Record<AgentItemKind, string> = { folder: msg('Folder'), volume: msg('Docker volume'), image: msg('Docker image'), container: msg('Docker container') };
const IN_USE_TEXT: Record<NonNullable<AgentItem['reason']>, string> = {
  written: msg('In use: written in the last 3 days'),
  attached: msg('In use: a container uses it'),
  running: msg('In use: running'),
  'recent-chat': msg('In use: its chat ran this week'),
};
const AGENT_ITEMS_SHOWN = 12;

/** "Made by agents outside Nekko": what chats' commands left elsewhere, found in their command logs with fixed rules, no model. */
function AgentItemsSection({ refreshKey, onFreed, looked, onLook, onList }: { refreshKey: number; onFreed: () => void; looked: boolean; onLook: () => void; onList?: (l: AgentItems) => void }) {
  const available = typeof window.nekko.listAgentItems === 'function';
  const [list, setList] = useState<AgentItems | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState('');
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<AgentItem | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    window.nekko.listAgentItems?.()
      .then((l) => { setList(l); setFailed(''); onList?.(l); })
      .catch((e) => setFailed(tx('Could not look through chats: {error}', { error: errorText(e) })))
      .finally(() => setLoading(false));
  }, [onList]);
  useEffect(() => { if (available && looked) load(); }, [available, looked, load, refreshKey]);
  if (!available) return null;

  const remove = async (item: AgentItem) => {
    setBusy(true);
    try {
      const { freed } = await window.nekko.removeAgentItem!({ kind: item.kind, name: item.name });
      toast('success', tx('Removed {name}, freed {size}.', { name: folderName(item.name), size: formatBytes(freed) }));
      setAsking(null);
      // The page measures again and bumps `refreshKey`, which looks again here too.
      onFreed();
    } catch (e) { toast('error', errorText(e)); } finally { setBusy(false); }
  };
  const openChat = (id: string) => { const s = useStore.getState(); s.openChatPane(id); s.setView('command'); };

  const items = list?.items ?? [];
  const unused = items.filter((i) => i.removable);
  const shown = all ? items : items.slice(0, AGENT_ITEMS_SHOWN);
  const detail = (i: AgentItem) => {
    const [first, ...rest] = [...i.chats].sort((a, b) => b.lastActive - a.lastActive);
    // The chat's button sits where the translation puts {chat}.
    const [before, after] = (i.created ? tx('Made by {chat}') : tx('Used by {chat}')).split('{chat}');
    const by = first && (
      <>
        {before}
        {first.title
          ? <button type="button" className="text-left underline decoration-(--line) underline-offset-2 hover:text-ink-soft" title={tx('Open this chat')} onClick={() => openChat(first.id)}>{first.title}</button>
          : tx('a deleted chat')}
        {after}
        {rest.length > 0 && ` ${rest.length === 1 ? tx('and 1 other chat') : tx('and {n} other chats', { n: rest.length })}`}
      </>
    );
    const state = i.inUse && i.reason ? tx(IN_USE_TEXT[i.reason]) : i.removable ? tx('Not in use') : tx('Not in use · only shown, since it may be your own project');
    return <>{tx(AGENT_KIND[i.kind])} · {by} · {state}</>;
  };

  return (
    <section data-storage-agent-items className="mt-(--q-section)">
      <h3 className="text-base font-semibold">{tx('Made by agents outside Nekko')}</h3>
      <p className="mt-(--q-tight) text-xs text-ink-faint">Folders and Docker data your chats' commands made elsewhere on this computer, found in each chat's command log. Only Docker data and folders in the system temp folder are removed here, one at a time, after you confirm.</p>
      {!looked ? (
        <div className="mt-(--q-inline) flex flex-wrap items-center gap-2 text-xs text-ink-soft">
          <button type="button" className="btn py-1 text-xs" onClick={onLook}>{tx('Look through chats')}</button>
          Reads the commands your chats ran on this computer. Nothing is sent anywhere.
        </div>
      ) : (
        <>
          <p role="status" className="mt-(--q-tight) text-xs text-ink-faint">
            {loading && !list ? tx('Looking through chats…')
              : list ? `${tx('{items} from {chats}', { items: items.length === 1 ? tx('1 item') : tx('{n} items', { n: items.length }), chats: list.chatsRead === 1 ? tx('1 chat') : tx('{n} chats', { n: list.chatsRead }) })}${unused.length ? ` · ${tx('{size} not in use can be removed', { size: formatBytes(unused.reduce((n, i) => n + i.bytes, 0)) })}` : ''}${list.dockerChecked ? '' : ` · ${tx('start Docker to check its data')}`}`
              : ''}
          </p>
          <div className="-mx-3 mt-(--q-inline)">
            {shown.map((i) => (
              <div key={`${i.kind}:${i.name}`} data-agent-item={i.name}>
                <div className="quiet-row flex min-h-(--q-row) flex-wrap items-center gap-x-4 gap-y-2 px-3 py-(--q-inline)">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-sm" title={i.name}>{i.kind === 'folder' ? i.name.split(/(?=[\\/])/).slice(-2).join('').replace(/^[\\/]/, '') : i.name}</div>
                    <div className="mt-(--q-tight) text-xs text-ink-faint">{detail(i)}</div>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-ink-soft">{formatBytes(i.bytes)}</span>
                  {i.removable && <button type="button" className="btn btn-quiet-danger" disabled={busy} onClick={() => setAsking(i)}>{tx('Remove…')}</button>}
                </div>
                {asking?.kind === i.kind && asking.name === i.name && (
                  <Confirm title={tx('Remove {name}? Frees {size}.', { name: i.kind === 'folder' ? folderName(i.name) : i.name, size: formatBytes(i.bytes) })}
                    hint={i.kind === 'folder' ? `Deletes ${i.name} and everything in it. Nothing has written to it in 3 days. This can't be undone.` : i.kind === 'volume' ? "No container uses it. Volumes can hold databases and model files: check before removing. This can't be undone." : "Nothing uses it. Docker downloads or builds it again when it's needed."}
                    actions={<>
                      <button type="button" className="btn btn-ghost py-1 text-xs" autoFocus disabled={busy} onClick={() => setAsking(null)}>{tx('Cancel')}</button>
                      <button type="button" className="btn btn-confirm-danger" disabled={busy} onClick={() => void remove(i)}>{tx('Remove permanently')}</button>
                    </>} />
                )}
              </div>
            ))}
          </div>
          {items.length > AGENT_ITEMS_SHOWN && <button type="button" className="btn btn-ghost mt-(--q-tight) py-1 text-xs" onClick={() => setAll((a) => !a)}>{all ? tx('Show fewer') : tx('Show all {n}', { n: items.length })}</button>}
          {list && items.length === 0 && <p className="mt-(--q-tight) text-xs text-ink-faint">{tx("Nothing found: no chat's commands made anything outside Nekko's folder that is still here.")}</p>}
        </>
      )}
      {failed && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{failed}</p>}
    </section>
  );
}

/** "Suggestions" (#5402): fixed rules over this page's measurements, largest first; a model only explains them, when asked. */
function Suggestions({ findings, go }: { findings: Finding[]; go: (f: Finding) => void }) {
  // No total: suggestions overlap (pruning Docker frees space inside its disk image; compacting gives it back to the disk).
  return (
    <section data-storage-suggestions className="mt-(--q-group)">
      <h3 className="text-base font-semibold">{tx('Suggestions')}</h3>
      {findings.length === 0
        ? <p className="mt-(--q-tight) text-xs text-ink-faint">{tx('Nothing stands out on this computer right now.')}</p>
        : (
          <ul className="-mx-3 mt-(--q-inline)">
            {findings.map((f) => (
              <li key={f.id} data-finding={f.id} className="quiet-row flex min-h-(--q-row) flex-wrap items-center gap-x-4 gap-y-2 px-3 py-(--q-inline)">
                <span className="min-w-0 flex-[1_1_20rem] text-sm">{f.text}</span>
                <button type="button" className="btn py-1 text-xs" onClick={() => go(f)}>{f.action}</button>
              </li>
            ))}
          </ul>
        )}
      <div className="mt-(--q-inline) flex flex-wrap items-center gap-2 text-xs text-ink-soft"><StorageAuditButton label={tx('Ask about these')} /> A chat with no tools explains these and answers questions; it can't remove anything.</div>
    </section>
  );
}

const PLAN_LABEL: Record<string, string> = { pro: 'Pro', team: 'Enterprise' };
const fmt = (n: number) => formatBytes(n, true);

function CloudStorage({ status, goTo, openView }: { status: CloudStatus | null; goTo: (g: string) => void; openView: (v: 'artifacts') => void }) {
  const usage = status?.signedIn ? status.sync.usage : null;
  const hot = useContext(Hot);
  const links = <>
    <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={() => openView('artifacts')}>{tx('Library')}</button>
    <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={() => goTo('cloud')}>{tx('Sync settings')}</button>
  </>;
  if (!usage || usage.limit <= 0) {
    return (
      <div data-storage-cloud className="mt-(--q-group)">
        <p className="text-sm text-ink-soft">Nekko Cloud keeps a synced, encrypted copy of your chats and Library on Pro and Enterprise. <button type="button" className="btn btn-ghost py-1 text-xs text-(--accent)" onClick={() => goTo('cloud')}>{tx('Nekko Cloud settings')}</button></p>
      </div>
    );
  }
  const p = usage.parts;
  const used = usage.bytes + (p?.shares ?? 0);
  const full = used / usage.limit >= 0.9;
  const segs: (Segment & { label: string })[] = p
    ? [{ key: 'chats', bytes: p.chats, colour: COLOUR.worktrees, label: tx('Synced chats') }, { key: 'library', bytes: p.library, colour: COLOUR.models, label: tx('Library files') }, { key: 'revisions', bytes: p.revisions, colour: COLOUR.caches, label: tx('Kept revisions') }, { key: 'shares', bytes: p.shares, colour: COLOUR.history, label: tx('Shares') }]
    : [{ key: 'used', bytes: used, colour: COLOUR.worktrees, label: tx('Used') }];
  return (
    <div data-storage-cloud>
      <Bar total={usage.limit} segments={segs} hot={hot.hot} onHot={hot.set} label={tx('Nekko Cloud: {used} used of {limit}', { used: fmt(used), limit: fmt(usage.limit) })} />
      <p className={`mt-(--q-inline) text-sm ${full ? 'text-warning-text' : 'text-ink-soft'}`}>{tx('{used} of {limit}', { used: fmt(used), limit: fmt(usage.limit) })} · {PLAN_LABEL[status?.account?.plan ?? ''] ?? status?.account?.plan}</p>
      {full && <p className="mt-(--q-tight) text-xs text-warning-text">Almost full. New and changed files stop syncing at {fmt(usage.limit)}.</p>}
      <ul className="-mx-3 mt-(--q-inline)">
        {segs.map((s) => (
          <li key={s.key} data-cloud-row={s.key} className="quiet-row flex min-h-(--q-row) items-center gap-4" style={hot.hot === s.key ? { background: 'var(--q-wash)' } : undefined} onMouseEnter={() => hot.set(s.key)} onMouseLeave={() => hot.set(null)}>
            <span aria-hidden className="disk-key" style={{ background: s.colour }} />
            <span className="flex-1 text-sm font-medium">{s.label}</span>{' '}
            <span className="text-xs text-ink-soft tabular-nums">{fmt(s.bytes ?? 0)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-(--q-inline) text-xs text-ink-faint">Encrypted before it leaves this computer. Synced copies are extra; your files stay on {thisComputerName().replace(/^This/, 'this')}.</p>
      <div className="mt-(--q-inline) flex flex-wrap gap-2">{links}</div>
    </div>
  );
}

/** The cleanups with a page of their own, under Storage. */
type Open = 'outputs' | 'worktrees' | 'runners' | 'history' | null;

/** Settings → Storage: where Nekko's disk goes here and in Nekko Cloud, and the cleanup that is safe for each. */
type StorageProps = { goTo: (group: string) => void; openView: (view: 'models' | 'artifacts') => void; refreshSessions: () => Promise<void>; active?: boolean };
export function StorageSettings(props: StorageProps) {
  useTexts();
  const profile = useStore(s => activeProfile(s.settings).id);
  return <StoragePage key={profile} profile={profile} {...props} />;
}

function StoragePage({ goTo, openView, refreshSessions, active = true, profile }: StorageProps & { profile: string }) {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [images, setImages] = useState<RunnerImage[]>([]);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [open, setOpen] = useState<Open>(null);
  // You can go back while a cleanup runs: its page is kept, out of sight, until it ends.
  const [away, setAway] = useState(false);
  const [where, setWhere] = useState<'here' | 'cloud'>('here');
  const [hot, setHot] = useState<string | null>(null);
  const hotValue = useMemo(() => ({ hot, set: setHot }), [hot]);
  const [clearing, setClearing] = useState<'ask' | 'busy' | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const [devKey, setDevKey] = useState(0);
  const [devTools, setDevTools] = useState<DevToolsUsage | null>(null);
  const [agentItems, setAgentItems] = useState<AgentItems | null>(null);
  const [looked, setLooked] = useState(() => localStorage.getItem(AGENT_ITEMS_LOOKED) === '1');
  const look = () => { localStorage.setItem(AGENT_ITEMS_LOOKED, '1'); setLooked(true); };
  const canCleanOutputs = useWorktreeOutputsAvailable();
  const load = useCallback(async (refresh = false) => {
    try { setUsage(await window.nekko.getStorageUsage(refresh)); setError(''); } catch (e) { setError(tx('Could not measure storage: {error}', { error: errorText(e) })); }
  }, []);
  const loadImages = useCallback(() => { window.nekko.listRunnerImages().then(setImages).catch(() => setImages([])); }, []);
  const loadCloud = useCallback(() => { window.nekko.cloudStatus().then(setCloud).catch(() => setCloud(null)); }, []);
  useEffect(() => {
    void load();
    loadImages();
    loadCloud();
  }, [load, loadImages, loadCloud]);
  const refreshAll = () => { void load(true); loadImages(); loadCloud(); setDevKey((k) => k + 1); };
  // While measuring, read the last result every 2 s until it settles.
  useEffect(() => {
    if (!usage?.measuring) return;
    const t = window.setTimeout(() => void load(), 2000);
    return () => window.clearTimeout(t);
  }, [usage, load]);
  const runnerRemoved = () => { void load(true); loadImages(); };
  const show = (o: Exclude<Open, null>) => { setAway(false); setOpen(o); };
  const back = () => (removing ? setAway(true) : setOpen(null));
  useEffect(() => { if (!removing && away) { setAway(false); setOpen(null); } }, [removing, away]);
  const clearCaches = async () => {
    setClearing('busy');
    try { await window.nekko.clearAppCaches!(); toast('success', tx('Caches cleared.')); await load(true); } catch (e) { toast('error', errorText(e)); } finally { setClearing(null); }
  };

  const cat = (id: StorageCategoryId): StorageCategory => usage?.categories.find((c) => c.id === id) ?? { id, bytes: null };
  const leftovers = images.filter((i) => !i.inUse);
  const leftoverBytes = leftovers.reduce((n, i) => n + i.bytes, 0);
  const canClear = typeof window.nekko.clearAppCaches === 'function';
  const rows = (['worktrees', 'runners', 'models', 'history', 'caches', 'other'] as const)
    .map(cat)
    .filter((c) => !(c.id === 'runners' && !c.bytes && images.length === 0) && !(c.id === 'caches' && !canClear))
    .sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
  // A models folder on another disk isn't this disk's space.
  const here = (c: StorageCategory) => Math.max(0, (c.bytes ?? 0) - (c.detail?.elsewhereBytes ?? 0));
  const nekko = rows.reduce((n, c) => n + here(c), 0);
  const disk = usage?.disk;
  const otherApps = disk ? Math.max(0, disk.total - disk.free - nekko) : 0;

  const findings = usage ? storageFindings({ usage, images, devTools, agentItems: looked ? agentItems : null }) : [];
  const SCROLL: Record<FindingTarget, string> = {
    docker: '[data-storage-row="docker"]', outputs: '[data-storage-row="worktrees"]', runners: '[data-storage-row="runners"]',
    caches: '[data-storage-devtools]', 'agent-items': '[data-storage-agent-items]', models: '[data-storage-row="models"]',
  };
  const go = (f: Finding) => {
    if (f.target === 'models') { openView('models'); return; }
    if (f.id === 'agent-look') look();
    if (f.target === 'outputs' && canCleanOutputs) { show('outputs'); return; }
    if (f.target === 'runners') { show('runners'); return; }
    window.requestAnimationFrame(() => document.querySelector(SCROLL[f.target])?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  const render = (c: StorageCategory) => {
    const b = c.bytes;
    switch (c.id) {
      case 'worktrees': return (
        <StorageRow key="worktrees" id="worktrees" title={tx('Agent worktrees')} bytes={b} detail={tx('{n} checkouts · {size} of it is build output (node_modules, target)', { n: c.detail?.count ?? 0, size: formatBytes(c.detail?.buildOutputBytes ?? 0) })}>
          {removing && away
            ? <button type="button" className="btn py-1 text-xs" onClick={() => setAway(false)}>{tx('Removing… See progress')}</button>
            : <>
              <button type="button" className="btn py-1 text-xs" disabled={b === null} onClick={() => show('worktrees')}>{tx('Review idle worktrees…')}</button>
              {canCleanOutputs && <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => show('outputs')}>{tx('Clean build output…')}</button>}
            </>}
          <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => goTo('git')}>{tx('See all')}</button>
        </StorageRow>
      );
      case 'runners': return (
        <StorageRow key="runners" id="runners" title={tx('CI runner images')} bytes={b} detail={leftovers.length ? leftovers.length === 1 ? tx('1 unused old image runner · {size}', { size: formatBytes(leftoverBytes) }) : tx('{n} unused old image runners · {size}', { n: leftovers.length, size: formatBytes(leftoverBytes) }) : tx('Images your CI runners use')}>
          {images.length > 0 && <button type="button" className="btn py-1 text-xs" disabled={removing} onClick={() => show('runners')}>{tx('Review images…')}</button>}
        </StorageRow>
      );
      case 'models': return (
        <StorageRow key="models" id="models" title={tx('Models')} bytes={b} detail={`${tx('Models and their runtimes · removed one at a time')}${c.detail?.elsewhereBytes ? ` · ${tx('{size} on another disk', { size: formatBytes(c.detail.elsewhereBytes) })}` : ''}`}>
          <button type="button" className="btn btn-ghost py-1 text-xs" onClick={() => openView('models')}>{tx('Open Models')}</button>
        </StorageRow>
      );
      case 'caches': return (
        <StorageRow key="caches" id="caches" title={tx('App caches')} bytes={b} detail={clearing === 'ask' ? tx('You stay signed in. Screens may open slower for a moment.') : tx('Browser caches the app rebuilds as it goes')}>
          {/* Asks in place: the second press clears, looking away takes the question back. */}
          <button type="button" className={`btn py-1 text-xs ${clearing === 'ask' ? 'btn-confirm-danger' : ''}`} disabled={!b || clearing === 'busy'} onBlur={() => setClearing((x) => (x === 'ask' ? null : x))}
            onClick={() => (clearing === 'ask' ? void clearCaches() : setClearing('ask'))} data-storage-clear>
            {clearing === 'busy' ? tx('Clearing…') : clearing === 'ask' ? tx('Clear {size}?', { size: formatBytes(b ?? 0) }) : tx('Clear')}
          </button>
        </StorageRow>
      );
      case 'history': return (
        <StorageRow key="history" id="history" title={tx('Chat history')} bytes={b} detail={tx('{size} of pictures', { size: formatBytes(c.detail?.picturesBytes ?? 0) })}>
          <button type="button" className="btn py-1 text-xs" disabled={removing} onClick={() => show('history')}>{tx('Clear history…')}</button>
        </StorageRow>
      );
      default: return <StorageRow key="other" id="other" title={tx('Other Nekko data')} bytes={b} detail={tx('Settings, logs, backups, usage')} />;
    }
  };

  const full = !!disk && nearlyFull(disk);
  const covered = open !== null && !away;
  const PAGES: Record<Exclude<Open, null>, string> = { worktrees: tx('Idle worktrees'), outputs: tx('Build output'), runners: tx('CI runner images'), history: tx('Chat history') };
  const places = [{ id: 'here' as const, label: tx('This computer') }, { id: 'cloud' as const, label: 'Nekko Cloud' }];

  return (
    <Hot.Provider value={hotValue}>
      {open && (
        <SettingsSubPage title={PAGES[open]} from={tx('Storage')} onBack={back} shown={covered}>
          {open === 'outputs' && <WorktreeOutputs onBusy={setRemoving} onChanged={() => void load(true)} onClose={() => setOpen(null)} />}
          {open === 'worktrees' && <IdleWorktrees profile={profile} active={active} onBusy={setRemoving} onRemoved={() => void load(true)} onClose={() => setOpen(null)} />}
          {open === 'runners' && <RunnerImages images={images} onRemoved={runnerRemoved} />}
          {open === 'history' && <HistorySettings openSync={() => goTo('cloud')} refreshSessions={async () => { await refreshSessions(); void load(true); }} />}
        </SettingsSubPage>
      )}
      <div hidden={covered}>
        <SettingsSection bare id="storage" title={tx('Storage')} data-storage>
          <SettingsBanner tone={full ? 'full' : 'disk'} kicker={thisComputerName()} data-storage-banner aria-label={tx('Free space')}
            title={disk ? <Count value={disk.free} format={(n) => tx('{size} free', { size: formatBytes(n) })} /> : tx('Measuring…')}
            line={disk ? tx('of {total}. Nekko uses {size}.', { total: formatBytes(disk.total), size: formatBytes(nekko) }) : undefined}
            art={<DiskArt used={disk ? 1 - disk.free / disk.total : 0.5} full={full} />}>
            <p role="status" className="max-w-[50%] text-xs text-(--member-soft)">
              {full ? `${tx('Almost full. Clear something below to make room.')} ` : ''}{usage?.measuring ? tx('Measuring…') : usage?.measuredAt ? tx('Measured {ago}', { ago: ago(usage.measuredAt) }) : tx('Not measured yet')}
            </p>
          </SettingsBanner>
          <div className="mt-(--q-group) flex flex-wrap items-center justify-between gap-3">
            <SlideToggle options={places} value={where} onChange={setWhere} label={tx('Where')} />
            <button type="button" data-storage-refresh className="btn btn-ghost" disabled={usage?.measuring || removing} onClick={refreshAll} aria-label={tx('Measure again')}>
              <GfRefreshIcon className="h-4 w-4" />{tx('Measure again')}
            </button>
          </div>
          <div hidden={where !== 'here'} data-storage-here>
            {disk && <Bar total={disk.total} hot={hot} onHot={setHot} label={tx('Disk: Nekko {nekko}, other apps and files {apps}, {free} free', { nekko: formatBytes(nekko), apps: formatBytes(otherApps), free: formatBytes(disk.free) })}
              segments={[...rows.map((c) => ({ key: c.id, bytes: c.bytes === null ? null : here(c), colour: COLOUR[c.id] })), { key: 'apps', bytes: otherApps, colour: OTHER_APPS }]} />}
            <div className="-mx-3 mt-(--q-inline)">{rows.map(render)}</div>
            {disk && <p className="mt-(--q-inline) text-xs text-ink-faint">{tx('Grey is everything else on this disk, {size}.', { size: formatBytes(otherApps) })}</p>}
            {error && <p role="alert" className="mt-(--q-inline) text-xs text-danger-text">{error}</p>}
            {usage && !usage.measuring && <Suggestions findings={findings} go={go} />}
            <DevTools refreshKey={devKey} onFreed={() => void load(true)} onUsage={setDevTools} />
            <AgentItemsSection refreshKey={devKey} looked={looked} onLook={look} onList={setAgentItems} onFreed={() => { void load(true); setDevKey((k) => k + 1); }} />
          </div>
          <div hidden={where !== 'cloud'}><CloudStorage status={cloud} goTo={goTo} openView={openView} /></div>
        </SettingsSection>
      </div>
    </Hot.Provider>
  );
}
