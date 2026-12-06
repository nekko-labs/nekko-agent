import React, { useState } from 'react';
import { useStore } from '../../store.js';
import { useGitPanel } from './gitPanelStore.js';
import { groupPrs, hygieneInScope } from './gitScope.js';
import { CleanupReview, CleanupSummary, PrRow, ScopeBar } from './GitParts.js';
import { useGitLive } from './useGitLive.js';

/**
 * The Git monitor in the Monitors dock: your open PRs grouped by what they
 * need, each opening in place for its comments, a merge on hover, and two
 * cleanup lines underneath. With nothing connected it is one line and a way
 * to the Git page's connect step.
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

  if (!list) return <p className="git-faint git-monitor__note monitors-dock__app" role="status">{error ? `Could not read pull requests: ${error}` : 'Reading your pull requests…'}</p>;
  const connected = list.providers.some((p) => p.connected);
  if (!connected) {
    return (
      <p className="git-faint git-monitor__note monitors-dock__app">
        Connect GitHub or GitLab to see your open pull requests here. <button type="button" className="git-link" onClick={() => setView('git')}>Connect</button>
      </p>
    );
  }
  const repos = hygieneInScope(hygiene, scope);
  if (reviewing) return <div className="git-monitor monitors-dock__app"><CleanupReview repos={repos} running={Boolean(hygiene?.running)} onClose={() => setReviewing(false)} /></div>;
  const groups = groupPrs(list.prs, scope);
  const shown = groups.reduce((n, g) => n + g.prs.length, 0);
  return (
    <div className="git-monitor monitors-dock__app">
      <ScopeBar prs={list.prs} scope={scope} onChange={setScope} />
      {list.errors.map((e) => <p key={e.provider} className="git-error" role="alert">{e.provider === 'github' ? 'GitHub' : 'GitLab'}: {e.message}</p>)}
      {shown === 0 && <p className="git-faint">No open pull requests{scope.repo || scope.hiddenOrgs.length ? ' in this view' : ''}.</p>}
      {groups.filter((g) => g.prs.length).map((g) => (
        <section key={g.key} className="git-group" aria-label={g.label}>
          <h3 className="git-label">{g.label} <span className="git-faint">{g.prs.length}</span></h3>
          {g.prs.map((pr) => <PrRow key={pr.id} pr={pr} dense open={open === pr.id} onToggle={() => setOpen((v) => (v === pr.id ? null : pr.id))} />)}
        </section>
      ))}
      {hygiene && repos.length > 0 && <>
        <hr className="quiet-rule git-monitor__rule" />
        <CleanupSummary repos={repos} running={hygiene.running} checkedAt={hygiene.checkedAt} onReview={() => setReviewing(true)} onRecheck={() => void checkHygiene(true)} />
      </>}
    </div>
  );
}
