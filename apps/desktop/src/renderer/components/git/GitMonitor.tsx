import React, { useState } from 'react';
import type { GitPrGroup } from '@nekko-agent/shared';
import { useStore } from '../../store.js';
import { GfRefreshIcon } from '../../gentleface-icons.js';
import { ChevronDownIcon } from '../../icons.js';
import { useGitPanel } from './gitPanelStore.js';
import { groupPrs, hygieneInScope } from './gitScope.js';
import { CleanupLine, CleanupReview, HOST_LABEL, PrRow, ScopeMenu } from './GitParts.js';
import { useGitLive } from './useGitLive.js';

/** Rows a group shows before "Show N more", so a long Needs you list never pushes the other monitors away. */
export const MONITOR_ROWS = 4;

const TALLY: ReadonlyArray<{ key: GitPrGroup; label: string }> = [
  { key: 'needsYou', label: 'need you' },
  { key: 'ready', label: 'ready' },
];

/**
 * The Git monitor in the Monitors dock, kept short (git-panel-design.html, C1):
 * two counts and the scope on the first line, rows for what needs you and
 * what is ready, Waiting folded behind one line, and one cleanup line. The org
 * switches live in the scope menu (C3). Rows open in place for their comments
 * and checks. With nothing connected it is one line and a way to the Git
 * page's connect step.
 */
export function GitMonitor() {
  useGitLive();
  const list = useGitPanel((s) => s.list);
  const error = useGitPanel((s) => s.error);
  const hygiene = useGitPanel((s) => s.hygiene);
  const scope = useGitPanel((s) => s.scope);
  const setScope = useGitPanel((s) => s.setScope);
  const checkHygiene = useGitPanel((s) => s.checkHygiene);
  const setView = useStore((s) => s.setView);
  const [open, setOpen] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [fullGroups, setFullGroups] = useState<ReadonlySet<GitPrGroup>>(() => new Set());

  const loading = useGitPanel((s) => s.loading);
  const load = useGitPanel((s) => s.load);
  const refresh = <button type="button" className="git-icon-btn" title="Refresh pull requests" aria-label="Refresh pull requests" disabled={loading} onClick={() => void load(true)}><GfRefreshIcon className="h-4 w-4" /></button>;
  if (!list) return <p className="git-faint git-monitor__note monitors-dock__app" role="status">{error ? <>Could not read pull requests: {error} {refresh}</> : 'Reading your pull requests…'}</p>;
  const connected = list.providers.some((p) => p.connected);
  if (!connected) {
    return (
      <p className="git-faint git-monitor__note monitors-dock__app">
        Connect a Git host to see your open pull requests here. <button type="button" className="git-link" onClick={() => setView('git')}>Connect</button>
      </p>
    );
  }
  const repos = hygieneInScope(hygiene, scope);
  if (reviewing) return <div className="git-monitor monitors-dock__app"><CleanupReview repos={repos} running={Boolean(hygiene?.running)} onClose={() => setReviewing(false)} /></div>;
  const groups = groupPrs(list.prs, scope);
  const count = (key: GitPrGroup) => groups.find((g) => g.key === key)?.prs.length ?? 0;
  const total = groups.reduce((n, g) => n + g.prs.length, 0);
  const waiting = count('waiting');
  const rowsOf = (key: GitPrGroup, label: string, prs: typeof groups[number]['prs']) => {
    const full = fullGroups.has(key);
    const rows = full ? prs : prs.slice(0, MONITOR_ROWS);
    const more = prs.length - rows.length;
    const flip = () => setFullGroups((s) => { const next = new Set(s); if (next.has(key)) next.delete(key); else next.add(key); return next; });
    return <>
      {rows.map((pr) => <PrRow key={pr.id} pr={pr} dense open={open === pr.id} onToggle={() => setOpen((v) => (v === pr.id ? null : pr.id))} />)}
      {prs.length > MONITOR_ROWS && (
        <button type="button" className="git-link git-group__more" aria-label={full ? `Show fewer ${label}` : undefined} onClick={flip}>
          {full ? 'Show fewer' : `Show ${more} more`}
        </button>
      )}
    </>;
  };
  return (
    <div className="git-monitor monitors-dock__app">
      <div className="monitors-dock__metric-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        <span className="monitors-dock__note" title={new Date(list.checkedAt).toLocaleString()}>
          {loading ? 'Refreshing…' : `Checked ${new Date(list.checkedAt).toLocaleTimeString()}`}
        </span>
        {refresh}
      </div>
      {error && <p className="git-error" role="alert">Could not refresh pull requests: {error}</p>}
      <div className="git-monitor__top">
        <dl className="git-tally" aria-label="Open pull requests">
          {TALLY.map((t) => (
            <div key={t.key} className="git-tally__item" data-group={t.key} data-zero={count(t.key) === 0 || undefined}>
              <dt className="git-tally__label">{t.label}</dt>
              <dd className="git-tally__num">{count(t.key)}</dd>
            </div>
          ))}
        </dl>
        <ScopeMenu prs={list.prs} scope={scope} onChange={setScope} />
      </div>
      {list.errors.map((e) => <p key={e.provider} className="git-error" role="alert">{HOST_LABEL[e.provider] ?? e.provider}: {e.message}</p>)}
      {total === 0 && <p className="git-faint">No open pull requests{scope.repo || scope.hiddenOrgs.length ? ' in this view' : ''}.</p>}
      {groups.filter((g) => g.key !== 'waiting' && g.prs.length).map((g) => (
        <section key={g.key} className="git-group" aria-label={g.label}>
          <h3 className="git-label">{g.label}</h3>
          {rowsOf(g.key, g.label, g.prs)}
        </section>
      ))}
      {/* Waiting needs nothing from you: one line with its count that opens it. */}
      {waiting > 0 && (
        <section className="git-group" aria-label="Waiting">
          <button type="button" className="git-label git-group__fold" aria-expanded={waitingOpen} onClick={() => setWaitingOpen((v) => !v)}>
            Waiting <span className="git-faint">{waiting}</span>
            <ChevronDownIcon className="h-3 w-3" data-open={waitingOpen || undefined} />
          </button>
          {waitingOpen && <div className="git-group__body">{rowsOf('waiting', 'Waiting', groups.find((g) => g.key === 'waiting')!.prs)}</div>}
        </section>
      )}
      {hygiene && repos.length > 0 && <CleanupLine repos={repos} running={hygiene.running} checkedAt={hygiene.checkedAt} onReview={() => setReviewing(true)} onRecheck={() => void checkHygiene(true)} />}
    </div>
  );
}
